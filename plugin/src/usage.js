// Sessions own totals. A task owns its calls even when the repair transcript
// is mirrored elsewhere. Forks inherit messages, never the parent's spend.
(function(S){
"use strict";
const labels={opencode:"OpenCode",chat:"对话",full:"全文翻译",quick:"划词快译"};
const fields=["total","input","output","read","write","reasoning","reported","missing","unsplit","noCache","noReasoning"];
const valid=n=>Number.isSafeInteger(n) && n>=0;
const count=n=>valid(n)?n:0;
const clean=row=>Object.fromEntries(fields.map(k=>[k,count(row?.[k])]));
let serial=0;
function callId(){
  const id=typeof Zotero!=="undefined" && Zotero.Utilities?.randomString?.(18);
  return (id || Date.now().toString(36))+"-"+(++serial);
}
function normalize(data,includeCalls=true){
  const out={};
  for(const key of Object.keys(labels)){
    const row=clean(data?.[key]);
    if(includeCalls && data?.[key]?.calls){
      row.calls={};
      for(const [id,c] of Object.entries(data[key].calls)){
        if(!id.startsWith("call/") || !valid(c?.started))continue;
        const str=x=>typeof x==="string"?x:undefined;
        row.calls[id]={started:c.started,total:count(c.total),task:str(c.task),unconfirmed:c.unconfirmed===true,
          phase:str(c.phase),runId:str(c.runId),round:count(c.round)};
      }
    }
    if(row.reported || row.missing)out[key]=row;
  }
  return out;
}
function add(to,from){
  for(const key of fields)to[key]+=count(from[key]);
}
function projections(session,kind,scope,receipt){
  const rows=[session];
  const repair=scope?.task?scope.repair:scope;
  if(repair)rows.push((repair.repairUsage ||= {})[kind] ||= clean());
  if(scope?.task){
    const {round,phase,runId}=receipt;
    const costs=scope.task.costs ||= [];
    let bucket=costs.find(r=>r.round===round && r.runId===runId && r.phase===phase);
    if(!bucket){bucket={round,runId,phase,usage:{}};costs.push(bucket);}
    rows.push(bucket.usage[kind] ||= clean());
  }
  return rows;
}
// Chat completion details are included in the parent counts. OpenCode v2
// reports disjoint buckets, including cache writes and reasoning.
function record(owner,kind,raw,scope,onContextInput,id=scope?.callId || callId(),unconfirmed=false){
  if(!owner || !Object.hasOwn(labels,kind) || scope?.task?.forkOwner)return;
  const session=(owner.usage ||= {})[kind] ||= clean();
  const calls=session.calls ||= {};
  const key="call/"+id,prior=calls[key];
  if(prior?.total)return;
  const oc=kind==="opencode";
  const read=oc?raw?.cache?.read:raw?.prompt_tokens_details?.cached_tokens ?? raw?.prompt_cache_hit_tokens;
  const write=oc?count(raw?.cache?.write):0;
  const reasoning=oc?raw?.reasoning:raw?.completion_tokens_details?.reasoning_tokens;
  const input=oc?count(raw?.input)+count(read)+write:raw?.prompt_tokens;
  const output=oc?count(raw?.output)+count(reasoning):raw?.completion_tokens;
  const split=valid(input) && valid(output);
  onContextInput?.(split && input>0?input:null);
  const total=!oc && valid(raw?.total_tokens)?raw.total_tokens:split?input+output:0;
  const row=clean();
  if(!total || !valid(total))row.missing++;
  else if(!split || input+output!==total)add(row,{reported:1,total,unsplit:1});
  else add(row,{reported:1,total,input,output,write,
    read:read<=input?read:0,noCache:+(!valid(read) || read>input),
    reasoning:reasoning<=output?reasoning:0,noReasoning:+(!valid(reasoning) || reasoning>output)});
  if(prior && row.missing){
    if(unconfirmed)prior.unconfirmed=true;
    return;
  }
  // An in-flight call is unknown until a provider reports actual usage.
  // Resolve that same entry, including after reload or a newer run.
  const receipt=calls[key] ||= {started:Date.now(),task:scope?.task?.id,phase:scope?.phase,
    runId:scope?.runId,round:scope?.round};
  receipt.total=row.total;
  receipt.unconfirmed=unconfirmed && !!row.missing;
  for(const target of projections(session,kind,scope,receipt)){
    if(prior && target.missing)target.missing--;
    add(target,row);
  }
  S.store?.touch?.();
}
// A preview and the final GET may contain the same completed steps. Only
// accept steps from the prompt already matched by readTurn.
function turn(owner,scope,onContextInput,ids=new Set(),prompt=[callId()]){
  const seen=new Set();
  return (messages,final)=>{
    for(const [index,m] of messages.entries()){
      const id=m.id || index;
      if(m.type!=="assistant" || seen.has(id) || (!final && !m.id))continue;
      if(!final && (!m.finish || !m.tokens || !(m.tokens.input || m.tokens.output)))continue;
      seen.add(id);
      const key="oc/"+JSON.stringify([...prompt,id]);
      ids.add(key);
      record(owner,"opencode",m.tokens,scope,onContextInput,key);
    }
  };
}
const exact=n=>n.toLocaleString("en-US");
const compact=new Intl.NumberFormat("en-US",{notation:"compact",maximumFractionDigits:1});
function describe(usage){
  if(!usage)return null;
  const entries=Object.entries(normalize(usage,false));
  if(!entries.length)return null;
  const s=clean();
  for(const [,row] of entries)add(s,row);
  const lines=[["本会话 · Tokens",s.reported?exact(s.total):"未上报"]];
  if(s.reported>s.unsplit){
    lines.push(["输入",exact(s.input)]);
    if(s.noCache<s.reported-s.unsplit){
      const rate=s.input && !s.noCache?" · "+(100*s.read/s.input).toFixed(1)+"%":"";
      lines.push(["其中缓存命中"+(s.noCache?"（部分）":""),exact(s.read)+rate,"sub"]);
    }
    if(s.write)lines.push(["其中缓存写入",exact(s.write),"sub"]);
    lines.push(["输出",exact(s.output)]);
    if(s.noReasoning<s.reported-s.unsplit)
      lines.push(["其中推理"+(s.noReasoning?"（部分）":""),exact(s.reasoning),"sub"]);
  }
  entries.forEach(([kind,row],i)=>lines.push([labels[kind]+" · "+exact(row.reported+row.missing)+" 次",
    row.reported?exact(row.total):"未上报",i?"":"source"]));
  if(s.unsplit)lines.push(["仅上报合计",exact(s.unsplit)+" 次"]);
  if(s.missing){
    const unknown=entries.reduce((n,[kind])=>n+Object.values(usage[kind].calls || {}).filter(c=>c.unconfirmed).length,0);
    if(unknown)lines.push(["结果和费用未知",exact(unknown)+" 次"]);
    if(s.missing>unknown)lines.push(["未计入用量",exact(s.missing-unknown)+" 次未上报"]);
  }
  return {badge:s.reported?compact.format(s.total):"—",lines};
}
function repairSummary(info){
  const breakdown=Object.entries(normalize(info.repairUsage)).map(([kind,row])=>{
    const n=row.reported+row.missing;
    return (kind==="full"?"定向补译":labels[kind])+" "+n+" 次"+
      (row.reported?" · "+exact(row.total)+" tokens":"")+
      (row.missing?" · "+row.missing+" 次用量未知":"");
  });
  return [info.sourceRepairReason,...breakdown].filter(Boolean).join(" · ");
}
function attribution(task,repair=false,phase=task?.stage || task?.kind){
  if(!task)return;
  task.costs ||= [];
  return {task,phase,runId:task.runId,round:task.runNumber || task.round || 1,
    callId:callId(),repair:repair?task:null};
}
function charges(session,kind,ids){
  return [...ids].map(key=>({key,total:session?.usage?.[kind]?.calls?.["call/"+key]?.total || null}));
}
// Each actual transport dispatch owns a durable intent. Polls, permission
// setup and streaming chunks never create calls or wait on the writer.
async function dispatchCall(opts,spec,send){
  const {usageOwner:session,usageScope:scope,onContextInput,signal}=opts;
  const {kind,model,remoteId,provider,input}=spec;
  const ledger=S.store?.intents;
  const id=callId(), ids=new Set();
  const oc=kind==="opencode";
  const owner={sessionId:session?.id,taskId:scope?.task?.id,phaseId:scope?.phase,
    runId:scope?.runId,round:scope?.round,repair:!!scope?.repair,purpose:session?kind:"model-test"};
  // Capture before awaiting the writer. A cancelled turn may already have
  // been replaced by the time its queued message ID arrives.
  const reply=oc && (session?.messages?.findLast(m=>m.partial && m.role==="assistant" &&
    (owner.taskId?m.parentTask===owner.taskId:!m.local)) || scope?.task?.activity?.at(-1));
  if(ledger){
    const inputDigest=opts.win?.crypto?.subtle && S.studyAPI?.fingerprint
      ?await S.studyAPI.fingerprint(opts.win,JSON.stringify(input)):id;
    const result=await ledger.begin({id,kind:"model",owner,inputDigest,
      payload:{model,provider,remoteId,blocks:opts.blockIds,started:Date.now(),
        translationScope:opts.translationScope,retryOf:opts.retryOf}});
    if(result.state!=="started")throw Error("该调用已有记录，请先核对结果。");
  }
  let sent=false,queued=false,complete=false,raw,problem,requestId,cacheKeys;
  const ticket={
    usage(value){raw=value;},
    received(value){if(value)requestId=value;},
    complete(){complete=true;},
    async queued(promptId){
      queued=true;
      await ledger?.update(id,{promptId});
      if(session)ticket.meter=turn(session,scope,onContextInput,ids,[remoteId,promptId]);
      if(reply)reply.modelCallId=id;
    }
  };
  try{
    if(signal?.aborted)throw Error("已停止");
    onContextInput?.check?.();
    sent=true;
    const result=await send(ticket);
    if(kind==="full" && opts.checkpoint){
      try{cacheKeys=await opts.checkpoint(result.text,id);}
      catch(error){globalThis.Zotero?.logError?.(error);}
    }
    return result;
  }catch(error){
    problem=error;
    throw error;
  }finally{
    const rejected=problem && !queued && problem.status>=400 && problem.status<500;
    const unconfirmed=!!problem && sent && !rejected && !complete;
    if(sent && !rejected && (!oc || !ids.size || unconfirmed)){
      ids.add(id);
      record(session,kind,raw,scope,onContextInput,id,unconfirmed);
    }
    if(ledger && unconfirmed && requestId){
      try{await ledger.update(id,{requestId});}
      catch(error){globalThis.Zotero?.logError?.(error);}
    }else if(ledger && !unconfirmed){
      const state=!sent?"unsent":rejected?"rejected":problem?"failed":"returned";
      const calls=charges(session,kind,ids);
      // A failed receipt write must not throw away an otherwise usable answer.
      try{await ledger.finish(id,{state,calls,requestId,status:problem?.status,cacheKeys});}
      catch(error){globalThis.Zotero?.logError?.(error);}
    }
  }
}

// An interrupted provider cannot be inferred to have charged zero. Keep
// this on the original session and run even when a later retry has started.
let backlog;
function locate(session,owner){
  if(!session)return;
  if(!owner.taskId)return {session};
  const task=session.messages.find(m=>m.study?.id===owner.taskId)?.study;
  if(task && !task.forkOwner)return {session,scope:{task,phase:owner.phaseId,
    runId:owner.runId,round:owner.round,repair:owner.repair?task:null}};
}
function recover(pending){
  backlog={ledger:S.store.intents,items:new Map()};
  if(!pending.length)return;
  const sessions=new Map((S.store.taskOwners?.() || S.store.allSessions()).map(s=>[s.id,s]));
  for(const {id,owner,payload} of pending){
    const target=locate(sessions.get(owner.sessionId),owner);
    if(!target)continue;
    record(target.session,owner.purpose,undefined,target.scope,undefined,id,true);
    const task=target.scope?.task;
    if(owner.purpose==="full" && task?.stage==="translate" && payload?.blocks?.length)
      task.unconfirmedTranslation=true;
    if(owner.purpose==="opencode" && payload?.promptId && /^ses_[A-Za-z0-9_-]+$/.test(payload.remoteId))
      backlog.items.set(id,{owner,payload});
  }
}
// Only startup intents are eligible. A second managed client may connect
// while these GETs are pending, or the original task may have been deleted.
function reconcileOpenCode(read){
  const batch=backlog;
  if(!batch?.items.size)return;
  return batch.running ||= reconcile(batch,read).finally(()=>{batch.running=null;});
}
async function reconcile(batch,read){
  const valid=()=>backlog===batch && batch.ledger===S.store.intents;
  for(const [id,{owner,payload}] of batch.items){
    if(!valid())return;
    const {remoteId,promptId}=payload;
    const reply=await read(remoteId,promptId).catch(()=>null);
    if(!reply || !valid())continue;
    const target=locate((S.store.taskOwners?.() || S.store.allSessions()).find(s=>s.id===owner.sessionId),owner);
    if(!target)continue;
    const {session,scope}=target;
    const row=session.usage?.opencode,unknown=row?.calls?.["call/"+id];
    if(!unknown?.unconfirmed)continue;
    const ids=new Set();
    turn(session,scope,undefined,ids,[remoteId,promptId])(reply.messages,true);
    // Replace the provisional prompt entry with actual assistant steps.
    // A step without tokens still counts as unreported, not unconfirmed.
    delete row.calls["call/"+id];
    for(const item of projections(row,"opencode",scope,unknown))if(item.missing)item.missing--;
    const saved=m=>m.modelCallId===id && (m.recovered || m.text===reply.text);
    if(reply.text && !session.messages.some(saved) && !scope?.task.activity?.some(saved)){
      const label=scope?" · "+(scope.task.title || "任务")+" · 第 "+scope.round+" 轮":"";
      const original=session.messages.findIndex(m=>m.modelCallId===id || owner.taskId && m.study?.id===owner.taskId);
      session.messages.splice(original<0?session.messages.length:original+1,0,{
        role:"assistant",local:true,recovered:true,modelCallId:id,parentTask:owner.taskId,
        runId:owner.runId,text:"已找回 OpenCode 回答"+label+"\n\n"+reply.text});
    }
    S.store.touch();
    try{
      await batch.ledger.finish(id,{state:"returned",calls:charges(session,"opencode",ids)},{snapshot:true});
      batch.items.delete(id);
    }catch(error){
      record(session,"opencode",undefined,scope,undefined,id,true);
      globalThis.Zotero?.logError?.(error);
    }
    S.conversations?.publish();
  }
}
function addTaskCosts(costs,study,usage){
  for(const bucket of study.costs || []){
    for(const [kind,counts] of Object.entries(normalize(bucket.usage,false) || {})){
      const total=costs[kind] ||= {};
      for(const [field,n] of Object.entries(counts))total[field]=(total[field]||0)+n;
    }
  }
  for(const [kind,total] of Object.entries(costs))
    Object.assign(total.calls ||= {},Object.fromEntries(Object.entries(usage?.[kind]?.calls || {}).filter(([,call])=>call.task===study.id)));
}
S.store?.installAccounting?.({normalize,addTaskCosts});
S.store?.onOpen?.(async({intents})=>{
  if(intents)recover(await intents.pending("model"));
  else backlog=undefined;
});
S.usage={record,turn,normalize,describe,repairSummary,attribution,dispatchCall,recover,reconcileOpenCode};
})(Scholar);
