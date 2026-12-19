const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");

function fixture(){
  const calls=[];
  const ctx={key:"library:1",win:{AbortController},libraryID:1};
  const folder={libraryID:1,id:2,name:"Physics"};
  const Zotero={Libraries:{userLibraryID:1},Collections:{get:()=>folder}};
  const S={refreshStudySessions(){},
    generate(){throw Error("unexpected model call");}};
  for(const name of ["store","library","agents","translation-agent","arxiv-card"])
    new Function("Scholar","Zotero",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S,Zotero);
  const session=S.store.compose(ctx.key,"opencode","high");
  session.draft="聊天草稿";
  const record={id:"2401.16889v2",title:"Example"};
  const paper={id:3,key:"ABCD1234",getField:()=>record.title};
  S.resolveArxivRecord=async(win,id,signal,refresh)=>{
    calls.push(["lookup",id,refresh]);return {record};
  };
  S.importRecord=async(r,existing,original,target)=>{calls.push(["import",original,target]);return paper;};
  S.config=()=>({});
  S.startStudy=(context,kind,opts)=>{
    calls.push(["start",kind,opts.arxiv]);
    assert.notEqual(context.session,session);
    assert.equal(context.session,context.translationSession);
    return {ctx:context,opts,id:"task",thread:context.session,owner:context.session.id};
  };
  const submit=(mode,english=false,refresh=false)=>{
    const plan=session.arxivPlan={mode,english,refresh,id:"https://arxiv.org/abs/2401.16889v2",folder:2,path:"Physics"};
    return S.arxivCard.submit(ctx,session,{plan});
  };
  return {session,S,ctx,calls,submit};
}
for(const [mode,english] of [["metadata",false],["original",false],["translate",false],["translate",true]]){
  test("card delegates directly with no classifier: "+mode+" "+english,async()=>{
    const {session,calls,submit,S,ctx}=fixture();
    await submit(mode,english);
    const expected=[["lookup","2401.16889v2",false],["import",mode==="original" || english,2]];
    if(mode==="translate")expected.push(["start","full","2401.16889v2"]);
    assert.deepEqual(calls,expected);
    assert.equal(session.draft,"聊天草稿");assert.ok(!session.arxivPlan);
    const project=S.store.liveProject(ctx.key),current=project.sessions[0];
    assert.equal(project.sessions.length,1);
    assert.equal(current.id,project.active);
    assert.equal(current===session,mode!=="translate");
    if(mode==="translate")assert.equal(session.messages.length,0);
    const data=current.messages[0].arxiv;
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
test("retry of a failed arXiv translation keeps the receipt in its reserved session after switching away",async()=>{
  const {S,ctx,session,submit}=fixture();
  S.store.promote(ctx.key,session);
  session.remoteId="existing";
  const project=S.store.liveProject(ctx.key);
  const original=S.resolveArxivRecord;
  S.resolveArxivRecord=async()=>{throw Error("HTTP 503");};
  await submit("translate");
  const thread=project.sessions[0],message=thread.messages[0];
  assert.notEqual(thread,session);
  assert.equal(thread.remoteId,null);
  assert.equal(thread.effort,"high");
  assert.equal(message.arxiv.state,"error");
  S.resolveArxivRecord=original;
  const retry=S.arxivCard.submit(ctx,thread,{message});
  S.store.select(ctx.key,session.id);
  await retry;
  assert.equal(project.active,session.id);
  assert.equal(project.sessions.length,2);
  assert.deepEqual(thread.messages,[message]);
  assert.equal(message.arxiv.state,"done");
  assert.equal(session.messages.length,0);
  assert.equal(session.draft,"聊天草稿");
});
