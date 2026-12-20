const assert=require("node:assert/strict"),test=require("node:test");
function load(){delete require.cache[require.resolve("../plugin/src/delegation.js")];globalThis.Scholar={};require("../plugin/src/delegation.js");return globalThis.Scholar;}
function deferred(){let resolve,reject;const promise=new Promise((r,j)=>{resolve=r;reject=j;});return {promise,resolve,reject};}
const tick=()=>new Promise(r=>setImmediate(r));
function setup(){
  const S=load(),project={active:"p1",sessions:[]},parent={id:"p1",messages:[],status:"idle"};
  project.sessions.push(parent);
  const jobs=new Map();
  S.store={liveProject:k=>k==="proj"?project:null};
  S.studyJob=m=>jobs.get(m);
  S.tasks={taskStatus:()=>""};
  function addChild(id,sid="p1",text="child done"){
    let s=project.sessions.find(x=>x.id===sid);
    if(!s){s={id:sid,messages:[],status:"idle"};project.sessions.push(s);}
    const m={role:"assistant",agent:"chat",text,study:{id,title:"T",status:"完成",caption:"child done",result:"rk-"+id,stages:[{key:"x",state:"done"}],cards:[{},{}]}};
    s.messages.push(m);const d=deferred(),job={id,cards:[{},{}],running:true,message:m,done:d.promise};jobs.set(m,job);
    return {m,job,d,s};
  }
  return {S,project,parent,jobs,addChild};
}
test("parallel children deliver once after all settle",async()=>{
  const {S,project,parent,addChild}=setup(),ctx={key:"proj"},out=[];
  const a=addChild("a"),b=addChild("b");
  const g=S.delegation.begin({ctx,session:parent,goal:"g",depth:0,deliver:async p=>out.push(p)});
  g.track("task_continue",{followUp:true},{background:true,job:"a"});
  g.track("task_continue",{},{background:true,job:"b"});
  g.finish(true);a.d.resolve();await tick();assert.equal(out.length,0);
  b.d.resolve();await tick();assert.equal(out.length,1);
  assert.equal(out[0].receipts.length,2);assert.equal(out[0].auto,true);assert.equal(out[0].depth,1);
  assert.equal(out[0].receipts[0].previewCount,2);assert.equal(out[0].receipts[0].summary,"child done");
});
test("non-background, guide, reuse, duplicate and failed tools ignored",async()=>{
  const {S,parent,addChild}=setup(),ctx={key:"proj"},out=[];
  const a=addChild("a");
  const g=S.delegation.begin({ctx,session:parent,goal:"g",depth:0,deliver:async p=>out.push(p)});
  g.track("task_read",{},{job:"a"});g.track("task_control",{action:"guide"},{job:"a"});
  g.track("task_continue",{},{background:true,job:"a",reused:true});g.track("task_continue",{},{background:true,job:"a"});
  g.track("task_continue",{},{background:true,job:"a"});g.finish(true);a.d.resolve();await tick();
  assert.equal(out.length,1);assert.equal(out[0].receipts.length,1);assert.equal(out[0].auto,false);
});
test("parent failure and detach suppress delivery",async()=>{
  const {S,parent,addChild}=setup(),ctx={key:"proj"},out=[];
  const a=addChild("a");
  const g=S.delegation.begin({ctx,session:parent,goal:"g",depth:0,deliver:async p=>out.push(p)});
  g.track("task_continue",{followUp:true},{background:true,job:"a"});g.finish(false);a.d.resolve();await tick();assert.equal(out.length,0);
  const b=addChild("b");
  const h=S.delegation.begin({ctx,session:parent,goal:"g",depth:0,deliver:async p=>out.push(p)});
  h.track("task_continue",{followUp:true},{background:true,job:"b"});h.finish(true);S.delegation.detach(ctx);b.d.resolve();await tick();
  assert.equal(out.length,0);
});
test("stop cancels auto but passive receipt is still delivered",async()=>{
  const {S,parent,addChild}=setup(),ctx={key:"proj"},out=[];
  const a=addChild("a");
  const g=S.delegation.begin({ctx,session:parent,goal:"g",depth:0,deliver:async p=>out.push(p)});
  g.track("task_continue",{followUp:true},{background:true,job:"a"});g.finish(true);S.delegation.cancel(parent);
  a.d.resolve();await tick();assert.equal(out.length,1);assert.equal(out[0].auto,false);
});
test("archived parent or deleted/retried child invalidates delivery",async()=>{
  const {S,parent,addChild}=setup(),ctx={key:"proj"},out=[];
  const a=addChild("a");
  const g=S.delegation.begin({ctx,session:parent,goal:"g",depth:0,deliver:async p=>out.push(p)});
  g.track("task_continue",{followUp:true},{background:true,job:"a"});g.finish(true);
  parent.archived=true;a.d.resolve();await tick();assert.equal(out.length,0);
  parent.archived=false;
  const b=addChild("b");
  const h=S.delegation.begin({ctx,session:parent,goal:"g",depth:0,deliver:async p=>out.push(p)});
  h.track("task_continue",{followUp:true},{background:true,job:"b"});b.m.study={...b.m.study,status:"重试"};h.finish(true);b.d.resolve();await tick();
  assert.equal(out.length,0);
});
test("newer turn suppresses auto, depth cap and separate session isolation",async()=>{
  const {S,project,parent,addChild}=setup(),ctx={key:"proj"},out=[];
  const x=addChild("x","p2"),y=addChild("y");
  const a=S.delegation.begin({ctx,session:parent,goal:"g",depth:0,deliver:async p=>out.push(p)});
  const b=S.delegation.begin({ctx,session:project.sessions[1],goal:"g",depth:4,deliver:async p=>out.push(p)});
  a.track("task_continue",{followUp:true},{background:true,job:"y"});
  b.track("task_continue",{followUp:true},{background:true,job:"x"});
  a.finish(true);b.finish(true);
  y.d.resolve();x.d.resolve();await tick();
  const by=(sid)=>out.filter(p=>p.receipts[0].sessionId===sid);
  assert.equal(by("p1")[0].auto,true);
  assert.equal(by("p2").length,1);assert.equal(by("p2")[0].auto,false);
  const z=addChild("z");
  const c=S.delegation.begin({ctx,session:parent,goal:"g",depth:0,deliver:async p=>out.push(p)});
  c.track("task_continue",{followUp:true},{background:true,job:"z"});c.finish(true);parent.messages.push({role:"user",text:"new"});
  z.d.resolve();await tick();assert.equal(out.filter(p=>p.receipts.some(r=>r.job==="z"))[0].auto,false);
});
test("repeated job/tool cycle does not auto-deliver twice",async()=>{
  const {S,parent,addChild}=setup(),ctx={key:"proj"},out=[];
  const a=addChild("a");
  for(let i=0;i<2;i++){
    const g=S.delegation.begin({ctx,session:parent,goal:"g",depth:i,deliver:async p=>out.push(p)});
    g.track("task_continue",{followUp:true},{background:true,job:"a"});g.finish(true);
    if(i===0)a.d.resolve();else await tick();
    await tick();
  }
  assert.equal(out.length,2);assert.equal(out[0].auto,true);assert.equal(out[1].auto,false);
});

