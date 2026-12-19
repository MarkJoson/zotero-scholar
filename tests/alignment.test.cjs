const test=require("node:test"),assert=require("node:assert/strict");
const S={toolLabels:{},migrationNotes:{children:()=>[],read:n=>({text:n.text})},
  migrationMarks:{plan:(a,b,rows)=>rows.map(r=>({...r,options:{text:r.text}}))}};
for(const name of ["alignment","migration-tools"])
  new Function("Scholar",require("node:fs").readFileSync("plugin/src/"+name+".js","utf8"))(S);
const row=(id,text,pageIndex=0)=>({id,text,pageIndex,precise:true});
const mark=(key,text)=>({source:{key,annotationText:text,annotationType:"highlight",getTags:()=>[],
  annotationComment:"保持评论不变",annotationPosition:'{"pageIndex":0}'},checked:false,options:{}});
const fixture=(targets,guard=()=>{})=>{
  const cards=[mark("a","sample"),mark("b","方法"),{note:{key:"n",text:"全文",getNoteTitle:()=>"标题"}}];
  const item={rows:[row("o","original sample")]};
  const target={rows:targets,getAnnotations:()=>[]};
  S.pdfParagraphs=async(_,pdf)=>pdf.rows;
  return {...S.migrationWorkspace({ctx:{item},target,cards},guard),cards};
};
test("ligatures and wrapped words resolve to actual PDF substrings",()=>{
  const idx=S.pdfText.index([row("zh","这种自适 应算法很有效。",24),row("en","An eﬃcient learn-\ning technique.",9)]);
  assert.equal(idx.resolve("zh","自适应算法").text,"自适 应算法");
  assert.equal(idx.resolve("en","efficient learning").text,"eﬃcient learn-\ning");
  assert.throws(()=>idx.resolve("en","eff"));
});
test("repeated phrases require sufficient context for a physical location",()=>{
  const idx=S.pdfText.index([row("t","A sample and another sample.")]);
  assert.equal(idx.search("sample").rows[0].quote,null);
  assert.throws(()=>idx.resolve("t","sample"));
  assert.equal(idx.resolve("t","another sample").text,"another sample");
});
test("unrestricted pagination, exact and ambiguous searches never choose a match",async()=>{
  const rows=Array.from({length:120},(_,i)=>row("r"+i,i===111?"方法":"sample",i));
  const {invoke,cards,remaining}=fixture(rows);
  for(const [key,total] of [["a",119],["b",1]]){
    const r=await invoke("migration_search",{key,side:"B",limit:100});
    assert.equal(r.total,total);
    if(key==="a")assert.equal(r.nextOffset,50);
  }
  assert.equal((await invoke("migration_read",{side:"B",page:112})).rows[0].text,"方法");
  assert.equal((await invoke("migration_read",{side:"A",key:"n"})).text,"全文");
  assert.equal((await invoke("migration_read",{side:"A",id:"o"})).rows[0].text,"original sample");
  assert.equal(remaining(),3);
  assert.ok(cards.every(c=>!c.checked && !c.p));
});
test("the agent can switch languages, revise a proposal and skip notes independently",async()=>{
  const {invoke,cards,remaining}=fixture([row("r","一个样本"),row("p","method")]);
  const submit=(...decisions)=>invoke("migration_propose",{decisions});
  assert.equal((await invoke("migration_search",{side:"B",key:"a"})).total,0);
  const [hit]=(await invoke("migration_search",{side:"B",query:"样本"})).rows;
  const a={key:"a",action:"include",target:hit.id,quote:hit.quote};
  const b={key:"b",action:"review",target:"p",quote:"method"};
  const r=await submit(a,{...b,quote:"other"},{...b,key:"invented"},{key:"n",action:"skip"});
  assert.equal(r.remaining,1);
  assert.ok(r.results[1].error && r.results[2].error);
  assert.equal(cards[0].source.annotationComment,"保持评论不变");
  assert.ok(cards[0].checked && !cards[1].checked && !cards[2].checked);
  await submit(b,{...a,action:"skip"},{key:"n",action:"include"});
  assert.equal(remaining(),0);
  assert.equal(cards[0].p,null);assert.equal(cards[1].checked,false);assert.equal(cards[2].checked,true);
  assert.equal((await invoke("migration_list",{pendingOnly:true})).total,0);
});
test("aborting while reading a PDF cannot commit the proposed anchor",async()=>{
  let stop=false;
  const {invoke,cards}=fixture([row("r","sample")],()=>{if(stop)throw Error("已停止")});
  const result=invoke("migration_propose",{decisions:[{key:"a",action:"include",target:"r",quote:"sample"}]});
  stop=true;
  await assert.rejects(result,/已停止/);
  assert.equal(cards[0].checked,false);
});
test("prompt documents each available MCP operation",()=>{
  for(const tool of S.migrationTools){
    assert.ok(S.migrationPrompt.includes("scholar_"+tool.name));
    assert.ok(S.migrationPrompt.includes(tool.description));
  }
});
test("an agent's revised location cannot silently reselect a manually excluded highlight",async()=>{
  const {invoke,cards}=fixture([row("x","sample"),row("y","new sample")]);
  const include=(target,quote)=>invoke("migration_propose",{decisions:[{key:"a",action:"include",target,quote}]});
  await include("x","sample");assert.ok(cards[0].checked);
  cards[0].checked=cards[0].userChecked=false;
  const res=await include("y","new sample");
  assert.equal(res.results[0].checked,false);assert.equal(cards[0].p.id,"y");
  assert.equal((await invoke("migration_list",{})).rows[0].checked,false);
});
