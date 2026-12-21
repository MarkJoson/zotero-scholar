const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
function load(){
  const S={store:{touch(){}},runtime:{version:"test"}};
  for(const name of ["events","agents","guidance","models","study","agent-turn"])
    new Function("Scholar",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S);
  return S;
}
const json=(message,finish_reason="stop")=>Response.json({choices:[{message,finish_reason}]});
const tool={name:"read",inputSchema:{type:"object"}};
function direct(S,fetch,invoke){
  const target={},session={backend:"chat",messages:[]},abort=new AbortController(),redraw=[];
  const options={session,signal:abort.signal,steer:{session,agent:"reader"},win:{fetch,TextDecoder},
    events:S.events.recorder({agent:"reader",goal:"核查",target,refresh:()=>redraw.push(structuredClone(target.timeline))}),
    config:{baseURL:"http://localhost/v1",model:"test",apiKey:"MY_KEY"},
    messages:[{role:"system",content:"系统"},{role:"user",content:"旧消息"},{role:"assistant",content:"旧回答"},{role:"user",content:"核查"}],
    research:{tools:[tool],invoke},onProgress:({text})=>{target.text=text;}};
  return {target,session,options,abort,redraw};
}
function call(args){
  return json({content:"先查日志。",reasoning_content:"PRIVATE",
    tool_calls:[{id:"1",type:"function",function:{name:"scholar_read",arguments:args}}]},"tool_calls");
}
test("direct tools preserve actual prompt, progress, steering, argument and result order without copying history or secrets",async()=>{
  const S=load(),requests=[];
  const {options,session,target,redraw}=direct(S,(_,init)=>{
    requests.push(JSON.parse(init.body));
    return requests.length===1?call('{"path":"build.log"}'):json({content:"已确认。"});
  },async(name,args)=>{
    assert.equal(name,"read");
    assert.equal(target.timeline.at(-1).status,"running");
    S.guidance.enqueue(session,S.guidance.choices(session)[0].id,"第 24 页");
    options.events.report(args,"核查字体");
    return {line:24,headers:{Authorization:"PRIVATE"},reasoning:"PRIVATE",log:"No bbm10 MY_KEY Bearer PRIVATE"};
  });
  assert.equal(await S.generate(options),"已确认。");
  assert.deepEqual(target.timeline.map(e=>e.type),["request","text","tool","guidance"]);
  const [req,txt,read,guide]=target.timeline;
  assert.equal(req.historyCount,2);
  assert.deepEqual(req.tools,["scholar_read"]);
  assert.equal(req.text,requests[0].messages[0].content+"\n\n核查");
  assert.equal(txt.text,"先查日志。");
  assert.equal(read.name,"scholar_read");
  assert.equal(read.status,"completed");
  assert.equal(read.summary,"核查字体");
  assert.equal(read.args.path,"build.log");
  assert.ok(read.endedAt>=read.at);
  assert.equal(guide.guideId,session.messages[0].guide.id);
  assert.deepEqual(read.result.scholar_user_guidance,["第 24 页"]);
  assert.equal(JSON.parse(requests[1].messages.at(-1).content).log,"No bbm10 MY_KEY Bearer PRIVATE");
  assert.doesNotMatch(JSON.stringify(target.timeline),/PRIVATE|MY_KEY|旧消息|旧回答|已确认/);
  assert.ok(redraw.some(frame=>frame[1]?.type==="text" && frame[2]?.status==="running"));
});
test("invalid direct tool arguments produce a visible error without executing the tool",async()=>{
  const S=load();
  let requests=0,invoked=false;
  const {options,target}=direct(S,()=>requests++?json({content:"重试"}):call("{"),()=>{invoked=true;});
  await S.generate(options);
  assert.equal(invoked,false);
  assert.equal(target.timeline.at(-1).status,"error");
  assert.match(target.timeline.at(-1).result.error,/JSON/);
});
test("an aborted call is stopped immediately, and late output cannot revive it",async()=>{
  const S=load(),{options,target,abort}=direct(S,()=>call("{}"),async()=>{
    abort.abort();
    assert.equal(target.timeline.at(-1).status,"stopped");
    return {log:"LATE"};
  });
  await assert.rejects(S.generate(options),/已停止/);
  assert.doesNotMatch(JSON.stringify(target.timeline),/LATE/);
});
test("OpenCode snapshots after an MCP delegation insert public text once in the correct message",async()=>{
  const S=load(),session={backend:"opencode",messages:[]},thread={messages:[]};
  const stream=S.agents.stream({thread,id:"job"},"repair");
  const events=S.events.recorder({target:()=>stream.current,agent:"repair",goal:"核查"});
  let callback,prompt,room;
  S.withManaged=(_,cfg,signal,start)=>start({ocURL:"http://localhost",ocModel:"local/model",
    router:{bind(id,fn){callback=fn;return ()=>{};}}});
  const queued={type:"user",id:"q",sessionID:"ses_1"};
  const fetch=async(url,init)=>{
    const path=new URL(url).pathname;
    const data=init.body && JSON.parse(init.body);
    if(path==="/api/info")return Response.json({version:"test"});
    if(path==="/api/session")room={...data,id:"ses_1",outcome:"succeeded"};
    if(path.endsWith("/prompt")){prompt=data.text;return Response.json({data:queued});}
    if(path.endsWith("/wait")){
      await callback("read",{path:"main.tex"});
      await callback("read",{path:"build.log"});
    }
    if(path.endsWith("/message"))return Response.json({data:[{type:"assistant",content:[
      {type:"reasoning",text:"PRIVATE"},{type:"text",text:"查源文件。"},
      {type:"tool",name:"scholar_read",state:{input:"PRIVATE",status:"completed"}},
      {type:"text",text:"核查日志。"},
      {type:"tool",name:"scholar_read",state:{status:"completed"}},
      {type:"text",text:"已完成。"}]},queued]});
    return Response.json({data:room});
  };
  const answer=await S.generate({win:{URL,fetch},config:{managed:{}},session,signal:new AbortController().signal,events,
    messages:[{role:"system",content:"系统"},{role:"user",content:"检查"}],onRemote(){},
    research:{tools:[tool],async invoke(_,args){
      // The project tool has no legacy trace callback.
      if(args.path==="main.tex"){thread.messages.push({role:"assistant",text:"补译。"});stream.handoff();}
      return {file:args.path};
    }},onProgress:frame=>stream.update(frame)});
  stream.finish();
  assert.equal(answer,"已完成。");
  assert.deepEqual(session.messages,[]);
  const [a,child,b]=thread.messages;
  assert.equal(a.timeline[0].text,prompt);
  assert.equal(a.timeline[0].model,"model");
  assert.equal(a.timeline[1].text,"查源文件。");
  assert.equal(a.timeline[2].result.file,"main.tex");
  assert.equal(child.text,"补译。");
  assert.equal(b.timeline[0].text,"核查日志。");
  assert.equal(b.timeline[1].args.path,"build.log");
  assert.equal(b.text,answer);
  assert.doesNotMatch(JSON.stringify(thread),/PRIVATE/);
});
test("parallel translation sends the actual paper but only records instructions and their changes",async()=>{
  const S=load(),study={},payloads=[];
  const job={label:"翻译",win:{AbortController,fetch:(_,init)=>{
    payloads.push(JSON.parse(init.body).messages.at(-1).content);return json({content:"结果"});
  }},message:{study},signal:new AbortController().signal,config:{fullURL:"test",fullModel:"demo"}};
  await Promise.all(["原文1","原文2"].map(data=>S.askStudy(job,"保留引用",data,"full")));
  await S.askStudy(job,"保留公式","原文3","full");
  assert.deepEqual(payloads,["原文1","原文2","原文3"]);
  assert.deepEqual(study.timeline.map(e=>[e.text,e.count]),[["保留引用",2],["保留公式",1]]);
  assert.doesNotMatch(JSON.stringify(study),/原文/);
});
test("agent workspace receives the deadline signal and publishes stopped tools on cancellation",async()=>{
  const S=load(),abort=new AbortController();
  const job={signal:abort.signal,config:{managed:{}},win:{AbortController},message:{study:{}},thread:{messages:[]},update(){}};
  S.generate=opts=>opts.events.run(opts,turn=>turn.research.invoke("bash",{command:"pwd"}));
  await assert.rejects(S.agentTurn(job,{agent:"repair",label:"修复",request:{goal:"检查"},workspace:()=>({
    remaining:()=>1,invoke(name,args,signal){
      assert.notEqual(signal,abort.signal);
      abort.abort();
      assert.equal(signal.aborted,true);
      return {stdout:"LATE"};
    }
  })}),/已停止/);
  assert.equal(job.message.study.activity[0].timeline[0].status,"stopped");
});
test("a shell exit code is a failed tool even when the MCP transport succeeded",async()=>{
  const S=load(),target={},events=S.events.recorder({target});
  const options={config:{},research:{invoke:()=>({exitCode:2,stderr:"not found"})}};
  await events.run(options,async turn=>{
    const data=await turn.research.invoke("bash",{command:"ls missing"});
    assert.deepEqual(data,{exitCode:2,stderr:"not found"});
  });
  assert.equal(target.timeline[0].status,"error");
  assert.equal(target.timeline[0].summary,"退出码 2");
  assert.equal(target.timeline[0].result.stderr,"not found");
  assert.equal(S.events.toolStatus({exitCode:0}),"completed");
});
test("replayed snapshots never bind another tool's text to a concurrent local call",async()=>{
  const S=load(),target={},events=S.events.recorder({target});
  const options={config:{},research:{invoke:()=>({})},onProgress(){}};
  await events.run(options,async turn=>{
    const steps=[{text:"读日志"},{tool:"read"},{text:"试排"},{tool:"project"}];
    turn.onProgress({steps});
    await turn.research.invoke("project",{action:"check"});
    await turn.research.invoke("read",{path:"main.log"});
    turn.onProgress({steps});
    turn.onProgress({steps});
  });
  assert.deepEqual(target.timeline.map(e=>e.text || e.tool),["试排","project","读日志","read"]);
});
test("process snapshots stay on their own running call, redact credentials and stop after completion",async()=>{
  const S=load(),target={},a={command:"one"},b={command:"two"},refresh=[];
  const recorder=S.events.recorder({target,refresh:()=>refresh.push(structuredClone(target.timeline))});
  const waiters=[];
  const research={invoke:()=>new Promise(done=>waiters.push(done))};
  await recorder.run({research,config:{managed:{apiKey:"SECRET_KEY"}}},async({research})=>{
    const calls=[research.invoke("bash",a),research.invoke("bash",b)];
    S.events.output(b,{stdout:"before SECRET_",stderr:"T_KEY after"});
    assert.doesNotMatch(JSON.stringify(refresh),/SECRET_|T_KEY/);
    S.events.output(b,{stdout:"second",stderr:"token SECRET_KEY"});
    S.events.output(a,{stdout:"first"});
    assert.deepEqual(target.timeline.map(e=>[e.status,e.result.stdout]),[["running","first"],["running","second"]]);
    assert.doesNotMatch(JSON.stringify(refresh),/SECRET_KEY/);
    waiters[1]({exitCode:0,stdout:"done"});
    waiters[0]({exitCode:1,stderr:"failed"});
    await Promise.all(calls);
    S.events.output(a,{stdout:"late"});
    assert.equal(target.timeline[0].status,"error");
    assert.equal(target.timeline[1].result.stdout,"done");
    assert.doesNotMatch(JSON.stringify(target.timeline),/late/);
  });
});
