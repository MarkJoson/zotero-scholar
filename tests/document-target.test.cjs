const fs=require("node:fs"),test=require("node:test"),assert=require("node:assert/strict");
const core=require("./core.cjs");
function fixture(){
  const records=[];
  function make(key,libraryID=1,parentItem,url=""){
    const id=records.length+1;
    const item={key,libraryID,id,parentItem,parentID:parentItem?.id,
      isRegularItem:()=>!parentItem,isPDFAttachment:()=>!!parentItem,
      getAttachments:()=>records.filter(r=>r.parentID===id).map(r=>r.id),
      getField:field=>field==="url"?url:key};
    records.push(item);return item;
  }
  const paper=make("PAPERAAA"),other=make("PAPERBBB");
  const original=make("ORIGINAL",1,paper,"https://arxiv.org/pdf/2310.09971v4");
  const one=make("V1ATTACH",1,paper),two=make("V2ATTACH",1,paper),b=make("ANOTHPDF",1,other);
  const arxiv="2310.09971v4";
  const info={id:"amago",kind:"full",library:1,parent:paper.key,arxiv,result:two.key,edition:"edition2",
    revisions:[{number:1,edition:"edition1",result:one.key},{number:2,edition:"edition2",result:two.key,adopted:true}]};
  const session={id:"launch",messages:[{study:info}]};
  const jobs=new Map([[info.id,{message:session.messages[0],session}]]);
  const Zotero={Items:{get(ids){return Array.isArray(ids)?ids.map(id=>records[id-1]):records[ids-1];},
    getByLibraryAndKey(library,key){return records.find(r=>r.libraryID===library && r.key===key);}}};
  let selected=[other],links=[];
  const S={core,agents:{register(){}},toolLabels:{},targets:()=>selected,readingPage:ctx=>ctx.page,projects:{linked:()=>links},
    store:{taskEntry:id=>jobs.get(id),taskEntries:()=>[...jobs.values()]}};
  for(const mod of ["revisions","documents"])
    new Function("Scholar","Zotero",fs.readFileSync("plugin/src/"+mod+".js","utf8"))(S,Zotero);
  const ctx={libraryID:1,key:"library:1"};
  return {S,ctx,make,original,paper,other,one,two,b,info,jobs,session,links,
    changeSelection:items=>selected=items,resolve:(req={},snapshot)=>S.documents.resolve(ctx,session,req,snapshot)};
}

