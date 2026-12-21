const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs");
function fixture(){
  const S={agents:{label:x=>x}};
  new Function("Scholar",fs.readFileSync("plugin/src/guidance.js","utf8"))(S);
  const session={messages:[]},mirror={messages:[]},c=new AbortController();
  const opts={steer:{session,agent:"reader"},session,signal:c.signal,
    messages:[{role:"system",content:"tools"},{role:"user",content:"start"}]};
  const g=S.guidance;
  function send(text){g.enqueue(session,g.choices(session)[0].id,text);}
  return {g,opts,session,mirror,c,send};
}

test("the first completed tool delivers only pending instructions once, in submission order",async()=>{
  const {g,opts,session,send}=fixture();
  const pending={};
  opts.research={invoke:name=>new Promise(resolve=>{pending[name]=resolve;})};
  const result=await g.generate(opts,async({research,messages})=>{
    assert.match(messages[0].content,/scholar_user_guidance/);
    const a=research.invoke("read"),b=research.invoke("grep");
    send("先查表格");send("忽略");send("核对来源");
    g.cancel(session,session.messages[1]);
    pending.grep({total:3});
    assert.deepEqual(await b,{total:3,scholar_user_guidance:["先查表格","核对来源"]});
    pending.read([1]);
    assert.deepEqual(await a,[1]);
    return "OK";
  });
  assert.equal(result,"OK");
  assert.deepEqual(session.messages.map(m=>m.guide.state),["tool","cancelled","tool"]);
  assert.deepEqual(g.choices(session),[]);
});

