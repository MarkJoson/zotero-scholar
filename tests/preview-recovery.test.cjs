const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const {webcrypto}=require("node:crypto");
const copy=value=>JSON.parse(JSON.stringify(value));

function runtime(){
  const win={AbortController,crypto:webcrypto,TextEncoder};
  let id=0;
  function pdf(key){
    return {id:++id,key,libraryID:1,parentID:10+id,attachmentModificationTime:10,getField:()=>key,
      marks:[],getAnnotations(){return this.marks;},isEditable:()=>true,isPDFAttachment:()=>true};
  }
  const source=pdf("SOURCE"),target=pdf("TARGET");
  function mark(key,comment){
    const item={key,parentID:source.id,annotationType:"highlight",annotationComment:comment,annotationColor:"#ff0",
      annotationText:"Source paragraph",annotationPosition:JSON.stringify({pageIndex:0,rects:[[0,0,20,10]]}),getTags:()=>[]};
    source.marks.push(item);return item;
  }
  const note={key:"NOTE",parentID:source.parentID,getNote:()=>"secret original note",getTags:()=>[],getAttachments:()=>[],getRelations:()=>({})};
  const blocks=[{text:"First paragraph",id:"p1.1",pageIndex:0},{text:"Second paragraph",id:"p1.2",pageIndex:0}];
  const Zotero={Items:{getByLibraryAndKey:(_,key)=>[source,target].find(i=>i.key===key)},Utilities:{randomString:()=>"task1"}};
  const S={config:()=>({managed:{id:"model",url:"http://test",model:"test"}}),
    store:{touch(){},liveProject:()=>({})},refreshStudySessions(){},
    pdfParagraphs:async()=>copy(blocks),markIndex:()=>({origins:new Map(target.marks.map(a=>[a.origin,a]))}),
    previewMark(pdf,p){
      if(pdf.marks.some(m=>m.anchor===p.id))throw Object.assign(Error("existing"),{code:"DUPLICATE"});
      return {type:"highlight"};
    },
    migrationNotes:{plan:async()=>[{note,title:"My note",checked:false}]}};
  for(const name of ["agents","study","alignment","agent-turn","margin-agent","migration-files","migration-tools","migration-marks","migration-agent","tasks"])
    new Function("Scholar","Zotero",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S,Zotero);
  function create(kind,opts={}){
    const job={win,ctx:{item:source},opts:{scope:"all",target,...opts},config:{managed:{}},validators:[],
      signal:new AbortController().signal,update(){},refresh(){},kind};
    return {job,api:S.studyAPI};
  }
  async function start(kind,action,opts){
    const scope=create(kind,opts);
    S.agentTurn=async(job,{workspace})=>action(workspace(job,()=>{}).invoke);
    await S.agents.task(kind).run(scope);
    S.agentTurn=()=>{throw Error("must not contact a model to reopen a local preview");};
    return scope.job;
  }
  const snapshot=job=>copy(S.agents.task(job.kind).checkpoint(job));
  async function restore(kind,saved,opts){
    const scope=create(kind,opts);
    await S.agents.task(kind).restore(scope,copy(saved));
    return scope.job;
  }
  return {source,target,mark,note,blocks,start,restore,snapshot,S,win};
}

