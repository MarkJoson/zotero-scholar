const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");

// A task that none of the production routers knows by name.
function fixture(){
  const parent={id:1,key:"PAPER",libraryID:1};
  const session={id:"main",messages:[],draft:"我的草稿"};
  const ctx={key:"library:1",parent,title:"A",win:{AbortController},session};
  const Zotero={Utilities:{randomString:()=>"task"},Items:{getByLibraryAndKey:()=>parent}};
  const S={config:()=>({apiKey:"SECRET"}),store:{touch(){},liveProject:()=>({})},refreshStudySessions(){}};
  for(const name of ["agents","study","guidance","alignment","agent-turn","tasks","task-results"])
    new Function("Scholar","Zotero",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S,Zotero);
  const calls=[];
  const task={kind:"example",label:"示例",role:"chat",
    run({job}){calls.push("run");job.value="first";},
    entries:job=>[{number:1,value:job.value}],
    checkpoint:job=>({value:job.value}),
    restore({job},saved){calls.push("restore");job.value=saved.value;},
    continue({job},text){calls.push("continue");job.value=text;}};
  S.agents.register({id:"worker",label:"示例 Agent",task});
  const invoke=(tool,args)=>S.agents.delegate(tool,{ctx,session},{job:"task",...args});
  return {S,ctx,session,calls,invoke};
}

test("a newly registered task is restored, inspected and revised through the same dispatch",async()=>{
  const {S,ctx,session,calls,invoke}=fixture();
  const first=S.startStudy(ctx,"example",{});
  await first.done;
  S.forgetStudy(first.message);
  session.messages=JSON.parse(JSON.stringify(session.messages));
  const [message]=session.messages;
  message.study.error="连接中断";
  assert.equal(S.tasks.canResume(message),true);
  const view=await invoke("task_read");
  assert.equal(view.rows[0].value,"first");
  assert.equal(view.failure,"连接中断");
  assert.ok(!JSON.stringify(view).includes("SECRET"));
  const reply=invoke("task_continue",{instruction:"second"});
  assert.deepEqual(reply,{agent:"worker",job:first.id,background:true});
  await S.studyJob(message).done;
  assert.equal(invoke("task_read").rows[0].value,"second");
  assert.ok(!invoke("task_read").failure);
  assert.deepEqual(calls,["run","restore","continue"]);
  assert.equal(session.messages.length,1);
});

test("a stopped restore leaves the original snapshot usable and cannot be started twice",async()=>{
  const {S,ctx,session,calls}=fixture();
  const first=S.startStudy(ctx,"example",{});
  await first.done;
  const {message}=first;
  S.forgetStudy(message);
  const task=S.agents.task("example"),restore=task.restore;
  let release;
  task.restore=()=>new Promise(resolve=>{release=resolve;});
  const scope={ctx,session,message};
  const running=S.tasks.restore(scope);
  assert.equal(typeof S.tasks.continue(scope,"skip"),"string");
  assert.equal(S.tasks.canResume(message),false);
  S.tasks.control(running,"stop");
  release();
  await running.done;
  assert.equal(S.studyJob(message),null);
  assert.deepEqual(message.study.snapshot,{value:"first"});
  task.restore=restore;
  await S.tasks.restore(scope).done;
  assert.equal(S.studyJob(message).value,"first");
  assert.deepEqual(calls,["run","restore"]);
});

test("live delegation and user steering travel once with the correct tool result, even across forks",async()=>{
  const {S,ctx,session,invoke}=fixture();
  const fork={id:"copy",messages:[]};
  const g=S.guidance,other=g.open({session:fork,agent:"worker",jobId:"task"});
  const sibling=g.open({session,agent:"worker",jobId:"other"});
  const task=S.agents.task("example");
  task.run=({job})=>g.generate({session,signal:job.signal,steer:{session,agent:"worker",jobId:job.id},
    messages:[{role:"system",content:"example"}],research:{invoke:async()=>({ok:true})}},async({research})=>{
    const pending=research.invoke("read");
    const result=invoke("task_continue",{instruction:"核实目标"});
    assert.ok(result.guide);
    assert.equal(session.draft,"我的草稿");
    assert.equal(session.messages.at(-1).guide.from,"reader");
    assert.equal(session.messages.at(-1).role,"assistant");
    const lane=g.choices(session).find(l=>l.pending);
    g.enqueue(session,lane.id,"只改第二段");
    assert.deepEqual(await pending,{ok:true,scholar_user_guidance:["只改第二段"],
      scholar_agent_guidance:[{from:"reader",text:"核实目标"}]});
    assert.deepEqual(await research.invoke("read"),{ok:true});
    job.value="ok";
    return "ok";
  });
  const job=S.startStudy(ctx,"example",{});
  await job.done;
  assert.ok(!job.error,job.error);
  assert.equal(job.value,"ok");
  assert.equal(fork.messages.length,0);
  assert.equal(sibling.queue.length,0);
  assert.deepEqual(session.messages.slice(1).map(m=>m.guide.state),["tool","tool"]);
  sibling.close();other.close();
});