test("automatic tab changes keep translation linked, only an unresolved choice waits",async()=>{
  const {S,project,parent,addChild}=setup(),ctx={key:"proj"},out=[];
  for(const choice of [false,true]){
    const t=addChild("job"+choice,"translation");
    Object.assign(t.m.study,{choice:"保留版式",stages:[{state:choice?"choice":"done"}]});
    const g=S.delegation.begin({ctx,session:parent,goal:"先翻译，再核对",depth:0,deliver:p=>out.push(p)});
    project.active="translation";
    g.track("translation_start",{followUp:true},{job:t.job.id,translationSession:"translation",background:true});
    g.finish(true);
    t.d.resolve();
    await tick();
    assert.equal(out.at(-1).auto,!choice);
    assert.equal(out.at(-1).receipts[0].sessionId,"translation");
  }
});
test("a tool without a translation link cannot adopt another thread's job",async()=>{
  const {S,parent,addChild}=setup(),out=[];
  const other=addChild("job","unrelated");
  const g=S.delegation.begin({ctx:{key:"proj"},session:parent,goal:"检查",depth:0,deliver:p=>out.push(p)});
  g.track("task_control",{followUp:true},{job:other.job.id,background:true});
  g.finish(true);other.d.resolve();await tick();
  assert.deepEqual(out,[]);
});
test("failure is delivered as evidence, without serializing the live job",async()=>{
  const {S,parent,addChild}=setup(),out=[];
  const t=addChild("job");
  const g=S.delegation.begin({ctx:{key:"proj"},session:parent,goal:"翻译后修复",depth:0,deliver:p=>out.push(p)});
  g.track("translation_start",{followUp:true},{job:t.job.id,background:true});
  t.job.config={apiKey:"SECRET"};
  Object.assign(t.m.study,{result:{auth:"SECRET"},error:"XeLaTeX 中断",status:"等待处理"});
  t.d.resolve();await tick();
  assert.equal(out.length,0);
  g.finish(true);await tick();
  assert.equal(out[0].auto,true);
  assert.equal(out[0].receipts[0].error,"XeLaTeX 中断");
  assert.ok(!JSON.stringify(out).includes("SECRET"));
});