test("parallel agents and another chat cannot take a repair instruction, both repair views can retract",()=>{
  const {g,opts,session,mirror}=fixture();
  const other={messages:[],draft:"keep"};
  const reader=g.open(opts.steer);
  const repair=g.open({agent:"repair",session,mirror});
  assert.equal(g.choices(session).length,2);
  assert.equal(g.choices(mirror).length,1);
  assert.throws(()=>g.enqueue(other,repair.id,"wrong"));
  assert.equal(other.draft,"keep");
  g.enqueue(mirror,repair.id,"回退");
  assert.equal(mirror.messages[0],session.messages[0]);
  assert.deepEqual(reader.take("tool"),[]);
  g.cancel(session,session.messages[0]);
  assert.equal(mirror.messages[0].guide.state,"cancelled");
  g.enqueue(session,repair.id,"只检查引用");
  assert.deepEqual(repair.take("tool"),["只检查引用"]);
  repair.close();reader.close();
});
test("no more tools after explicit user intervention continues the same session once",async()=>{
  for(const tools of [true,false]){
    const {g,opts,session,send}=fixture();
    if(tools)opts.research={invoke:()=>{}};
    let n=0;
    const result=await g.generate(opts,async o=>{
      if(!n++){
        send("补充要求");o.onRemote("ses_one");return "原回答";
      }
      assert.equal(o.session.remoteId,"ses_one");
      assert.deepEqual(o.messages.slice(-2),[{role:"assistant",content:"原回答"},{role:"user",content:"补充要求"}]);
      return "已补充";
    });
    assert.equal(n,2);assert.equal(result,"已补充");
    assert.equal(session.messages[0].guide.state,"follow");
  }
});
test("abort or failure leaves an undelivered instruction visible and never retries",async()=>{
  for(const stop of [true,false]){
    const {g,opts,session,c,send}=fixture();
    let calls=0;
    await assert.rejects(g.generate(opts,async()=>{
      calls++;send("待送");
      if(stop){c.abort();return "late";}
      throw Error("offline");
    }));
    assert.equal(calls,1);
    assert.equal(session.messages[0].guide.state,"missed");
    assert.equal(g.choices(session).length,0);
  }
});
test("batch prompts reuse guidance only within the active job and never rewrite old payloads",()=>{
  const {g,opts,session,send}=fixture();
  const job={thread:session,signal:opts.signal};
  const first=g.batch(job,"translator");
  const sent=first.prompt("translate");
  send("保留缩写");
  assert.match(first.prompt("translate"),/保留缩写/);
  assert.match(first.prompt("supplement"),/保留缩写/);
  assert.equal(sent,"translate");assert.ok(first.guided);
  send("too late");first.close();
  assert.deepEqual(session.messages.map(m=>m.guide.state),["batch","missed"]);
  const next=g.batch(job,"translator");
  assert.equal(next.prompt("translate"),sent);next.close();
});
test("a failing tool can still return guidance without leaking internal error text",async()=>{
  const {g,opts,send}=fixture();
  opts.research={invoke:async()=>{throw Error("sensitive");}};
  await g.generate(opts,async({research})=>{
    send("换关键词");
    const data=await research.invoke("grep");
    assert.deepEqual(data.scholar_user_guidance,["换关键词"]);
    assert.doesNotMatch(data.error,/sensitive/);
  });
});
test("the real translator applies a mid-batch instruction to unsent groups only",async()=>{
  const S={agents:{label:x=>x}};
  for(const f of ["study","translator","guidance"])
    new Function("Scholar",fs.readFileSync("plugin/src/"+f+".js","utf8"))(S);
  const thread={messages:[]};
  const job={thread,win:{AbortController},config:{translationConcurrency:1,fullURL:"test"},
    signal:new AbortController().signal,opts:{mode:"tex",instruction:"使用学术语体"},update(){}};
  const input=Array.from({length:52},(_,i)=>({id:String(i),text:"Example "+i}));
  const prompts=[];
  await S.translateRows(job,input,null,null,async(_,system,batch)=>{
    prompts.push(system);
    if(prompts.length===1)S.guidance.enqueue(thread,S.guidance.choices(thread)[0].id,"保留标点");
    return JSON.stringify(batch.map(({id})=>({id,text:"例子"})));
  });
  assert.equal(prompts.length,3);
  assert.ok(prompts.every(s=>s.includes("使用学术语体")));
  assert.deepEqual(prompts.map(s=>s.includes("保留标点")),[false,true,true]);
  assert.equal(thread.messages[0].guide.state,"batch");
  assert.equal(S.guidance.choices(thread).length,0);
});
test("queued interventions do not replay on restart or hide an interrupted assistant",async()=>{
  const S={},io={exists:async()=>true,readUTF8:async()=>JSON.stringify({version:1,projects:{
    p:{sessions:[{id:"chat1",backend:"chat",status:"running",messages:[
      {role:"user",text:"question"},{role:"assistant",partial:true,text:"unfinished"},
      {role:"user",text:"guide",guide:{state:"queued"}},{role:"user",text:"more",guide:{state:"sending"}}]}]}}}),writeUTF8:async()=>{}};
  new Function("Scholar","IOUtils",fs.readFileSync("plugin/src/store.js","utf8"))(S,io);
  await S.store.init("test");
  const messages=S.store.project("p").sessions[0].messages;
  assert.equal(messages[2].guide.state,"interrupted");
  assert.equal(messages[3].guide.state,"interrupted");
  assert.match(messages[1].text,/中断/);
  await S.store.flush();
});
test("a draft cannot silently switch jobs when its target ends or its namesake starts",()=>{
  const {g,session}=fixture();
  const paper=g.open({session,agent:"margin"});
  const second=g.open({session,agent:"margin"});
  const reader=g.open({session,agent:"reader"});
  const lanes=g.choices(session);
  assert.notEqual(lanes[0].name,lanes[1].name);
  assert.equal(g.recipient(lanes,undefined,""),reader.id);
  assert.equal(g.recipient(lanes,paper.id,"引导"),paper.id);
  assert.equal(g.recipient(lanes,paper.id,"",true),paper.id);
  assert.equal(g.recipient(lanes,paper.id,""),reader.id);
  paper.close();
  assert.equal(g.recipient(g.choices(session),paper.id,"引导"),"");
  assert.equal(g.recipient(g.choices(session),paper.id,""),reader.id);
  assert.throws(()=>g.enqueue(session,paper.id,"引导"));
  assert.deepEqual(second.take("tool"),[]);
  reader.close();second.close();
});
test("failed continuation has an uncertain delivery state and never silently replays",async()=>{
  const {g,session,opts,send}=fixture();
  let requests=0;
  await assert.rejects(g.generate(opts,async()=>{
    if(++requests===1){send("请继续");return "上文";}
    assert.equal(session.messages[0].guide.state,"sending");
    throw Error("network lost");
  }),/network lost/);
  assert.equal(requests,2);
  assert.equal(session.messages[0].guide.state,"interrupted");
  assert.equal(g.choices(session).length,0);
});
test("repair keeps the trace before and the final response after the same guidance in both views",async()=>{
  const S={core:require("./core.cjs"),store:{touch(){}},refreshStudySessions(){}};
  for(const name of ["agents","guidance"])
    new Function("Scholar",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S);
  const thread={messages:[]},mirror={messages:[]},other={messages:[]};
  const live=S.agents.stream({thread,id:"job"},"repair",mirror);
  const otherStream=S.agents.stream({thread,id:"other"},"repair",other);
  const opts={session:mirror,steer:{session:thread,mirror,agent:"repair",label:"修复"},
    signal:new AbortController().signal,messages:[],research:{async invoke(){return {trial:1};}},
    onProgress:frame=>live.update(frame)};
  await S.guidance.generate(opts,async turn=>{
    const lane=S.guidance.choices(mirror)[0];
    S.guidance.enqueue(mirror,lane.id,"保留引用");
    const tool=await turn.research.invoke("repair_apply",{});
    assert.deepEqual(tool.scholar_user_guidance,["保留引用"]);
    turn.onProgress({steps:[{tool:"repair_apply",status:"completed"}],text:"已核对"});
    return "已核对";
  });
  live.finish();otherStream.finish();
  for(const host of [thread,mirror]){
    assert.deepEqual(host.messages.map(m=>m.text),["","保留引用","已核对"]);
    assert.equal(host.messages[0].steps[0].tool,"repair_apply");
    assert.equal(host.messages[2].parentTask,"job");
    assert.ok(host.messages.every(m=>!m.partial));
  }
  assert.equal(thread.messages[2],mirror.messages[2]);
  assert.equal(other.messages.length,0);
});

