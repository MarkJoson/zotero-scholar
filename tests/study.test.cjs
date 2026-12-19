const test=require("node:test"),assert=require("node:assert/strict");
const S={};
new Function("Scholar",require("node:fs").readFileSync("plugin/src/study.js","utf8"))(S);
test('LaTeX translation retries missing prose and displaced numeric fragments',()=>{
 const text="The robot can run at speeds of up to 3.2 meters per second.";
 assert.equal(S.suspectTranslation(text,text),true);
 assert.equal(S.suspectTranslation(text,"机器人跑速可达每秒 2.3 米。"),true);
 assert.equal(S.suspectTranslation(text,"机器人跑速可达每秒 3.2 米。"),false);
 assert.equal(S.suspectTranslation("Cassie","Cassie"),false);
 assert.equal(S.suspectTranslation("August 9, 2022","2022 年 8 月 9 日"),false);
 assert.equal(S.suspectTranslation("August 9, 2022","2022 年 7 月 9 日"),true);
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