test("a single selected paragraph survives restart without storing the selection or PDF body",async()=>{
  const {source,start,restore,snapshot,blocks}=runtime();
  const original=await start("margin",invoke=>invoke("margin_propose",{rows:[{id:"p1.2",comment:"候选"}]}),
    {scope:"selected",pageIndex:0,selection:{text:"Second",pageIndex:0}});
  original.cards[0].checked=false;
  original.margin.retry={from:0,prompt:"只改第二段"};
  const saved=snapshot(original);
  assert.doesNotMatch(JSON.stringify(saved),/paragraph|selection|rects/);
  const job=await restore("margin",saved,{scope:"selected",pageIndex:0});
  assert.notEqual(job.cards[0].p,original.cards[0].p);
  assert.equal(job.cards[0].original,"Second paragraph");
  assert.equal(job.cards[0].checked,false);
  assert.deepEqual(job.margin.retry,original.margin.retry);
  assert.equal(job.validators.length,1);
  blocks[1].text="Another paragraph";
  await assert.rejects(restore("margin",saved,{scope:"selected",pageIndex:0}),/原段落已变化/);
  source.attachmentModificationTime++;
  await assert.rejects(restore("margin",saved,{scope:"selected",pageIndex:0}),/原稿已变化/);
});
test("runtime reopens local previews from receipt identities even when a different PDF is active",async()=>{
  const {source,target,win,S}=runtime();
  const session={id:"session",messages:[]},ctx={win,item:source,parent:source,key:"paper",title:"A",session};
  let calls=0;
  S.generate=async({session:onServer,research,onRemote})=>{
    if(!calls++){
      onRemote("ses_first");
      await research.invoke("margin_propose",{rows:[{id:"p1.1",comment:"part 1"}]});
      throw Error("disconnected");
    }
    assert.equal(onServer.remoteId,"ses_first");
    const {rows}=await research.invoke("margin_read",{pendingOnly:true});
    assert.deepEqual(rows.map(r=>r.id),["p1.2"]);
    await research.invoke("margin_propose",{rows:[{id:"p1.2",comment:"part 2"}]});
    return "done";
  };
  const first=S.startStudy(ctx,"margin",{scope:"page",pageIndex:0});
  await first.done;
  assert.equal(first.error,"disconnected");
  S.tasks.select(first,[1],false);
  S.forgetStudy(first.message);
  session.messages=copy(session.messages);
  const scope={ctx:{...ctx,parent:target,item:target},session,message:session.messages[0]};
  const restored=S.tasks.restore(scope);
  await restored.done;
  assert.ok(!restored.error,restored.error);
  assert.equal(restored.ctx.item,source);
  assert.equal(restored.cards[0].checked,false);
  assert.equal(calls,1);
  const continued=S.tasks.continue(scope,"continue");
  await continued.done;
  assert.equal(calls,2);
  assert.ok(!continued.error,continued.error);
  assert.equal(continued.id,first.id);
  assert.deepEqual(continued.cards.map(c=>c.options.comment),["part 1","part 2"]);
  assert.equal(continued.cards[0].checked,false);
  assert.equal(session.messages.length,1);
});
test("margin skips and duplicates are revalidated with the live PDF",async()=>{
  const {source,start,restore,snapshot,blocks}=runtime();
  const job=await start("margin",invoke=>invoke("margin_propose",{rows:[{id:"p1.1",comment:"A"},{id:"p1.2",comment:""}]}));
  const saved=snapshot(job);
  source.marks.push({anchor:"p1.1"});
  const reloaded=await restore("margin",saved);
  assert.deepEqual(reloaded.margin.rows.map(r=>reloaded.margin.describe(r).state),["existing","skipped"]);
  assert.equal(reloaded.cards[0].checked,false);
  assert.equal(reloaded.cards[0].item,undefined);
});
test("A/B recovery rebuilds native anchors, preserves user choices and discards only stale matches",async()=>{
  const {mark,note,source,target,blocks,snapshot,start,restore}=runtime();
  const a=mark("A","first comment");
  mark("B","second comment");mark("C","third comment");
  const job=await start("migration",invoke=>invoke("migration_propose",{decisions:[
    {key:"A",action:"include",target:"p1.1",quote:"First"},
    {key:"B",action:"review",target:"p1.2",quote:"Second"},
    {key:"C",action:"skip",reason:"非正文"},{key:"NOTE",action:"include"}]}));
  job.cards[1].userChecked=job.cards[1].checked=true;
  const saved=snapshot(job);
  assert.doesNotMatch(JSON.stringify(saved),/paragraph|first comment|secret original|rects/);
  const reloaded=await restore("migration",saved);
  assert.deepEqual(reloaded.cards.map(c=>c.number),[1,2,3,4]);
  assert.deepEqual(reloaded.cards.map(c=>c.checked),[true,true,false,true]);
  assert.equal(reloaded.cards[0].text,"First");
  assert.notEqual(reloaded.cards[0].p,job.cards[0].p);
  assert.equal(reloaded.cards[1].userChecked,true);
  assert.equal(reloaded.cards[2].decision,"skip");
  assert.equal(reloaded.validators.length,2);
  blocks[1].text="Same length text";
  const altered=await restore("migration",saved);
  assert.equal(altered.cards[1].checked,false);
  assert.match(altered.cards[1].reason,/段落已变化/);
  blocks[1].text="Second paragraph";
  a.annotationComment="edited";note.getNote=()=>"changed";
  const edit=await restore("migration",saved);
  assert.equal(edit.cards[0].decision,undefined);
  assert.equal(edit.cards[3].decision,undefined);
  assert.equal(edit.cards[1].checked,true);
  target.marks.push({origin:source.key+":B",annotationPosition:"{}"});
  const dup=await restore("migration",saved);
  assert.equal(dup.cards[1].duplicate,true);
  assert.equal(dup.cards[1].checked,false);
  target.attachmentModificationTime++;
  await assert.rejects(restore("migration",saved),/目标 PDF 已变化/);
});
test("margin work started in a library translation conversation reopens the bound PDF without a reader",async()=>{
  const {S,source,target,win}=runtime();
  const session={id:"chat",messages:[]};
  const parent={libraryID:1,key:"PAPER",id:source.parentID};
  const document={libraryID:1,parentKey:parent.key,attachmentKey:source.key,taskId:"full",edition:"second",version:2,label:"中文稿 V2"};
  S.documents={open(ref){
    assert.deepEqual(ref,document);
    return {parent,item:source,title:"AMAGO"};
  }};
  const ctx={win,session,key:"library:1",libraryID:1,...S.documents.open(document)};
  S.generate=async({research:{invoke}})=>{
    await invoke("margin_propose",{rows:[{id:"p1.1",comment:"A"},{id:"p1.2",comment:"B"}]});
    return "done";
  };
  const launched=S.agents.delegate("margin_start",{ctx,session},{scope:"all",document});
  const original=session.messages.find(m=>m.study?.id===launched.job);
  await S.studyJob(original).done;
  assert.equal(S.studyJob(original).ctx.key,"library:1");
  assert.deepEqual(original.study.document,document);
  S.forgetStudy(original);
  session.messages=copy(session.messages);
  const message=session.messages.find(m=>m.study);
  const recovery=S.tasks.restore({ctx:{...ctx,item:target},session,message});
  await recovery.done;
  assert.ok(!recovery.error,recovery.error);
  assert.equal(recovery.ctx.item,source);
  assert.deepEqual(recovery.opts.document,document);
  assert.equal(recovery.cards.length,2);
  S.writeMark=async(pdf,row)=>{
    assert.equal(pdf,source);
    return {annotationType:"text",key:row.id};
  };
  await S.changeMarks(recovery,false);
  assert.equal(message.study.written,2);
});
