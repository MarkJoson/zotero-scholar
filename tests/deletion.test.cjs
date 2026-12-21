"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const fs=require("node:fs"),path=require("node:path");
const code=fs.readFileSync("plugin/src/deletion.js","utf8");
function fixture(){
  const trash=[],removed=[],requests=[],purged=[];
  const dir="/mock/1-ABCD0001/2310.09971v4";
  const files=["source.tar","original.pdf","zh.json","chinese.pdf","edition-012345678901234567.pdf",
    "project-012345678901234567","project-012345678901234568","notes.tex"].map(f=>path.join(dir,f));
  const cache=path.join(dir,"cache");
  const cacheFile=path.join(cache,"a".repeat(64)+".json");
  const io={getChildren:d=>d===cache?[cacheFile]:files,exists:()=>true,remove:f=>removed.push(f)};
  const node=(tag,text)=>({tag,textContent:text,style:{},children:[],append(...nodes){this.children.push(...nodes);},
    setAttribute(){},showModal(){this.open=true;},close(){this.open=false;},getBoundingClientRect:()=>({left:20,width:500})});
  const root=node("section");
  const info={kind:"full",id:"job",library:1,parent:"ABCD0001",arxiv:"2310.09971v4",item:"FILE0001",
    result:"PDF00002",revisions:[{result:"PDF00001"},{result:"PDF00002"}],remoteIds:["ses_repair"],
    repairBinding:{session:"mirror"}};
  for(const [index,r] of info.revisions.entries()){
    r.edition="edition"+index;
    r.publication={library:info.library,parent:info.parent,edition:r.edition,sha256:r.result,
      result:r.result,proof:"imported",known:[info.item]};
  }
  const message={study:info},session={id:"user",messages:[message]};
  const mirror={id:"mirror",backend:"opencode",endpoint:"managed:model",messages:[],remoteId:"ses_repair"};
  const sessions=[session,mirror];
  const plans=new Map([["user/job",{}]]);
  const win={innerWidth:1000,innerHeight:800,btoa,AbortSignal,
    async fetch(url,{method}){
      requests.push([method,url]);
      return {ok:true,json:async()=>({data:{id:"ses_repair",time:{idle:2,busy:1}}})};
    }};
  const ctx={root,win,key:"1:ABC"};
  const S={store:{allSessions:()=>sessions,liveProject:()=>({sessions}),plans:()=>plans,touch(){},flush(){}},
    el:(_,tag,text)=>node(tag,text),forgetStudy(){},studyBusy:()=>false,studyActive:()=>false,refreshStudySessions(){},
    translationDirectory:(p,id)=>"/mock/"+p.libraryID+"-"+p.key+"/"+id,arxiv:{purge:id=>purged.push(id)},
    config:()=>({managed:{}}),withManaged:(_,spec,sig,run)=>run({ocPassword:"",ocURL:"http://fixture"})};
  const pdfs=["PDF00001","PDF00002"].map((key,i)=>({id:i+1,key,libraryID:1,parentItem:{key:info.parent},
    getFilePathAsync:()=>key,isPDFAttachment:()=>true,isStoredFileAttachment:()=>true,getField:()=>"中文译文 · V"+(i+1)}));
  const Zotero={Items:{getByLibraryAndKey:(_,key)=>pdfs.find(p=>p.key===key),trashTx:ids=>trash.push(...ids)},
    File:{pathToFile:f=>({isSymlink:()=>f.endsWith("012345678901234568")})}};
  io.computeHexDigest=file=>file;
  new Function("Scholar","IOUtils",fs.readFileSync("plugin/src/translation.js","utf8"))(S,io);
  S.translationDirectory=(p,id)=>"/mock/"+p.libraryID+"-"+p.key+"/"+id;
  new Function("Scholar","Zotero","PathUtils","IOUtils",code)(S,Zotero,
    {parent:path.dirname,join:path.join,filename:path.basename},io);
  async function dialog(whole=false){
    await S.confirmDeletion(ctx,{top:100,bottom:150,right:400},session,whole?undefined:message);
    const popup=root.children.at(-1);
    const walk=n=>[n,...n.children.flatMap(walk)];
    const all=walk(popup),inputs=all.filter(n=>n.tag==="input"),confirm=all.find(n=>n.className==="zs-delete-confirm");
    assert.equal(confirm.disabled,false);
    return {inputs,all,popup,confirm,async erase(names,skipped=false){
      for(const input of inputs){
        input.checked=names?names.includes(input.name):true;
        input.onchange?.();
      }
      await confirm.onclick();
      assert.equal(popup.open,skipped,all.find(n=>n.textContent?.startsWith("任务"))?.textContent);
    }};
  }
  return {S,ctx,Zotero,io,info,session,message,sessions,mirror,pdfs,trash,removed,purged,requests,files,cacheFile,plans,dialog};
}
test("deleting the original only clears resources exclusive to it, including older revisions",async()=>{
  const f=fixture();
  f.sessions.push({id:"branch",archived:true,messages:[{study:{...f.info,forkOwner:f.session.id,
    result:"PDF00001",revisions:[{result:"PDF00001"}]}}]});
  const d=await f.dialog();
  assert.deepEqual(d.inputs.filter(x=>!x.disabled).map(x=>x.name),["pdf"]);
  await d.erase();
  assert.deepEqual(f.trash,[2]);
  assert.deepEqual(f.removed,[]);
  assert.deepEqual(f.purged,[]);
  assert.deepEqual(f.requests,[]);
  assert.equal(f.session.messages.length,0);
  assert.equal(f.plans.size,0);
});
test("deleting a fork receipt never touches the original task, files or remote",async()=>{
  const f=fixture();
  f.info.forkOwner="owner";
  const d=await f.dialog();
  assert.ok(d.inputs.every(x=>x.disabled));
  await d.erase();
  assert.deepEqual([...f.trash,...f.removed,...f.purged,...f.requests],[]);
});
test("clearing owned caches and the repair session preserves unrelated files and another paper's arXiv cache",async()=>{
  const f=fixture();
  f.sessions.push({id:"other",messages:[{study:{id:"other",kind:"full",arxiv:f.info.arxiv,library:1,parent:"ABCD0002"}}]});
  const d=await f.dialog();
  await d.erase();
  assert.deepEqual(f.removed,[...f.files.slice(0,6),f.cacheFile]);
  assert.deepEqual(f.purged,[]);
  assert.deepEqual(f.requests.map(t=>t[0]),["GET","DELETE"]);
  assert.equal(f.mirror.remoteId,null);
  assert.deepEqual(f.trash.sort(),[1,2]);
});
test("a new reference or moved attachment while the dialog is open is protected",async()=>{
  const f=fixture(),d=await f.dialog();
  f.sessions.push({id:"migration",messages:[{study:{id:"m",kind:"migration",library:1,target:"PDF00002"}}]});
  f.pdfs[0].parentItem={key:"OTHER000"};
  await d.erase(undefined,true);
  assert.deepEqual(f.trash,[]);
  assert.deepEqual(f.purged,["2310.09971v4"]);
});

