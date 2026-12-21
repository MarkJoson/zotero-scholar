// The conversation owns the public record. Only the prompt boundary, public
// assistant text and the local tool boundary publish here. Transport objects,
// provider errors, reasoning parts and credentials never enter the transcript.
(function(S){
"use strict";
const hidden=/^(?:authorization|proxy-authorization|headers|cookie|set-cookie|(?:x-)?api[_-]?key|password|ocPassword|fullKey|translateKey|config|access[_-]?token|refresh[_-]?token|secret|credentials|reasoning(?:_content)?|thinking)$/i;
function redact(text,secrets=[]){
  let value=String(text ?? "");
  for(const secret of secrets)if(secret)value=value.replaceAll(secret,"[已隐藏]");
  return value.replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9_.+\/=~-]+|\bsk-[A-Za-z0-9_-]{12,}/gi,"[已隐藏]")
    .replace(/((?:api[_-]?key|authorization|password|access[_-]?token)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi,"$1[已隐藏]");
}
function excerpt(value,limit){
  return value.length<=limit?value:value.slice(0,limit*0.75)+"\n…（已截取）…\n"+value.slice(-limit*0.25);
}
// Live snapshots can end in the middle of a key, or start partway
// through one after the worker trims a long line.
function streamText(text,secrets){
  let value=redact(text,secrets);
  for(const secret of secrets){
    if(typeof secret!=="string")continue;
    for(let n=Math.min(value.length,secret.length-1);n>=4;n--){
      if(value.endsWith(secret.slice(0,n)))value=value.slice(0,-n)+"[已隐藏]";
      if(value.startsWith(secret.slice(-n)))value="[已隐藏]"+value.slice(n);
    }
  }
  return value;
}
// Detach objects from the running job. Keep short JSON values structured so
// the view can show the actual command or file without parsing display text.
function snapshot(value,secrets){
  if(typeof value==="string")return excerpt(redact(value,secrets),24000);
  if(value==null)return value;
  try{
    const json=JSON.stringify(value,(key,v)=>hidden.test(key)?undefined:typeof v==="string"?redact(v,secrets):v);
    return json.length>24000?excerpt(json,24000):JSON.parse(json);
  }catch{return "（无法保存此项输出）";}
}
function toolStatus(result){
  const failed=result?.error || result?.ok===false || (Number.isInteger(result?.exitCode) && result.exitCode!==0);
  return failed?"error":"completed";
}
function changed(refresh,change){
  S.store?.touch?.(change);
  if(refresh)refresh();else S.conversations?.publish();
}
function progress(target,text,refresh){
  if(!target || !text)return;
  (target.timeline ||= []).push({type:"progress",text:excerpt(redact(text),3000),at:Date.now()});
  changed(refresh);
}
// Route worker frames to the originating invocation, even when the active
// session changes while multiple MCP calls are running.
const outputs=new WeakMap();
function output(args,frame){outputs.get(args)?.(frame);}
function recorder({target,agent,goal,refresh,job,batch=false,change}){
  const updated=()=>change?.() || (job?.message?.study?.id ? {task:job.message.study.id}:undefined);
  const plan=job?.thread && job.message?.study?.id && S.plans?.get?.(job.thread,job.message);
  const runNumber=plan?.runs.length;
  function trace(type,fields){
    if(plan && plan.runs.length===runNumber)S.plans.event(plan,type,{agent,...fields});
  }
  const running=new WeakMap();
  const current=()=>typeof target==="function"?target():target;
  function append(event){
    const owner=current();
    if(owner)(owner.timeline ||= []).push(event);
    return owner;
  }
  function tool(name,args,secrets=[],wireName){
    const event={type:"tool",tool:name,args:snapshot(args,secrets),at:Date.now(),status:"running"};
    if(wireName)event.name=wireName;
    const owner=append(event);
    if(plan){
      event.planEvent=plan.seq+1;
      trace("tool.started",{tool:name,ref:event.planEvent});
    }
    function finish(result,status,summary){
      if(event.status!=="running")return;
      event.status=status || toolStatus(result);
      event.endedAt=Date.now();
      if(result!==undefined)event.result=snapshot(result,secrets);
      const detail=summary || result?.error || (Number.isInteger(result?.exitCode) && "退出码 "+result.exitCode);
      if(detail)event.summary=excerpt(redact([result?.sandbox,detail].filter(Boolean).join(" · "),secrets),500);
      trace("tool.finished",{tool:name,ref:event.planEvent,status:event.status,summary:event.summary});
      changed(refresh,updated());
    }
    if(!wireName)changed(refresh,updated());
    function stream({stdout="",stderr="",sandbox}){
      if(event.status!=="running")return;
      event.result=snapshot({stdout:streamText(stdout,secrets),stderr:streamText(stderr,secrets),sandbox},secrets);
      if(refresh)refresh();else S.conversations?.publish(job?.ctx?.key);
    }
    return Object.assign(finish,{event,owner,stream});
  }
  function report(args,summary){
    running.get(args)?.(summary);
  }
  function text(value){
    if(!value)return;
    append({type:"text",text:excerpt(redact(value),24000),at:Date.now()});
    changed(refresh,updated());
  }
  function guidance(messages){
    for(const m of messages)append({type:"guidance",guideId:m.guide.id,from:m.guide.from,text:redact(m.text),at:Date.now()});
    if(messages.length)changed(refresh,updated());
  }
  async function run(opts,send){
    const {config,signal,research}=opts;
    const secrets=[config.apiKey,config.translateKey,config.fullKey,config.managed?.apiKey];
    const calls=new Map();
    let closed=false;
    function request(model,system,input,historyCount=0){
      const text=excerpt(redact([system,!batch && input].filter(Boolean).join("\n\n"),secrets),32000);
      if(batch){
        // Parallel translation groups share instructions. Record changes
        // (including user steering), never a second copy of the entire paper.
        const existing=current()?.timeline?.findLast(e=>e.type==="request" && e.batch && e.model===model && e.text===text);
        if(existing){existing.count++;S.store?.touch?.(updated());return;}
      }
      const tools=research?.tools?.map(t=>"scholar_"+t.name);
      const purpose=excerpt(redact(goal,secrets),500);
      trace("model.request",{model,goal:purpose});
      append({type:"request",model,agent,text,at:Date.now(),goal:purpose,
        ...(tools?.length?{tools}:{}),
        ...(batch?{batch:true,count:1}:{}),...(historyCount?{historyCount}:{})});
      changed(refresh,updated());
    }
    // OpenCode sends cumulative snapshots. The first poll can be later than
    // the actual MCP call, even later than a delegation to another agent.
    // Anchor each public preamble to its tool, in the original message.
    // Distinct MCP tools may be scheduled concurrently or never dispatched.
    // Match by occurrence within each tool name, not the global poll index.
    function queue(name){
      if(!calls.has(name))calls.set(name,{started:[],prefixes:[]});
      return calls.get(name);
    }
    function attach(group,index){
      const call=group.started[index],text=group.prefixes[index];
      if(!call?.owner || !text)return;
      if(call.prefix){call.prefix.text=text;return;}
      call.prefix={type:"text",text,at:call.event.at};
      const list=call.owner.timeline;
      list.splice(list.indexOf(call.event),0,call.prefix);
      S.store?.touch?.(updated());
    }
    function frame(next){
      if(closed || signal?.aborted)return;
      const seen=new Map();
      let text="";
      for(const step of next.steps){
        if(step.text)text+=step.text;
        if(!step.tool)continue;
        const group=queue(step.tool),i=seen.get(step.tool) || 0;
        if(text && text!==group.prefixes[i]){
          group.prefixes[i]=excerpt(redact(text,secrets),24000);
          attach(group,i);
        }
        seen.set(step.tool,i+1);text="";
      }
      opts.onProgress?.(next);
    }
    function start(name,args){
      if(closed || signal?.aborted)throw Error("已停止");
      const finish=tool(name,args,secrets,"scholar_"+name);
      const group=queue(name);
      group.started.push(finish);
      attach(group,group.started.length-1);
      changed(refresh,updated());
      return finish;
    }
    const observed=research && {...research,async invoke(name,args,...rest){
      const finish=start(name,args);
      if(args && typeof args==="object")outputs.set(args,finish.stream);
      if(args && typeof args==="object")running.set(args,summary=>{
        if(!closed)finish.event.summary=excerpt(redact(summary,secrets),500);
      });
      try{
        const result=await research.invoke(name,args,...rest);
        finish(result);
        return result;
      }catch(error){
        if(signal?.aborted)finish(undefined,"stopped");
        else finish({error:error.message || "工具执行失败"},"error");
        throw error;
      }finally{running.delete(args);outputs.delete(args);}
    }};
    function close(){
      closed=true;
      for(const group of calls.values())for(const finish of group.started)finish(undefined,"stopped");
    }
    signal?.addEventListener("abort",close,{once:true});
    try{
      return await send({...opts,research:observed,onRequest:request,
        onInvalidTool:(name,raw,error)=>start(name,raw)({error}),
        onProgress:opts.onProgress && frame});
    }finally{
      signal?.removeEventListener("abort",close);
      close();
    }
  }
  return {run,tool,guidance,report,text,progress:text=>progress(current(),text,refresh)};
}
S.events={recorder,progress,toolStatus,redact,output};
})(Scholar);