test("translation conversation resolves its adopted edition without following the current library selection",()=>{
  const {S,resolve,paper,two,info}=fixture();
  const result=resolve({scope:"all"});
  assert.equal(result.kind,"ready");
  assert.deepEqual(resolve({paperKey:paper.key}).ref,result.ref);
  assert.deepEqual(result.ref,{title:paper.key,label:"中文稿 V2",libraryID:1,parentKey:paper.key,attachmentKey:two.key,
    version:2,taskId:"amago",edition:"edition2",adopted:true,followAdopted:true});
  assert.deepEqual(S.documents.open(result.ref),{item:two,parent:paper,title:paper.key});
  assert.equal(result.candidates.length,3);
  assert.equal(S.documents.accepted(info).pdf,two);
  assert.equal(S.documents.isCurrent(result.ref),true);
  assert.deepEqual(JSON.parse(JSON.stringify(result)),result);
});
test("explicit version, original, attachment and parent all override a translation conversation",()=>{
  const {resolve,one,b,other,original,info}=fixture();
  assert.equal(resolve({version:1}).ref.attachmentKey,one.key);
  assert.equal(resolve({job:info.id,version:1}).ref.followAdopted,undefined);
  assert.equal(resolve({original:true}).ref.attachmentKey,original.key);
  assert.equal(resolve({attachmentKey:b.key}).ref.attachmentKey,b.key);
  assert.equal(resolve({paperKey:other.key}).ref.attachmentKey,b.key);
  assert.equal(resolve({paperKey:other.key,attachmentKey:one.key}).kind,"unavailable");
  assert.equal(resolve({attachmentKey:one.key,version:2}).kind,"unavailable");
  for(const request of [{attachmentKey:"NOTTHERE"},{paperKey:"NOTTHERE"},{version:33},{job:"gone"}])
    assert.equal(resolve(request).kind,"unavailable");
});
test("a draft is not a published attachment, and a failed retry does not take away an earlier adopted edition",()=>{
  const {resolve,S,info,one}=fixture();
  info.revisions[0].adopted=true;
  delete info.revisions[1].adopted;
  delete info.revisions[1].result;
  delete info.result;
  assert.equal(resolve().ref.attachmentKey,one.key);
  assert.equal(resolve({version:2}).kind,"waiting");
  info.failed=true;
  assert.equal(resolve().ref.attachmentKey,one.key);
  assert.equal(S.documents.accepted(info),undefined);
  assert.equal(resolve({version:2}).kind,"unavailable");
});
test("only the implicit adopted attachment follows a change of version",()=>{
  const {resolve,S,info,two,one}=fixture();
  const auto=resolve().ref,fixed=resolve({version:2}).ref;
  info.revisions[0].adopted=true;
  info.revisions[1].adopted=false;
  info.result=one.key;
  assert.equal(S.documents.isCurrent(auto),false);
  assert.equal(S.documents.current(auto).attachmentKey,one.key);
  assert.equal(S.documents.isCurrent(fixed),true);
  assert.equal(S.documents.open(fixed).item,two);
  two.parentID=900;
  assert.throws(()=>S.documents.open(fixed),/移动/);
});
test("ambiguity is surfaced for multiple papers, duplicate labels, and two linked jobs",()=>{
  const {session,resolve,make,paper,other,changeSelection,links,b,jobs}=fixture();
  session.messages=[];
  changeSelection([paper]);
  const alias=make("MANUAL01",1,paper);
  alias.getField=f=>f==="title"?"中文稿 V2":"";
  const candidates=resolve();
  assert.equal(candidates.kind,"choose");
  assert.equal(candidates.candidates.find(c=>c.attachmentKey===alias.key).version,undefined);
  changeSelection([paper,other]);
  assert.equal(resolve().kind,"choose");
  links.push(jobs.get("amago"));
  assert.equal(resolve().ref.taskId,"amago");
  links.push({message:{study:{id:"other",kind:"full",library:1,parent:other.key,result:b.key}}});
  assert.equal(resolve().kind,"choose");
});
test("page and selected use the captured attachment even in a translation session",()=>{
  const {one,two,paper,resolve}=fixture();
  for(const scope of ["page","selected"])assert.equal(resolve({scope}).kind,"unavailable");
  const reading=core.captureReadingScope({libraryID:1,parentKey:paper.key,page:3,attachmentKey:one.key,
    source:{pageIndex:2,attachmentID:one.id,attachmentKey:one.key,text:"target"}});
  for(const scope of ["page","selected"]){
    assert.equal(resolve({scope},reading).ref.attachmentKey,one.key);
    assert.equal(resolve({scope,attachmentKey:two.key},reading).kind,"unavailable");
  }
  assert.equal(resolve({scope:"all"},reading).ref.attachmentKey,two.key);
});
test("an explicitly chosen attachment cannot resolve to an identical key in another library",()=>{
  const {S,make,two,resolve,info,paper}=fixture();
  const copy=make(paper.key,2);
  make(two.key,2,copy);
  const ref=resolve().ref;
  two.deleted=true;
  assert.equal(resolve().kind,"unavailable");
  assert.equal(resolve({attachmentKey:two.key}).kind,"unavailable");
  assert.equal(resolve({version:2}).kind,"unavailable");
  assert.equal(S.documents.accepted(info),undefined);
  assert.throws(()=>S.documents.open(ref),/删除/);
});
test("explicit original cannot silently pick a supplement or a different arXiv revision",()=>{
  const {make,paper,original,resolve}=fixture();
  original.deleted=true;
  assert.equal(resolve({original:true}).kind,"unavailable");
  make("PREVIOUS",1,paper,"https://arxiv.org/pdf/2310.09971v3");
  assert.notEqual(resolve({original:true}).kind,"ready");
});

test("a fork stays bound to its historical publication instead of the live adopter or a different selected paper",()=>{
  const {resolve,session,info,jobs,one,two}=fixture();
  const snapshot={...structuredClone(info),forkOwner:"old"};
  session.messages=[{study:snapshot}];
  info.revisions[0].adopted=true;
  info.revisions[1].adopted=false;
  info.result=one.key;
  const result=resolve({scope:"all"});
  assert.equal(result.ref.attachmentKey,two.key);
  assert.equal(result.ref.followAdopted,undefined);
  jobs.clear();
  assert.equal(resolve().ref.attachmentKey,two.key);
  two.deleted=true;
  assert.equal(resolve().kind,"unavailable");
  delete snapshot.result;
  delete snapshot.revisions;
  const choice=resolve();
  assert.equal(choice.kind,"choose");
  assert.ok(choice.candidates.every(r=>r.parentKey===info.parent));
});
test("retained translation links resolve via the task's own project, even after the original thread was removed",()=>{
  const {S,ctx,resolve,session,jobs,info,two,b}=fixture();
  const retained=jobs.get(info.id);
  retained.session={id:"detached",taskView:true,messages:[retained.message]};
  const link={translationSession:"detached",job:info.id};
  session.messages=[{toolEvents:[link]}];
  S.store.liveProject=()=>({sessions:[session]});
  S.store.taskEntry=(id,project)=>project===ctx.key && jobs.get(id);
  S.agents.registerTools=()=>{};
  new Function("Scholar",fs.readFileSync("plugin/src/project.js","utf8"))(S);
  const result=resolve({scope:"all"});
  assert.equal(result.ref.attachmentKey,two.key);
  assert.equal(S.projects.linked({ctx,session})[0].thread,retained.session);
  const otherProject={libraryID:1,key:"1:PAPERBBB"};
  assert.equal(S.documents.resolve(otherProject,session,{}).kind,"unavailable");
  jobs.clear();
  assert.equal(resolve().kind,"unavailable");
  assert.deepEqual(S.projects.linked({ctx,session}),[]);
  delete link.job;
  assert.equal(resolve().kind,"unavailable");
  assert.equal(resolve({attachmentKey:b.key}).ref.attachmentKey,b.key);
});
