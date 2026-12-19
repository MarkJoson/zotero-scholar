const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");

function fixture(){
  const calls=[],session={pending:true,draft:"聊天草稿",messages:[],id:"sid"};
  const ctx={key:"library:1",win:{AbortController},libraryID:1};
  const folder={libraryID:1,id:2,name:"Physics"};
  const Zotero={Libraries:{userLibraryID:1},Collections:{get:()=>folder}};
  const S={store:{touch(){},promote(key,s){s.pending=false;}},refreshStudySessions(){},
    generate(){throw Error("unexpected model call");}};
  for(const name of ["library","agents","translation-agent","arxiv-card"])
    new Function("Scholar","Zotero",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S,Zotero);
  const record={id:"2401.16889v2",title:"Example"};
  const paper={id:3,key:"ABCD1234",getField:()=>record.title};
  S.resolveArxivRecord=async(win,id,signal,refresh)=>{
    calls.push(["lookup",id,refresh]);return {record};
  };
  S.importRecord=async(r,existing,original,target)=>{calls.push(["import",original,target]);return paper;};
  S.config=()=>({});
  S.startStudy=(context,kind,opts)=>{
    calls.push(["start",kind,opts.arxiv]);
    assert.equal(context.session,session);
    return {ctx:context,opts,id:"task"};
  };
  const submit=(mode,english=false,refresh=false)=>{
    const plan=session.arxivPlan={mode,english,refresh,id:"https://arxiv.org/abs/2401.16889v2",folder:2,path:"Physics"};
    return S.arxivCard.submit(ctx,session,{plan});
  };
  return {session,S,ctx,calls,submit};
}
for(const [mode,english] of [["metadata",false],["original",false],["translate",false],["translate",true]]){
  test("card delegates directly with no classifier: "+mode+" "+english,async()=>{
    const {session,calls,submit}=fixture();
    await submit(mode,english);
    const expected=[["lookup","2401.16889v2",false],["import",mode==="original" || english,2]];
    if(mode==="translate")expected.push(["start","full","2401.16889v2"]);
    assert.deepEqual(calls,expected);
    assert.equal(session.draft,"聊天草稿");assert.ok(!session.pending && !session.arxivPlan);
    const data=session.messages[0].arxiv;
    assert.equal(data.state,"done");assert.equal(data.paperKey,"ABCD1234");
    assert.equal(data.mode,mode);assert.equal(data.job,mode==="translate"?"task":undefined);
  });
}
test("duplicate confirmation does not issue two requests and retry updates the original receipt",async()=>{
  const {S,ctx,session,calls,submit}=fixture();
  const original=S.resolveArxivRecord;
  S.resolveArxivRecord=async()=>{throw Error("HTTP 404");};
  const pending=submit("original",false,true);
  assert.ok(S.arxivCard.active(session.id));
  const message=session.messages[0];
  await S.arxivCard.submit(ctx,session,{message});
  await pending;
  assert.equal(message.arxiv.state,"error");
  assert.match(message.arxiv.phase,/404/);
  S.resolveArxivRecord=original;
  await S.arxivCard.submit(ctx,session,{message});
  assert.equal(session.messages.length,1);
  assert.equal(message.arxiv.state,"done");
  assert.deepEqual(calls,[["lookup","2401.16889v2",true],["import",true,2]]);
});
