// Task records live outside the transcript. Legacy study receipts provide
// input/output checkpoints for the native tools, including old installations.
(function(S){
"use strict";
const builtin={
  full:["paper.translate","全文翻译",S.core.translationPlan.template],
  migration:["paper.migrate","批注与笔记迁移",[
    ["prepare","读取来源与目标","tool"],["draft","对齐批注和笔记","agent"],
    ["review","核对预览","user"],["publish","写入目标","tool"]]],
  margin:["paper.margin","段落旁注",[
    ["prepare","读取段落","tool"],["draft","生成旁注","agent"],
    ["review","核对预览","user"],["publish","写入批注","tool"]]],
  library:["library.organize","文库整理",[
    ["prepare","锁定条目","tool"],["review","确认变更","user"],["publish","应用变更","tool"]]]
};
const key=(session,m)=>session.id+"/"+m.study.id;
const id=()=>Zotero.Utilities.randomString(18);
const done=p=>p.state==="done" || p.state==="skipped";
const copy=value=>JSON.parse(JSON.stringify(value));
const waiting=new WeakMap(),extras=new Map();
function event(plan,type,fields={}){
  if(plan.readOnly)return;
  S.core.appendEvent(plan,type,fields,Date.now());
  S.store.touch({task:plan.id});
  S.store.book?.notify?.(plan.id,plan.seq);
}
function init(session,message,custom){
  const existing=get(session,message);
  if(existing)return existing;
  S.store.registerTask?.(session,message);
  const t=message.study;
  const [template,title,steps]=builtin[t.kind] || [custom?.template || t.templateSnapshot?.id,t.title,[]];
  const rows=steps.filter(([k])=>k!=="repair" || t.mode==="tex");
  const phases=custom?.phases || t.templateSnapshot?.phases || rows.map(([id,title,executor],i)=>({
    id,title,executor,native:true,dependsOn:i?[rows[i-1][0]]:[]
  }));
  const plan={owner:session.id,id:t.id,title,template,templateVersion:t.templateSnapshot?.version || 1,
    readOnly:!!t.forkOwner,status:t.status,version:1,seq:0,phases:phases.map(p=>({...p,state:"pending"})),runs:[],events:[],revisions:t.revisions || [],
    target:{library:t.library,parent:t.parent,item:t.item,target:t.target,arxiv:t.arxiv},instructions:t.instruction};
  if(t.forkOwner){
    (message.taskRef ||= {taskId:t.id,readOnly:true}).snapshot=plan;
    return plan;
  }
  S.store.plans().set(key(session,message),plan);
  event(plan,"task.created",{template,phases:copy(plan.phases)});
  return plan;
}
function overlay(session,message,steps){
  const p=init(session,message);
  if(!steps?.length)return;
  const merged=[];
  for(const anchor of [...p.phases,null]){
    for(const q of steps){
      if((q.anchor || null)!==(anchor?.id || null))continue;
      if(q.executor==="tool" && !["ls","read","grep","catalog"].includes(q.tool))
        throw Error("流程内请使用资料工具。");
      merged.push({...q,native:false,state:"pending"});
    }
    if(anchor)merged.push(anchor);
  }
  if(merged.length!==steps.length+p.phases.length)throw Error("未找到附加步骤的位置，请检查所选任务类型。");
  S.core.planGraph.validate(merged);
  p.phases=merged;
  event(p,"plan.instantiated",{phases:copy(merged)});
}
function get(session,message){
  if(!message?.study?.id || !session)return;
  return message.taskRef?.snapshot || S.store.plans().get(key(session,message));
}
function recover(projects){
  for(const project of projects.values())for(const session of project.sessions){
    for(const m of session.messages){
      if(!m.study?.id)continue;
      if(m.study.forkOwner && m.taskRef?.snapshot)continue;
      const known=S.store.plans().has(key(session,m));
      const p=init(session,m);
      const t=m.study;
      const legacy=t.kind==="full" && t.stages && !t.stages.some(s=>s.key==="acquire");
      if(legacy){
        const old=t.stages;
        const hasReport=!!(t.summary || t.repairDecision || t.diagnostic);
        t.stages=builtin.full[2].filter(([k])=>k!=="repair" || t.mode==="tex").map(([key])=>{
          const saved=old.find(s=>s.key===key);
          if(saved)return saved;
          const proven=key==="acquire"?t.inputHash:key==="review"?hasReport:false;
          return {key,state:proven?"done":"skipped"};
        });
        for(const q of p.phases){
          delete q.retryKey;
          delete q.override;
          delete q.overrideRound;
        }
      }
      if(!known || legacy)sync(session,m);
      for(const s of t.stages || [])if(s.state==="running")s.state="waiting";
      for(const a of p.runs.at(-1)?.attempts || [])if(a.state==="running")a.state="waiting";
      for(const phase of p.phases)if(phase.state==="running")phase.state="waiting";
      if(p.runs.at(-1)?.end==null && p.runs.length){
        Object.assign(p.runs.at(-1),{end:Date.now(),status:"已中断"});
        event(p,"run.interrupted");
      }
    }
  }
}
function mark(p,phase,state,summary){
  if(!phase || (phase.state===state && phase.summary===summary))return;
  Object.assign(phase,{state,summary});
  event(p,"phase."+state,{id:phase.id,summary});
}
function sync(session,message,job){
  const t=message.study,p=init(session,message);
  p.status=job && !extras.has(message)?S.tasks.taskStatus(job):t.status;
  p.revisions=t.revisions || [];
  const phase=id=>p.phases.find(q=>q.id===id && q.native);
  if(t.kind==="full"){
    for(const step of t.stages || []){
      mark(p,phase(step.key),step.state==="choice"?"waiting":step.state,step.summary);
    }
    if(t.arxiv)p.target.arxiv=t.arxiv;
  }else if(t.kind==="library"){
    mark(p,phase("prepare"),"done",t.title);
    mark(p,phase("review"),"done","已确认条目");
    mark(p,phase("publish"),t.failed?"waiting":message.choice?.status==="done"?"done":"running",t.caption);
  }else if(t.kind==="margin" || t.kind==="migration"){
    const prepared=!!(job?.margin || job?.cards || t.snapshot || t.status==="已完成");
    const writing=!!job?.saving && !job.writeCommitted,wrote=job?.cards?.some(c=>c.item) || t.written>0;
    const active=!!job?.running && !job.previewReady;
    mark(p,phase("prepare"),prepared?"done":active?"running":"waiting",t.title);
    mark(p,phase("draft"),!prepared?"pending":active?"running":t.failed && !wrote?"waiting":"done",t.caption);
    const ready=prepared && !active;
    mark(p,phase("review"),writing || wrote?"done":ready?"waiting":"pending");
    mark(p,phase("publish"),writing?"running":wrote?"done":"pending",job?.receipt || t.writeReceipt);
  }
  if(job && job.phase && p.lastPhase!==job.phase){
    p.lastPhase=job.phase;
    event(p,"task.progress",{phase:job.phase});
  }
}
function beginRun(session,message){
  const p=init(session,message),t=message.study;
  // Keep the retry counter for revision policy. Every actual dispatch,
  // including a continuation, gets a separate accounting identity.
  t.runNumber=p.runs.length+1;
  t.runId=key(session,message)+"/"+t.runNumber;
  p.runs.push({id:t.runId,start:Date.now(),number:t.runNumber,planVersion:p.version,base:t.baseEdition,
    goal:t.goal || t.instruction,instruction:t.hint || t.instruction,attempts:[]});
  event(p,"run.started");
}
function finishRun(session,message,status){
  const p=get(session,message),run=p.runs.at(-1),t=message.study;
  if(!run || run.end)return;
  p.status=t.status;
  p.revisions=t.revisions || [];
  Object.assign(run,{end:Date.now(),status:status || t.status,error:t.error,edition:t.edition,result:t.result,requests:t.requests});
  event(p,"run.finished",{status:status || t.status,error:t.error,edition:t.edition});
  if(t.repairDecision)run.repairDecision={...t.repairDecision};
}
function edit(session,message,version,op){
  const p=get(session,message);
  if(!session.messages.includes(message) || p.readOnly || session.archived)throw Error("请返回原任务会话修改。");
  if(version!==p.version)throw Error("计划已更新，请核对当前版本。");
  op={...op};
  const current=p.phases.find(row=>row.id===op.id);
  if(op.action==="add" && !op.id)op.id=id();
  if(op.action==="move" && op.after===undefined)op.after=null;
  if(current?.native){
    if(op.after!==undefined || op.parentId!==undefined || op.dependsOn!==undefined || op.tool!==undefined)
      throw Error("内置步骤的执行顺序由工作流确定，可在它之前增加步骤。");
    if(["remove","move","reopen","start","wait"].includes(op.action))throw Error("内置执行步骤请通过阶段重做。");
    if(op.action==="complete")throw Error("内置步骤只能由实际执行结果确认。");
    if(current.id==="repair" && op.action==="skip" && S.studyJob?.(message)?.repair?.status==="running")
      throw Error("修复已启动，请先暂停或停止任务。");
    if(["complete","skip"].includes(op.action) && !["repair","review"].includes(current.id))
      throw Error("此步骤由实际工具结果确认。");
    if(current.id==="review" && message.study.kind!=="full" && op.action!=="update")throw Error("请在预览中确认写入。");
    if(op.executor && op.executor!==current.executor)throw Error("该内置步骤有固定执行者，可另加子步骤。");
  }
  if(op.action==="add" && op.after===undefined && !op.parentId && p.template==="paper.translate")
    op.after=p.phases.at(-2)?.id;
  if(op.action==="add" && op.parentId && !op.after)op.after=op.parentId;
  if(op.executor==="tool" && !current?.native && !op.tool && !current?.tool)op.tool="ls";
  if(op.tool && p.template && !p.template.startsWith("custom.") && !["ls","read","grep","catalog"].includes(op.tool))
    throw Error("内置任务内请使用资料工具。");
  const next=op.action==="reopen"?S.core.planGraph.reopen(p.phases,op.id):S.core.planGraph.edit(p.phases,op);
  const changed=next.find(row=>row.id===op.id);
  if(changed?.native && op.action==="skip"){
    if(changed.id!=="repair")throw Error("此步骤由实际工具结果确认。");
    (message.study.decisions ||= {}).repair="skip";
    changed.state=current.state;
    changed.summary="本轮将跳过修复";
  }
  p.phases=next;
  p.version++;
  event(p,"plan.updated",{op});
  const live=S.studyJob?.(message);
  if(live && op.instruction && current?.state==="running" && current.native)
    S.guidance?.relay(live,op.instruction);
  waiting.get(message)?.();
  return p;
}
// Reopen only added steps which actually depend on the requested work.
// A detached historical invalidation must not cause an unrelated tool call.
function reopen(job,id){
  const plan=get(job.thread,job.message);
  if(!plan?.phases.some(p=>p.native && p.id===id))return;
  plan.phases=S.core.planGraph.reopen(plan.phases,id);
  event(plan,"plan.reopened",{id});
}
function createCustom(ctx,session,opts){
  S.core.planGraph.validate(opts.phases);
  if(session.pending)S.store.promote(ctx.key,session);
  if(!session.messages.length)session.title=opts.title;
  const study={kind:"custom",id:id(),title:opts.title,library:ctx.libraryID || ctx.parent?.libraryID,
    parent:ctx.parent?.key,instruction:opts.instructions,startedAt:Date.now(),status:"进行中"};
  const message={role:"assistant",text:opts.title,local:true,study};
  session.messages.push(message);
  init(session,message,opts);
  beginRun(session,message);
  return message;
}
// Pause between effects. In-flight requests can still save their response;
// queued requests do not consume a provider slot while suspended.
async function checkpoint(job){
  if(job.planPause)await job.planPause;
  if(job.signal.aborted)throw Error("已停止");
}
async function boundary(job,step){
  await checkpoint(job);
  const {thread:session,message}=job;
  const p=get(session,message);
  if(!p)return;
  if(step==="review" && job.kind!=="full"){
    job.previewReady=true;
    sync(session,message,job);
  }
  const native=p.phases.find(q=>q.native && q.id===step);
  if(!native && step!=="end")return;
  if(step==="review" && job.kind==="full"){
    const directive=p.phases.find(q=>q.id==="repair")?.instruction;
    if(directive)job.hint=[job.hint,directive].filter(Boolean).join("\n");
  }
  if(native?.instruction){
    if(["translate","draft"].includes(step))job.opts.instruction=[message.study.instruction,native.instruction].filter(Boolean).join("\n");
    if(step==="review" && job.kind==="full")job.hint=[job.hint,native.instruction].filter(Boolean).join("\n");
  }
  for(;;){
    await checkpoint(job);
    const before=step==="end"?p.phases:p.phases.slice(0,p.phases.findIndex(q=>q.id===step));
    const pending=p.phases.filter(q=>!q.native && !done(q) && q.state!=="invalid" && (q.parentId===step || before.includes(q)));
    if(!pending.length)return;
    const {ready}=S.core.planGraph.schedule(p.phases);
    const q=pending.find(q=>q.state==="waiting" || ready.includes(q.id));
    if(!q){
      if((step==="end" || step==="publish" || job.pipeline) && !job.message.study.stages?.some(s=>s.state==="choice"))throw Error("附加步骤尚有未满足的依赖。");
      return;
    }
    if(q.executor==="user"){
      if(q.state!=="waiting")edit(session,message,p.version,{action:"wait",id:q.id,reason:q.instruction || "等待确认"});
      job.update("等待确认 · "+q.title);
      if(extras.has(message) || (!job.saving && !job.running))return;
      if(done(p.phases.find(v=>v.id===q.id) || {state:"skipped"}))continue;
      const decision=new Promise(resolve=>{
        const wake=()=>{job.signal.removeEventListener("abort",wake);waiting.delete(message);resolve();};
        waiting.set(message,wake);
        job.signal.addEventListener("abort",wake,{once:true});
        if(job.signal.aborted)wake();
      });
      await (S.paperQueue?.waitForDecision?.(job,decision) || decision);
    }else{
      edit(session,message,p.version,{action:"start",id:q.id});
      const t=message.study;
      t.customTarget={library:t.library,keys:t.kind==="library"?t.targets:[t.parent]};
      const ctx={...job.ctx,win:job.win};
      try{
        const answer=await S.templates.perform({session,message,ctx,signal:job.signal},q);
        await checkpoint(job);
        (t.phaseResults ||= {})[q.id]=answer?.slice(0,2000);
        const latest=p.phases.find(row=>row.id===q.id);
        if(!latest || done(latest))continue;
        if(q.instruction!==latest.instruction || q.executor!==latest.executor || q.tool!==latest.tool)
          throw Error("阶段要求已调整，请继续执行。");
        edit(session,message,p.version,{action:"complete",id:q.id,reason:answer?.slice(0,240)});
      }catch(e){
        edit(session,message,p.version,{action:"wait",id:q.id,reason:e.message});throw e;
      }
    }
    await checkpoint(job);
  }
}
async function runExtra(ctx,session,message){
  if(session.archived || !session.messages.includes(message) || message.study.forkOwner)throw Error("请在原会话操作。");
  if(S.studyBusy(message))throw Error("任务仍在执行。");
  const t=message.study;
  if(t.kind==="custom")return S.templates.resume(ctx,session,message);
  const parent=Zotero.Items.getByLibraryAndKey(t.library,t.kind==="library"?t.targets[0]:t.parent);
  if(!parent || parent.deleted)throw Error("原文献已移除。");
  const abort=new ctx.win.AbortController();
  const job={ctx:{parent,key:ctx.key,title:t.title},message,thread:session,win:ctx.win,abort,signal:abort.signal,
    update(phase){t.extraPhase=phase;S.conversations?.publish(ctx.key);}};
  extras.set(message,job);
  beginRun(session,message);
  t.extraPhase="执行附加步骤";delete t.extraError;
  S.conversations?.publish(ctx.key);
  try{await boundary(job,"end");}
  catch(error){
    t.extraError=job.signal.aborted?"已停止":error.message;
    if(!job.signal.aborted)throw error;
  }finally{
    extras.delete(message);
    delete t.extraPhase;
    finishRun(session,message,t.extraError || (get(session,message).phases.some(q=>!q.native && !done(q))?"待确认":"已完成"));
    S.conversations?.publish(ctx.key);
  }
}
function control(ctx,session,m,action,instruction){
  const t=m.study;
  if(session.archived || !session.messages.includes(m) || t.forkOwner)throw Error("请返回原任务会话。");
  if(extras.has(m)){
    const extra=extras.get(m);
    if(action==="stop" || action==="pause")extra.abort.abort();
    return {job:t.id,status:"已请求停止"};
  }
  if(t.kind==="library"){
    if(action!=="resume")throw Error("正在应用文库变更。");
    const choice=m.choice;
    const targets=(t.skipped?.length?t.skipped:t.targets).map(key=>Zotero.Items.getByLibraryAndKey(t.library,key)).filter(item=>item && !item.deleted)
      .map(item=>({key:item.key,title:item.getField("title")}));
    if(!targets.length)throw Error("待重试条目已移除。");
    return S.choiceCards.open(ctx,session,{kind:choice.kind,value:choice.value,targets,retry:m});
  }
  if(t.kind==="custom"){
    if(action==="resume")return S.templates.resume(ctx,session,m);
    if(action==="guide")return S.guidance.defer(session,t.id,instruction,"reader");
    return S.templates.stop(session,m,action);
  }
  const job=S.studyJob(m);
  if(action==="resume" && !job?.running)return S.retryStudy(ctx,session,m,undefined,{resume:true,hint:instruction});
  return S.tasks.control(job,action,instruction);
}
S.store?.onRestore?.(({projects,detached})=>{
  recover(projects);
  if(detached.size)recover([{sessions:[...detached.values()]}]);
});
S.plans={init,reopen,event,builtin,overlay,runExtra,extra:m=>extras.has(m),busy:id=>[...extras.values()].some(j=>j.thread.id===id),
  stopAll(){for(const job of extras.values())job.abort.abort();},get,edit,recover,control,sync,boundary,checkpoint,createCustom,beginRun,finishRun};
})(Scholar);
