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
        row.calls[id]={started:c.started,total:count(c.total),task:str(c.task),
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
// Chat completion details are included in the parent counts. OpenCode v2
// reports disjoint buckets, including cache writes and reasoning.
function record(owner,kind,raw,scope,onContextInput,id=scope?.callId || callId()){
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
  if(prior && row.missing)return;
  // An in-flight call is unknown until a provider reports actual usage.
  // Resolve that same entry, including after reload or a newer run.
  const receipt=calls[key] ||= {started:Date.now(),task:scope?.task?.id,phase:scope?.phase,
    runId:scope?.runId,round:scope?.round};
  receipt.total=row.total;
  const apply=target=>{
    if(prior && target.missing)target.missing--;
    add(target,row);
  };
  apply(session);
  const repair=scope?.task?scope.repair:scope;
  if(repair)apply((repair.repairUsage ||= {})[kind] ||= clean());
  if(scope?.task){
    const {task}=scope,{round,phase,runId}=receipt;
    const costs=task.costs ||= [];
    let bucket=costs.find(r=>r.round===round && r.phase===phase);
    if(!bucket){bucket={round,runId,phase,usage:{}};costs.push(bucket);}
    apply(bucket.usage[kind] ||= clean());
  }
  S.store?.touch?.();
}
// A preview and the final GET may contain the same completed steps. Only
// accept steps from the prompt already matched by readTurn.
function turn(owner,scope,onContextInput){
  const seen=new Set(),prompt=callId();
  return (messages,final)=>{
    for(const [index,m] of messages.entries()){
      const id=m.id ?? index;
      if(m.type!=="assistant" || seen.has(id))continue;
      if(!final && (!m.finish || !m.tokens || !(m.tokens.input || m.tokens.output)))continue;
      seen.add(id);
      record(owner,"opencode",m.tokens,scope,onContextInput,m.id?"oc/"+m.id:prompt+"/"+index);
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
  if(s.missing)lines.push(["未计入用量",exact(s.missing)+" 次未上报"]);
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
function dispatch(owner,kind,scope){
  const id=callId();
  record(owner,kind,undefined,scope,undefined,id);
  return (usage,onContextInput)=>record(owner,kind,usage,scope,onContextInput,id);
}
S.usage={record,turn,normalize,describe,repairSummary,attribution,dispatch};
})(Scholar);
