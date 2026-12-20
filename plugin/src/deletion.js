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
  if(info.arxiv ? !/v\d+$/.test(info.arxiv) : !key(info.item))return;
  try{
    return S.translationDirectory({libraryID:info.library,key:info.parent},info.arxiv,{key:info.item});
  }catch{return;}
}
function attachment(info){
  if(info.kind!=="full" || !key(info.result) || !key(info.parent) || !Number.isSafeInteger(info.library))return;
  const pdf=Zotero.Items.getByLibraryAndKey(info.library,info.result);
  if(pdf && !pdf.deleted && pdf.isPDFAttachment() && pdf.parentItem?.key===info.parent &&
    pdf.key!==info.item && pdf.isStoredFileAttachment() && pdf.getField("title").startsWith("中文译文 · "))return pdf;
}
function resources(session,message){
  const receipts=(message?[message]:session.messages.filter(m=>m.study));
  const attachments=new Map(),caches=new Set(),remotes=new Set(!message && managed(session)?ids(session):[]);
  for(const m of receipts){
    const info=m.study;
    const pdf=attachment(info),dir=directory(info);
    if(pdf)attachments.set(pdf.id,pdf);
    if(dir)caches.add(dir);
    for(const id of ids(info))remotes.add(id);
  }
  return {receipts,attachments,caches,remotes};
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
async function removeRemote(win,remotes){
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
  if(message?S.studyBusy(message):session.status==="running" || S.studyActive(session.id))
    throw Error("请先停止运行中的任务。");
  for(const other of S.store.allSessions()){
    if(other.status==="running" && ids(other).some(id=>plan.remotes.has(id)))throw Error("关联的 OpenCode 会话正在运行。");
    for(const m of other.messages){
      if(!m.study || !S.studyBusy(m))continue;
      if(plan.caches.has(directory(m.study)) || ids(m.study).some(id=>plan.remotes.has(id)) ||
        (plan.attachments.size && plan.attachments.has(attachment(m.study)?.id)))
        throw Error("关联任务还在运行，请稍后清理。");
    }
  }
}
async function erase(ctx,session,message,plan,checked){
  const selected={caches:checked.cache || checked.raw?plan.caches:new Set(),remotes:checked.oc?plan.remotes:new Set(),
    attachments:checked.pdf?plan.attachments:new Map()};
  checkTarget(ctx,session,message,selected);
  if(selected.remotes.size)await removeRemote(ctx.win,selected.remotes);
  checkTarget(ctx,session,message,selected);
  if(checked.pdf){
    const current=resources(session,message).attachments;
    const trash=[...plan.attachments.keys()].filter(id=>current.has(id));
    if(trash.length){
      await Zotero.Items.trashTx(trash);
      const removed=new Set(trash.map(id=>{
        const pdf=plan.attachments.get(id);
        return pdf.libraryID+":"+pdf.key;
      }));
      for(const other of S.store.allSessions())for(const m of other.messages){
        const info=m.study;
        if(!info?.result || !removed.has(info.library+":"+info.result))continue;
        S.forgetStudy(m);
        delete info.result;
        info.status="附件已移除";
        info.caption="中文 PDF 已移入回收站。";
        S.store.touch();
      }
    }
  }
  for(const dir of selected.caches){
    const files=await cacheEntries(dir);
    checkTarget(ctx,session,message,selected);
    for(const f of files){
      const raw=sourceFile.test(PathUtils.filename(f));
      if(raw?checked.raw:checked.cache)await IOUtils.remove(f,{ignoreAbsent:true,recursive:projectFolder.test(PathUtils.filename(f))});
    }
  }
  if(checked.raw){
    const ids=new Set(plan.receipts.filter(m=>selected.caches.has(directory(m.study)))
      .map(m=>m.study.arxiv).filter(Boolean));
    for(const id of ids)await S.arxiv?.purge?.(id);
  }
  checkTarget(ctx,session,message,selected);
  if(message)session.messages.splice(session.messages.indexOf(message),1);
  else if(!S.store.remove(ctx.key,session.id))throw Error("会话已变更，请重试。");
  for(const m of plan.receipts)S.forgetStudy(m);
  S.store.touch();
  S.refreshStudySessions();
  await S.store.flush();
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
  function option(name,label,count,detail){
    const row=el("label","","display:flex;align-items:flex-start;gap:8px;padding:6px 0;cursor:"+(count?"pointer":"default")+";opacity:"+(count?1:.62));
    const input=inputs[name]=el("input","","accent-color:var(--zs-danger);margin:3px 0 0");
    input.type="checkbox";input.name=name;input.disabled=!count;
    const text=el("div",label+(count?" · "+count:" · 无关联"));
    if(count)text.append(el("div",detail,"font-size:11.5px;color:var(--zs-muted)"));
    row.append(input,text);options.append(row);
  }
  const error=e=>{status.textContent=e.message || String(e);status.style.color="var(--zs-danger)";position();};
  try{
    const plan=resources(session,message);
    let unreadable=false,translations=0,originals=0;
    for(const dir of plan.caches){
      try{
        const files=await cacheEntries(dir);
        if(!files.length)plan.caches.delete(dir);
        if(files.some(f=>sourceFile.test(PathUtils.filename(f))))originals++;
        if(files.some(f=>!sourceFile.test(PathUtils.filename(f))))translations++;
      }
      catch{unreadable=true;plan.caches.delete(dir);}
    }
    if(!pop.open)return;
    option("pdf","译文附件",plan.attachments.size,"中文 PDF 及其批注移入 Zotero 回收站，保留原文");
    option("cache","翻译缓存",translations,"清除译稿、编译文件和翻译进度，保留原文和源码");
    option("raw","arXiv 原文与源码",originals,"清除本条目和同版本的共享下载缓存，其他条目的副本保留");
    option("oc","OpenCode 记录",plan.remotes.size,"永久删除关联的托管会话，保留其他会话的本地消息");
    const target=new Set(plan.receipts);
    const shared=S.store.allSessions().some(other=>other.messages.some(m=>m.study &&
      !target.has(m) && (plan.caches.has(directory(m.study)) ||
        (plan.attachments.size && plan.attachments.has(attachment(m.study)?.id)) || ids(m.study).some(id=>plan.remotes.has(id)))));
    status.textContent=shared?"其他任务也使用这些数据。勾选清理会同时影响它们。":"不勾选则仅删除本地"+(message?"任务记录。":"会话。");
    if(unreadable)status.append("无法读取的缓存将保留。");
    confirm.disabled=false;
    position();
    confirm.onclick=async()=>{
      if(confirm.disabled)return;
      confirm.disabled=cancel.disabled=true;
      confirm.textContent="正在删除…";
      const checked={};
      for(const [name,input] of Object.entries(inputs)){checked[name]=input.checked;input.disabled=true;}
      try{await erase(ctx,session,message,plan,checked);pop.close();}
      catch(e){
        cancel.disabled=false;cancel.textContent="关闭";
        confirm.hidden=true;
        error(e);
      }
    };
  }catch(e){error(e);}
};
})(Scholar);
