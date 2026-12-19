// Conversations own the public transcript. Agents own the operations that
// commands and MCP can delegate to. Transports and credentials stay local.
(function(S){
"use strict";
const registry=new Map(),commands=new Map(),tools=new Map(),active=new Map();
function register(agent){
  if(registry.has(agent.id))throw Error("重复的 Agent "+agent.id);
  registry.set(agent.id,agent);
  for(const [name,command] of Object.entries(agent.commands || {}))
    commands.set(name,{...command,agent:agent.id,name});
  for(const tool of agent.tools || []){
    if(tools.has(tool.name) || typeof agent.actions?.[tool.name]!=="function")
      throw Error("工具重复或未绑定 "+tool.name);
    tools.set(tool.name,{agent:agent.id,tool});
  }
}
function invoke(id,operation,scope,input){
  const agent=registry.get(id);
  if(!agent || !Object.hasOwn(agent.actions,operation))throw Error("未知的 Agent 操作");
  return agent.actions[operation](scope,input);
}
function publish(session,agent,text,extra={}){
  const message={role:"assistant",agent,local:true,text,...extra};
  session.messages.push(message);
  S.store.touch();
  S.refreshStudySessions?.();
  return message;
}
function toolset(names){return names.map(name=>tools.get(name).tool);}
function delegate(name,scope,input){
  const target=tools.get(name);
  if(!target)throw Error("未注册的工具");
  return invoke(target.agent,name,scope,input);
}
// Only pass public messages from this paper's task, never runtime objects,
// unrelated library conversations or tool payloads.
function history(session,anchor){
  if(!session || !anchor)return [];
  const start=session.messages.indexOf(anchor);
  if(start<0)return [];
  return session.messages.slice(start+1).filter(m=>!m.study && !m.guide && m.local && (m.agent || m.to) && !m.partial && !m.failed &&
    m.text && (!m.parentTask || m.parentTask===anchor.study?.id))
    .slice(-6).map(m=>({from:m.role==="user"?"user":m.agent || "reader",text:m.text.slice(0,750)}));
}
// Split a model's streamed snapshots at each delegation, so a child reply
// appears between its caller's request and the caller's follow-up.
function stream(job,agent,mirror){
  const parts=[];
  function open(){
    const m=publish(job.thread,agent,"",{parentTask:job.id,steps:[],trace:[],partial:true});
    mirror.messages.push(m);
    parts.push(m);
  }
  open();
  return {
    trace(text){parts.at(-1).trace.push(text);},
    handoff(child){
      mirror.messages.push(child);
      delete parts.at(-1).partial;
      open();
    },
    update({steps,text}){
      let part=0,tools=0;
      for(const m of parts){m.steps=[];m.text="";}
      for(const step of steps){
        const m=parts[part];
        m.steps.push(step);
        if(step.tool && ++tools===m.trace.length && part+1<parts.length){
          part++;tools=0;
        }
      }
      parts[part].text=text;
    },
    finish(){
      for(const m of parts){
        delete m.partial;
        for(const step of m.steps)if(step.status==="running")step.status="stopped";
        if(m.text || m.steps.length || m.trace.length)continue;
        for(const session of [job.thread,mirror]){
          const i=session.messages.indexOf(m);
          if(i>=0)session.messages.splice(i,1);
        }
      }
    }
  };
}
function route(ctx,session,text){
  const match=/^[/@＠]([^\s]+)\s*([\s\S]*)$/u.exec(text.trim());
  const explicit=match && commands.get(match[1]);
  const command=explicit || [...commands.values()].find(c=>c.matches?.(session,text.trim()));
  if(!command)return false;
  const arg=explicit?match[2]:text.trim();
  return runCommand(ctx,session,command,arg,text,false);
}
function perform(ctx,session,name,arg="",message){
  const command=commands.get(name);
  if(!command || session.archived || session.status==="running")return;
  return runCommand(ctx,session,command,arg,["用户选择",name,arg].filter(Boolean).join(" · "),true,message);
}
function runCommand(ctx,session,command,arg,text,keepDraft,message){
  if(command.forward)return invoke(command.agent,command.action,{ctx,session},arg);
  if(!keepDraft)session.draft="";
  if(command.openSession){
    session=command.openSession(ctx,session,arg);
    if(!session){S.store.touch();S.refreshStudySessions();return true;}
  }
  if(session.pending)S.store.promote(ctx.key,session);
  if(!command.openSession && !session.messages.length)session.title=command.name+" · "+ctx.title.slice(0,26);
  session.messages.push({role:"user",text,local:true,to:command.agent});
  S.store.touch();
  S.refreshStudySessions();
  const reply=(body,extra)=>publish(session,command.agent,body,extra);
  return (async()=>{
    let task;
    try{
      if(command.phase){
        task={phase:command.phase,startedAt:Date.now(),controller:new ctx.win.AbortController()};
        active.set(session,task);
        session.status="running";S.refreshStudySessions();
      }
      const result=await invoke(command.agent,command.action,{ctx,session,message,reply,signal:task?.controller.signal},arg);
      if(typeof result==="string")reply(result);
    }catch(error){reply(task?.controller.signal.aborted?"已停止":error.message,{failed:true});}
    finally{
      if(task){
        active.delete(session);
        session.status=task.controller.signal.aborted?"stopped":"idle";
        S.store.touch();S.refreshStudySessions();
      }
    }
    return true;
  })();
}
// Persist a short public receipt, never entire PDF contents, raw tool arguments or credentials.
S.describeToolResult=(name,r={})=>{
  if(r.error)return String(r.error).slice(0,360);
  const detail=[r.arxiv,r.paperKey,r.collection,r.originalAttached?"英文 PDF 已入库":"",
    r.background?"后台任务已提交":r.status,r.phase,r.job].filter(Boolean);
  if(r.failure)detail.push(r.failure);
  if(r.plugin)detail.push("Scholar "+r.plugin,"Zotero "+r.zotero,"最近 "+r.recentFailures.length+" 次工具失败");
  if(r.cache?.cooldownUntil)detail.push("arXiv 冷却至 "+r.cache.cooldownUntil);
  if(r.cache?.original!=null)detail.push("原文"+(r.cache.original?"已缓存":"未缓存")+"，源码"+(r.cache.source?"已缓存":"未缓存"));
  if(r.pending)detail.push("待确认");
  if(name==="grep" && r.rows)detail.push("命中 "+r.rows.length+" 条，扫描 "+r.scanned+" 个文件");
  else if(name==="read" && r.start)detail.push("第 "+r.start+"–"+r.end+" 行，共 "+r.total+" 行");
  else if(name==="task_read" && !r.job && r.rows?.length)detail.push(r.rows[0].title,r.rows[0].status);
  else if(Number.isInteger(r.total))detail.push("共 "+r.total+" 项");
  else if(Array.isArray(r.results))detail.push(r.results.length+" 条结果");
  if(name==="catalog" && r.text)detail.push(r.text);
  if(name==="arxiv_import")detail.unshift(r.created?"已导入":"已复用",r.title);
  if(r.message)detail.push(r.message);
  return detail.filter(Boolean).join(" · ").slice(0,420) || "已返回结果";
};
// The same registered actions are exposed to the reader over both transports.
S.agents={register,perform,invoke,publish,delegate,toolset,route,stream,history,
  tools:()=>[...tools.values()].map(entry=>entry.tool),
  hasTool:name=>tools.has(name),
  progress:session=>active.get(session),
  stop:session=>active.get(session)?.controller.abort(),
  stopAll(){for(const task of active.values())task.controller.abort();},
  label:id=>registry.get(id)?.label,commands:()=>[...commands.values()]};
})(Scholar);
