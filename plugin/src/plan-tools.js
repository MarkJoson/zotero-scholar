(function(S){
"use strict";
const pending=new S.core.Operations(),string={type:"string"};
const object=(properties,required=[])=>({type:"object",properties,required,additionalProperties:false});
const documentKeys={attachmentKey:string,paperKey:string,job:string,version:{type:"integer",minimum:1},original:{type:"boolean"}};
const pages={pageFrom:{type:"integer",minimum:1},pageTo:{type:"integer",minimum:1}};
const launch={name:"task_create",description:"按模板提交任务一次。paper.translate 可传 arxiv 或 paperKey，paper.migrate 指定 source 和 target 附件键，paper.margin 支持 all、range、page、selected，可传 job 和 version 或 attachmentKey，指定页用 pageFrom/pageTo，library.organize 以 kind=tag 或 folder 生成预览。自定义模板先查 plan templates。操作与 UI 共用，不重复调用专项工具。",
  inputSchema:object({template:string,instructions:string,requestId:string,version:{type:"integer"},
    target:object({...documentKeys,...pages,margin:{type:"boolean"},marginInstruction:string,arxiv:string,source:string,target:string,scope:string,taskId:string,kind:string,value:string})},["template"])};
const planTool={name:"plan",description:"查模板 templates，或按 job 查任务 get、events。修改计划需用返回的 version。add 增加用户、工具或 Agent 步骤，complete 以 reason 提交判断依据。用户确认与工具回执由实际操作提供。自定义任务用 task_control resume 继续，内置任务已结束时用 task_control runExtra 执行新增步骤。",
  inputSchema:object({action:{type:"string",enum:["templates","get","events","add","move","update","skip","remove","complete","reopen"]},
    job:string,version:{type:"integer"},id:string,title:string,reason:string,instruction:string,after:string,parentId:string,
    executor:{type:"string",enum:["user","tool","agent"]},tool:{type:"string",enum:["ls","read","grep","catalog"]},
    dependsOn:{type:"array",items:string},since:{type:"integer",minimum:0}},["action"])};
const publicReceipt=({done,...info})=>info;
const copy=data=>JSON.parse(JSON.stringify(data));
const tools={"paper.translate":"translation_start","paper.migrate":"migration_preview","paper.margin":"margin_start"};
const templates=Object.fromEntries(Object.entries(tools).map(([key,name])=>[name,key]));
const latest=(session,kind)=>session.messages.findLast(m=>m.study?.kind===kind);
function bind(ctx,session,args,scope={}){
  const {template,requestId}=args,captured=scope.focusScope;
  const pending=scope.pendingDocument;
  if(template==="paper.margin" && requestId && pending?.requestId===requestId){
    const ref=pending.resolution.candidates.find(r=>r.attachmentKey===args.target?.attachmentKey);
    if(!ref || session.documentPlan!==pending)throw Error("文献选项已变化，请重新查看候选附件。");
    S.documents.open(ref);
    scope={...scope,origin:pending.origin};
    args={...args,instructions:args.instructions || pending.instructions,target:{
      scope:pending.scope,pageFrom:pending.pageFrom,pageTo:pending.pageTo,...args.target,
      paperKey:ref.parentKey,job:ref.taskId,version:ref.version}};
  }
  const raw=args.target || {};
  if(raw.mode && !scope.panel)throw Error("请在翻译面板中选择翻译方式。");
  const custom=template.startsWith("custom.");
  const libraryID=captured?.libraryID || ctx.libraryID || ctx.parent.libraryID;
  const parentKey=captured?.parentKey ?? ctx.parent?.key,attachmentKey=captured?.attachmentKey ?? ctx.item?.key;
  const selected=raw.paperKey || raw.arxiv && !custom?[]:scope.selected ?? (ctx.libraryID?captured?.selected ??
    (custom && session.papers?.length?S.papers.resolve(ctx,session):S.targets(ctx)):[{key:parentKey,title:ctx.title}]);
  const read=(key,get)=>Object.hasOwn(scope,key)?scope[key]:captured && Object.hasOwn(captured,key)?captured[key]:get();
  const reading=S.core.captureReadingScope({libraryID,parentKey,attachmentKey,selected,
    source:raw.scope==="selected"?read("source",()=>ctx.selection):null,
    page:raw.scope==="page"?read("page",()=>S.readingPage(ctx)):undefined,
    collection:template==="paper.translate"?read("collection",()=>S.selectedCollection?.(ctx.win)):null});
  const taskId=raw.scope==="resume"?(scope.message || latest(session,template==="paper.margin"?"margin":"migration"))?.study.id:undefined;
  const customTarget=custom && S.templates.capture(ctx,session,raw,reading.selected);
  const request=copy(args);
  let resolution;
  if(template==="paper.margin" && raw.scope!=="resume" && S.documents){
    const target=request.target ||= {};
    if(target.pageFrom!=null || target.pageTo!=null){
      if(target.scope==="selected" || target.scope==="page")
        throw Error("选段或当前页不能与指定页码同时使用。");
      target.scope="range";
      target.pageTo ??= target.pageFrom;
    }else target.scope ||= "all";
    // The model was shown this exact default when the user sent the turn.
    // An adoption while it was responding must not silently retarget the tool.
    const snapshot=scope.defaultDocument;
    const implicit=snapshot && ["all","range"].includes(target.scope) && !target.attachmentKey &&
      !target.paperKey && !target.job && !target.original && target.version==null;
    resolution=implicit?{kind:"ready",ref:snapshot}:S.documents.resolve(ctx,session,target,reading);
  }
  const bound=S.core.bindRequest(template,{...reading,taskId,customTarget},request);
  // Keep display fields and mutable choice lists out of the operation fingerprint.
  if(resolution){
    if(resolution.kind==="ready"){
      bound.target.attachmentKey=resolution.ref.attachmentKey;
      const {edition,taskId,followAdopted}=resolution.ref;
      Object.assign(bound.target,{edition,sourceTask:taskId,followAdopted});
    }else bound.target.request=request.target;
  }
  const saved=custom && S.templates.list().find(t=>t.id===template);
  const host={...ctx,memoryKeys:scope.onContextInput?.keys?.slice(),memoryCollection:scope.collection};
  const origin=scope.origin ?? scope.waiting?.origin ?? session.id;
  const choice=resolution && requestId && session.documentPlan &&
    S.documentWork.items(session).find(p=>p.action==="margin" && p.requestId===requestId &&
      S.core.signature(p.origin ?? session.id)===S.core.signature(origin));
  if(choice?.link)scope={...scope,link:choice.link};
  return {host,session,scope,reading,saved,bound,requestId,origin,resolution,request,choice};
}
function organize(ctx,session,{target,params},reading){
  if(!["tag","folder"].includes(params.kind))throw Error("请选择添加标签或加入分类。");
  const targets=target.keys.map(key=>{
    const row=reading.selected.find(p=>p.key===key);
    if(row)return row;
    const item=Zotero.Items.getByLibraryAndKey(target.library,key);
    if(!item || item.deleted || !item.isRegularItem())throw Error("未找到目标文献。");
    return {key,title:item.getField("title")};
  });
  const id=Zotero.Utilities.randomString(18),proposal={id,kind:params.kind,value:params.value,targets};
  const message={role:"assistant",local:true,text:"请核对所选文献。",proposal};
  ctx.operation.value.proposalId=id;
  Object.assign(ctx.operation,{
    apply(){
      if(session.pending)S.store.promote(ctx.key,session);
      session.messages.push(message);
    },
    rollback(){
      const i=session.messages.indexOf(message);
      if(i>=0)session.messages.splice(i,1);
    }
  });
}
async function stage(input,operation){
  const {host,session,scope,reading,saved,bound}=input;
  const {kind,target,params}=bound;
  const ctx={...host,operation,planOverlay:params.overlay};
  if(kind.startsWith("custom."))return S.templates.stage(ctx,session,saved,target,params);
  if(kind==="library.organize")return organize(ctx,session,bound,reading);
  if(Object.hasOwn(target,"taskId")){
    const message=session.messages.find(m=>m.study?.id===target.taskId && m.study?.kind===(kind==="paper.margin"?"margin":"migration"));
    if(!message)throw Error("请先在本会话生成预览。");
    operation.value.taskId=target.taskId;
    S.tasks.enqueue({ctx,session,message},params.instructions);
    return;
  }
  const document=input.resolution?.ref;
  if(document){
    const source=S.documents.open(document);
    if(source.item.key!==ctx.item?.key)Object.assign(ctx,{reader:null,selection:null});
    Object.assign(ctx,source);
  }
  if(target.attachmentKey && target.attachmentKey!==ctx.item?.key)throw Error("请回到原附件提交任务。");
  if(scope.panel && kind==="paper.translate"){
    const {mode,repair,ocr,choice,instructions}=params;
    const job=S.startStudy({...ctx,session},"full",{mode,repair,ocr,choice,arxiv:target.arxiv,instruction:instructions});
    Object.assign(operation.value,{taskId:job.id,translationSession:job.owner});
    return;
  }
  const args={...target,...params,...(document?{document}:{}),instruction:params.instructions};
  const result=await S.agents.delegate(tools[kind],{...scope,ctx,session,selected:reading.selected,
    source:reading.source,page:reading.page,collection:reading.collection},args);
  if(result.error)throw Error(result.error);
  operation.result=result;
  operation.value.taskId=result.job;
  if(result.translationSession)operation.value.translationSession=result.translationSession;
}
function replay(ctx,session,{marginIntent,...receipt},operation){
  if(receipt.proposalId){
    const proposal=session.messages.find(m=>m.proposal?.id===receipt.proposalId)?.proposal;
    if(!proposal)return {...receipt,status:"原提案已移除",error:"原提案已移除。"};
    S.choiceCards.open(ctx,session,receipt);
    return {...receipt,pending:!proposal.done,status:proposal.done || "待确认",message:proposal.done || "请核对所选文献。"};
  }
  const owner=receipt.translationSession?(S.store.taskOwners?.() || S.store.allSessions()).find(s=>s.id===receipt.translationSession):session;
  const message=owner?.messages.find(m=>m.study?.id===receipt.taskId && !m.study.forkOwner);
  if(!message)return {...receipt,status:"任务已移除",error:"原任务已移除。"};
  const info=message.study,live=S.studyJob?.(message),queued=info.pendingCommands?.some(c=>c.id===receipt.operationId);
  const document=info.document?{document:info.document,scope:info.scope,pageFrom:info.pageFrom,pageTo:info.pageTo}:{};
  return {...operation?.result,...receipt,...document,job:receipt.taskId,agent:message.agent,background:true,
    status:queued?"排队中":info.status,done:operation?.done || live?.done};
}
function prompt(ctx,session,plan){
  const {resolution}=plan;
  S.documentWork.present(ctx,session,plan);
  const status=plan.action==="focus"?"等待打开文献":
    resolution.kind==="waiting"?"等待译稿入库":resolution.kind==="choose"?"等待选择文献":"等待补充信息";
  return {pending:true,status,message:resolution.message || status,candidates:resolution.candidates,
    upstream:resolution.job,requestId:plan.requestId};
}
async function submit(input,requestId=input.requestId || Zotero.Utilities.randomString(18)){
  const {host:ctx,session,bound,origin,choice}=input;
  if(session.archived)throw Error("请先恢复会话。");
  let operation,dismissed=false;
  function finish(receipt){
    const result=replay(ctx,session,receipt,operation);
    // Older commits could persist the receipt before clearing the prompt.
    if(choice && result.document && !dismissed && S.documentWork.items(session).includes(choice)){
      S.documentWork.dismiss(session,choice);
      S.store.touch({session});
      dismissed=true;
    }
    if(dismissed){
      if(choice.link)S.templates.continueChild(ctx,session,choice.link,result.job);
      S.conversations?.publish(ctx.key);
    }
    return result;
  }
  // Retry an accepted request against its original receipt, even when a
  // different edition is now adopted. A new request still resolves afresh.
  let intent;
  if(input.resolution){
    const {target}=input.request;
    const signature=S.core.signature({library:bound.target.library,target,params:bound.params,
      selection:bound.target.selection,pageIndex:bound.target.pageIndex});
    intent=await S.studyAPI.fingerprint(ctx.win,signature);
    const prior=S.store.operation("operation/"+S.core.signature([origin,requestId]))?.value;
    if(prior?.marginIntent && prior.marginIntent===intent)return finish({...prior,reused:true});
    // A different spelling of the same target can still match the durable
    // operation fingerprint. Never turn a conflicting retry into a new prompt.
    if(prior && input.resolution.kind!=="ready")throw Error("请求编号已用于不同的旁注，请使用新编号。");
  }
  if(input.resolution && input.resolution.kind!=="ready"){
    const {resolution,request}=input,{scope,pageFrom,pageTo}=request.target;
    return prompt(ctx,session,{action:"margin",requestId,resolution,scope,pageFrom,pageTo,
      instructions:request.instructions,request:request.target,library:input.reading.libraryID,origin,link:input.scope.link});
  }
  const receipt=await pending.submit({origin,requestId,...bound},{
    store:S.store,digest:text=>S.studyAPI.fingerprint(ctx.win,text),
    async prepare(operationId){
      operation={value:{operationId,...(intent?{marginIntent:intent}:{})}};
      await stage(input,operation);
      if(bound.kind==="paper.translate" && bound.params.margin){
        S.documentWork.afterTranslation(ctx,operation,bound.params.marginInstruction);
      }
      if(input.scope.link && operation.value.taskId){
        S.templates.linkChild(session,input.scope.link,operation);
      }
      if(choice || input.scope.waiting){
        const {apply,rollback}=operation;
        operation.apply=()=>{
          if(!choice || !S.documentWork.items(session).includes(choice) ||
             input.scope.waiting && !S.documentWork.active(session,input.scope.waiting))throw Error("已取消等待。");
          apply();
          S.documentWork.dismiss(session,choice);
          dismissed=true;
        };
        operation.rollback=()=>{
          rollback();
          if(dismissed)S.documentWork.present(ctx,session,choice);
        };
      }
      return operation;
    }
  });
  return finish(receipt);
}
function create(ctx,session,args,scope={}){
  return submit(bind(ctx,session,args,scope));
}
function bindTool(name,scope,args){
  if(name==="task_create")return bind(scope.ctx,scope.session,args,scope);
  const {instruction,requestId,followUp,...target}=args;
  let template=templates[name];
  if(name==="task_continue"){
    const kind=scope.session.messages.find(m=>m.study?.id===args.job)?.study.kind;
    if(!["margin","migration"].includes(kind) || !instruction?.trim())return;
    template=kind==="margin"?"paper.margin":"paper.migrate";
    Object.assign(target,{scope:"resume",taskId:args.job});
  }
  if(template)return bind(scope.ctx,scope.session,{template,target,instructions:instruction,requestId},scope);
}
function inspect(scope,{job,action,version,since=0,...args}){
  if(action==="templates")return {templates:[...Object.values(S.plans.builtin).map(([id,title])=>({id,title})),
    ...S.templates.list().map(({id,title,version,phases})=>({id,title,version,phases}))]};
  const local=scope.session.messages.find(m=>m.study?.id===job);
  const link=local?null:S.projects?.linked(scope).find(l=>l.message.study.id===job);
  const entry=!local && !link && scope.ctx?.key && S.store?.taskEntry?.(job,scope.ctx.key);
  const detached=entry?.session?.taskView?entry:null;
  const message=local || link?.message || detached?.message,session=link?.thread || detached?.session || scope.session;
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
    S.conversations?.publish(scope.ctx?.key);
  }
  return {job,version:p.version,status:p.status,phases:copy(p.phases),progress:p.lastPhase,
    runs:p.runs.length,revisions:p.revisions.map(({number,adopted,result})=>({number,adopted,
      result:result && S.revisions?.attachment?S.revisions.attachment(message.study,{result})?.key:result}))};
}
if(S.templates)S.templates.create=create;
Object.assign(S.plans,{create,bindTool,submitTool:async(input,id)=>publicReceipt(await submit(input,id))});
const openFocus={name:"open_focus",description:"用户明确要求进入专注阅读时，提供打开对应 PDF 的入口。生成旁注请直接用 margin_start，无需打开文献。",inputSchema:object(documentKeys)};
S.agents.register({id:"openFocus",label:"进入专注阅读",tools:[openFocus],actions:{
  open_focus({ctx,session,focusScope},args){
    const resolution=S.documents.resolve(ctx,session,args,focusScope?.libraryID?focusScope:undefined);
    return prompt(ctx,session,{action:"focus",resolution,requestId:Zotero.Utilities.randomString(18)});
  }
}});
Object.assign(S.toolLabels,{open_focus:"进入专注阅读",plan:"查看与调整计划",task_create:"创建任务"});
S.agents.register({id:"planner",label:"任务计划",tools:[planTool,launch],once:{task_create:true},actions:{
  plan:inspect,async task_create(scope,args){return publicReceipt(await create(scope.ctx,scope.session,args,scope));}
}});
})(Scholar);
