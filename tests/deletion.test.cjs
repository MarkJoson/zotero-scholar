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
    isPDFAttachment:()=>true,isStoredFileAttachment:()=>true,getField:()=>"中文译文 · V"+(i+1)}));
  const Zotero={Items:{getByLibraryAndKey:(_,key)=>pdfs.find(p=>p.key===key),trashTx:ids=>trash.push(...ids)},
    File:{pathToFile:f=>({isSymlink:()=>f.endsWith("012345678901234568")})}};
  new Function("Scholar","Zotero","PathUtils","IOUtils",code)(S,Zotero,
    {parent:path.dirname,join:path.join,filename:path.basename},io);
  async function dialog(){
    await S.confirmDeletion(ctx,{top:100,bottom:150,right:400},session,message);
    const popup=root.children.at(-1);
    const walk=n=>[n,...n.children.flatMap(walk)];
    const all=walk(popup),inputs=all.filter(n=>n.tag==="input"),confirm=all.find(n=>n.className==="zs-delete-confirm");
    assert.equal(confirm.disabled,false);
    return {inputs,async erase(){
      for(const input of inputs)input.checked=true;
      await confirm.onclick();
      assert.equal(popup.open,false,all.find(n=>n.textContent?.startsWith("任务"))?.textContent);
    }};
  }
  return {info,session,message,sessions,mirror,pdfs,trash,removed,purged,requests,files,cacheFile,plans,dialog};
}
test("deleting the original only clears resources exclusive to it, including older revisions",async()=>{
  const f=fixture();
  f.sessions.push({id:"branch",archived:true,messages:[{study:{...f.info,forkOwner:f.session.id,
    result:"PDF00001",revisions:[{result:"PDF00001"}]}}]});
  const d=await f.dialog();
  assert.equal(d.inputs.filter(x=>x.disabled).length,0);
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
  await d.erase();
  assert.deepEqual(f.trash,[]);
  assert.deepEqual(f.purged,["2310.09971v4"]);
});
