(function(S){
"use strict";
const groups=new Set(),cycles=new WeakMap(),MAX_DEPTH=4;
const str=(v,n=800)=>{if(v==null)return"";const s=typeof v==="string"?v:JSON.stringify(v);return s.length>n?s.slice(0,n)+"…":s;};
function getProject(ctx){try{return S.store?.liveProject?.(ctx?.key);}catch{return null;}}
function snapshot(message,sid){
  const t=message.study,live=S.studyJob(message);
  return {job:t.id,kind:t.kind,agent:message.agent,status:t.status,
    document:t.kind==="full"?S.documents?.accepted(t)?.ref:t.document,
    phase:t.phase,title:t.title,sessionId:sid,summary:str(t.caption || t.summary || t.activity?.at(-1)?.text),
    error:str(t.error || t.repairError),result:typeof t.result==="string"?t.result:undefined,
    mainChoices:t.main?undefined:t.mainChoices?.slice(0,20).map(path=>str(path,250)),
    stage:t.stage,previewCount:live?.cards?.length};
}
function cleanup(g){
  if(!g||g.closed)return;
  g.closed=true;g.entries.length=0;g.ctx=null;g.session=null;g.parentLast=null;g.deliver=null;
  groups.delete(g);
}
function validEntry(g,e){
  const p=getProject(g.ctx),s=p?.sessions?.find(x=>x.id===e.sessionId);
  if(!p||!s||s.archived||s.deleted)return false;
  const m=s.messages?.find(x=>x.study?.id===e.job);
  return !!(m===e.message && m.study===e.study && S.studyJob(m)?.done===e.done && !m.deleted);
}
function maybeDeliver(g){
  if(!g||g.closed||g.delivered||g.detached||!g.finished||!g.ok||g.pending>0)return;
  if(!g.entries.length){cleanup(g);return;}
  const ctx=g.ctx,project=getProject(ctx),session=project?.sessions?.find(s=>s.id===g.sessionId);
  if(!project||session!==g.session||session.archived||session.deleted){cleanup(g);return;}
  const receipts=[],childKeys=[];let explicit=false;
  for(const e of g.entries){
    if(!e.settled||!e.valid||!e.snapshot||!validEntry(g,e))continue;
    receipts.push(e.snapshot);
    childKeys.push(...(e.message.contextUsage?.keys || []),...(e.study.activity?.at(-1)?.contextUsage?.keys || []));
    if(e.explicit)explicit=true;
  }
  if(!receipts.length){cleanup(g);return;}
  const idle=session.status==="idle" && session.messages.findLast(m=>m.role==="user")===g.parentLast;
  const waiting=g.entries.some(e=>e.study.stages?.some(s=>s.state==="choice") ||
    ["待选择","已停止"].includes(e.study.status) || S.studyJob(e.message)?.signal?.aborted);
  const auto=!g.cancelled && explicit && idle && !waiting && g.depth<MAX_DEPTH &&
    receipts.length===g.entries.length && !g.entries.some(e=>g.used.has(e.signature));
  if(auto)for(const e of g.entries)g.used.add(e.signature);
  const payload={receipts,childKeys,goal:g.goal,depth:g.depth+1,auto};
  const deliver=g.deliver;
  g.delivered=true;cleanup(g);
  Promise.resolve().then(()=>deliver(payload)).catch(error=>Zotero.logError(error));
}
function settle(g,e,child,message){
  if(!g||g.closed||e.settled)return;
  e.settled=true;g.pending--;
  if(child.messages?.includes(message)&&message.study===e.study&&message.study?.id===e.job){
    e.valid=true;e.snapshot=snapshot(message,child.id);
  }else{e.valid=false;e.snapshot=null;}
  maybeDeliver(g);
}
function track(g,name,args,result){
  if(!g||g.closed||g.finished||g.detached||!result)return;
  if(result.background!==true || !result.job || result.error || result.reused || args?.action==="guide")return;
  const jobId=result.job;
  const project=getProject(g.ctx);
  let child=result.translationSession?project?.sessions.find(s=>s.id===result.translationSession):g.session;
  let message=child?.messages.find(m=>m.study?.id===jobId);
  if(!message && !result.translationSession){
    const link=S.projects?.linked({ctx:g.ctx,session:g.session}).find(l=>l.message.study.id===jobId);
    child=link?.thread;message=link?.message;
  }
  if(!message || !child || child.archived)return;
  const live=S.studyJob(message);
  if(!live?.done)return;
  const key=child.id+":"+jobId;
  if(g.seen.has(key)){if(args?.followUp===true)g.seen.get(key).explicit=true;return;}
  const e={message,done:live.done,signature:key+":"+name,explicit:args?.followUp===true,job:jobId,sessionId:child.id,study:message.study,
    settled:false,snapshot:null,valid:false};
  g.seen.set(key,e);g.entries.push(e);
  g.pending++;
  Promise.resolve(live.done).then(()=>settle(g,e,child,message),()=>settle(g,e,child,message));
}
function finish(g,ok){
  if(!g||g.closed||g.finished)return;
  g.finished=true;g.ok=!!ok;
  if(!g.ok){cleanup(g);return;}
  maybeDeliver(g);
}
function begin(opts){
  const o=opts||{};
  if(!o.depth || !cycles.has(o.session))cycles.set(o.session,new Set());
  const g={used:cycles.get(o.session),ctx:o.ctx,session:o.session,sessionId:o.session?.id,goal:o.goal,depth:Number.isFinite(+o.depth)?+o.depth:0,
    deliver:o.deliver,entries:[],pending:0,seen:new Map(),finished:false,ok:false,delivered:false,
    cancelled:false,detached:false,closed:false,parentLast:o.session.messages.findLast(m=>m.role==="user")};
  groups.add(g);
  return {track:(name,args,result)=>track(g,name,args,result),finish:ok=>finish(g,ok)};
}
S.delegation={
  begin,
  cancel(session){
    const id=typeof session==="string"?session:session?.id;
    for(const g of [...groups]){
      if(g.sessionId===id||(typeof session!=="string"&&g.session===session)){
        g.cancelled=true;
        if(g.finished&&g.ok)maybeDeliver(g);
      }
    }
  },
  detach(ctx){
    for(const g of [...groups]){
      if(g.ctx===ctx){
        g.detached=true;g.cancelled=true;cleanup(g);
      }
    }
  }
};
})(Scholar);
