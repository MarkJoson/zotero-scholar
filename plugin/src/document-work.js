// A pending choice belongs to the originating conversation. Only an explicit
// request for an upstream output may start work on a later commit.
(function(S){
"use strict";
const watching=new Map(),running=new Set();
let unsubscribe;
function items(session){
  return [session.documentPlan,...(session.documentQueue || [])].filter(Boolean);
}
function follow(key,session){
  if(items(session).some(p=>p.resolution.kind==="waiting" && p.resolution.job))watching.set(session,key);
  else watching.delete(session);
}
function changed(key,session){
  follow(key,session);
  S.store.touch({session});
  S.conversations.publish(key);
}
function dismiss(session,plan){
  if(session.documentPlan===plan){
    const next=session.documentQueue?.shift();
    if(next)session.documentPlan=next;
    else delete session.documentPlan;
  }else if(session.documentQueue)session.documentQueue=session.documentQueue.filter(p=>p!==plan);
  if(!session.documentQueue?.length)delete session.documentQueue;
  const key=watching.get(session);
  if(key)follow(key,session);
}
function present(ctx,session,plan){
  const existing=items(session).find(p=>p.requestId===plan.requestId &&
    S.core.signature(p.origin ?? session.id)===S.core.signature(plan.origin ?? session.id));
  if(existing)return existing;
  if(session.documentPlan)(session.documentQueue ||= []).push(session.documentPlan);
  session.documentPlan=plan;
  changed(ctx.key,session);
  // The upstream operation may have completed between resolution and display.
  if(plan.resolution.kind==="waiting")Promise.resolve().then(()=>advance(ctx.key,session,plan));
  return plan;
}
function fail(key,session,plan,message){
  if(!items(session).includes(plan))return;
  const next={...plan,resolution:{kind:"unavailable",message,job:plan.resolution.job,candidates:[]}};
  dismiss(session,plan);
  if(session.documentPlan)(session.documentQueue ||= []).push(next);
  else session.documentPlan=next;
  changed(key,session);
}
async function advance(key,session,plan){
  const job=plan.resolution.job;
  if(!job || plan.resolution.kind!=="waiting" || running.has(plan) || !watching.has(session))return;
  if(session.archived)return;
  if(!S.store.liveProject(key)?.sessions.includes(session)){
    watching.delete(session);
    return;
  }
  const upstream=S.store.taskEntry(job)?.message;
  if(upstream && S.studyBusy(upstream))return;
  running.add(plan);
  try{
    const info=upstream?.study;
    if(!info || info.state==="cancelled")
      return fail(key,session,plan,"上游翻译已停止或移除，未开始后续操作。");
    if(info.failed)return; // Wait for a retry on this exact upstream task.
    const ctx={key,libraryID:info.library,win:Zotero.getMainWindow()};
    const target={...plan.request,job};
    const res=S.documents.resolve(ctx,session,target,{libraryID:info.library,selected:[]});
    if(res.kind==="waiting")return;
    if(res.kind!=="ready")return fail(key,session,plan,res.message);
    if(plan.action==="focus"){
      dismiss(session,plan);
      present(ctx,session,{...plan,resolution:res});
      return;
    }
    const result=await S.plans.create(ctx,session,{template:"paper.margin",requestId:plan.requestId,
      target,instructions:plan.instructions},{selected:[],waiting:plan,origin:plan.origin});
    if(result.error)fail(key,session,plan,result.error);
  }catch(e){
    fail(key,session,plan,e.message);
  }finally{running.delete(plan);}
}
// Persist the dependency in the same commit as the translation. Dispatch
// takes place only after that commit, including when a request is replayed.
function afterTranslation(ctx,operation,instructions){
  const {apply,rollback,dispatch,job}=operation;
  const session=job.thread;
  const plan={action:"margin",scope:"all",library:job.ctx.parent.libraryID,
    request:{scope:"all",job:job.id},instructions,requestId:"after/"+job.id,
    resolution:{kind:"waiting",message:"译稿入库后将自动生成全文旁注。",candidates:[],job:job.id}};
  operation.value.scheduled="margin";
  operation.apply=()=>{
    apply();
    if(session.documentPlan)(session.documentQueue ||= []).push(session.documentPlan);
    session.documentPlan=plan;
  };
  operation.rollback=()=>{dismiss(session,plan);rollback();};
  operation.dispatch=()=>{
    follow(ctx.key,session);
    dispatch();
  };
}
function onCommit(change){
  for(const [session,key] of watching){
    for(const plan of items(session)){
      if(change.full || change.tasks?.includes(plan.resolution.job))advance(key,session,plan);
    }
  }
}
function start(){
  unsubscribe?.();
  for(const [key,project] of S.store.entries())for(const session of project.sessions)if(session.documentPlan)follow(key,session);
  unsubscribe=S.store.onCommit(onCommit);
  onCommit({full:true});
}
function stop(){
  unsubscribe?.();unsubscribe=undefined;watching.clear();
}
S.documentWork={afterTranslation,present,dismiss,start,stop,items,active:(session,plan)=>watching.has(session) && items(session).includes(plan)};
})(Scholar);
