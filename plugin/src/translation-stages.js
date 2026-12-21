// Bridge the shared plan scheduler to the native translation handlers. An
// attempt starts only after all prerequisites (including user steps) complete.
(function(S){
"use strict";
const plan=S.core.translationPlan;
function prepare(job,prior){
  const {opts,message}=job,info=message.study;
  const pipeline=job.pipeline=plan.create(opts,prior);
  Object.assign(info,pipeline.initial);
  if(prior)S.revisions?.carry(prior,info);
  if(opts.resumeStage && prior?.decisions)info.decisions={...prior.decisions};
  if(opts.resumeStage && opts.restart==="repair" && prior?.repairDecision?.changes)
    info.acceptedChanges=prior.repairDecision.changes;
  if(opts.restart && !opts.resumeStage)S.plans?.reopen?.(job,opts.restart);
}
async function execute(job,handlers){
  const {pipeline,thread,message}=job,info=message.study;
  const p=S.plans?.get(thread,message);
  const current=()=>p?.runs.at(-1);
  const runId=()=>info.runId || job.id+"/"+info.round;
  const sync=()=>{
    info.stage=pipeline.key;
    info.arxiv=job.opts.arxiv;
    job.fraction=undefined;
    job.refresh();
  };
  // The job's checkpoint rows also serve as the schedule for headless tools.
  const rows=info.stages;
  const native=()=>rows.map(({key,state},i)=>({id:key,state,dependsOn:i?[rows[i-1].key]:[]}));
  for(const step of rows){
    if(step.state==="done" || step.state==="skipped")continue;
    const id=step.key;
    info.stage=id;
    try{await S.plans?.boundary(job,id);}
    catch(error){
      // A pending confirmation may have been interrupted before a native
      // attempt started. The user can continue at this same boundary.
      step.state="waiting";
      step.summary=error.message;
      job.refresh();
      throw error;
    }
    const graph=p?.phases || native();
    const {ready}=S.core.planGraph.schedule(graph.map(q=>
      q.state==="invalid" && q.id===id?{...q,state:"pending"}:q));
    if(!ready.includes(id))throw Error("请先处理附加步骤的依赖。");
    const attempt=pipeline.claim(id,runId(),info.edition || info.inputHash);
    const run=current();
    if(run)(run.attempts ||= []).push(attempt);
    sync();
    try{
      if(id===pipeline.start && id!=="acquire")await handlers.acquire();
      const result=await handlers[id]() || {};
      if(job.signal?.aborted)throw Error("任务已停止");
      pipeline.complete(result.state || "done",result.summary,result.outputRef);
      sync();
      if(step.state==="choice" || step.state==="waiting")return;
    }catch(error){
      pipeline.complete("waiting",error.message || String(error));
      sync();
      throw error;
    }
  }
}
function retry(scope){
  const {options,forkProject}=plan.retry(scope);
  options.retryUnknown=!!scope.retryUnknown || scope.resume!==true && options.restart==="translate";
  if(forkProject)options.projectId=Zotero.Utilities.randomString(18);
  Object.assign(scope.opts,options);
}
S.translationStages={labels:plan.labels,prepare,execute,retry};
})(Scholar);
