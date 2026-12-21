// The batch holds stable pointers to ordinary task receipts. A child owns
// its own project session, plan, costs, attachments and resume checkpoint.
(function(S){
"use strict";
const groups=()=>S.lab.data("batches").groups ||= [];
const library=ctx=>ctx.libraryID || ctx.parent?.libraryID;
const uid=()=>Zotero.Utilities.randomString(18);
const get=(lib,key)=>Zotero.Items.getByLibraryAndKey(lib,key);
const pending=new Map(),active=new Map(),saving=new Set();
let closing=false,recovery;
const seats=new Set(),owners=new WeakMap();
const owner=job=>owners.get(job) || job;
const slots=5;
const reserved=row=>[...active.keys(),...pending.keys(),...saving].some(t=>t.key===row.key && t.library===row.library);
function refresh(){
  S.store.touch();
  S.refreshStudySessions?.();
}
function find(row){
  if(!row.session)return {};
  const session=S.store.liveProject(row.project)?.sessions.find(s=>s.id===row.session);
  const message=session?.messages.find(m=>m.study?.id===row.job && !m.study.forkOwner);
  if(!message || message.study.library!==row.library || message.study.parent!==row.key)return {};
  return {session,message,info:message.study,job:S.studyJob(message)};
}
function accepted(info){
  if(!info || !info.result || info.failed || info.status==="待采用")return;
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
  if(row.state==="cancelled")return "已取消";
  if(row.state==="paused"){
    const live=active.get(row)?.job;
    return live?.translation?.active || live?.pauseRequested && !live.resume?"暂停中":"已暂停";
  }
  if(pending.has(row))return "排队中";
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
  for(const row of result.rows){
    try{
      row.estimate=await S.capacity.estimate(ctx,get(row.library,row.key),row.arxiv);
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
    if(info){
      if(info.status==="待采用" || info.stages?.some(s=>s.state==="choice"))throw Error("请打开原会话选择主文件或采用版本。");
      job=S.retryStudy(ctx,session,message,info.stage,{resume:true});
    }else{
      const thread=S.store.createLive(row.project,group.backend,group.effort,false);
      thread.title="批量翻译 · "+row.title.slice(0,42);
      ctx.session=ctx.translationSession=thread;
      job=S.startStudy(ctx,"full",{mode:"tex",arxiv:row.arxiv,repair:group.repair,instruction:group.instruction});
      row.session=thread.id;row.job=job.id;
    }
    task=job.message;token.job=job;owners.set(job,row);
    if(row.priority)S.capacity.prioritize(job.id);
    refresh();
    await job.done;
    if(job.error)throw Error(job.error);
  }
  const valid=()=>!closing && active.get(row)===token && row.state==="running" &&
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
    token.job=job;owners.set(job,row);
    job.message.study.batchParent=row.job;
    job.message.study.batchVersion=row.version;
    row.margin=job.id;
    refresh();
    await job.done;
    if(job.error)throw Error("旁注未完成，请在原会话继续。"+job.error);
  }
  if(valid())row.state="done";
}
// The seat belongs to a paper for the entire pipeline, including its preview.
// A suspended continuation keeps its job, but must compete for a fresh seat.
function pump(){
  while(!closing && pending.size && seats.size<slots){
    const row=[...pending.keys()].sort((a,b)=>(b.priority || 0)-(a.priority || 0))[0];
    const {group,win,grant}=pending.get(row);
    pending.delete(row);seats.add(row);
    if(grant){grant();continue;}
    row.state="running";row.phase="准备翻译";delete row.error;
    const token={};
    active.set(row,token);
    token.done=execute(group,row,win,token).catch(e=>{
      if(row.state!=="cancelled"){row.error=e.message;row.state="waiting";}
    }).finally(()=>{
      if(active.get(row)!==token)return;
      active.delete(row);seats.delete(row);pending.delete(row);delete row.phase;
      if(!closing){refresh();pump();}
    });
  }
}
function enqueue(job,run){
  const row=owner(job);
  if(row!==job)row.state="queued";
  job.queued=true;
  pending.set(row,{grant(){
    delete job.queued;
    if(row!==job)row.state="running";
    run();
  }});
  pump();
}
function acquire(job){
  if(job.batchRow && active.has(job.batchRow)){
    owners.set(job,job.batchRow);
    return;
  }
  if(job.kind!=="full" || seats.size<slots && !pending.size && !closing){
    if(job.kind==="full")seats.add(job);
    return;
  }
  return new Promise(resolve=>{
    const abort=()=>{pending.delete(job);resolve();};
    job.signal.addEventListener("abort",abort,{once:true});
    enqueue(job,()=>{job.signal.removeEventListener("abort",abort);resolve();});
  });
}
function release(job,win){
  if(job.kind!=="full" || owners.has(job))return;
  pending.delete(job);seats.delete(job);delete job.queued;
  pump();
  if(!job.signal.aborted && !job.error)adopted({win},job.thread,job.message);
}
async function waitForDecision(job,decision){
  const row=owner(job);
  if(!seats.delete(row))return decision;
  job.awaitingDecision=true;
  if(row!==job)row.state="waiting";
  pump();
  try{await decision;}
  finally{delete job.awaitingDecision;}
  if(job.signal.aborted)return;
  await new Promise(resolve=>{
    job.signal.addEventListener("abort",resolve,{once:true});
    enqueue(job,()=>{
      job.signal.removeEventListener("abort",resolve);
      resolve();
    });
    job.notify();
  });
}
function paused(job){
  const row=owner(job);
  if(row!==job)row.state="paused";
  if(job.translation?.active || job.pauseRequested && !job.resume)return;
  seats.delete(row);
  pump();
}
function resume(job,run){
  const row=owner(job);
  if(job.queued)return;
  if(seats.has(row) || row===job && job.kind!=="full"){
    if(row!==job)row.state="running";
    run();
  }else enqueue(job,run);
}
function cancel(job){
  const row=owner(job);
  pending.delete(row);delete job.queued;
  if(row!==job)row.state="cancelled";
}
function adopted(ctx,session,message){
  for(const group of groups()){
    const row=group.rows.find(r=>r.session===session.id && r.job===message.study.id);
    if(!row || row.state==="cancelled" || closing || reserved(row) || !needs(row,group))continue;
    row.state="queued";pending.set(row,{group,win:ctx.win});pump();refresh();
  }
}
async function submit(ctx,origin,plan,opts={}){
  if(!plan.rows.length)throw Error("请在文库选中带 arXiv 编号的文献。");
  const lib=library(ctx);
  if(!Zotero.Libraries.get(lib)?.filesEditable)throw Error("当前文库不能添加附件。");
  const previous=opts.request && groups().find(g=>g.library===lib && g.request===opts.request);
  if(previous)return previous;
  const rows=[];
  for(const r of plan.rows){
    if(r.library!==lib)throw Error("文库已切换，请重新选择文献。");
    checkPaper(r);
    if(reserved(r) || rows.some(t=>t.key===r.key))
      throw Error(r.title+" 已在队列中。");
    rows.push({...r,id:uid(),project:ctx.libraryID?ctx.key:lib+":"+r.key,state:"queued"});
  }
  const group={id:uid(),request:opts.request,library:lib,created:Date.now(),rows,
    backend:origin.backend,effort:origin.effort,repair:!!S.config().managed && opts.repair!==false,
    instruction:opts.instruction,margin:opts.margin===true,note:opts.note===true};
  groups().unshift(group);S.store.touch();
  for(const row of rows)saving.add(row);
  try{await S.store.flush();}
  catch(e){
    const index=groups().indexOf(group);
    if(index>=0)groups().splice(index,1);
    S.store.touch();
    throw e;
  }finally{for(const row of rows)saving.delete(row);}
  if(!closing){
    for(const row of rows)if(row.state==="queued")pending.set(row,{group,win:ctx.win});
    pump();refresh();
  }
  return group;
}
function control(ctx,group,row,action){
  binding(ctx,group);
  if(!group.rows.includes(row))throw Error("批次条目已变化。");
  if(saving.has(row))throw Error("正在保存批次，请稍后操作。");
  const token=active.get(row),live=token?.job;
  if(action==="priority"){
    row.priority=Date.now();
    if(live?.running)S.capacity.prioritize(live.id);
  }else if(action==="cancel"){
    if(live?.running)S.tasks.control(live,"stop");
    pending.delete(row);row.state="cancelled";
  }else if(action==="pause"){
    if(live?.running){
      if(live.queued)throw Error("此项已在等待继续。");
      S.tasks.control(live,"pause");
      paused(live);
    }
    else if(!pending.has(row))throw Error("此项暂不可暂停。");
    else {pending.delete(row);row.state="paused";}
  }else if(action==="resume"){
    if(live?.running && row.state==="paused"){
      resume(live,()=>S.tasks.control(live,"resume"));
    }
    else if(!token && !pending.has(row)){
      if(reserved(row))
        throw Error("这篇文献已有任务排队。");
      if(find(row).info?.result && !needs(row,group))throw Error("译稿已入库，无需重试。");
      row.state="queued";pending.set(row,{group,win:ctx.win});
    }else throw Error("此项仍在执行。");
  }else throw Error("未知队列操作。");
  pump();refresh();
}

// Look for a durable publication intent left by a crash. Only relink a file
// whose parent and digest match. All other restarts wait for explicit action.
async function recover(){
  for(const group of groups())for(const row of group.rows){
    if(closing || pending.has(row) || active.has(row) || row.state==="cancelled")continue;
    const {info,session,message}=find(row);
    const prior=info?.publication;
    if(info?.result || !prior || info.stage!=="publish" || !prior.sha256 ||
       prior.edition!==info.edition || S.studyBusy(message))continue;
    try{
      const pdf=await S.findImported(checkPaper(row),prior,prior.sha256);
      if(!pdf || closing || message.study!==info || S.studyBusy(message) || row.state==="cancelled")continue;
      prior.result=pdf.key;
      Object.assign(info,{result:pdf.key,failed:false,error:undefined,status:"已完成",caption:"已找回入库附件"});
      const publish=info.stages?.find(s=>s.key==="publish");
      if(publish)Object.assign(publish,{state:"done",summary:info.caption});
      S.revisions.published({message,thread:session},pdf);
      S.plans?.sync(session,message);
      delete row.error;row.state="done";
      refresh();
    }catch(e){row.error=e.message;S.store.touch();}
  }
}
function start(){
  closing=false;
  return recovery ||= recover().catch(e=>Zotero.logError(e));
}
function stop(){
  closing=true;pending.clear();active.clear();saving.clear();seats.clear();recovery=null;
}
async function open(ctx,project,session,message){
  if(!session || !message || session.archived || message.study.library!==library(ctx) ||
     !S.store.select(project,session.id))throw Error("原会话已移除或归档。");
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
        else if(pending.has(r) || active.get(r)?.job?.running){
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
    const plan=await estimate(ctx,picked);
    if(args.action==="estimate")return plan;
    if(workspace.signal?.aborted)throw Error("已停止。");
    const group=await submit(ctx,session,plan,args);
    return {batch:group.id,rows:group.rows.map(r=>({id:r.id,key:r.key,arxiv:r.arxiv})),skipped:plan.skipped};
  }
  const group=groups().find(g=>g.id===args.batch);
  binding(ctx,group);
  const row=group.rows.find(r=>r.id===args.id);
  control(ctx,group,row,args.action);
  return {batch:group.id,id:row.id,status:status(row,group)};
}
S.batches={start,stop,submit,estimate,control,snapshot,validate,acquire,release,waitForDecision,paused,resume,cancel,adopted};
S.lab.register({id:"batches",title:"任务队列",icon:"queue",mount,tools,invoke,
  badge:ctx=>[...active.keys(),...pending.keys()].filter(r=>r.library===library(ctx)).length});
})(Scholar);
