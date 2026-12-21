(function(S){
"use strict";
const pending=new S.core.Operations(),string={type:"string"};
const object=(properties,required=[])=>({type:"object",properties,required,additionalProperties:false});
const launch={name:"task_create",description:"按模板提交任务一次。paper.translate 可传 arxiv 或 paperKey，paper.migrate 指定 source 和 target 附件键，paper.margin 传 scope，library.organize 以 kind=tag 或 folder 生成预览。自定义模板先查 plan templates。操作与 UI 共用，不重复调用专项工具。",
  inputSchema:object({template:string,instructions:string,requestId:string,
    target:object({paperKey:string,arxiv:string,source:string,target:string,scope:string,kind:string,value:string})},["template"])};
const planTool={name:"plan",description:"查模板 templates，或按 job 查任务 get、events。修改计划需用返回的 version。add 增加用户、工具或 Agent 步骤，complete 以 reason 提交判断依据。用户确认与工具回执由实际操作提供。自定义任务用 task_control resume 继续，内置任务已结束时用 task_control runExtra 执行新增步骤。",
  inputSchema:object({action:{type:"string",enum:["templates","get","events","add","move","update","skip","remove","complete","reopen"]},
    job:string,version:{type:"integer"},id:string,title:string,reason:string,instruction:string,after:string,parentId:string,
    executor:{type:"string",enum:["user","tool","agent"]},tool:{type:"string",enum:["ls","read","grep","catalog"]},
    dependsOn:{type:"array",items:string},since:{type:"integer",minimum:0}},["action"])};
const publicReceipt=({done,...info})=>info;
function existing(request){
  for(const s of S.store.allSessions()){
    const m=s.messages.find(m=>m.study?.requestId===request && !m.study.forkOwner);
    if(m)return {fingerprint:m.study.fingerprint,value:{job:m.study.id,status:m.study.status,reused:true,...(m.study.kind==="full"?{translationSession:s.id}:{})}};
  }
}
async function start(ctx,session,args,scope,request,fingerprint){
  const {template,target={},instructions}=args;
  if(template.startsWith("custom."))return S.templates.create(ctx,session,{...args,fingerprint},scope);
  if(template==="library.organize"){
    if(!["tag","folder"].includes(target.kind))throw Error("请选择添加标签或加入分类。");
    const item=target.paperKey && Zotero.Items.getByLibraryAndKey(ctx.libraryID || ctx.parent.libraryID,target.paperKey);
    if(target.paperKey && (!item || item.deleted || !item.isRegularItem()))throw Error("未找到目标文献。");
    const targets=item?[{key:item.key,title:item.getField("title")}]:scope.selected?.length?scope.selected:
      ctx.parent?[{key:ctx.parent.key,title:ctx.parent.getField("title")}]:S.targets(ctx);
    S.choiceCards.open(ctx,session,{kind:target.kind,proposal:undefined,value:target.value || "",targets});
    return {pending:true,status:"待确认",message:"请核对所选文献。"};
  }
  const tools={"paper.translate":"translation_start","paper.migrate":"migration_preview","paper.margin":"margin_start"};
  if(!Object.hasOwn(tools,template))throw Error("未知任务模板");
  const reader=ctx.reader?._internalReader;
  const page=(reader?._lastView || reader?._primaryView)?._iframeWindow?.PDFViewerApplication?.pdfViewer?.currentPageNumber;
  const result=await S.agents.delegate(tools[template],{source:ctx.selection,page,collection:S.selectedCollection?.(ctx.win),
    ...scope,ctx:{...ctx,planOverlay:args.overlay,planRequest:request,planFingerprint:fingerprint},session},{...target,instruction:instructions});
  if(result.error)return result;
  const owner=result.translationSession?S.store.allSessions().find(s=>s.id===result.translationSession):session;
  const message=owner?.messages.find(m=>m.study?.id===result.job);
  if(message){
    if(request){Object.assign(message.study,{requestId:request,fingerprint});S.store.touch();}
    result.done=S.studyJob(message)?.done;
  }
  return result;
}
function create(ctx,session,args,scope={}){
  if(session.archived)throw Error("请先恢复会话。");
  const request=args.requestId && session.id+"/"+args.requestId;
  if(!request)return start(ctx,session,args,scope);
  const {template,target,instructions,overlay}=args;
  const fingerprint=S.core.signature({template,target,instructions,overlay});
  return pending.run(request,fingerprint,()=>existing(request),()=>start(ctx,session,args,scope,request,fingerprint));
}
function inspect(scope,{job,action,version,since=0,...args}){
  if(action==="templates")return {templates:[...Object.values(S.plans.builtin).map(([id,title])=>({id,title})),
    ...S.templates.list().map(({id,title,version,phases})=>({id,title,version,phases}))]};
  const local=scope.session.messages.find(m=>m.study?.id===job);
  const link=local?null:S.projects?.linked(scope).find(l=>l.message.study.id===job);
  const message=local || link?.message,session=link?.thread || scope.session;
  if(!message)throw Error("请先查询任务编号。");
  let p=S.plans.get(session,message);
  if(action==="events"){
    return {job,...S.core.readEvents(p,since)};
  }
  if(action!=="get"){
    const phase=p.phases.find(q=>q.id===args.id);
    if(["complete","skip"].includes(action) && phase?.executor!=="agent")
      throw Error("需由执行工具或用户确认。");
    if(action==="complete" && !args.reason?.trim())throw Error("请说明完成依据。");
    p=S.plans.edit(session,message,version,{action,...args});
    S.refreshStudySessions();
  }
  return {job,version:p.version,status:p.status,phases:copy(p.phases),progress:p.lastPhase,
    runs:p.runs.length,revisions:p.revisions.map(({number,adopted,result})=>({number,adopted,
      result:result && S.revisions?.attachment?S.revisions.attachment(message.study,{result})?.key:result}))};
}
const copy=data=>JSON.parse(JSON.stringify(data));
S.plans.create=create;
Object.assign(S.toolLabels,{plan:"查看与调整计划",task_create:"创建任务"});
S.agents.register({id:"planner",label:"任务计划",tools:[planTool,launch],once:{task_create:true},actions:{
  plan:inspect,async task_create(scope,args){return publicReceipt(await create(scope.ctx,scope.session,args,scope));}
}});
})(Scholar);
