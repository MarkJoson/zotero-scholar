const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const S={};
for(const file of ["study","translator","repair-policy"])
 new Function("Scholar",fs.readFileSync("plugin/src/"+file+".js","utf8"))(S);
test("translation backfill keeps readable drafts with changed numbers and dates",async()=>{
 const rows=[
  {id:"speed",text:"The robot can run at speeds of up to 3.2 meters per second."},
  {id:"date",text:"August 9, 2022"},
  {id:"name",text:"Cassie"},
 ];
 const translated={
  speed:"机器人跑速可达每秒 2.3 米。",
  date:"2022 年 7 月 9 日",
  name:"Cassie",
 };
 const controller=new AbortController();
 const job={
  win:{AbortController},signal:controller.signal,opts:{mode:"tex"},
  config:{translationConcurrency:4,fullURL:"https://mock.invalid/v1"},update(){},
 };
 const calls=[];
 const output=await S.translateRows(job,rows,null,null,async(_job,_system,items)=>{
  calls.push(items.map(({id})=>id));
  return JSON.stringify(items.map(({id})=>({id,text:translated[rows[Number(id)-1].id]})));
 });
 assert.equal(calls.length,1);
 for(const {id} of rows)assert.equal(output.get(id),translated[id]);
});
test("numeric and wording warnings are readable and do not trigger repair",()=>{
 const plan=S.repairPlan({pdfReady:true,issues:[
  {kind:"numeric_change",severity:"warning"},
  {kind:"numeric_order",severity:"warning"},
  {kind:"short_translation",severity:"warning"},
 ]});
 assert.equal(plan.start,false);
 assert.deepEqual(plan.targets,[]);
});
test('decodeRows reorders fenced JSON by exact id',()=>{
 const exp=[{id:'a',text:'x'},{id:'b',text:'y'}];
 assert.deepStrictEqual(S.decodeRows('```json\n[{"id":"b","text":"y"},{"id":"a","text":"x"}]\n```',exp),exp);
});
test('decodeRows rejects invalid rows',()=>{
 const exp=[{id:'a',text:'x'}];
 assert.throws(()=>S.decodeRows('[]',exp));
 assert.throws(()=>S.decodeRows('[{"id":"b","text":"x"}]',exp));
 assert.throws(()=>S.decodeRows('[{"id":"a","text":"x"},{"id":"a","text":"x"}]',exp));
 assert.throws(()=>S.decodeRows('',exp));
 assert.throws(()=>S.decodeRows('[{"id":"a","text":""}]',[{id:'a',text:''}]));
 assert.throws(()=>S.decodeRows('[{"id":"a","text":"x\\u0007"}]',[{id:'a',text:'x\u0007'}]));
});
test('groupRows is bounded, ordered, oversized standalone',()=>{
 const rows=[{id:'a',text:'xx'},{id:'b',text:'xx'},{id:'c',text:'xxxxx'},{id:'d',text:'x'}];
 assert.deepStrictEqual([...S.groupRows(rows,47,4)],[[rows[0],rows[1]],[rows[2]],[rows[3]]]);
 assert.deepStrictEqual([...S.groupRows(rows,500,2)],[[rows[0],rows[1]],[rows[2],rows[3]]]);
});
test("selected text must identify one paragraph on its page",()=>{
  const rows=[{text:"first line",pageIndex:1},{text:"first line",pageIndex:2}];
  assert.equal(S.selectedParagraph(rows,{text:"first\nline",pageIndex:2})[0],rows[1]);
  assert.throws(()=>S.selectedParagraph([...rows,rows[0]],{text:"first",pageIndex:1}));
  assert.throws(()=>S.selectedParagraph(rows,{text:"line",pageIndex:0}));
});
