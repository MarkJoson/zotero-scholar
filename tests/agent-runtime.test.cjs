const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
function fixture(){
  const timers=new Map();
  const S={},controller=new AbortController();
  const set=(callback,ms)=>{timers.set(callback,ms);return callback;};
  const clear=key=>timers.delete(key);
  for(const name of ["agents","events","guidance","agent-turn","translation-agent","repair-policy","repair"])
    new Function("Scholar","setTimeout","clearTimeout",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S,set,clear);
  const opts={win:{AbortController},config:{managed:{options:{timeout:17}}},signal:controller.signal,
    session:{backend:"opencode",messages:[]}};
  return {S,opts,timers,controller,run:override=>S.agentRuntime.run({...opts,...override})};
}

test("inference time starts after installation and resets on actual output",async()=>{
  const {S,run,timers,controller}=fixture();
  const seen=[];
  let publish,release=0,input;
  S.runtime={subscribe(fn){publish=fn;fn({busy:true});return ()=>release++;}};
  S.generate=opts=>{input=opts;return new Promise(()=>{});};
  const work=run({onInstall:state=>seen.push(state.busy),onDelta:text=>seen.push(text)});
  assert.equal(timers.size,0);
  publish({busy:false});
  assert.deepEqual([...timers.values()],[17000]);
  const [first]=timers.keys();
  input.onDelta("进行中");
  assert.ok(!timers.has(first));
  const [expire]=timers.keys();
  expire();
  await assert.rejects(work,e=>e.code==="TURN_TIMEOUT");
  assert.ok(input.signal.aborted);
  input.onDelta("迟到");
  publish({busy:true});
  assert.deepEqual(seen,[true,false,"进行中"]);
  assert.equal(release,1);
  assert.equal(timers.size,0);
  assert.ok(!controller.signal.aborted,"timeout must not stop the caller or sibling jobs");
});

test("an interrupted reader cannot call tools or mutate the next conversation",async()=>{
  const {S,run,timers,controller}=fixture();
  let bound,calls=0;
  S.generate=async opts=>{bound=opts;return "ok";};
  assert.equal(await run({session:{backend:"chat"},research:{invoke(){calls++;}},onRemote(){calls++;}}),"ok");
  bound.onRemote("late");
  await assert.rejects(bound.research.invoke("bash",{}),/停止/);
  assert.equal(calls,0);
  assert.equal(timers.size,0);
  controller.abort();
  S.generate=async()=>{calls++;};
  await assert.rejects(run(),/停止/);
  assert.equal(calls,0);
});

test("a provider disconnect cancels and drains all tool writers before the task can resume",async()=>{
  const {S,run,controller}=fixture();
  const order=[];
  S.generate=async({research})=>{
    const a=research.invoke("one",{}),b=research.invoke("two",{});
    Promise.allSettled([a,b]);
    await Promise.resolve();
    throw Object.assign(Error("offline"),{status:503});
  };
  const work=run({research:{async invoke(name,args,signal){
    order.push(name);
    await new Promise(resolve=>signal.addEventListener("abort",resolve,{once:true}));
    await Promise.resolve();
    order.push(name+" closed");
  }}});
  await assert.rejects(work,e=>e.status===503);
  assert.deepEqual(order,["one","two","one closed","two closed"]);
  assert.ok(!controller.signal.aborted);
});

test("a task-owned repair agent and an inline agent enter the same runtime with isolated tools",async()=>{
  const {S,opts}=fixture(),seen=[];
  const invoke=S.agentRuntime.run;
  S.agentRuntime.run=input=>{seen.push(input);return invoke(input);};
  const thread=opts.session,session={backend:"opencode",messages:[]};
  const job={...opts,thread,message:{study:{}},update(){},trackRemote(){}};
  S.generate=async({research,onRemote,steer,session})=>{
    if(steer.agent==="repair"){
      assert.notEqual(session,thread);
      assert.equal(session.remoteId,undefined);
      await research.invoke("repair_report",{});
    }else await research.invoke("margin_read",{});
    onRemote(steer.agent==="repair"?"ses_child":"ses_inline");
    return "done";
  };
  await S.agentTurn(job,{agent:"margin",label:"旁注",workspace:()=>({remaining:()=>1,invoke:()=>({total:1})}),
    tools:[{name:"margin_read"}],request:{instruction:"概括"},prompt:"旁注"});
  await S.repairWithTools(job,session,{gate(){},event(){},check(){},report:{issues:[]},segments:[],zh:{}});
  assert.equal(seen.length,2);
  assert.equal(seen[0].steer.session,thread);
  assert.equal(seen[1].steer.session,thread);
  assert.equal(seen[1].session,session);
  assert.equal(job.remoteId,"ses_inline");
  assert.equal(seen[0].session.remoteId,"ses_inline");
  assert.equal(session.remoteId,"ses_child");
  assert.equal(job.message.study.activity.length,1);
  assert.ok(seen[1].research.tools.every(t=>t.name!=="margin_read"));
});
