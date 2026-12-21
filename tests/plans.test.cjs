const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(kind="full"){
  const plans=new Map(),abort=new AbortController();
  const Zotero={Utilities:{randomString:()=>"id"},getMainWindow:()=>({AbortController}),
    Items:{getByLibraryAndKey:(_,key)=>({key})}};
  const S={core:require("./core.cjs"),store:{plans:()=>plans,touch(){}},toolLabels:{},refreshStudySessions(){},studyBusy:()=>false};
  for(const file of ["agents","plans","plan-tools","events","study","tasks"])
    new Function("Scholar","Zotero",fs.readFileSync("plugin/src/"+file+".js","utf8"))(S,Zotero);
  const message={study:{id:"task",kind,library:1,parent:"A",mode:"tex",status:"进行中",title:"论文"}};
  const session={id:"session",messages:[message]};
  const job={thread:session,message,kind,ctx:{},opts:{},validators:[],cards:[{checked:true,p:{}}],
    abort,signal:abort.signal,update(){},refresh(){S.plans.sync(session,message,job);}};
  const plan=S.plans.init(session,message);
  const edit=op=>S.plans.edit(session,message,plan.version,op);
  const query=(action,args={})=>S.agents.delegate("plan",{session},{job:"task",action,version:plan.version,...args});
  return {S,plan,message,session,job,edit,query};
}
test("K02/K03 edits use the observed version, model cannot fake write receipts",()=>{
  const {plan,query,edit}=fixture();
  const before=query("get");
  edit({action:"add",id:"qa",title:"核对",executor:"agent"});
  assert.throws(()=>query("skip",{version:before.version,id:"qa"}),/更新/);
  assert.throws(()=>query("complete",{id:"publish",reason:"声称已交付"}),/实际|确认/);
  assert.throws(()=>query("update",{id:"publish",after:"acquire"}),/执行顺序/);
  assert.throws(()=>query("complete",{id:"qa"}),/依据/);
  query("complete",{id:"qa",reason:"已查阅报告"});
  assert.equal(plan.phases.find(p=>p.id==="qa").summary,"已查阅报告");
  assert.equal(plan.phases.at(-1).state,"pending");
  assert.equal(before.phases.length,7);
});
test("K04 public commands share a trace id, redact secrets and ignore duplicate completion",()=>{
  const {S,job,plan,query}=fixture();
  const target={};
  S.plans.beginRun(job.thread,job.message);
  const finish=S.events.recorder({job,target,agent:"repair"}).tool("bash",{command:"check",password:"dummy"});
  finish({error:"bad TEST_TOKEN"},"error","失败");
  finish({exitCode:0});
  const result=query("events");
  const trace=result.events.filter(e=>e.tool);
  assert.deepEqual(trace.map(e=>e.type),["tool.started","tool.finished"]);
  assert.equal(trace[1].ref,target.timeline[0].planEvent);
  assert.equal(trace[1].status,"error");
  assert.doesNotMatch(JSON.stringify(result),/dummy|TEST_TOKEN/);
  trace[1].status="changed";
  assert.equal(plan.events.at(-1).status,"error");
  assert.equal(query("events",{since:result.next}).events.length,0);
});
test("C01 recovering twice maps the old stage once and closes an interrupted run",()=>{
  const {S,plan,session,message}=fixture();
  message.study.stages=[{key:"source",state:"done"},{key:"translate",state:"running"}];
  message.study.inputHash="cached";
  const projects=new Map([["p",{sessions:[session]}]]);
  S.store.plans().clear();
  S.plans.recover(projects);
  const migrated=S.plans.get(session,message);
  assert.notEqual(migrated,plan);
  assert.equal(migrated.phases[0].state,"done");
  assert.equal(migrated.phases[2].state,"waiting");
  S.plans.beginRun(session,message);
  S.plans.recover(projects);S.plans.recover(projects);
  assert.equal(S.store.plans().size,1);
  assert.equal(migrated.events.filter(e=>e.type==="run.interrupted").length,1);
  assert.equal(migrated.runs[0].status,"已中断");
});
test("K06 pause waits between effects, stop wakes the waiter and blocks the next action",async()=>{
  const {S,job}=fixture();
  job.running=true;
  S.tasks.control(job,"pause");
  let resumed=false;
  const running=S.plans.checkpoint(job).then(()=>{resumed=true;});
  await tick();assert.equal(resumed,false);
  S.tasks.control(job,"resume");await running;assert.equal(resumed,true);
  S.tasks.control(job,"pause");
  const stopped=S.plans.checkpoint(job);
  S.tasks.control(job,"stop");
  await assert.rejects(stopped,/停止/);
});
test("M02 manual phase blocks writes and revalidates the target after confirmation",async()=>{
  const {S,job,plan,edit}=fixture("migration");
  let writes=0,changed=false;
  S.writeMark=async()=>{writes++;return {};};
  job.validators.push(()=>{if(changed)throw Error("PDF 已变化");});
  edit({action:"add",id:"review2",after:"review",title:"目标确认",executor:"user",dependsOn:["review"]});
  const save=S.changeMarks(job,false);
  await tick();
  assert.equal(plan.phases.find(p=>p.id==="review2").state,"waiting");
  assert.equal(writes,0);changed=true;
  edit({action:"complete",id:"review2"});
  await save;
  assert.match(job.error,/变化/);assert.equal(writes,0);
  changed=false;
  await S.changeMarks(job,false);
  assert.equal(writes,1);
  assert.equal(plan.phases.at(-1).state,"done");
});
test("R06 appended checks execute on the original paper once, without running translation",async()=>{
  const {S,job,plan,session,message,edit}=fixture();
  let calls=0;
  S.templates={active:()=>false,async perform(run){calls++;assert.equal(run.ctx.parent.key,"A");return "已查证";}};
  message.study.status="已完成";
  edit({action:"add",id:"qa",title:"核对",executor:"agent",after:"publish"});
  await S.plans.runExtra({win:{AbortController},key:"B"},session,message);
  assert.equal(calls,1);
  assert.equal(plan.phases.at(-1).state,"done");
  assert.equal(job.message.study.phaseResults.qa,"已查证");
  message.study.forkOwner="origin";
  await assert.rejects(S.plans.runExtra({},session,message),/原会话/);
});

test("reading an unknown task or an existing plan never registers it or mutates its snapshot",()=>{
  const {S,session,message,plan}=fixture();
  const miss={study:{id:"missing"}};
  const before=JSON.stringify(plan);
  S.store.registerTask=()=>assert.fail("registered during read");
  S.store.touch=()=>assert.fail("write during read");
  message.study.revisions=[{number:1}];
  for(let n=0;n<100;n++){
    assert.equal(S.plans.get(session,miss),undefined);
    assert.equal(S.plans.get(session,message),plan);
  }
  assert.equal(JSON.stringify(plan),before);
  assert.equal(S.store.plans().size,1);
});
