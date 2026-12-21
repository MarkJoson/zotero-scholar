const fs=require("node:fs"),test=require("node:test"),assert=require("node:assert/strict");
function fixture(data={}){
  let n=0;
  const a={key:"AAA",id:1,libraryID:1,name:"甲"},b={key:"BBB",id:2,libraryID:1,name:"乙"};
  const ctx={key:"1:XYZ",title:"A",parent:{libraryID:1,key:"XYZ",inCollection:id=>[1,2].includes(id)},
    item:{key:"EN"},selection:{pageIndex:3},win:{a}};
  const session={id:"s",title:"A 讨论",messages:[],backend:"opencode"};
  const S={studyBusy:m=>m.study?.status==="进行中",selectedCollection:win=>win.a,
    store:{touch(){},allSessions:()=>[session,{id:"child",status:"running"}]},
    lab:{register:f=>S.feature=f,data:()=>data,open:(ctx,id,options)=>{S.opened=options;}}};
  new Function("Scholar","Zotero",fs.readFileSync("plugin/src/memory.js","utf8"))(S,{Utilities:{randomString:()=>"id"+(++n)}});
  const m=S.memory;
  const save=(scope,text,extra={})=>m.save(ctx,session,{topic:"term",kind:"preference",scope,collectionKey:"AAA",text,...extra});
  const send=(text,limit)=>{
    const system="研究助手",q={role:"user",text};
    const history=[{role:"system",content:system},...session.messages.filter(r=>!r.study).map(r=>({role:r.role,content:r.text})),{role:"user",content:text}];
    const answer={role:"assistant",partial:true,text:""};
    session.messages.push(q,answer);
    const count=m.prepare(ctx,session,a,history,{config:{managed:{model:"model",contextWindow:limit}},answer});
    delete answer.partial;answer.text="完成";
    return {count,history,info:answer.contextUsage,answer};
  };
  return {S,ctx,m,session,a,b,save,send};
}

test("C01: preferences have provenance and revisions; stale answers are not replayed after forget",()=>{
  const data={};
  const {m,ctx,session,save,send}=fixture(data);
  const first=save("paper","obsolete");
  assert.equal(first.source.page,4);
  const old=send("start");old.answer.text="obsolete echoed";
  const edited=m.save(ctx,session,{...first,text:"revised"});
  assert.throws(()=>m.save(ctx,session,{...first,text:"stale"}));
  session.remoteId="ses_old";
  const now=send("what now?");
  assert.match(now.history[0].content,/revised/);
  assert.doesNotMatch(JSON.stringify(now.history),/obsolete/);
  assert.equal(session.remoteId,null);
  assert.deepEqual(session.remoteIds,["ses_old"]);
  assert.equal(fixture(JSON.parse(JSON.stringify(data))).m.active(ctx)[0].text,"revised");
  m.mutate(ctx,edited,"pause");
  assert.equal(m.active(ctx).length,0);
  m.mutate(ctx,edited,"pause");
  now.answer.text="revised echoed";
  session.remoteId="ses_new";
  m.mutate(ctx,edited,"forget");
  assert.doesNotMatch(JSON.stringify(send("go").history),/obsolete|revised/);
  assert.equal(session.remoteId,null);
  assert.equal(old.answer.text,"obsolete echoed");
  assert.equal(now.answer.text,"revised echoed");
});
test("C02: scope precedence regardless of insertion order, selected collection only",()=>{
  for(const order of [["global","collection","paper"],["paper","collection","global"]]){
    const {ctx,m,session,a,b,save,send}=fixture();
    for(const scope of order)save(scope,scope);
    assert.deepEqual(m.active(ctx,a).map(r=>r.scope),["paper"]);
    const first=send("this turn overrides paper");
    assert.equal(first.history.at(-1).content,"this turn overrides paper");
    assert.match(first.history[0].content,/本轮要求、论文、当前分类、全局/);
    m.mutate(ctx,m.active(ctx)[0],"pause");
    assert.deepEqual(m.active(ctx,a).map(r=>r.scope),["collection"]);
    for(const choice of [null,b,{...a,id:9},{...a,libraryID:2}])
      assert.deepEqual(m.active(ctx,choice).map(r=>r.scope),["global"]);
    assert.deepEqual(m.active({...ctx,parent:{...ctx.parent,libraryID:2}},a).map(r=>r.scope),["global"]);
    const all=m.list(ctx);
    assert.equal(all.length,3);
    assert.throws(()=>m.save(ctx,session,{scope:"collection",text:"oops",kind:"preference",collectionKey:b.key},a));
  }
});
test("C03: compression is reversible, preserves evidence and ongoing tasks, never writes a fact",()=>{
  const {ctx,m,session,S,send}=fixture();
  session.messages.push({role:"user",text:"first question"},
    {role:"assistant",text:"uncertain answer",citations:{"[ABCDEFGH:4]":{pageIndex:3}}},
    {role:"user",text:"correction"}, {role:"assistant",text:"revised"},
    {role:"assistant",text:"",study:{id:"job1",status:"进行中",title:"后台翻译"}});
  m.setCompression(session,true);
  const {history,info}=send("continue");
  assert.equal(history.length,2);
  assert.match(info.summary,/用户 correction/);
  assert.match(info.summary,/助手推断 uncertain answer \[ABCDEFGH:4\]/);
  assert.match(history[0].content,/job1/);
  assert.equal(m.active(ctx).length,0);
  const original=S.feature.invoke(ctx,session,{action:"read",number:2});
  assert.equal(original.citations["[ABCDEFGH:4]"].pageIndex,3);
  m.setCompression(session,false);
  const restored=send("check");
  assert.equal(restored.info.cut,0);
  assert.equal(restored.history[1].content,"first question");
});
test("C03/C04: reported input is per prompt, unknown limits and missing usage remain explicit",()=>{
  const {m,session,send}=fixture();
  const lines=()=>Object.fromEntries(m.describe(session));
  const first=send("a");
  first.count(34000);
  assert.equal(lines()["上下文窗口"],"上限未知");
  const next=send("b",1000);
  next.count(900);
  assert.equal(lines()["上下文窗口"],"1,000 · 90.0%");
  session.remoteId="ses_active";
  const after=send("c",1000);
  assert.ok(after.info.cut>0);
  assert.equal(session.remoteId,null);
  after.count(120);after.count(240);
  assert.equal(lines()["上下文窗口"],"1,000 · 24.0%");
  assert.equal(lines()["其他运行会话"],"1");
  after.count(null);
  assert.equal(lines()["最近阅读请求 · 输入"],"未上报");
  assert.equal(lines()["上下文窗口"],"1,000");
});
test("questions are explicitly approved and scoped",()=>{
  const {ctx,m,session,S,save}=fixture();
  ctx.view={state:()=>({session})};
  const r=S.feature.invoke(ctx,session,{action:"propose",kind:"question",text:"Which ablation?"});
  assert.equal(r.pending,true);
  assert.deepEqual(m.questions(ctx),[]);
  const q=save("paper","Which ablation?",S.opened.draft);
  assert.deepEqual(m.questions(ctx),[q]);
  assert.deepEqual(m.questions({...ctx,libraryID:2,parent:null}),[]);
});
test("a forgotten preference invalidates an in-flight guidance prompt before a second send",()=>{
  const {session,m,send,save,ctx}=fixture();
  const record=save("global","test-term");
  const {count}=send("question");
  session.remoteId="remote";
  assert.doesNotThrow(()=>count.check());
  m.mutate(ctx,record,"forget");
  assert.throws(()=>count.check(),/记忆已改变/);
  assert.equal(session.remoteId,null);
});
