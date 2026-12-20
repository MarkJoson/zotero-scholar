// Sessions own totals. A task owns its calls even when the repair transcript
// is mirrored elsewhere. Forks inherit messages, never the parent's spend.
(function(S){
"use strict";
const labels={opencode:"OpenCode",chat:"对话",full:"全文翻译",quick:"划词快译"};
const fields=["total","input","output","read","write","reasoning","reported","missing","unsplit","noCache","noReasoning"];
const valid=n=>Number.isSafeInteger(n) && n>=0;
const count=n=>valid(n)?n:0;
const clean=row=>Object.fromEntries(fields.map(k=>[k,count(row?.[k])]));
function normalize(data){
  const out={};
  for(const key of Object.keys(labels)){
    const row=clean(data?.[key]);
    if(row.reported || row.missing)out[key]=row;
  }
  return out;
}
function add(to,from){
  for(const key of fields)to[key]+=count(from[key]);
}
// Chat completion details are included in the parent counts. OpenCode v2
// reports disjoint buckets, including cache writes and reasoning.
function record(owner,kind,raw,scope,onContextInput){
  if(!owner || !Object.hasOwn(labels,kind))return;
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
  add((owner.usage ||= {})[kind] ||= clean(),row);
  const repair=scope?.task?scope.repair:scope;
  if(repair)add((repair.repairUsage ||= {})[kind] ||= clean(),row);
  if(scope?.task){
    const {task,round,phase}=scope;
    const costs=task.costs ||= [];
    let bucket=costs.find(r=>r.round===round && r.phase===phase);
    if(!bucket){bucket={round,phase,usage:{}};costs.push(bucket);}
    add(bucket.usage[kind] ||= clean(),row);
  }
  S.store?.touch?.();
}
// A preview and the final GET may contain the same completed steps. Only
// accept steps from the prompt already matched by readTurn.
function turn(owner,scope,onContextInput){
  const seen=new Set();
  return (messages,final)=>{
    for(const [index,m] of messages.entries()){
      const id=m.id ?? index;
      if(m.type!=="assistant" || seen.has(id))continue;
      if(!final && (!m.finish || !m.tokens || !(m.tokens.input || m.tokens.output)))continue;
      seen.add(id);
      record(owner,"opencode",m.tokens,scope,onContextInput);
    }
  };
}
const exact=n=>n.toLocaleString("en-US");
const compact=new Intl.NumberFormat("en-US",{notation:"compact",maximumFractionDigits:1});
function describe(usage){
  if(!usage)return null;
  const entries=Object.entries(normalize(usage));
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
  return {task,phase,round:task.round || 1,repair:repair?task:null};
}
S.usage={record,turn,normalize,describe,repairSummary,attribution};
})(Scholar);
