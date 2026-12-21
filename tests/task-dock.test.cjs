const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
function load(){
  const S={agents:{label:name=>name},tasks:{labels:{full:"翻译"}},studyBusy:m=>!!m.live?.running,studyJob:m=>m.live};
  for(const name of ["guidance","task-dock"])
    new Function("Scholar",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S);
  return S;
}
const task=id=>({study:{id,kind:"full",title:"论文 "+id},live:{running:true}});
test("phase count excludes children and counts skipped phases separately",()=>{
  const S=load();
  const phases=[{state:"done"},{state:"skipped"},{state:"running",id:"parent"},{parentId:"parent",state:"running"},{state:"waiting"}];
  assert.deepEqual(S.taskDock.summary({phases}),{count:"1/4 · 跳过 1",current:phases[3]});
  phases[2].state=phases[3].state="done";
  assert.deepEqual(S.taskDock.summary({phases}),{count:"2/4 · 跳过 1",current:phases[4]});
});
test("hints between turns persist by task, are retractable, and are sent with the first request once",async()=>{
  const S=load(),g=S.guidance;
  const session={messages:[task("A"),task("B")],draft:"术语"};
  const [a,b]=g.choices(session);
  g.enqueue(session,a.id,"统一术语");
  g.enqueue(session,b.id,"检查图题");
  g.enqueue(session,a.id,"撤回这个");
  g.cancel(session,session.messages.at(-1));
  const restarted=JSON.parse(JSON.stringify(session)),live=load().guidance;
  const send=async jobId=>{
    const sent=[];
    await live.generate({session:restarted,steer:{session:restarted,jobId,agent:"repair"},signal:new AbortController().signal,
      messages:[{role:"user",content:"继续"}]},async o=>{sent.push(o.messages.at(-1).content);return "ok";});
    assert.equal(sent.length,1);
    return sent[0];
  };
  assert.equal(await send("A"),"继续\n本任务的补充要求\n统一术语");
  assert.equal(await send("A"),"继续");
  assert.equal(await send("B"),"继续\n本任务的补充要求\n检查图题");
  assert.deepEqual(restarted.messages.slice(2).map(m=>m.guide.state),["initial","initial","cancelled"]);
});
test("switching tasks cannot redirect a draft after its old execution ends",()=>{
  const g=load().guidance;
  const session={messages:[task("A"),task("B")],draft:"修改 A"};
  const [a]=g.choices(session);
  session.messages[0].live.running=false;
  assert.equal(g.recipient(g.choices(session),a.id,session.draft),"");
  assert.throws(()=>g.enqueue(session,a.id,session.draft),/输入已保留/);
  assert.equal(session.draft,"修改 A");
  assert.equal(session.messages.length,2);
});
test("a deferred instruction is consumed by its next batch, never by an unrelated reader",()=>{
  const S=load(),g=S.guidance;
  const session={messages:[task("A")]};
  g.enqueue(session,"task:A","保留缩写");
  const reader=g.open({session,agent:"reader"});
  assert.deepEqual(reader.take("tool"),[]);
  const batch=g.batch({thread:session,id:"A"},"translator");
  assert.match(batch.prompt("翻译"),/保留缩写/);
  assert.equal(session.messages.at(-1).guide.state,"batch");
  batch.close();reader.close();
});
test("only additional, unfinished steps are offered as additional work",()=>{
  const {extraStep}=load().taskDock;
  const phases=[{native:true,state:"waiting"},{state:"done"},{state:"skipped"}];
  assert.equal(extraStep({phases}),undefined);
  for(const state of ["pending","waiting","invalid"]){
    const next={id:"cross-check",executor:"user",state};
    assert.equal(extraStep({phases:[...phases,next]}),next);
  }
});
test("margin strip reports the fixed version, physical page range and actual saved notes",()=>{
  const {marginLabel,marginProgress}=load().taskDock;
  const info={kind:"margin",document:{label:"中文稿 V2"},scope:"range",pageFrom:3,pageTo:8,
    marginStats:{total:14,processed:11,pending:3,skipped:1,drafts:2,written:5,duplicates:3,sticky:2}};
  assert.equal(marginLabel(info),"中文稿 V2 · 第 3–8 页");
  assert.equal(marginProgress(info),"11/14 段 · 待写 2 · 已写 5 · 其中便签 2 · 已有 3 · 跳过 1 · 未处理 3");
  assert.equal(marginLabel({...info,scope:"selected",pageIndex:0}),"中文稿 V2 · 第 1 页 · 选段");
  assert.equal(marginLabel({kind:"full"}),"");
  assert.equal(marginProgress({kind:"margin"}),"");
});
