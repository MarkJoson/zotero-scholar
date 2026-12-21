// Conversations own the public transcript. Agents own the operations that
// commands and MCP can delegate to. Transports and credentials stay local.
(function(S){
"use strict";
const registry=new Map(),commands=new Map(),tasks=new Map(),active=new Map();
// The relay advertises each wire schema once. A group selects a subset for
// one caller. Implementation details and replay policies never go over MCP.
const tools=new Map(),groups=new Map();
const delegatingTools=new Set(["task_create","translation_start","repair_start","margin_start","migration_preview","task_continue","task_control"]);
const submissions=new Set(["task_create","translation_start","margin_start","migration_preview","task_continue"]);
S.readingPage=ctx=>{
  const reader=ctx.reader?._internalReader;
  return (reader?._lastView || reader?._primaryView)?._iframeWindow?.PDFViewerApplication?.pdfViewer?.currentPageNumber;
};
const adaptedTools=new WeakMap();
function adaptDelegatingTool(tool){
  if(!tool || !delegatingTools.has(String(tool.name).replace(/^scholar_/,"")))return tool;
  if(adaptedTools.has(tool))return adaptedTools.get(tool);
  let adapted=tool;
  for(const key of ["inputSchema","parameters","schema"]){
    const schema=tool[key];
    if(!schema || typeof schema!=="object")continue;
    const properties=schema.properties && typeof schema.properties==="object"?schema.properties:{};
    if(Object.hasOwn(properties,"followUp"))continue;
    adapted={...adapted,[key]:{...schema,properties:{...properties,...(submissions.has(tool.name)?{requestId:{type:"string"}}:{}),followUp:{
      type:"boolean",
      description:"仅当多步目标需要子任务完成后依据结果继续推进时设为 true"
    }}}};
  }
  adaptedTools.set(tool,adapted);
  return adapted;
}
function registerTools(group,definitions,dispatch,once={}){
  const members=new Map(groups.get(group));
  for(const raw of definitions){
    const tool=adaptDelegatingTool(raw);
    const name=tool.name;
    if(!name || members.has(name) || (tools.has(name) && tools.get(name)!==tool))
      throw Error("工具重复或定义冲突 "+name);
    const policy=Object.hasOwn(once,name)?once[name]:false;
    members.set(name,{tool,dispatch,once:policy});
  }
  groups.set(group,members);
  for(const raw of definitions){
    const tool=adaptDelegatingTool(raw);
    tools.set(tool.name,tool);
  }
}
const schemas=group=>Array.from(groups.get(group)?.values() || [],entry=>entry.tool);
function register(agent){
  if(registry.has(agent.id))throw Error("重复的 Agent "+agent.id);
  const task=agent.task;
  if(task && (!task.kind || tasks.has(task.kind) || typeof task.run!=="function"))
    throw Error("任务重复或未绑定 "+task.kind);
  for(const tool of agent.tools || []){
    if(!Object.hasOwn(agent.actions || {},tool.name) || typeof agent.actions[tool.name]!=="function")
      throw Error("工具重复或未绑定 "+tool.name);
  }
  if(agent.tools)registerTools("reader",agent.tools,(name,scope,args)=>invoke(agent.id,name,scope,args),agent.once);
  registry.set(agent.id,agent);
  if(task)tasks.set(task.kind,{...task,agent:agent.id});
  for(const [name,command] of Object.entries(agent.commands || {}))
    commands.set(name,{...command,agent:agent.id,name});
}
function invoke(id,operation,scope,input){
  const agent=registry.get(id);
  if(!agent || !Object.hasOwn(agent.actions,operation))throw Error("未知的 Agent 操作");
  if(submissions.has(operation) && !scope.ctx?.operation && S.plans?.bindTool){
    const bound=S.plans.bindTool(operation,scope,input);
    if(bound)return S.plans.submitTool(bound);
  }
  return agent.actions[operation](scope,input);
}
function publish(session,agent,text,extra={}){
  const message={role:"assistant",agent,local:true,text,...extra};
  session.messages.push(message);
  S.store.touch();
  S.conversations?.publish();
  return message;
}
function toolset(names){
  return names.map(name=>{
    if(!tools.has(name))throw Error("未注册的工具 "+name);
    return tools.get(name);
  });
}
function delegate(name,scope,input){
  const entry=groups.get("reader")?.get(name);
  if(!entry?.dispatch)throw Error("未注册的工具 "+name);
  return entry.dispatch(name,scope,input);
}
// One delivery cache per user turn. Repeating a read must see later edits.
// Only operations explicitly declared by the owner can share a result.
function bindTools(group,dispatch){
  const members=groups.get(group),pending=new Map();
  return {tools:schemas(group),async invoke(name,scope,args){
    const entry=members?.get(name);
    const execute=dispatch || entry?.dispatch;
    if(!entry || !execute)throw Error("未注册的工具 "+name);
    const once=typeof entry.once==="function"?entry.once(args):entry.once;
    if(!once || args.requestId && submissions.has(name))return execute(name,scope,args);
    if(submissions.has(name) && S.plans?.bindTool){
      const input=S.plans.bindTool(name,scope,args);
      if(input){
        // Within a turn the same PDF may be requested implicitly and then
        // by key. Keep the first request's policy for later edition changes.
        const {bound}=input;
        const margin=input.resolution?.kind==="ready";
        const target=margin?{...bound.target,followAdopted:undefined}:bound.target;
        const key=S.core.signature([input.origin,{...bound,target}]);
        if(!pending.has(key))pending.set(key,{id:Zotero.Utilities.randomString(18),first:margin?input:null});
        const {id,first}=pending.get(key);
        return S.plans.submitTool(first || input,id);
      }
    }
    const key=S.core.signature([name,args]);
    if(pending.has(key)){
      const result=await pending.get(key);
      return {...result,reused:true,message:"同一轮已提交过该操作，未重复执行。"};
    }
    const operation=Promise.resolve(execute(name,scope,args));
    pending.set(key,operation);
    return operation;
  }};
}
// Only pass public messages from this paper's task, never runtime objects,
// unrelated library conversations or tool payloads.
function history(session,anchor,keys,used){
  if(!session || !anchor)return [];
  const start=session.messages.indexOf(anchor);
  if(start<0)return [];
  return session.messages.slice(start+1).filter(m=>!m.study && !m.guide && m.local && (m.agent || m.to) && !m.partial && !m.failed &&
    m.text && (!m.parentTask || m.parentTask===anchor.study?.id) && (!S.memory || S.memory.canReplay(m,keys)))
    .slice(-6).map(m=>{
      if(m.role!=="user")used?.push(...(m.contextUsage?.keys || m.memoryKeys || []));
      return {from:m.role==="user"?"user":m.agent || "reader",text:m.text.slice(0,750)};
    });
}
// Split a model's streamed snapshots at each delegation, so a child reply
// appears between its caller's request and the caller's follow-up.
function stream(job,agent,mirror){
  const parts=[];
  function open(){
    const m=publish(job.thread,agent,"",{parentTask:job.id,steps:[],trace:[],partial:true,
      contextUsage:{keys:job.onContextInput?.keys || []}});
    mirror.messages.push(m);
    parts.push(m);
  }
  open();
  return {
    get current(){return parts.at(-1);},
    trace(text){parts.at(-1).trace.push(text);},
    handoff(child){
      mirror.messages.push(child);
      delete parts.at(-1).partial;
      open();
    },
    update({steps,text}){
      let part=0,tools=0;
      // A tool can emit several process events or no legacy trace at all.
      // Boundaries follow the model's actual MCP invocations.
      const counts=parts.map(m=>m.timeline?.filter(e=>e.type==="tool" && e.name).length ?? m.trace.length);
      for(const m of parts){m.steps=[];m.text="";}
      for(const step of steps){
        const m=parts[part];
        m.steps.push(step);
        if(step.tool && ++tools===counts[part] && part+1<parts.length){
          part++;tools=0;
        }
      }
      parts[part].text=text;
    },
    finish(){
      for(const m of parts){
        delete m.partial;
        for(const step of m.steps)if(step.status==="running")step.status="stopped";
        if(m.text || m.steps.length || m.trace.length || m.timeline?.length)continue;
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
  const origin=session.id;
  if(!keepDraft)session.draft="";
  if(command.openSession){
    session=command.openSession(ctx,session,arg);
    if(!session){S.store.touch();S.conversations?.publish(ctx.key);return true;}
  }
  if(session.pending)S.store.promote(ctx.key,session);
  if(!command.openSession && !session.messages.length)session.title=command.name+" · "+ctx.title.slice(0,26);
  session.messages.push({role:"user",text,local:true,to:command.agent});
  S.store.touch();
  S.conversations?.publish(ctx.key);
  const reply=(body,extra)=>publish(session,command.agent,body,extra);
  return (async()=>{
    let task;
    try{
      if(command.phase){
        task={phase:command.phase,startedAt:Date.now(),controller:new ctx.win.AbortController()};
        active.set(session,task);
        session.status="running";S.conversations?.publish(ctx.key);
      }
      const scope={ctx,session,message,reply,origin,signal:task?.controller.signal};
      const result=await invoke(command.agent,command.action,scope,arg);
      if(typeof result==="string")reply(result);
    }catch(error){reply(task?.controller.signal.aborted?"已停止":error.message,{failed:true});}
    finally{
      if(task){
        active.delete(session);
        session.status=task.controller.signal.aborted?"stopped":"idle";
        S.store.touch();S.conversations?.publish(ctx.key);
      }
    }
    return true;
  })();
}
// Persist a short public receipt, never entire PDF contents, raw tool arguments or credentials.
S.describeToolResult=(name,r={})=>{
  if(r.error)return String(r.error).slice(0,360);
  if(r.pending && r.message)return r.message;
  const scope=r.scope==="range"?"第 "+r.pageFrom+"–"+r.pageTo+" 页":{all:"全文",page:"当前页",selected:"选段"}[r.scope];
  const detail=[r.document?.title,r.document?.label,scope,r.arxiv,r.paperKey,r.collection,r.originalAttached?"英文 PDF 已入库":"",
    r.background?"后台任务已提交":r.status,r.phase,r.job].filter(Boolean);
  if(r.scheduled==="margin")detail.push("译稿入库后自动生成全文旁注");
  if(r.failure)detail.push(r.failure);
  if(r.plugin)detail.push("Scholar "+r.plugin,"Zotero "+r.zotero,"最近 "+r.recentFailures.length+" 次工具失败");
  if(r.cache?.cooldownUntil)detail.push("arXiv 冷却至 "+r.cache.cooldownUntil);
  if(r.cache?.original!=null)detail.push("原文"+(r.cache.original?"已缓存":"未缓存")+"，源码"+(r.cache.source?"已缓存":"未缓存"));
  if(r.download)detail.push(r.download.origin);
  if(r.sourceReport)detail.push(r.sourceReport.main,r.sourceReport.unresolved?"原稿有未解析引用":r.sourceReport.citations!=null?"原稿 "+r.sourceReport.citations+" 条引文":"");
  if(r.workspace?.total)detail.push(r.workspace.total+" 份日志");
  if(r.workspace?.error)detail.push(r.workspace.error);
  if(r.pending)detail.push("待确认");
  if(name==="grep" && r.rows)detail.push("命中 "+r.rows.length+" 条，扫描 "+r.scanned+" 个文件");
  else if(name==="read" && r.start)detail.push("第 "+r.start+"–"+r.end+" 行，共 "+r.total+" 行");
  else if(name==="task_read" && !r.job && r.rows?.length)detail.push(r.rows[0].title,r.rows[0].status);
  else if(name==="bash")detail.push(r.sandbox,r.command,"退出码 "+r.exitCode);
  else if(name==="project" && r.tools && r.sandbox)detail.push(r.sandbox,Object.values(r.tools).filter(t=>t.path).length+" 个可用程序");
  else if(name==="project" && r.capabilities)detail.push(r.main,r.draft?"有草稿":"无待验证修改",r.total+" 个文件");
  else if(name==="project" && r.artifact)detail.push("已生成 "+r.artifact);
  else if(name==="project" && r.changes)detail.push(r.path,r.exitCode?"退出码 "+r.exitCode:r.total+" 个文件有变化");
  else if(name==="project" && r.text!=null)detail.push(r.path,r.text.length+" 字符");
  else if(name==="project" && r.compiler)detail.push(r.compiler.command,"退出码 "+r.compiler.exitCode);
  else if(r.diagnostic?.compiler)detail.push(r.diagnostic.compiler.program,"退出码 "+r.diagnostic.compiler.exitCode);
  else if(Number.isInteger(r.total) && (r.total || !r.job))detail.push("共 "+r.total+" 项");
  else if(Array.isArray(r.results))detail.push(r.results.length+" 条结果");
  if(name==="catalog" && r.text)detail.push(r.text);
  if(name==="arxiv_import")detail.unshift(r.created?"已导入":"已复用",r.title);
  if(r.message)detail.push(r.message);
  return detail.filter(Boolean).join(" · ").slice(0,420) || "已返回结果";
};
// The same registered actions are exposed to the reader over both transports.
S.agents={register,perform,invoke,publish,delegate,toolset,route,stream,history,registerTools,bindTools,
  task:kind=>tasks.get(kind),tasks:()=>Array.from(tasks.values()),
  tools:(group="reader")=>schemas(group),allTools:()=>Array.from(tools.values()),
  hasTool:(name,group="reader")=>!!groups.get(group)?.has(name),
  progress:session=>active.get(session),
  stop:session=>active.get(session)?.controller.abort(),
  stopAll(){for(const task of active.values())task.controller.abort();},
  label:id=>registry.get(id)?.label,commands:()=>[...commands.values()]};
})(Scholar);
