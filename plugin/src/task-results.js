// Agent-to-agent reads use the same conversation receipts the user can see.
// Delegating readers follow an explicit translation link. Never serialize
// a job, model config, live Zotero item or an entire conversation.
(function(S){
"use strict";
const job={type:"string",description:"本会话中已有的任务 id。"};
const number={type:"integer",minimum:1,description:"原始段落、批注或诊断序号，从 1 开始。"};
const object=(properties,required=[])=>({type:"object",properties,required,additionalProperties:false});
const read={name:"task_read",description:"查看本会话及当前项目保留的任务与实际进度。不填 job 列出任务（最新在前）。指定 job 读取旁注、迁移预览或排版诊断。number 查看某项，offset 和 nextOffset 用于分页。checked 表示当前勾选，written 才是已写入。请勿轮询。",
  inputSchema:object({job,number,offset:{type:"integer",minimum:0},limit:{type:"integer",minimum:1}})};
const revise={name:"task_continue",description:"用户要求修改已有的旁注或迁移预览时，按 job 精确委托原 Agent 续聊，instruction 传达用户要求。已有任务运行中时转交要求。重启后先从本机恢复。修订预览不写入，不重复启动。",
  inputSchema:object({job,instruction:{type:"string"}},["job","instruction"])};
const control={name:"task_control",description:"按任务编号诊断或处理问题。runExtra 仅运行追加到内置任务的步骤，不重新翻译。guide 通过 instruction 向运行中的 Agent 传递建议。restore 本地恢复旁注或迁移预览，无需模型。select 按 numbers 序号数组和 checked 修改勾选，写入由用户在预览确认。diagnose 不填 job 读取插件版本、服务配置状态、运行时、arXiv 冷却和近期失败工具。用户要求重连托管 OpenCode 时用 reconnect，不填 job，等所有在途请求结束后释放服务，下次使用时重启。指定 job 诊断失败阶段、请求和缓存。待选择时向用户展示 mainChoices，仅在用户明确指定主文件后用 resume 和 main 传入所选相对路径。翻译出错后 resume 从失败处继续，retry 可按 stage 重做指定阶段并作废下游结果。retry 指定 review 只读取本地报告，不重新编译。仅用户明确要求重新付费翻译时才重做已完成的 translate。用户要求处理时可 retry 续跑失败任务、recompile 本地复编、repair 委托排版修复、balance 试排关闭双栏平衡、pause/resume 暂停或继续修复、stop 停止运行。不要盲目重试，禁止轮询。",
  inputSchema:object({job,numbers:{type:"array",items:number,minItems:1},checked:{type:"boolean"},main:{type:"string"},stage:{type:"string",enum:["acquire","source","translate","compile","review","repair","publish"]},action:{type:"string",enum:["runExtra","guide","restore","select","diagnose","reconnect","retry","recompile","repair","balance","pause","resume","stop"]},instruction:{type:"string"}},["action"])};
Object.assign(S.toolLabels,{task_control:"诊断与处理任务",task_read:"查阅任务结果",task_continue:"委托修订预览"});
const messages=session=>session.messages.filter(m=>m.study?.id).reverse();
function locate(scope,id){
  const {session}=scope;
  if(!id || messages(session).some(m=>m.study.id===id))return session;
  const project=scope.ctx?.key;
  const entry=project && S.store?.taskEntry?.(id,project);
  if(entry?.session?.taskView)return entry.session;
  return S.projects?.linked(scope).find(l=>l.message.study.id===id)?.thread || session;
}
function summary(m,allowed=true){
  const t=m.study,live=S.studyJob(m);
  const status={job:t.id,kind:t.kind,title:t.title,agent:m.agent,source:t.item,target:t.target,arxiv:t.arxiv,
    status:live?S.tasks.taskStatus(live):t.status,parent:t.parent};
  if(t.kind==="margin")Object.assign(status,{document:t.document,scope:t.scope,page:t.pageIndex==null?undefined:t.pageIndex+1,
    pageFrom:t.pageFrom,pageTo:t.pageTo,marginStats:t.marginStats});
  if(!allowed)return status;
  if(t.kind==="full")status.document=S.documents?.accepted(t)?.ref;
  if(t.kind==="custom")Object.assign(status,{children:t.children,outputs:t.outputs,awaitingChild:t.awaitingChild});
  return {...status,phase:live?.phase || t.phase,goal:t.goal,waitingReason:t.waitingReason,inspection:t.inspection,
    repairOutcome:t.repairDecision?.outcome,
    main:t.main || t.sourceMain,mainReason:t.mainReason,download:t.download,sourceReport:t.sourceReport,mainChoices:t.main?undefined:t.mainChoices,result:S.tasks?.resultKey?S.tasks.resultKey(t):t.result,caption:live?.caption || t.caption,stage:t.stage,
    stages:t.stages?.map(({key,state,summary})=>({key,state,summary})),
    diagnostic:t.diagnostic,project:t.mode==="tex"?{job:t.id,roots:["src","logs","build"]}:undefined,
    canRestore:!live && !!S.tasks?.canRestore?.(m),
    canResume:!!S.tasks?.canResume?.(m)};
}
function replay(scope,message){
  if(!S.memory)return true;
  const keys=message.contextUsage?.keys ?? message.memoryKeys;
  if(scope.onContextInput){
    if(!scope.onContextInput.accepts(keys))return false;
    scope.onContextInput.add(keys);
    return true;
  }
  return S.memory.canReplay(message,scope.ctx?S.memory.activeKeys(scope.ctx,scope.collection):new Set());
}
function inspect(scope,{job,number,offset,limit}={}){
  const session=locate(scope,job);
  const all=messages(session);
  if(!job){
    for(const link of S.projects?.linked(scope) || [])all.push(link.message);
    const key=scope.ctx?.key;
    if(key)for(const item of S.store?.taskEntries?.(key) || []){
      if(item.session.taskView && !all.some(m=>m.study.id===item.message.study.id))all.push(item.message);
    }
  }
  if(!job){
    const page=S.pdfText.page(all,offset,limit);
    return {...page,rows:page.rows.map(m=>summary(m,replay(scope,m)))};
  }
  const m=all.find(m=>m.study.id===job);
  if(!m)return {error:"本会话找不到这个任务，请先用 task_read 确认编号。"};
  const live=S.studyJob(m),t=m.study;
  if(!live && scope.ctx && S.tasks?.canRestore?.(m)){
    const task=S.tasks.restore({...scope,session,message:m});
    if(typeof task==="string")return {error:task};
    return task.done.then(()=>task.error?{...summary(m),error:task.error}:inspect({...scope,session},{job,number,offset,limit}));
  }
  const allowed=replay(scope,m);
  const rows=allowed && live && S.agents.task(t.kind)?.entries?.(live) || [];
  const activity=t.activity?.at(-1);
  const report=activity?.text && replay(scope,activity)?activity.text:
    session.messages.findLast(v=>v.parentTask===job && v.role==="assistant" && v.text && replay(scope,v))?.text;
  return {...summary(m,allowed),...(allowed && {warning:live?.warning || t.warning,
    failure:live?.error || t.error || t.repairError || t.previousFailure,summary:t.summary}),report,receiptOnly:!live,
    ...S.pdfText.page(number==null?rows:rows.filter(r=>r.number===number),offset,limit)};
}
function resume({ctx,session,onContextInput},{job,instruction}){
  const message=messages(session).find(m=>m.study.id===job);
  if(!message || !instruction?.trim())return {error:"请指定本会话的任务编号和修订要求。"};
  const info=summary(message);
  const live=S.studyJob(message);
  if(live?.running && S.tasks.control)return S.tasks.control(live,"guide",instruction,onContextInput?.keys);
  if(info.kind==="full")return {error:"翻译任务请用 task_control 继续。"};
  if(!info.canResume)return {error:"该任务当前不能续接。运行时可用引导，重启后需重建预览。"};
  const task=S.tasks.continue({ctx,session,message},instruction);
  return typeof task==="string"?{error:task}:{agent:message.agent || info.kind,job:task.id,background:true};
}
function services(){
  const cfg=S.config();
  return {chat:cfg.model || null,chatMissingKey:!!cfg.chatMissingKey,
    quick:cfg.translateModel || null,quickMissingKey:!!cfg.translateMissingKey,
    translation:cfg.fullModel || null,missingKey:!!cfg.fullMissingKey,
    openCode:cfg.managed?.model || null,openCodeMissingKey:!!cfg.managed?.missingKey};
}
async function handle(scope,{job,action,instruction,stage,main,numbers,checked}){
  const {signal}=scope,session=locate(scope,job);
  const ctx=instruction && scope.onContextInput?{...scope.ctx,memoryKeys:scope.onContextInput.keys}:scope.ctx;
  if(signal?.aborted)throw Error("已停止");
  if(action==="reconnect")return S.recycleManaged();
  if(action==="diagnose" && !job){
    const recentFailures=session.messages.filter(m=>m.toolEvents && replay(scope,m)).flatMap(m=>m.toolEvents)
      .filter(e=>e.status==="error").slice(-5).map(e=>({tool:e.tool,reason:e.summary}));
    return {plugin:S.version,zotero:Zotero.version,runtime:S.runtime.status(),managed:S.managedStatus(),service:services(),
      cache:await S.arxiv.inspect(),recentFailures,
      recentRequests:session.messages.filter(m=>m.failure).slice(-5).map(m=>m.failure)};
  }
  const message=messages(session).find(m=>m.study.id===job);
  if(!message)return {error:"本会话找不到该任务。请先用 task_read 列出任务。"};
  const live=S.studyJob(message),info=message.study;
  if(info.forkOwner && action!=="diagnose")return {error:"请返回原任务会话处理。"};
  if(S.plans?.extra(message) && ["pause","stop"].includes(action))return S.plans.control(ctx,session,message,action);
  if(action==="runExtra"){
    const p=S.plans.get(session,message);
    if(!p.phases.some(q=>!q.native && !["done","skipped"].includes(q.state)))return {job,status:"没有待执行的附加步骤"};
    const run=S.plans.runExtra(ctx,session,message);
    await Promise.resolve();
    if(!S.plans.extra(message)){
      const result=await run;
      return {job,status:result?.status || info.extraError || info.status,background:!!result?.background};
    }
    run.catch(()=>S.conversations?.publish());
    return {job,status:"执行附加步骤",background:true};
  }
  if(info.kind==="library" && action==="resume"){
    S.plans.control(ctx,session,message,action);
    return {job,pending:true,status:"待确认"};
  }
  if(info.kind==="custom" && ["pause","stop","resume","guide"].includes(action)){
    const result=S.plans.control(ctx,session,message,action,instruction);
    return {job,status:result.status,background:!!result.background};
  }
  if(action==="diagnose"){
    const t=live?.translation || info.requests;
    const cache=info.mode==="tex"?await S.arxiv.inspect({key:info.parent,libraryID:info.library},live?.opts?.arxiv || info.arxiv):undefined;
    let workspace;
    if(info.mode==="tex" && S.projects){
      try{workspace=await S.projects.invoke({...scope,session},"project",{job,action:"list",path:"logs"});}
      catch(e){workspace={error:e.message};}
    }
    return {...await inspect({...scope,session},{job,limit:5}),cache,workspace,
      service:services(),
      requests:t && {total:t.requests,retries:t.retries,causes:t.causes,cached:t.cached,saved:t.saved},
      ...(info.unconfirmedTranslation && {unconfirmedTranslation:true,
        retryHint:"继续会跳过结果未知的译段。用户明确重试时可用 retry 补齐缺失译文，可能再次计费。"}),
      ...(replay(scope,message) && {repairError:live?.repairError || info.repairError,summary:info.summary || S.tasks.digest(live?.report)})};
  }
  const source=info.stage==="source" && !info.edition && info.mode==="tex";
  if(info.kind==="full" && !S.studyBusy(message) && (action==="resume" || action==="retry" || action==="repair" && (info.repairError || source))){
    if(main!==undefined && info.stages?.find(s=>s.key==="source")?.state!=="choice")return {error:"任务当前无需选择主文件。"};
    if(info.stages?.find(s=>s.key==="source")?.state==="choice" && !main)return summary(message);
    if(!info.failed && !info.repairError && info.status!=="已中断" && !stage && !main)return {error:"请指定要重做的阶段。"};
    const task=S.retryStudy(ctx,session,message,action==="repair"?(source?"source":"repair"):stage,
      {resume:action!=="retry",hint:instruction,main,repair:action==="repair",goal:action==="repair" && info.result?"revise":undefined,retryUnknown:action==="retry"});
    return {agent:task.message.agent,job:task.id,status:task.phase,background:true};
  }
  if(["guide","stop","pause"].includes(action) || action==="resume" && live?.running)
    return S.tasks.control(live,action,instruction,scope.onContextInput?.keys);
  if(action==="resume" && !S.studyBusy(message)){
    const task=S.tasks.continue({ctx,session,message},instruction);
    return typeof task==="string"?{error:task}:{job,agent:message.agent,background:true,status:task.phase};
  }
  if(action==="restore" || action==="select"){
    let task=live;
    if(!task){
      task=S.tasks.restore({ctx,session,message});
      if(typeof task==="string")return {error:task};
      await task.done;
      if(task.error)return {error:task.error};
    }
    if(signal?.aborted)throw Error("已停止");
    if(task!==S.studyJob(message) || !session.messages.includes(message))return {error:"任务已变化。"};
    if(action==="select")return S.tasks.select(task,numbers,checked);
    return summary(message);
  }
  if(S.studyBusy(message))return {job,error:"任务仍在运行，不要重复启动。"};
  let task;
  if(action==="retry"){
    if(!info.failed && info.status!=="已中断")return {error:"任务未失败。已有译稿可指定 repair 或 recompile。"};
    task=S.retryStudy(ctx,session,message);
  }else if(["repair","recompile","balance"].includes(action) && info.mode==="tex"){
    task=S.recompile({...ctx,session},info,action==="repair"?instruction || "检查并修复已报告的问题":"",action!=="repair",action==="balance");
  }else return {error:"此操作不适用于该任务。"};
  if(typeof task==="string")return {error:task};
  return {agent:task.message.agent,job:task.id,status:task.phase,background:true};
}
async function localReport(scope){
  const data=await handle(scope,{action:"diagnose"});
  const cfg=data.service;
  const model=(name,id,missing)=>name+" · "+(id || "未设置")+(missing?" · 未读取到密钥":"");
  const latest=messages(scope.session)[0];
  const request=data.recentRequests.at(-1);
  const tool=data.recentFailures.at(-1);
  const lines=["Scholar "+data.plugin+" · Zotero "+data.zotero,
    "托管 OpenCode "+data.runtime.version+" · "+data.managed.state+" · "+data.managed.clients+" 个在途请求",
    model("对话",cfg.chat,cfg.chatMissingKey),model("快译",cfg.quick,cfg.quickMissingKey),
    model("全文翻译",cfg.translation,cfg.missingKey),model("OpenCode",cfg.openCode,cfg.openCodeMissingKey),
    data.cache.cooldownUntil?"arXiv HTTP "+data.cache.httpStatus+" · 暂停联网至 "+new Date(data.cache.cooldownUntil).toLocaleString():"arXiv 当前未处于冷却期",
    request && "最近请求失败 · "+[request.role,request.phase,request.httpStatus && "HTTP "+request.httpStatus].filter(Boolean).join(" · "),
    tool && "最近工具失败 · "+tool.tool+" · "+tool.reason];
  if(latest){
    const task=await handle(scope,{action:"diagnose",job:latest.study.id});
    lines.push("最近任务 · "+latest.study.title,S.describeToolResult("task_control",task));
  }
  return lines.filter(Boolean).join("\n");
}
S.agents.register({id:"results",label:"任务与诊断",
  once:{task_continue:true,task_control:args=>["retry","repair","recompile","balance","guide"].includes(args.action)},tools:[read,revise,control],commands:{
  诊断:{action:"localReport",phase:"检查本机状态",hint:"查看服务、缓存和最近任务，不请求模型"},
  重连:{action:"reconnect",phase:"安排重连",hint:"托管 OpenCode 在空闲后重连"}
},actions:{task_read:inspect,task_continue:resume,task_control:handle,localReport,
  reconnect:async scope=>(await handle(scope,{action:"reconnect"})).message}});

})(Scholar);
