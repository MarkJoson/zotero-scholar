const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
function setup(){
  const S={toolLabels:{},studyJob:m=>m?.live,tasks:{taskStatus:job=>job.running?"进行中":"待确认"}};
  const session={messages:[]},calls=[];
  for(const name of ["agents","alignment","translation-agent","margin-agent","migration-agent","task-results"])
    new Function("Scholar",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S);
  S.tasks.canResume=m=>!!(m.live && !m.live.running && S.agents.task(m.study.kind).continue);
  S.tasks.continue=({message},text)=>{
    calls.push([message.study.kind,message.study.id,text]);return message.live;
  };
  const add=(id,kind,extra={})=>{
    const m={study:{id,kind,title:"Example"},live:{id,kind,config:{apiKey:"PRIVATE"},...extra}};
    session.messages.push(m);return m;
  };
  return {session,add,calls,read:(args={})=>S.agents.delegate("task_read",{session},args),
    revise:job=>S.agents.delegate("task_continue",{session},{job,instruction:"只改第 2 条"})};
}
test("read or revise a particular task, including earlier tasks of the same type, scoped to one chat",()=>{
  const {add,read,revise,calls}=setup();
  const a=add("first","migration",{cards:[
    {number:1,source:{key:"a"},decision:"skip",rationale:"只有相关工作",original:"sequence"},
    {number:2,source:{key:"b"},decision:"include",checked:false,text:"原文"},
    {number:3,source:{key:"c"},item:{id:3},checked:false,text:"已写入"}]});
  add("second","migration",{cards:[]});
  const list=read({limit:1});
  assert.equal(list.rows[0].job,"second");assert.equal(list.nextOffset,1);
  const before=read({job:"first"});
  assert.deepEqual(before.rows.map(r=>r.state),["skip","include","written"]);
  assert.equal(before.rows[0].reason,"只有相关工作");
  assert.equal(read({job:"first",number:2}).rows[0].checked,false);
  assert.ok(!JSON.stringify([list,before]).includes("PRIVATE"));
  assert.ok(read({job:"elsewhere"}).error && revise("elsewhere").error);
  assert.equal(revise("first").job,"first");a.live.running=true;
  assert.ok(revise("first").error);
  delete a.live;
  assert.ok(read({job:"first"}).receiptOnly && revise("first").error);
  assert.deepEqual(calls,[["migration","first","只改第 2 条"]]);
});
test("paragraph numbers survive skipped paragraphs and translation reports expose no internal objects",()=>{
  const {add,read,revise}=setup();
  add("m","margin",{margin:{rows:[1,2,3],describe:number=>({number,state:number===2?"draft":"skipped"})}});
  const row=read({job:"m",number:2}).rows;
  assert.deepEqual(row,[{number:2,state:"draft"}]);assert.equal(revise("m").agent,"margin");
  add("t","full",{report:{issues:[{page:4,kind:"numeric_change",message:"check",pair:{source:"half",translation:"一半"},private:"PRIVATE"}]}});
  const report=read({job:"t"});
  assert.equal(report.rows[0].page,4);assert.equal(report.rows[0].translation,"一半");
  assert.ok(!JSON.stringify(report).includes("PRIVATE"));assert.ok(revise("t").error);
});