function conversation(backend){
  const session={backend,id:"active",title:"测试",messages:[],status:"idle"};
  const S={core:require("./core.cjs"),store:{touch(){},liveProject:()=>({active:session.id,sessions:[session]})},
    mount:()=>({render(){},destroy(){}}),config:()=>({managed:{id:"model",url:"local"},baseURL:"direct",model:"local"}),
    endpoint:s=>s,researchTurn:()=>({description:"tools",invoke:async()=>({total:1})})};
  for(const name of ["guidance","agent-turn","controller"])
    new Function("Scholar",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S);
  const view=S.connect({key:"project",title:"Paper",win:{AbortController}},null);
  return {session,S,view,steer:text=>S.guidance.enqueue(session,S.guidance.choices(session)[0].id,text)};
}
test("reader persists public tool activity, user intervention and answer in that order",async()=>{
  const {S,session,view,steer}=conversation("opencode");
  S.generate=opts=>S.guidance.generate(opts,async turn=>{
    steer("核对公式");
    const tool=await turn.research.invoke("read",{});
    assert.deepEqual(tool.scholar_user_guidance,["核对公式"]);
    turn.onProgress({steps:[{tool:"read",status:"completed"}],text:"已核对",phase:"完成"});
    return "已核对";
  });
  await view.act("send","解释");
  assert.deepEqual(session.messages.map(m=>m.text),["解释","","核对公式","已核对"]);
  assert.equal(session.messages[1].steps[0].tool,"read");
  assert.ok(session.messages.every(m=>!m.partial));
  assert.equal(session.status,"idle");
  const sent=[];
  S.generate=async opts=>{sent.push(...opts.messages.slice(1).map(m=>m.content));return "再次核对";};
  await view.act("retry",{sessionID:session.id,index:3});
  assert.deepEqual(sent,["解释","核对公式"]);
  assert.equal(session.messages.at(-1).text,"再次核对");
  view.destroy();
});
test("failed direct follow-up preserves the original question and successful answer",async()=>{
  const {S,session,view,steer}=conversation("chat");
  let requests=0;
  S.generate=opts=>S.guidance.generate(opts,async turn=>{
    if(++requests>1)throw Error("offline");
    steer("详细介绍");turn.onDelta("第一次回答");return "第一次回答";
  });
  await view.act("send","介绍");
  const [original,answer,guide,error]=session.messages;
  assert.equal(requests,2);
  assert.ok(!original.failed && !answer.failed && !answer.partial);
  assert.equal(answer.text,"第一次回答");
  assert.equal(guide.guide.state,"interrupted");
  assert.ok(error.failed);
  view.destroy();
});
