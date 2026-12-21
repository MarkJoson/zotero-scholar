(function(S){
"use strict";
const key=value=>typeof value==="string" && /^[A-Z0-9]{8}$/.test(value);
const remote=value=>typeof value==="string" && /^ses_[A-Za-z0-9_-]+$/.test(value);
const ids=obj=>[obj.remoteId,...(Array.isArray(obj.remoteIds)?obj.remoteIds:[])].filter(remote);
const managed=session=>session.backend==="opencode" && session.endpoint?.startsWith("managed:");
const sourceFile=/^(?:original\.pdf|source\.tar)(?:\.part|\.tmp)?$/;
const cacheFiles=/^(?:baseline(?:-[a-f0-9]{16})?\.(?:json|pdf)|(?:candidate|chinese|original)\.pdf|source\.tar|(?:layout|pages|quality|zh)\.json|edition-[A-Za-z0-9]{18}\.(?:json|pdf))(?:\.part|\.tmp)?$/;
function directory(info){
  if(info.kind!=="full" || !Number.isSafeInteger(info.library) || !key(info.parent))return;
  const local=info.mode==="tex" && !info.arxiv && typeof info.item==="string" && /^local-[a-f0-9]{64}$/.test(info.item);
  if(info.arxiv ? !/v\d+$/.test(info.arxiv) : !key(info.item) && !local)return;
  try{
    return S.translationDirectory({libraryID:info.library,key:info.parent},info.arxiv,{key:info.item});
  }catch{return;}
}
function attachment(info,r){
  const p=r.publication || (info.publication?.edition===r.edition?info.publication:null);
  if(info.kind!=="full" || info.reusedFrom || r.reused || !r.edition || !key(info.parent) ||
     !Number.isSafeInteger(info.library) || p?.proof!=="imported" || !p.sha256 || p.edition!==r.edition ||
     p.library!==info.library || p.parent!==info.parent || !key(r.result) || p.result!==r.result ||
     p.result===info.item || p.result===p.source || p.known?.includes(p.result))return;
  const pdf=Zotero.Items.getByLibraryAndKey(info.library,r.result);
  if(pdf && !pdf.deleted && pdf.isPDFAttachment() && pdf.parentItem?.key===info.parent &&
     !pdf.parentItem.deleted && pdf.libraryID===info.library && pdf.key===p.result && pdf.isStoredFileAttachment())
    return {pdf,sha256:p.sha256,edition:r.edition,taskId:info.id};
}
function results(info){
  return [info,...(info.revisions || [])].flatMap(r=>[r.result,r.publication?.result,
    ...(r.publication?.candidates || []),...(r.previousPublications || []).map(p=>p.result)]).filter(key);
}
function pendingUses(p,pdf){
  return p && p.library===pdf.libraryID && (p.source===pdf.key || p.result===pdf.key ||
    !p.result && p.parent===pdf.parentItem?.key && !p.known?.includes(pdf.key));
}
function resources(session,message){
  const receipts=(message?[message]:session.messages.filter(m=>m.study));
  const attachments=new Map(),caches=new Set(),remotes=new Set(!message && managed(session)?ids(session):[]);
  for(const m of receipts){
    const info=m.study;
    if(info.forkOwner)continue;
    const dir=directory(info);
    for(const r of info.revisions?.length?info.revisions:[info]){
      const entry=attachment(info,r);
      if(entry)attachments.set(entry.pdf.id,entry);
    }
    if(dir)caches.add(dir);
    for(const id of ids(info))remotes.add(id);
  }
  return {receipts,attachments,caches,remotes,studies:receipts.map(m=>m.study)};
}
// A task owns only its unshared resources. Archived sessions and fork
// snapshots still need their PDF and the exact cached edition they read.
function unshared(session,plan,pending=[]){
  const attachments=new Map(plan.attachments),caches=new Set(plan.caches),remotes=new Set(plan.remotes);
  const raw=new Set(plan.studies.filter(t=>!t.forkOwner && plan.caches.has(directory(t))).map(t=>t.arxiv).filter(Boolean));
  const target=new Set(plan.receipts);
  const mirrors=new Set(plan.studies.map(t=>t.repairBinding?.session).filter(Boolean));
  let shared=false;
  for(const {payload:p} of pending){
    for(const [id,{pdf}] of attachments)if(pendingUses(p,pdf)){
      attachments.delete(id);
      shared=true;
    }
    for(const t of plan.studies)if(t.library===p.library && t.parent===p.parent){
      if(caches.delete(directory(t)))shared=true;
      raw.delete(t.arxiv);
    }
  }
  for(const other of S.store.allSessions()){
    // The repair mirror belongs to this translation. The inverse is not true.
    if(other!==session && !mirrors.has(other.id) && managed(other)){
      for(const id of ids(other))if(remotes.delete(id))shared=true;
    }
    for(const m of other.messages){
      const t=m.study || (m.editionRef?.forkOwner && m.editionRef);
      if(!t || target.has(m))continue;
      if(caches.delete(directory(t)))shared=true;
      if(raw.delete(t.arxiv))shared=true;
      for(const id of ids(t))if(remotes.delete(id))shared=true;
      const used=new Set([...results(t),t.item,t.target]);
      for(const [id,{pdf}] of attachments)if(pdf.libraryID===t.library &&
          (used.has(pdf.key) || [t,...(t.revisions || [])].some(r=>pendingUses(r.publication,pdf)))){
        attachments.delete(id);
        shared=true;
      }
    }
  }
  return {attachments,caches,remotes,raw,shared};
}
// Only consider known generated files. Keep unrelated user files and the runtime.
const projectFolder=/^project-[a-zA-Z0-9]{18}$/;
async function cacheEntries(dir){
  const parent=PathUtils.parent(dir);
  for(const folder of [PathUtils.parent(parent),parent,dir]){
    if(!await IOUtils.exists(folder) || Zotero.File.pathToFile(folder).isSymlink())return [];
  }
  const files=(await IOUtils.getChildren(dir)).filter(f=>cacheFiles.test(PathUtils.filename(f)) ||
    projectFolder.test(PathUtils.filename(f)) && !Zotero.File.pathToFile(f).isSymlink());
  const cache=PathUtils.join(dir,"cache");
  if(await IOUtils.exists(cache) && !Zotero.File.pathToFile(cache).isSymlink()){
    for(const f of await IOUtils.getChildren(cache)){
      if(/^[a-f0-9]{64}\.json(?:\.tmp)?$/i.test(PathUtils.filename(f)))files.push(f);
    }
  }
  return files;
}
function unlinkRemote(id){
  for(const session of S.store.allSessions()){
    const clear=obj=>{
      if(obj.remoteId===id)obj.remoteId=null;
      if(obj.remoteIds?.includes(id))obj.remoteIds=obj.remoteIds.filter(v=>v!==id);
    };
    if(managed(session))clear(session);
    for(const m of session.messages)if(m.study)clear(m.study);
  }
  S.store.touch();
}
async function removeRemote(win,remotes,available){
  const spec=S.config().managed;
  if(!spec)throw Error("请先配置托管 OpenCode，或取消勾选 OpenCode 记录。");
  const signal=win.AbortSignal.timeout(45000);
  await S.withManaged(win,spec,signal,async local=>{
    const headers={Authorization:"Basic "+win.btoa("opencode:"+local.ocPassword)};
    for(const id of remotes){
      const url=local.ocURL+"/api/session/"+id;
      const request=method=>win.fetch(url,{method,headers,signal,redirect:"error",credentials:"omit"});
      const res=await request("GET");
      if(res.ok){
        const room=(await res.json()).data;
        if(room?.id!==id || room.time?.busy>(room.time?.idle || 0))
          throw Error("OpenCode 会话仍在运行或标识不符。");
        if(!available(id))continue;
        const deleted=await request("DELETE");
        if(!deleted.ok)throw Error("OpenCode 删除失败 · HTTP "+deleted.status);
      }else if(res.status!==404 || (await res.json()).sessionID!==id){
        throw Error("OpenCode 查询失败 · HTTP "+res.status);
      }
      unlinkRemote(id);
    }
  });
}
function checkTarget(ctx,session,message,plan){
  if(!S.store.liveProject(ctx.key).sessions.includes(session) ||
    (message && !session.messages.includes(message)))throw Error("记录已变更，请重新打开。");
  if(!message && session.messages.filter(m=>m.study).length!==plan.receipts.length ||
      plan.receipts.some((m,i)=>!session.messages.includes(m) || plan.studies[i]!==m.study))
    throw Error("任务已更新，请重新选择要删除的记录。");
  if(message?S.studyBusy(message):session.status==="running" || S.studyActive(session.id) || plan.receipts.some(m=>S.studyBusy(m)))
    throw Error("请先停止运行中的任务。");
  for(const other of S.store.allSessions()){
    if(other.status==="running" && ids(other).some(id=>plan.remotes.has(id)))throw Error("关联的 OpenCode 会话正在运行。");
  }
}
// TaskBook, batch rows, plans and external references use the owner ID.
// Retain that identity while discarding the transcript and its remote binding.
function retainTasks(session,owned){
  const taskIds=new Set(owned.map(m=>m.study.id));
  const messages=session.messages.filter(m=>owned.includes(m) || taskIds.has(m.batchNote));
  const totals={};
  for(const m of owned){
    for(const bucket of m.study.costs || []){
      for(const [kind,usage] of Object.entries(S.usage?.normalize(bucket.usage,false) || {})){
        const sum=totals[kind] ||= {};
        for(const [field,n] of Object.entries(usage))sum[field]=(sum[field] || 0)+n;
      }
    }
  }
  for(const [kind,row] of Object.entries(totals)){
    row.calls=Object.fromEntries(Object.entries(session.usage?.[kind]?.calls || {})
      .filter(([,call])=>taskIds.has(call.task)));
  }
  const {id,backend,effort}=session;
  const title="保留任务 · "+(owned.length===1?owned[0].study.title || owned[0].study.id:owned.length+" 项");
  for(const key of Object.keys(session))delete session[key];
  Object.assign(session,{id,title,backend,effort,messages,status:"idle",archived:false,draft:"",
    remoteId:null,remoteIds:[],endpoint:null});
  if(Object.keys(totals).length)session.usage=totals;
}
function conversationRemotes(session,owned){
  const retained=new Set(owned.flatMap(m=>ids(m.study)));
  return new Set(managed(session)?ids(session).filter(id=>!retained.has(id)):[]);
}
const pendingPublications=()=>S.store.intents?.pending("publish") || [];
// A crash after trashTx must never cause a restored attachment to be
// trashed again on startup. Only reconcile evidence of a completed move.
S.recoverTrash=async()=>{
  const db=S.store.intents;
  if(!db)return;
  for(const {id,payload:{library,key,parent}} of await db.pending("trash")){
    const item=Zotero.Items.getByLibraryAndKey(library,key);
    if(item?.deleted && item.parentItem?.key===parent)await db.finish(id,{key,trashed:true});
  }
};
async function erase(ctx,session,message,plan,checked){
  let pending=await pendingPublications();
  const skipped=[];
  const keep=!message && !checked.tasks?plan.receipts.filter(m=>!m.study.forkOwner):[];
  const cleanup=keep.length?{...plan,attachments:new Map(),caches:new Set(),
    remotes:conversationRemotes(session,keep),studies:[],receipts:[]}:plan;
  const available=()=>{
    checkTarget(ctx,session,message,plan);
    return unshared(session,cleanup,pending);
  };
  const selected=available();
  if(checked.oc && selected.remotes.size)
    await removeRemote(ctx.win,selected.remotes,id=>available().remotes.has(id));
  if(checked.pdf){
    for(const [id,{pdf}] of plan.unsharedAttachments)
      if(!selected.attachments.has(id))skipped.push(pdf.key+" 已被其他任务引用");
    for(const [id,{pdf,sha256,edition,taskId}] of selected.attachments){
      if(!plan.unsharedAttachments.has(id))continue;
      const db=S.store.intents;
      const payload={library:pdf.libraryID,parent:pdf.parentItem.key,key:pdf.key,edition,sha256};
      const entry=db && await db.begin({id:"trash/"+Zotero.Utilities.randomString(18),
        kind:"trash",owner:{sessionId:session.id,taskId},inputDigest:JSON.stringify(payload),payload});
      if(entry && entry.state!=="started"){skipped.push(pdf.key+" 已处理");continue;}
      const digest=await S.attachmentDigest(pdf);
      pending=await pendingPublications();
      const safe=available().attachments;
      const current=resources(session,message).attachments.get(id);
      const retained=!safe.has(id) || !current || current.pdf.key!==pdf.key || current.sha256!==sha256 || current.edition!==edition
        ?"已移动、被引用或发布记录已变更":!digest || digest!==sha256?"内容已变化或无法读取":null;
      if(retained)skipped.push(pdf.key+" "+retained);
      else{
        await Zotero.Items.trashTx([id]);
      }
      if(entry)await db.finish(entry.intent.id,{key:pdf.key,trashed:!retained});
    }
  }
  if(checked.cache || checked.raw)for(const dir of selected.caches){
    const files=await cacheEntries(dir);
    for(const f of files){
      const raw=sourceFile.test(PathUtils.filename(f));
      if(!(raw?checked.raw:checked.cache))continue;
      if(!available().caches.has(dir))break;
      await IOUtils.remove(f,{ignoreAbsent:true,recursive:projectFolder.test(PathUtils.filename(f))});
    }
  }
  if(checked.raw)for(const id of selected.raw){
    if(available().raw.has(id))await S.arxiv?.purge?.(id);
  }
  checkTarget(ctx,session,message,plan);
  if(message)session.messages.splice(session.messages.indexOf(message),1);
  else if(keep.length)retainTasks(session,keep);
  else if(!S.store.remove(ctx.key,session.id))throw Error("会话已变更，请重试。");
  for(const m of plan.receipts){
    if(keep.includes(m))continue;
    S.revisions?.forget?.(m);
    S.forgetStudy(m);
    S.store.book?.drop(m);
    S.store.plans?.().delete(session.id+"/"+m.study.id);
  }
  S.store.touch();
  S.refreshStudySessions();
  await S.store.flush();
  return skipped;
}
S.confirmDeletion=async(ctx,anchor,session,message)=>{
  const {win,root}=ctx,doc=win.document;
  const el=(tag,text,css)=>S.el(doc,tag,text,css);
  const pop=el("dialog","","position:fixed;inset:auto;margin:0;padding:14px;border-radius:13px;border:1px solid var(--zs-line-strong);box-shadow:var(--zs-shadow);background:var(--zs-panel);color:var(--zs-ink);font:13px/1.5 var(--zs-sans);max-height:calc(100vh - 16px);overflow:auto");
  pop.className="zs-delete-pop";
  const heading=message?"删除这条任务记录？":"删除整个会话？";
  pop.setAttribute("aria-label",heading);
  const title=message?.study.title || session.title;
  const subtitle=el("div",title,"white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--zs-muted);font-size:12px;margin:2px 0 10px");
  subtitle.title=title;
  const note=el("div",message?"保留其他消息。要一并清理哪些数据？":"会话、消息和草稿将删除。要一并清理哪些数据？","margin-bottom:6px");
  const options=el("div");
  const status=el("div","正在检查关联记录…","font-size:12px;margin-top:8px;color:var(--zs-muted)");
  status.setAttribute("role","status");
  const actions=el("div","","margin-top:12px;display:flex;justify-content:flex-end;gap:8px");
  const cancel=el("button","取消");
  const confirm=el("button","确认删除","background:var(--zs-danger);color:white;padding:6px 12px");
  confirm.className="zs-delete-confirm";
  confirm.disabled=true;
  actions.append(cancel,confirm);
  pop.append(el("style",".zs-delete-pop::backdrop{background:transparent}"),el("strong",heading),subtitle,note,options,status,actions);
  root.append(pop);
  const box=root.getBoundingClientRect();
  pop.style.width=Math.min(324,box.width-12,win.innerWidth-16)+"px";
  const position=()=>{
    const height=pop.offsetHeight;
    pop.style.left=Math.max(8,Math.min(win.innerWidth-pop.offsetWidth-8,Math.max(box.left+6,anchor.right-pop.offsetWidth)))+"px";
    const above=anchor.top-6-height;
    pop.style.top=Math.max(8,anchor.bottom+6+height<=win.innerHeight-8?anchor.bottom+6:above>=8?above:win.innerHeight-height-8)+"px";
  };
  pop.onclose=()=>pop.remove();
  cancel.onclick=()=>pop.close();
  pop.oncancel=e=>{if(cancel.disabled)e.preventDefault();};
  pop.onpointerdown=e=>{
    const rect=pop.getBoundingClientRect();
    if(!cancel.disabled && (e.clientX<rect.left || e.clientX>rect.right || e.clientY<rect.top || e.clientY>rect.bottom))pop.close();
  };
  pop.showModal();
  position();
  const inputs={};
  function option(name,label,count,detail,unavailable="无关联"){
    const row=el("label","","display:flex;align-items:flex-start;gap:8px;padding:6px 0;cursor:"+(count?"pointer":"default")+";opacity:"+(count?1:.62));
    const input=inputs[name]=el("input","","accent-color:var(--zs-danger);margin:3px 0 0");
    input.type="checkbox";input.name=name;input.disabled=!count;
    const text=el("div",label+" · "+(count || unavailable));
    if(count)text.append(el("div",detail,"font-size:11.5px;color:var(--zs-muted)"));
    row.append(input,text);options.append(row);
  }
  const error=e=>{status.textContent=e.message || String(e);status.style.color="var(--zs-danger)";position();};
  try{
    const plan=resources(session,message);
    let unreadable=false,translations=0,originals=0;
    const {shared,attachments,caches,remotes}=unshared(session,plan,await pendingPublications());
    for(const dir of plan.caches){
      if(!caches.has(dir))continue;
      try{
        const files=await cacheEntries(dir);
        if(!files.length)plan.caches.delete(dir);
        if(files.some(f=>sourceFile.test(PathUtils.filename(f))))originals++;
        if(files.some(f=>!sourceFile.test(PathUtils.filename(f))))translations++;
      }
      catch{unreadable=true;plan.caches.delete(dir);}
    }
    if(!pop.open)return;
    const owned=plan.receipts.filter(m=>!m.study.forkOwner);
    const taskIds=new Set(owned.map(m=>m.study.id));
    if(!message && owned.length){
      note.textContent="删除对话内容与草稿。默认保留任务、计划和成果，可从项目任务列表打开。";
      option("tasks","同时删除关联任务",owned.length,"勾选后可另选清理译文附件、缓存和任务的 OpenCode 记录");
    }
    if(owned.length){
      const references=S.store.allSessions().filter(other=>other!==session && other.messages.some(m=>
        taskIds.has(m.study?.id) || taskIds.has(m.editionRef?.id) || taskIds.has(m.revisionRef?.id) ||
        taskIds.has(m.parentTask) || taskIds.has(m.study?.batchParent)));
      if(references.length)options.append(el("div","引用会话 · "+references.map(s=>s.title || s.id).join("、")));
      const outputs=new Set(owned.flatMap(m=>results(m.study)));
      if(outputs.size)options.append(el("div","关联译稿 · "+[...outputs].join("、")));
    }
    plan.unsharedAttachments=attachments;
    const sharedCache=caches.size<plan.caches.size?"共享，保留":undefined;
    option("pdf","译文附件",attachments.size,"中文 PDF 及其批注移入 Zotero 回收站，保留原文",
      plan.studies.some(t=>results(t).length)?"保留现有附件":undefined);
    option("cache","翻译缓存",translations,"清除译稿、编译文件和翻译进度，保留原文和源码",sharedCache);
    option("raw","arXiv 原文与源码",originals,"清除本条目和同版本的共享下载缓存，其他条目的副本保留",sharedCache);
    option("oc","OpenCode 记录",remotes.size,"永久删除关联的托管会话，保留其他会话的本地消息",plan.remotes.size?"共享，保留":undefined);
    if(inputs.tasks){
      const ownRemotes=[...conversationRemotes(session,owned)].filter(id=>remotes.has(id));
      const availability={pdf:attachments.size,cache:translations,raw:originals,oc:remotes.size};
      inputs.tasks.onchange=()=>{
        for(const [name,count] of Object.entries(availability)){
          const input=inputs[name];
          input.disabled=inputs.tasks.checked?!count:name!=="oc" || !ownRemotes.length;
          if(input.disabled || name==="oc")input.checked=false;
        }
      };
      inputs.tasks.onchange();
    }
    status.textContent=shared?"其他任务也使用这些数据。勾选后仅清理未共享的资源，保留仍被引用的附件、缓存和会话。":"不勾选则仅删除本地"+(message?"任务记录。":"会话。");
    if(unreadable)status.append("无法读取的缓存将保留。");
    confirm.disabled=false;
    position();
    confirm.onclick=async()=>{
      if(confirm.disabled)return;
      confirm.disabled=cancel.disabled=true;
      confirm.textContent="正在删除…";
      const checked={};
      for(const [name,input] of Object.entries(inputs)){checked[name]=!input.disabled && !!input.checked;input.disabled=true;}
      try{
        const skipped=await erase(ctx,session,message,plan,checked);
        if(!skipped.length)pop.close();
        else{
          cancel.disabled=false;cancel.textContent="关闭";confirm.hidden=true;
          status.textContent="记录已删除。以下附件已保留："+skipped.join("；");
          position();
        }
      }
      catch(e){
        cancel.disabled=false;cancel.textContent="关闭";
        confirm.hidden=true;
        error(e);
      }
    };
  }catch(e){error(e);}
};
})(Scholar);
