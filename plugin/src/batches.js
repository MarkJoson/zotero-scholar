// The batch holds stable pointers to ordinary task receipts. A child owns
// its own project session, plan, costs, attachments and resume checkpoint.
(function(S){
"use strict";
const groups=()=>S.lab.data("batches").groups ||= [];
const library=ctx=>ctx.libraryID || ctx.parent?.libraryID;
const uid=()=>Zotero.Utilities.randomString(18);
const get=(lib,key)=>Zotero.Items.getByLibraryAndKey(lib,key);
// The scheduler knows only IDs and reservations. This adapter owns live
// callbacks, while the task record remains the durable control target.
const active=new Map(),saving=new Set(),waiting=new Map(),admissions=new WeakMap(),staged=new WeakMap();
const scheduler=new S.core.PaperScheduler((id,lease)=>{
  const token=waiting.get(id);
  waiting.delete(id);
  token.lease=lease;
  if(token.row)token.row.state="running";
  token.grant();
});
let recovery;
const reserved=row=>[...active.keys(),...saving].some(t=>t.key===row.key && t.library===row.library);
const queued=row=>scheduler.queued(active.get(row)?.id || row.job);
const resource=(library,parent)=>JSON.stringify([library,parent]);
function enqueue(token,grant,abort){
  token.grant=grant;token.abort=abort;
  if(token.row)token.row.state="queued";
  waiting.set(token.id,token);
  scheduler.enqueue(token.id,token.row?.priority || 0,token.resource);
}
function withdraw(token){
  if(!token || waiting.get(token.id)!==token)return;
  waiting.delete(token.id);
  scheduler.withdraw(token.id);
  token.abort?.();
}
function releaseSeat(token){
  if(!token)return;
  withdraw(token);
  if(token.lease)scheduler.release(token.id,token.lease);
  delete token.lease;
}
function waitForSeat(job,token,run,interrupted){
  job.queued=true;
  const stop=()=>withdraw(token);
  job.signal.addEventListener("abort",stop,{once:true});
  const clear=()=>{
    job.signal.removeEventListener("abort",stop);
    delete job.queued;
  };
  enqueue(token,()=>{clear();run();},()=>{clear();interrupted?.();});
}
function acquire(job){
  const existing=active.get(job.batchRow);
  if(existing?.lease){
    admissions.set(job,existing);
    return;
  }
  if(job.kind!=="full")return;
  const row=S.batches.publicationRow(job.thread,job.message.study);
  const token={id:job.id,row,job,resource:resource(job.ctx.parent.libraryID,job.ctx.parent.key)};
  admissions.set(job,token);
  if(row){
    // A direct retry can replace an undelivered batch reservation, or
    // run in the microtask between job.done and the batch finalizer.
    const prior=active.get(row);
    if(prior && prior.id===job.id)releaseSeat(prior);
    active.set(row,token);
    staged.delete(row);
    delete row.error;
  }
  let wake;
  const ready=new Promise(resolve=>{wake=resolve;});
  waitForSeat(job,token,wake,wake);
  if(job.queued)return ready;
}
function paused(job){
  const token=admissions.get(job);
  if(!token)return;
  if(token.row)token.row.state="paused";
  if(job.translation?.active || job.pauseRequested && !job.resume)return;
  if(token.lease)scheduler.suspend(token.id,token.lease);
}
function resume(job,run){
  if(job.signal.aborted || job.queued)return;
  const token=admissions.get(job);
  if(!token || scheduler.owns(token.id,token.lease)){
    if(token?.row)token.row.state="running";
    return run();
  }
  waitForSeat(job,token,run);
}
function cancel(job){
  const token=admissions.get(job);
  if(!token)return;
  withdraw(token);
  if(token.row)token.row.state="cancelled";
}
async function waitForDecision(job,decision){
  const token=admissions.get(job);
  if(!token?.lease || !scheduler.suspend(token.id,token.lease))return decision;
  job.awaitingDecision=true;
  if(token.row)token.row.state="waiting";
  try{await decision;}finally{delete job.awaitingDecision;}
  if(!job.signal.aborted)await new Promise(resolve=>{
    waitForSeat(job,token,resolve,resolve);
    job.notify();
  });
}
function release(job,win){
  const token=admissions.get(job);
  admissions.delete(job);
  if(!token || token.batch)return;
  const {row}=token;
  if(row && active.get(row)===token){
    active.delete(row);
    row.state=job.signal.aborted?"cancelled":job.error?"waiting":"done";
  }
  releaseSeat(token);
  if(!job.signal.aborted && !job.error)adopted({win},job.thread,job.message);
}
S.paperQueue={acquire,paused,resume,cancel,waitForDecision,release};
function refresh(){
  S.store.touch();
  S.refreshStudySessions?.();
}
function find(row){
  if(!row.session)return {};
  const session=S.store.taskEntry?.(row.job)?.session || S.store.liveProject(row.project)?.sessions.find(s=>s.id===row.session);
  const message=session?.messages.find(m=>m.study?.id===row.job && !m.study.forkOwner);
  if(!message || message.study.library!==row.library || message.study.parent!==row.key)return {};
  return {session,message,info:message.study,job:S.studyJob(message)};
}
function accepted(info){
  if(!info || !info.result || info.failed || info.waitingReason==="adoption")return;
  const revision=S.revisions.adopted(info);
  if(info.revisions?.length && (!revision || revision.result!==info.result))return;
  const pdf=S.revisions.attachment(info,revision || info);
  if(pdf)return {pdf,version:JSON.stringify([pdf.key,revision?.edition || info.edition])};
}
// Re-read the upstream receipt before applying a preview. Recompiling or
// switching to an older adopted edition must not retarget a pending write.
function validate(session,message){
  const parent=message?.batchNote || message?.study?.batchParent;
  if(!parent)return;
  const version=message.batchNote?message.version:message.study.batchVersion;
  const source=session?.messages.find(m=>m.study?.id===parent && m.study.kind==="full" && !m.study.forkOwner);
  const output=accepted(source?.study);
  if(!output || output.version!==version || !session.messages.includes(message) ||
     message.study?.item && message.study.item!==output.pdf.key)
    throw Error("已换版，请更新预览");
}
function needs(row,group){
  if(!group.note && !group.margin)return false;
  const output=accepted(find(row).info);
  return !!output && (output.version!==row.version || group.note && !row.note || group.margin && !row.margin);
}
function status(row,group){
  if(row.state==="cancelled" && !find(row).job?.running)return "已取消";
  if(row.state==="paused"){
    const live=active.get(row)?.job;
    return live?.translation?.active || live?.pauseRequested && !live.resume?"暂停中":"已暂停";
  }
  if(queued(row))return "排队中";
  const {job,info}=find(row);
  if(row.session && !info)return "任务已移除";
  if(job?.running)return S.tasks.taskStatus(job);
  if(active.has(row))return row.phase || "执行中";
  if(row.error && !info?.result)return "等待处理";
  if(needs(row,group))return "预览待更新";
  if(info?.result && !accepted(info))return "请核对附件版本";
  if(info?.result)return "已入库";
  return info?.status || "待恢复";
}
function taskRows(ctx){
  const out=[];
  for(const [project,entry] of S.store.entries()){
    for(const t of S.taskHub.rows(entry)){
      const info=t.message.study;
      if(info.library!==library(ctx))continue;
      out.push({...t,project,id:info.id});
    }
  }
  return out.sort((a,b)=>Number(b.active)-Number(a.active) ||
    (b.message.study.startedAt || 0)-(a.message.study.startedAt || 0));
}
function candidates(ctx,selected){
  const lib=library(ctx);
  const values=selected || (ctx.libraryID?S.targets(ctx):[ctx.parent]);
  const unique=new Set(values.map(t=>t.key));
  const rows=[],skipped=[];
  for(const k of unique){
    const parent=get(lib,k);
    const arxiv=parent && !parent.deleted && parent.libraryID===lib && parent.isRegularItem() && S.arxivID(parent);
    if(!arxiv){skipped.push(k);continue;}
    rows.push({key:k,library:lib,arxiv,title:parent.getField("title") || k});
  }
  return {rows,skipped};
}
async function estimate(ctx,selected){
  const result=candidates(ctx,selected);
  const batch={...ctx,deliveryDigests:new Map()};
  for(const row of result.rows){
    try{
      row.estimate=await S.capacity.estimate(batch,get(row.library,row.key),row.arxiv);
    }catch{
      row.estimate={requests:null,cached:null,basis:"尚未取得本地缓存信息"};
    }
  }
  return result;
}
function cost(info){
  const rows=info?.costs || [];
  let total=0,missing=0,reported=0;
  const phases=rows.map(bucket=>{
    let tokens=0,unknown=0,calls=0;
    for(const u of Object.values(bucket.usage || {})){
      tokens+=u.total || 0;unknown+=u.missing || 0;calls+=u.reported || 0;
    }
    total+=tokens;missing+=unknown;reported+=calls;
    return {phase:bucket.phase,round:bucket.round,tokens,unknown,calls};
  });
  return {total,missing,reported,phases};
}
function account(group){
  const jobs=new Set(),sum={total:0,missing:0,reported:0};
  for(const row of group.rows){
    const {session,info}=find(row);
    if(!info)continue;
    for(const message of session.messages){
      const t=message.study;
      if(!t || t.forkOwner || jobs.has(t.id) || t!==info && t.batchParent!==row.job)continue;
      jobs.add(t.id);
      const value=cost(t);
      for(const k of Object.keys(sum))sum[k]+=value[k];
    }
  }
  return sum;
}
function binding(ctx,group){
  if(!group || group.library!==library(ctx))throw Error("请回到批次所属文库。");
}
function checkPaper(row){
  const parent=get(row.library,row.key);
  if(!parent || parent.deleted || !parent.isRegularItem() || parent.libraryID!==row.library ||
     S.arxivID(parent)!==row.arxiv)throw Error("原条目或 arXiv 版本已变化，请核对后重新提交。");
  return parent;
}
async function preview(ctx,output){
  const {pdf}=output;
  const modified=await pdf.attachmentModificationTime;
  const rows=await S.pdfParagraphs({...ctx,item:pdf},pdf,0);
  if(!rows.length || !modified || modified!==await pdf.attachmentModificationTime)
    throw Error("首页暂无可核对的文字，或附件已更新。");
  const p=rows.find(r=>r.text.length>=60) || rows[0];
  const ref={attachmentKey:pdf.key,attachmentID:pdf.id,parentID:ctx.parent.id,
    pageIndex:p.pageIndex,title:ctx.title,modified};
  const token="["+pdf.key+":"+(p.pageIndex+1)+"]";
  return {text:"# "+ctx.title+"\n\n首页摘录\n"+p.text.slice(0,600)+" "+token,ref,token};
}
async function publishPreview(row){
  const {session,info}=find(row),output=accepted(info);
  if(!output || row.version!==output.version)throw Error("译稿已变化，请先更新预览。");
  const old=session.messages.findLast(m=>m.batchNote===row.job && m.version===row.version);
  if(old && (S.changeAvailable(old.changes[0]) || old.changes[0].status==="applied"))return;
  const {text,ref,token}=row.note;
  if(ref.attachmentKey!==output.pdf.key || ref.modified!==await output.pdf.attachmentModificationTime ||
      accepted(find(row).info)?.version!==row.version)
    throw Error("译稿已变化，请先更新预览。");
  const card=S.planChange(row.library,"propose_note",{action:"create",path:"papers/"+row.key+"/",text},
    new Map(),new Map([[token,ref]]));
  session.messages.push({role:"assistant",local:true,batchNote:row.job,version:row.version,text:"译稿笔记预览",changes:[card]});
  refresh();
}
async function execute(group,row,win,token){
  const parent=checkPaper(row);
  const {session,message,info}=find(row);
  const ctx={win,batchRow:row,key:row.project,parent,title:row.title,session,...(row.project.startsWith("library:")?{libraryID:row.library}:{})};
  if(row.session && (!info || session.archived))throw Error("原会话已删除或归档。");
  if(info && S.studyBusy(message))throw Error("该任务正在执行。");
  let task=message;
  if(!info?.result){
    let job;
    if(staged.has(row)){
      const operation=staged.get(row);
      staged.delete(row);
      job=operation.job;
      operation.dispatch();
    }else if(info){
      if(info.waitingReason==="adoption" || info.stages?.some(s=>s.state==="choice"))throw Error("请打开原会话选择主文件或采用版本。");
      job=S.retryStudy(ctx,session,message,info.stage,{resume:true});
    }else{
      const thread=S.store.createLive(row.project,group.backend,group.effort,false);
      thread.title="批量翻译 · "+row.title.slice(0,42);
      ctx.session=ctx.translationSession=thread;
      job=S.startStudy(ctx,"full",{mode:"tex",arxiv:row.arxiv,repair:group.repair,instruction:group.instruction});
      row.session=thread.id;row.job=job.id;
    }
    task=job.message;token.job=job;admissions.set(job,token);
    if(row.priority)S.capacity.prioritize(job.id);
    refresh();
    await job.done;
    if(job.error)throw Error(job.error);
    // The upstream task has ended. Continue previews in a separate dispatch.
    token.followUp=needs(row,group);
    if(token.followUp)return;
  }
  const valid=()=>!scheduler.closed && active.get(row)===token && row.state==="running" &&
    !ctx.session.archived && ctx.session.messages.includes(task);
  if(!valid())return;
  const output=accepted(task.study);
  if(!output){row.state="waiting";return;}
  if(output.version!==row.version){
    // A user may re-adopt an earlier edition. Reuse that edition's receipts.
    const history=row.previews ||= [];
    if(row.version){
      const saved=history.find(t=>t.version===row.version) || {};
      if(!saved.version)history.push(saved);
      Object.assign(saved,{version:row.version,note:row.note,margin:row.margin});
    }
    const prior=history.find(t=>t.version===output.version);
    row.version=output.version;row.note=prior?.note;row.margin=prior?.margin;
  }
  const stillCurrent=()=>valid() && accepted(task.study)?.version===row.version;
  if(group.note && !row.note){
    row.phase="准备笔记预览";refresh();
    const note=await preview(ctx,output);
    if(!stillCurrent())return;
    row.note=note;
  }
  if(group.margin && !row.margin && stillCurrent()){
    row.phase="生成旁注预览";refresh();
    const job=S.startStudy({...ctx,item:output.pdf},"margin",{scope:"all"});
    token.job=job;admissions.set(job,token);
    job.message.study.batchParent=row.job;
    job.message.study.batchVersion=row.version;
    row.margin=job.id;
    refresh();
    await job.done;
    if(job.error)throw Error("旁注未完成，请在原会话继续。"+job.error);
  }
  if(valid())row.state="done";
}
function schedule(group,rows,win){
  for(const row of rows){
    const isPreview=!!find(row).info?.result;
    const token={batch:true,id:isPreview?"preview/"+row.job:row.job || row.id,
      resource:isPreview?undefined:resource(row.library,row.key),row};
    active.set(row,token);
    enqueue(token,()=>{
      row.phase=isPreview?"准备预览":"准备翻译";delete row.error;
      token.done=execute(group,row,win,token).catch(e=>{
        if(row.state!=="cancelled"){row.error=e.message;row.state="waiting";}
      }).finally(()=>{
        if(active.get(row)!==token){
          releaseSeat(token);
          return;
        }
        active.delete(row);delete row.phase;
        releaseSeat(token);
        if(scheduler.closed)return;
        if(token.followUp && row.state!=="cancelled")schedule(group,[row],win);
        refresh();
      });
    },()=>{if(!token.job && active.get(row)===token)active.delete(row);});
  }
}
function adopted(ctx,session,message){
  for(const group of groups()){
    const row=group.rows.find(r=>r.session===session.id && r.job===message.study.id);
    if(!row || scheduler.closed || reserved(row) || !needs(row,group))continue;
    schedule(group,[row],ctx.win);refresh();
  }
}
const operations=new S.core.Operations();
async function acceptBatch(ctx,origin,plan,opts){
  const lib=library(ctx),requestId=opts.request || opts.requestId || uid();
  const bound=S.core.bindRequest("batch",{libraryID:lib},{...opts,rows:plan.rows,skipped:plan.skipped});
  const rows=bound.target.rows.map((row,i)=>({...row,title:plan.rows[i].title,estimate:plan.rows[i].estimate}));
  const {params}=bound,backend=params.backend ?? origin.backend,effort=params.effort ?? origin.effort;
  const repair=!!S.config().managed && params.repair;
  const receipt=await operations.submit({origin:["library",lib],requestId,...bound},{
    store:S.store,digest:text=>S.studyAPI.fingerprint(ctx.win,text),
    prepare(operationId){
      if(!rows.length)throw Error("请在文库选中带 arXiv 编号的文献。");
      if(!Zotero.Libraries.get(lib)?.filesEditable)throw Error("当前文库不能添加附件。");
      const keys=new Set();
      for(const row of rows){
        if(row.library!==lib)throw Error("文库已切换，请重新选择文献。");
        checkPaper(row);
        if(reserved(row) || keys.has(row.key))throw Error(row.title+" 已在队列中。");
        keys.add(row.key);
        Object.assign(row,{id:uid(),project:ctx.libraryID?ctx.key:lib+":"+row.key,state:"queued"});
      }
      const group={id:uid(),library:lib,created:Date.now(),rows,skipped:bound.target.skipped,...params,backend,effort,repair};
      for(const row of rows)saving.add(row);
      return {
        value:{operationId,batchId:group.id},
        apply(){
          groups().unshift(group);
          // Reserve every child and its plan in the batch transaction. No
          // execution starts until the operation receipt has committed.
          if(!S.store.stageSession)return;
          for(const row of rows){
            const parent=checkPaper(row);
            const operation={newSession:S.store.stageSession(row.project,backend,effort,false)};
            const thread=operation.newSession.session;
            thread.title="批量翻译 · "+row.title.slice(0,42);
            const job=S.startStudy({win:ctx.win,batchRow:row,key:row.project,parent,title:row.title,
              session:thread,translationSession:thread,operation},"full",
              {mode:"tex",arxiv:row.arxiv,repair,instruction:group.instruction});
            staged.set(row,operation);
            row.session=thread.id;row.job=job.id;
            Object.assign(job.message.study,{status:"排队中",batchId:group.id,queueState:"queued"});
            operation.apply();
          }
        },
        rollback(){
          for(const row of [...rows].reverse()){
            staged.get(row)?.rollback();
            staged.delete(row);
          }
          const index=groups().indexOf(group);
          if(index>=0)groups().splice(index,1);
        },
        release(){for(const row of rows)saving.delete(row);},
        dispatch(){
          if(!scheduler.closed){schedule(group,rows,ctx.win);refresh();}
        }
      };
    }
  });
  const group=groups().find(g=>g.id===receipt.batchId);
  if(!group)throw Error("原批次已移除。");
  return {group,receipt};
}
async function submit(ctx,origin,plan,opts={}){
  return (await acceptBatch(ctx,origin,plan,opts)).group;
}
function control(ctx,group,row,action){
  binding(ctx,group);
  if(!group.rows.includes(row))throw Error("批次条目已变化。");
  if(saving.has(row))throw Error("正在保存批次，请稍后操作。");
  const token=active.get(row),live=token?.job;
  if(action==="priority"){
    row.priority=Date.now();
    if(live?.running)S.capacity.prioritize(live.id);
    if(token)scheduler.prioritize(token.id,row.priority);
  }else if(action==="cancel"){
    if(live?.running)S.tasks.control(live,"stop");
    withdraw(token);row.state="cancelled";
    if(staged.has(row)){
      staged.delete(row);
      const {info}=find(row);
      if(info)Object.assign(info,{status:"已停止",queueState:"cancelled"});
    }
  }else if(action==="pause"){
    if(live?.running){
      if(live.queued)throw Error("此项已在等待继续。");
      S.tasks.control(live,"pause");
      paused(live);
    }
    else if(!queued(row))throw Error("此项暂不可暂停。");
    else {
      withdraw(token);
      row.state="paused";
      const {info}=find(row);
      if(info && staged.has(row))Object.assign(info,{status:"已暂停",queueState:"paused"});
    }
  }else if(action==="resume"){
    if(live?.running && row.state==="paused"){
      // The task controller acquires the seat exactly once before resuming.
      if(live.planResume || live.resume || live.pauseRequested)S.tasks.control(live,"resume");
      else resume(live,()=>S.tasks.control(live,"resume"));
    }
    else if(!token && !queued(row)){
      if(reserved(row))
        throw Error("这篇文献已有任务排队。");
      if(find(row).info?.result && !needs(row,group))throw Error("译稿已入库，无需重试。");
      schedule(group,[row],ctx.win);
    }else throw Error("此项仍在执行。");
  }else throw Error("未知队列操作。");
  refresh();
}

// Restart reconciles writes only. An empty inventory diff never triggers import.
async function recover(){
  const slot=(session,id)=>JSON.stringify([session,id]);
  const rows=new Map(),pending=new Map();
  for(const group of groups())for(const row of group.rows)rows.set(slot(row.session,row.job),row);
  for(const {owner,payload} of await S.store.intents?.pending("publish") || []){
    const key=slot(owner.sessionId,owner.taskId);
    if(!pending.has(key))pending.set(key,[]);
    pending.get(key).push(payload);
  }
  for(const session of (S.store.taskOwners?.() || S.store.allSessions()))for(const message of session.messages){
    const info=message.study;
    if(info?.kind!=="full" || info.forkOwner || S.studyBusy(message))continue;
    const key=slot(session.id,info.id),row=rows.get(key);
    const busy=()=>scheduler.closed || row && (queued(row) || active.has(row)) ||
      message.study!==info || !session.messages.includes(message) || S.studyBusy(message);
    const cancelled=()=>row?.state==="cancelled" || info.status==="已停止";
    const publications=new Map();
    for(const r of [info,...(info.revisions || [])]){
      const p=r.publication;
      // A copied task may be publishing a new edition under its own ID.
      // Ignore inherited receipts, but keep its new publication recoverable.
      if(info.reusedFrom && r===info || r.reused)continue;
      if(p?.sha256 && !r.result && (!p.edition || p.edition===r.edition))
        publications.set(r.edition,{...p,edition:r.edition});
    }
    for(const p of pending.get(key) || [])publications.set(p.edition,p);
    for(const [edition,prior] of publications){
      if(busy() || !edition || cancelled() && !prior.operation)continue;
      const r=info.revisions?.find(t=>t.edition===edition);
      const current=info.stage==="publish" && info.edition===edition && (!info.result || info.result===prior.previous);
      if(!current && !r || r?.result && r.result!==prior.previous && r.result!==prior.result)continue;
      try{
        const parent=row?checkPaper(row):get(info.library,info.parent);
        if(!parent || parent.deleted || parent.libraryID!==info.library || parent.key!==info.parent)continue;
        await S.withTranslationParent(parent,null,null,async()=>{
          if(busy())return;
          let p=prior;
          if(p.operation && S.store.intents){
            const entry=await S.store.intents.begin(S.publicationIntent(session,info,p));
            p={...entry.intent.payload,...entry.receipt};
          }
          p.source ||= info.item;
          if(!cancelled() && !busy()){
            if(r)r.publication=p;
            if(current)info.publication=p;
          }
          const pdf=await S.findImported(parent,p,p.sha256);
          if(!pdf || busy())return;
          await S.finishPublication(p,pdf);
          if(busy() || cancelled())return;
          if(r)r.result=pdf.key;
          if(current)S.restorePublication(session,message,p,pdf,row);
          refresh();
        });
      }catch(e){
        if(busy() || cancelled())continue;
        if(row)row.error=e.message;
        if(current)info.error=e.message;
        S.store.touch();
      }
    }
  }
}
function start(){
  scheduler.start();
  return recovery ||= recover().catch(e=>Zotero.logError(e));
}
function stop(){
  scheduler.stop();
  for(const token of waiting.values())token.abort?.();
  waiting.clear();active.clear();saving.clear();recovery=null;
}
async function open(ctx,project,session,message){
  if(!session || !message || session.archived || message.study.library!==library(ctx) ||
     !(S.store.openTask?S.store.openTask(project,session,message):S.store.select(project,session.id)))throw Error("原会话已移除或归档。");
  let target=ctx;
  if(ctx.key!==project){
    const win=Zotero.getMainWindow();
    if(project==="library:"+library(ctx)){
      if(win.ZoteroPane.getSelectedLibraryIDs()[0]!==library(ctx))throw Error("请切换到该文库。");
      win.Zotero_Tabs.select("zotero-pane");
      target=S.openLibrary(win);
    }else{
      const info=message.study,parent=get(info.library,info.parent);
      const file=[info.item,info.result].filter(Boolean).map(k=>get(info.library,k))
        .find(f=>f && !f.deleted && f.isPDFAttachment() && f.parentID===parent?.id) ||
        Zotero.Items.get(parent?.getAttachments() || []).find(f=>!f.deleted && f.isPDFAttachment());
      if(!file)throw Error("请先打开原论文的 PDF。");
      const reader=await Zotero.Reader.open(file.id);
      target=S.panel(reader);
    }
  }
  S.refreshStudySessions();
  target.study?.reveal(message.study.id);
}
function snapshot(ctx){
  return groups().filter(g=>g.library===library(ctx)).map(g=>({
    batch:g.id,usage:account(g),rows:g.rows.map(row=>({id:row.id,paper:row.key,title:row.title,job:row.job,
      status:status(row,g),phase:find(row).job?.phase || row.phase,error:row.error,margin:row.margin,
      note:row.note?.text,needsUpdate:needs(row,g),costs:cost(find(row).info)}))
  }));
}
function summary(t){
  return [t.reported?t.total.toLocaleString("en-US")+" tokens":"暂无实报",
    t.missing && t.missing+" 次用量未知"].filter(Boolean).join(" · ");
}
function mount({ctx,root,button,el,session,close}){
  const row=(...children)=>{const n=el("div","zs-lab-row");n.append(...children);return n;};
  const plan=el("div"),output=el("div"),remaining=el("details");
  const price=({estimate:e})=>[(e?.requests==null?"请求量未知":"预计 "+e.requests+" 次"),
    e?.cached!=null?"缓存 "+e.cached:null,e?.basis].filter(Boolean).join(" · ");
  const option=(label,checked)=>{
    const node=el("label"),input=el("input");input.type="checkbox";input.checked=checked;
    node.append(input,el("span","",label));return {node,input};
  };
  function taskButton(label,action){
    return button(label,async()=>{await action();render();});
  }
  let disposed=false,busy=false;
  async function planBatch(){
    if(busy)return;
    busy=true;
    plan.replaceChildren(el("small","","正在核对当前选择及本地缓存…"));
    try{
      const origin=session(),draft=await estimate(ctx);
      if(disposed)return;
      if(!draft.rows.length){
        plan.replaceChildren(el("div","","未选中有 arXiv 编号的文献。"));return;
      }
      const repair=option("明显问题自动修复",!!S.config().managed),note=option("译后笔记预览",false),
        margin=option("译后全文旁注预览（另计模型用量）",false);
      const launch=button("提交 "+draft.rows.length+" 篇",async()=>{
        if(launch.disabled)return;
        launch.disabled=true;
        try{
          await submit(ctx,origin,draft,{repair:repair.input.checked,note:note.input.checked,margin:margin.input.checked});
          plan.replaceChildren();render();
        }finally{launch.disabled=false;}
      });
      const papers=el("details");
      papers.append(el("summary","",draft.rows.length+" 篇 · 跳过 "+draft.skipped.length+" 篇"));
      for(const p of draft.rows)papers.append(el("div","",p.title),el("small","",price(p)));
      plan.replaceChildren(papers,el("small","","按当前选择提交。未缓存正文、修复和实际重试可能计费。"),
        row(repair.node,note.node,margin.node),row(launch,button("取消",()=>plan.replaceChildren())));
    }finally{busy=false;}
  }
  function render(){
    if(disposed)return;
    const top=root.scrollTop;
    const expanded=new Set(Array.from(output.querySelectorAll("details[open]"),node=>node.dataset.id));
    const nodes=[];
    const jump=(project,session,message)=>button("回到会话",async()=>{await open(ctx,project,session,message);close();});
    const owned=new Set();
    for(const group of groups().filter(g=>g.library===library(ctx))){
      const title=el("strong","","批次 · "+new Date(group.created).toLocaleString()+" · "+group.rows.length+" 篇");
      nodes.push(title,el("div","",summary(account(group))));
      for(const r of group.rows){
        const {job,session:owner,message,info}=find(r);
        if(r.job)owned.add(r.job);
        const state=status(r,group),card=el("div","zs-lab-card"),bar=row();
        card.append(el("strong","",r.title),el("div","",[state,job?.running?job.phase:r.error].filter(Boolean).join(" · ")));
        const action=(label,name)=>taskButton(label,()=>control(ctx,group,r,name));
        if(message)bar.append(jump(r.project,owner,message));
        if(state==="已暂停")bar.append(action("继续","resume"),action("取消","cancel"));
        else if(queued(r) || active.get(r)?.job?.running){
          const live=active.get(r)?.job;
          bar.append(action("优先","priority"));
          if(!live?.queued && !live?.awaitingDecision && state!=="暂停中")bar.append(action("暂停","pause"));
          bar.append(action("取消","cancel"));
        }
        else if(!active.has(r) && state!=="已取消" && (!r.session || message) && !job?.running &&
          (!info?.result || needs(r,group)) && !info?.stages?.some(s=>s.state==="choice"))
          bar.append(action(info?.result?"更新预览":info?"继续（未回执请求可能已计费）":"继续排队","resume"));
        card.append(bar);
        const charges=cost(info);
        if(charges.phases.length){
          const detail=el("details");
          detail.dataset.id="cost-"+r.id;detail.open=expanded.has(detail.dataset.id);
          detail.append(el("summary","",summary(charges)));
          for(const b of charges.phases){
            const phase=S.translationStages?.labels[b.phase] || b.phase;
            detail.append(el("div","","第 "+b.round+" 轮 · "+phase+" · "+summary({total:b.tokens,missing:b.unknown,reported:b.calls})));
          }
          card.append(detail);
        }
        if(r.note && !needs(r,group)){
          const detail=el("details");
          detail.dataset.id="note-"+r.id;detail.open=expanded.has(detail.dataset.id);
          detail.append(el("summary","","查看笔记预览"),el("div","",r.note.text),button("送入会话确认",async()=>{
            await publishPreview(r);await open(ctx,r.project,owner,message);close();
          }));
          card.append(detail);
        }
        nodes.push(card);
      }
    }
    if(!nodes.length)nodes.push(el("small","","暂无批次。单篇任务可在下方查看。"));
    output.replaceChildren(...nodes);
    const other=taskRows(ctx).filter(t=>!owned.has(t.id));
    const details=[el("summary","","其他项目任务 · "+other.length)];
    for(const t of other){
      const live=S.studyJob(t.message);
      const controls=row(jump(t.project,t.session,t.message));
      if(live?.running && !live.committing){
        const paused=live.planPause || live.resume || live.pauseRequested;
        if(!live.queued && !live.awaitingDecision)
          controls.append(taskButton(paused?"继续":"暂停",()=>S.tasks.control(live,paused?"resume":"pause")));
        controls.append(taskButton("取消",()=>S.tasks.control(live,"stop")));
        if(live.kind==="full")controls.append(taskButton("优先",()=>S.capacity.prioritize(live.id)));
      }
      details.push(el("div","",[t.title,t.agent,t.status,t.phase].filter(Boolean).join(" · ")),controls);
    }
    remaining.replaceChildren(...details);
    root.scrollTop=top;
  }
  root.append(row(button(ctx.libraryID?"批量翻译所选文献":"翻译当前论文",planBatch),button("刷新",render)),
    plan,output,remaining);
  render();
  let timer;
  function refresh(){
    if(timer || disposed)return;
    timer=ctx.win.setTimeout(()=>{timer=null;render();},350);
  }
  const unsubscribe=S.tasks.subscribe(refresh);
  return {refresh,destroy(){disposed=true;unsubscribe();if(timer)ctx.win.clearTimeout(timer);}};
}

const tools=[{name:"batches",description:"list 查看本库各项目任务和批次用量。estimate 按当前选择或 keys 估算 arXiv 翻译。submit 仅按用户要求批量翻译，request 为同批重试复用的编号。margin 在译稿入库后生成全文旁注预览，会另计费。note 生成本地笔记预览。pause、resume、cancel、priority 指定 batch 和 id。",
  inputSchema:{type:"object",required:["action"],additionalProperties:false,properties:{
    action:{type:"string",enum:["list","estimate","submit","pause","resume","cancel","priority"]},
    batch:{type:"string"},id:{type:"string"},request:{type:"string"},keys:{type:"array",items:{type:"string"}},
    margin:{type:"boolean"},note:{type:"boolean"},repair:{type:"boolean"},instruction:{type:"string"}
  }}}];
async function invoke(ctx,session,args,workspace={}){
  if(args.action==="list")return {batches:snapshot(ctx),tasks:taskRows(ctx).map(t=>({id:t.id,title:t.title,status:t.status,phase:t.phase}))};
  if(["estimate","submit"].includes(args.action)){
    const picked=args.keys?.map(key=>({key})) || (ctx.libraryID?workspace.selected:undefined);
    args={...args};
    const plan=await estimate({...ctx,instruction:args.instruction},picked);
    if(args.action==="estimate")return plan;
    if(workspace.signal?.aborted)throw Error("已停止。");
    const {group,receipt}=await acceptBatch(ctx,session,plan,args);
    return {...receipt,batch:group.id,rows:group.rows.map(r=>({id:r.id,key:r.key,arxiv:r.arxiv})),skipped:group.skipped};
  }
  const group=groups().find(g=>g.id===args.batch);
  binding(ctx,group);
  const row=group.rows.find(r=>r.id===args.id);
  control(ctx,group,row,args.action);
  return {batch:group.id,id:row.id,status:status(row,group)};
}
S.batches={start,stop,submit,estimate,control,snapshot,validate,release,adopted,
  publicationRow(session,info){
    for(const group of groups()){
      const row=group.rows.find(r=>r.session===session.id && r.job===info.id);
      if(row)return row;
    }
  },
};
S.lab.register({id:"batches",title:"任务队列",icon:"queue",mount,tools,invoke,
  badge:ctx=>[...active.keys()].filter(r=>r.library===library(ctx)).length});
})(Scholar);