test("M8 removing chat keeps only owned tasks, linked previews, task costs and references after restart",async()=>{
  const f=fixture(),{S,Zotero,io,session,message,info,ctx}=f;
  S.core=require("./core.cjs");
  let saved;
  Object.assign(io,{exists:p=>p==="store"?!!saved:true,readUTF8:()=>saved,writeUTF8:(_,data)=>{saved=data;}});
  for(const name of ["store","usage","task-hub"])
    new Function("Scholar","Zotero","IOUtils",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S,Zotero,io);
  await S.store.init("store");
  const project=S.store.liveProject(ctx.key);
  Object.assign(session,{backend:"opencode",status:"idle",title:"private chat",draft:"secret draft",
    endpoint:"managed:model",remoteId:"ses_private",remoteIds:["ses_private"],effort:"high"});
  project.sessions.push(session);project.active=session.id;
  S.store.registerTask(session,message,ctx.key);
  Object.assign(info,{title:"task",status:"已完成"});
  const linked={batchNote:info.id,text:"preview"};
  session.messages.unshift({role:"user",text:"private question"},{role:"assistant",text:"private answer"});
  session.messages.push(linked,{study:{id:"fork",forkOwner:"elsewhere"}});
  const plan={owner:session.id,id:info.id,seq:0,events:[],runs:[],phases:[]};
  S.store.plans().set("user/job",plan);
  S.store.research("batches").groups=[{rows:[{job:info.id,session:session.id}]}];
  S.usage.record(session,"full",{total_tokens:60},S.usage.attribution(info));
  S.usage.record(session,"chat",{total_tokens:140});
  const d=await f.dialog(true);
  assert.ok(d.inputs.find(i=>i.name==="tasks" && !i.checked));
  assert.ok(d.inputs.find(i=>i.name==="pdf").disabled);
  await d.erase([]);
  assert.deepEqual([...f.trash,...f.removed,...f.purged,...f.requests],[]);
  assert.equal(S.store.plans().get("user/job"),plan);
  assert.deepEqual(session.messages,[message,linked]);
  assert.equal(session.messages[0].study,info);
  assert.doesNotMatch(saved,/private|secret draft|elsewhere/);
  await S.store.init("store");
  assert.equal(S.store.liveProject(ctx.key).sessions.length,0);
  const {session:retained,message:card}=S.store.taskEntry(info.id);
  assert.equal(S.store.openTask(ctx.key,retained,card),true);
  assert.equal(S.store.liveProject(ctx.key).sessions.length,0);
  assert.equal(retained.id,"user");
  assert.equal(retained.title,"task");
  assert.deepEqual(retained.messages.find(m=>m.batchNote===info.id),linked);
  assert.equal(retained.draft,"");
  assert.equal(retained.remoteId,null);
  assert.equal(retained.usage.full.total,60);
  assert.equal(retained.usage.chat,undefined);
  assert.equal(Object.keys(retained.usage.full.calls).length,1);
  assert.equal(S.store.plans().get("user/job").owner,retained.id);
  assert.equal(S.store.research("batches").groups[0].rows[0].session,retained.id);
  S.studyJob=()=>null;S.tasks={labels:{full:"全文翻译"}};
  const [row]=S.taskHub.rows(S.store.liveProject(ctx.key));
  assert.equal(row.message.study.id,"job");
  assert.equal(row.message.study.repairBinding.session,"mirror");
});
test("M8 deleting associated tasks and trashing PDFs require separate selections",async()=>{
  const f=fixture();
  f.S.store.remove=(key,id)=>{
    assert.equal(id,f.session.id);
    f.sessions.splice(f.sessions.indexOf(f.session),1);return true;
  };
  const d=await f.dialog(true);
  const tasks=d.inputs.find(i=>i.name==="tasks"),pdf=d.inputs.find(i=>i.name==="pdf");
  tasks.checked=true;tasks.onchange();
  assert.ok(!pdf.disabled);
  pdf.checked=true;
  tasks.checked=false;tasks.onchange();
  assert.ok(pdf.disabled && !pdf.checked);
  await d.erase(["tasks"]);
  assert.deepEqual(f.sessions,[f.mirror]);
  assert.equal(f.plans.size,0);
  assert.deepEqual([...f.trash,...f.removed,...f.requests],[]);
});
test("M8 new tasks appearing after inspection cannot be silently erased",async()=>{
  const f=fixture(),d=await f.dialog(true);
  f.session.messages.push({study:{id:"new"}});
  await d.confirm.onclick();
  assert.equal(d.popup.open,true);
  assert.ok(d.all.some(n=>n.textContent?.includes("任务已更新")));
  assert.equal(f.plans.size,1);
});
test("M7 only a local TeX source with an exact digest may identify its cache directory",async()=>{
  for(const [mode,item,ok] of [["tex","local-"+"c".repeat(64),true],["pdf","local-"+"b".repeat(64),false],
      ["tex","local-"+"b".repeat(63),false],["tex","local-"+"b".repeat(64)+"/..",false]]){
    const f=fixture();
    Object.assign(f.info,{arxiv:undefined,mode,item});
    let calls=0;
    f.S.translationDirectory=(parent,id,file)=>{
      calls++;
      assert.equal(file.key,item);return "/mock/cache/one";
    };
    const d=await f.dialog();
    assert.equal(calls>0,ok);
    assert.equal(d.inputs.find(i=>i.name==="cache").disabled,!ok);
  }
});
test("a title, bare key, recovery or copied receipt cannot grant deletion rights",async()=>{
  for(const kind of ["legacy","reconciled","copy","reuse","source","linked"]){
    const f=fixture(),r=f.info.revisions[0];
    f.info.revisions.length=1;
    if(kind==="legacy")delete r.publication;
    if(kind==="reconciled")r.publication.proof="reconciled";
    if(kind==="reuse")f.info.reusedFrom="other";
    if(kind==="copy")r.reused=true;
    if(kind==="source")f.info.item=r.result;
    if(kind==="linked")f.pdfs[0].isStoredFileAttachment=()=>false;
    const d=await f.dialog();
    assert.equal(d.inputs.find(i=>i.name==="pdf").disabled,true,kind);
    await d.erase(["pdf"]);
    assert.deepEqual(f.trash,[]);
  }
});
test("content is checked only on confirmation and a changed file is skipped independently",async()=>{
  const f=fixture(),reads=[];
  f.pdfs[1].getField=()=>"renamed";
  f.io.computeHexDigest=file=>{reads.push(file);return file==="PDF00001"?"changed":file;};
  const d=await f.dialog();
  assert.deepEqual(reads,[]);
  assert.ok(!d.inputs.find(i=>i.name==="pdf").checked);
  await d.erase(["pdf"],true);
  assert.deepEqual(reads,["PDF00001","PDF00002"]);
  assert.deepEqual(f.trash,[2]);
  assert.ok(d.all.some(n=>n.textContent?.includes("内容已变化")));
});
function journal(f,publish=[]){
  const entries=new Map();
  let serial=0;
  f.Zotero.Utilities={randomString:()=>String(++serial)};
  f.S.store.intents=new (require("./core.cjs").Intents)({
    lookup:async id=>entries.get(id),
    pending:async kind=>kind==="publish"?publish:[...entries.values()].filter(e=>e.intent.kind===kind && !e.receipt).map(e=>e.intent)
  },async({entry})=>{
    if(f.fail=== (entry.receipt?"finish":"begin"))throw Error("disk full");
    entries.set(entry.intent.id,structuredClone(entry));
  });
  return entries;
}
test("references created during digest verification and pending imports are protected",async()=>{
  const f=fixture();
  const entries=journal(f,[{payload:{parent:f.info.parent,library:1,source:"PDF00002",known:["PDF00001"]}}]);
  const d=await f.dialog();
  f.io.computeHexDigest=file=>{
    f.sessions.push({id:"new",archived:true,messages:[{study:{library:1,item:file}}]});
    return file;
  };
  await d.erase(["pdf"],true);
  assert.equal(entries.size,1);
  assert.equal([...entries.values()][0].receipt.trashed,false);
  assert.deepEqual(f.trash,[]);
});
test("a failed trash intent leaves the item in place; recovery never repeats a host move",async()=>{
  const f=fixture(),entries=journal(f);
  f.fail="begin";
  await (await f.dialog()).erase(["pdf"],true);
  assert.deepEqual(f.trash,[]);
  f.fail="finish";
  f.Zotero.Items.trashTx=async([id])=>{
    assert.equal(entries.size,1);
    f.trash.push(id);
    f.pdfs[id-1].deleted=true;
  };
  await (await f.dialog()).erase(["pdf"],true);
  assert.deepEqual(f.trash,[1]);
  f.fail=null;
  await f.S.recoverTrash();
  assert.equal([...entries.values()][0].receipt.trashed,true);
  f.pdfs[0].deleted=false;
  await f.S.recoverTrash();
  assert.deepEqual(f.trash,[1]);
  assert.equal(f.pdfs[0].deleted,false);
});
