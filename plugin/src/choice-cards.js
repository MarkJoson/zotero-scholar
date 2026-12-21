// Plans stay local until confirmed. A submission runs the named operation
// on the captured targets and leaves a receipt in the originating conversation.
(function(S){
"use strict";
function shell(doc,title,icon,cls="zs-choice-card"){
  const el=(tag,cls,text)=>{const node=S.el(doc,tag,text);if(cls)node.className=cls;return node;};
  const root=el("section","zs-work "+cls);
  const head=el("div","zs-work-head"),body=el("div","zs-work-body"),actions=el("div","zs-work-actions");
  head.append(S.icon(doc,icon,16),el("strong",null,title));
  root.append(head,body,actions);
  function button(text,click,primary=false){
    const b=el("button",primary?"zs-work-primary":"",text);
    b.type="button";b.onclick=click;actions.append(b);return b;
  }
  return {el,root,head,body,actions,button};
}
const labels={count:"统计文库",search:"检索文库",online:"搜索 arXiv",tag:"添加标签",folder:"加入分类"};
const active=new Map();
const latest=(session,scope)=>session.messages.findLast(m=>m.study?.kind===scope || scope==="full" && m.editionRef);
function open(ctx,session,{kind,proposal,proposalId,command,value="",message,number,targets,retry}){
  if(proposalId){
    proposal=session.messages.find(m=>m.proposal?.id===proposalId)?.proposal;
    if(!proposal)throw Error("原提案已移除。");
    if(proposal.done || session.choicePlan?.proposal===proposal)return;
    kind=proposal.kind;
  }
  if(session.archived)return;
  if(proposal?.operationId){
    retry=session.messages.find(m=>m.choice?.operation?.id===proposal.operationId);
  }
  if(retry){
    const operation=retry.choice?.operation;
    if(retry.study?.forkOwner || operation && operation.owner.sessionId!==session.id)throw Error("请返回原任务会话。");
    if(retry.choice?.status==="running")return;
  }
  if(kind==="duplicates")return S.openDuplicates(ctx);
  const libraryID=ctx.libraryID || ctx.parent.libraryID;
  const plan={kind,proposal,libraryID,command,message,number,retry,
    value:retry?.choice?.value || proposal?.value || value,title:command?.name || labels[kind]};
  if(kind==="tag" || kind==="folder"){
    plan.targets=proposal?.targets || targets || S.targets(ctx);
    plan.selected=new Set(plan.targets.map(t=>t.key));
    if(kind==="folder"){
      plan.options=S.importDestinations(libraryID).slice(1);
      const previous=retry?.choice?.folder;
      if(!previous && retry?.choice?.create)plan.create=true;
      const found=plan.options.filter(c=>previous?c.id===previous && c.path===plan.value:c.name===plan.value);
      if(found.length===1)plan.folder=found[0].id;
    }
  }
  if(command){
    const scope={translator:"full",repair:"full",migration:"migration",margin:"margin"}[command.agent];
    if(scope){
      plan.scope=scope;
      plan.message=message || latest(session,scope);
      plan.bound=!!message;
    }
  }
  ctx.study?.clearPlan?.();
  delete session.arxivPlan;
  session.choicePlan=plan;
  S.conversations?.publish(ctx.key);
  const panel=ctx.root?.querySelector(".zs-choice-card");
  panel?.scrollIntoView({block:"nearest"});
  panel?.querySelector("input,select")?.focus();
}
function form(doc,session,api){
  const plan=session.choicePlan,{kind,command}=plan;
  const {el,root,body,button}=shell(doc,plan.title,command?"agent":kind==="undo"?"tag":kind);
  root.plan=plan;
  const editing=!!plan.targets;
  const error=el("div","zs-work-error");
  function close(){
    if(session.choicePlan===plan)delete session.choicePlan;
    S.conversations?.publish();
  }
  if(plan.message)body.append(el("small",null,(plan.message.study || plan.message.editionRef).title));
  let field,number,page,folderName;
  function numeric(label){
    const input=el("input","zs-choice-input");
    input.placeholder=label;input.setAttribute("aria-label",label);input.inputMode="numeric";
    body.append(input);
    return input;
  }
  if(kind==="undo"){field=null;}else if(kind==="folder"){
    field=el("select");field.setAttribute("aria-label","选择已有分类");
    const first=el("option",null,plan.value?"请核对分类 · "+plan.value:"选择已有分类");
    first.value="";field.append(first);
    for(const c of plan.options){
      const option=el("option",null,c.path);option.value=c.id;field.append(option);
    }
    const create=el("option",null,"新建顶层分类…");
    create.value="create";field.append(create);
    folderName=el("input","zs-choice-input");
    folderName.placeholder="新分类名称";
    folderName.setAttribute("aria-label",folderName.placeholder);
    folderName.value=plan.newName ?? (plan.folder?"":plan.value);
    const preview=el("small");
    const show=()=>{
      plan.create=field.value==="create";
      plan.folder=plan.create?undefined:Number(field.value);
      folderName.hidden=preview.hidden=!plan.create;
      plan.newName=folderName.value.trim();
      preview.textContent="将在「"+Zotero.Libraries.get(plan.libraryID).name+"」新建顶层分类「"+
        plan.newName+"」，并加入下方勾选的文献。撤销归类会保留分类。";
      error.textContent="";
    };
    field.value=plan.create?"create":plan.folder || "";
    field.onchange=folderName.oninput=show;
    body.append(field,folderName,preview);
    show();
  }else{
    field=el("input","zs-choice-input");
    field.placeholder=command?.hint || ({search:"题名、作者、标签或 DOI",online:"arXiv 英文关键词",tag:"输入标签名"})[kind];
    field.setAttribute("aria-label",field.placeholder);
    field.value=plan.value;
    field.oninput=()=>{plan.value=field.value;error.textContent="";};
    if(command)body.append(el("small",null,command.hint));
    if(command?.name==="重定位" || command?.name==="补译"){
      const locate=command.name==="重定位";
      number=numeric(locate?"批注序号":"译段序号");
      number.value=plan.number || "";
      number.oninput=()=>{plan.number=number.value;};
      if(locate){
        page=numeric("目标 PDF 页码（可选）");
        page.value=plan.page || "";
        page.oninput=()=>{plan.page=page.value;};
      }
      field.placeholder=locate?"粘贴目标 PDF 原句":"补译要求（可选）";
      field.setAttribute("aria-label",field.placeholder);
    }
    if(field)body.append(field);
  }
  if(editing){
    const count=el("small");
    const update=()=>{count.textContent=plan.targets.length?
      "已选 "+plan.selected.size+" / "+plan.targets.length+(plan.undoRef?" 项 · 仅撤销本次添加":" 篇 · 保留已有标签和分类"):"请先在文库中选择文献。";};
    const list=el("div","zs-choice-list");
    for(const target of plan.targets){
      const row=el("label","zs-work-check"),check=el("input");
      check.type="checkbox";check.checked=plan.selected.has(target.key);
      check.onchange=()=>{if(check.checked)plan.selected.add(target.key);else plan.selected.delete(target.key);update();};
      row.append(check,target.title);list.append(row);
    }
    update();body.append(count,list);
    if(!plan.proposal && !plan.undoRef)button("更新所选",()=>api.act("choice",{kind,value:plan.options?.find(c=>c.id===plan.folder)?.name || plan.value}));
  }else if(!command)body.append(el("small",null,kind==="online"?"只向 arXiv 发送关键词，优先使用缓存。":"在当前文库中查找，点击结果定位条目。"));
  body.append(error);
  const cancel=button("取消",close);
  const submit=button(editing?(plan.undoRef?"确认撤销":"确认写入"):command?"确认":"检索",()=>{
    if(session.choicePlan!==plan || submit.disabled)return;
    if(plan.undoRef){
      if(!plan.selected.size){error.textContent="请选择要撤销的文献。";return;}
      if(session.status==="running" || S.choiceCards.active(session.id)){
        error.textContent="当前操作完成后可以撤销。";return;
      }
      S.buttonTask(submit,"正在撤销",()=>api.act("choiceSubmit",{plan}));
      return;
    }
    const folder=plan.options?.find(c=>c.id===plan.folder);
    let value=plan.create?folderName.value.trim():folder?.name || field.value.trim();
    if(plan.create && !S.validCatalogValue(value)){error.textContent="请输入有效的新分类名称。";return;}
    if(kind==="folder" && !folder && !plan.create){error.textContent="请选择已有分类。";return;}
    if(!command && !value){error.textContent="请填写"+field.placeholder+"。";return;}
    if(editing && !plan.selected.size){error.textContent="请选择要更新的文献。";return;}
    if(command && session.status==="running"){error.textContent="本轮结束后可以提交。";return;}
    if(!command && kind!=="folder" && !S.validCatalogValue(value)){
      error.textContent="请使用不超过 200 字的单行内容。";return;
    }
    if(number){
      if(!/^[1-9]\d*$/.test(number.value) || page?.value && !/^[1-9]\d*$/.test(page.value)){
        error.textContent="请填写有效的序号或页码。";return;
      }
      if(page && !value){error.textContent="请填写目标原句。";return;}
      value=[number.value,page?.value && "p"+page.value,value].filter(Boolean).join(" ");
    }
    if(command?.name==="译文" && !value){error.textContent=command.hint;return;}
    if(plan.scope && !plan.bound && latest(session,plan.scope)!==plan.message){
      error.textContent="当前任务已变化，请重新选择。";return;
    }
    api.act("choiceSubmit",{plan,value,folder});
  },true);
  root.onkeydown=e=>{
    if(e.isComposing || !["Enter","Escape"].includes(e.key) || e.key==="Enter" && e.target.localName!=="input")return;
    e.preventDefault();e.stopPropagation();(e.key==="Escape"?cancel:submit).click();
  };
  return root;
}
async function submit(ctx,session,{plan,value,folder}){
  if(session.archived || session.choicePlan!==plan)return;
  if(plan.libraryID!==(ctx.libraryID || ctx.parent?.libraryID))throw Error("文库已切换，请返回原文库核对。");
  if(plan.undoRef)return undoSubmit(ctx,session,plan);
  const {proposal,command}=plan;
  if(proposal && (proposal.done || !session.messages.some(m=>m.proposal===proposal)))throw Error("原提议已变化，请重新选择。");
  if(plan.message && !session.messages.includes(plan.message))throw Error("原任务已移除。");
  delete session.choicePlan;
  if(command){
    S.conversations?.publish(ctx.key);
    return S.agents.perform(ctx,session,command.name,value,plan.message);
  }
  return run(ctx,session,plan,value,folder);
}
async function run(ctx,session,plan,value,folder){
  const {kind,libraryID,title,proposal}=plan;
  const targets=plan.targets?.filter(t=>plan.selected.has(t.key));
  const previous=plan.retry?.choice,prevUndo=previous?.undo;
  const choice={kind,title,value:folder?.path || value,folder:folder?.id,status:"running"};
  if(prevUndo && prevUndo.value===value && (kind==="tag" || prevUndo.folder===folder?.id))choice.undo=prevUndo;
  if(targets)choice.targets=targets.map(t=>t.key);
  if(session.pending)S.store.promote(ctx.key,session);
  if(!session.messages.length)session.title=title+" · "+value.slice(0,26);
  if(plan.retry && !session.messages.includes(plan.retry))throw Error("原任务已移除。");
  const message=plan.retry || {local:true,role:"assistant",text:targets?"写入中…":kind==="count"?"统计中…":"检索中…",choice};
  if(plan.retry){message.choice=choice;message.text="写入中…";}
  if(targets && S.plans){
    message.study={id:plan.retry?.study?.id || Zotero.Utilities.randomString(18),title,library:libraryID,kind:"library",status:"进行中",
      startedAt:Date.now(),instruction:value,targets:choice.targets};
  }
  if(!plan.retry)session.messages.push(message);
  if(message.study){S.plans.beginRun(session,message);S.plans.sync(session,message);}
  const control=new ctx.win.AbortController();
  active.set(choice,{owner:session.id,control});
  S.store.touch();S.conversations?.publish(ctx.key);
  try{
    if(targets && S.store.intents){
      const same=previous?.kind===kind && (kind==="tag"?previous.value===value:
        folder?previous.folder===folder.id:previous.create && previous.value===value);
      choice.operation=same && previous.operation || {id:Zotero.Utilities.randomString(18),
        owner:{sessionId:session.id,taskId:message.study?.id,proposalId:proposal?.id}};
      if(plan.create)choice.create=true;
      if(proposal)proposal.operationId=choice.operation.id;
      await S.store.flush();
    }
    const onReceipt=async undo=>{
      const rows=new Map((choice.undo?.rows || []).map(row=>[row.key,row]));
      for(const row of undo.rows)rows.set(row.key,row);
      choice.undo={...undo,rows:[...rows.values()]};
      if(kind==="folder"){
        choice.folder=undo.folder;
        if(plan.create)choice.value=Zotero.Libraries.get(libraryID).name+" / "+value;
      }
      S.store.touch();
      await S.store.flush?.();
    };
    const data=targets?await S.applyCatalog(libraryID,{kind,targets,value,folder:folder?.id,create:plan.create,
      operation:choice.operation,onReceipt}):
      await S.runCatalog({win:ctx.win,libraryID},{kind,value},[],control.signal);
    message.text=[data.text,...(data.skipped||[]).map(s=>s.title+"："+s.reason)].filter(Boolean).join("\n");
    if(message.study && data.skipped?.length)message.study.skipped=data.skipped.map(r=>r.key);
    if(data.results)message.results=data.results;
    if(data.updated)choice.updated=data.updated;
    choice.status="done";
    const source=proposal || (choice.operation && session.messages.find(m=>m.proposal?.operationId===choice.operation.id)?.proposal);
    if(source)source.done=data.text;
  }catch(e){
    choice.status="error";message.text=control.signal.aborted?"检索已停止":e.message;
  }finally{
    if(message.study){
      const failed=choice.status!=="done" || !!message.study.skipped?.length;
      Object.assign(message.study,{status:failed?"等待处理":"已完成",failed,
        error:failed?message.text:undefined,caption:message.text});
      S.plans.sync(session,message);S.plans.finishRun(session,message);
    }
    active.delete(choice);
    S.store.touch();S.conversations?.publish(ctx.key);
  }
}
async function undoSubmit(ctx,session,plan){
  const undo=plan.undoRef,origin=plan.origin,libraryID=ctx.libraryID || ctx.parent.libraryID;
  if(session.choicePlan!==plan || session.archived || session.status==="running" || active.has(plan) || [...active.values()].some(e=>e.owner===session.id))return;
  if(!session.messages.includes(origin) || origin?.choice?.undo!==undo || undo.libraryID!==libraryID || !plan.selected.size)return;
  if(origin.study?.forkOwner || undo.operation && (undo.operation.owner.sessionId!==session.id ||
      undo.operation.owner.taskId!==origin.study?.id))return;
  const entry={owner:session.id,control:new ctx.win.AbortController()};
  active.set(plan,entry);
  try{
    const keys=[...plan.selected];
    if(S.store.intents){
      undo.operation ||= {id:Zotero.Utilities.randomString(18),owner:{sessionId:session.id,taskId:origin.study?.id}};
      undo.pending=keys;
      S.store.touch();
      await S.store.flush();
    }
    const data=await S.undoCatalog(libraryID,undo,keys);
    delete undo.pending;
    const skipped=(data.skipped||[]).map(s=>s.title+"："+s.reason).join("；");
    origin.text=[origin.text,data.text,skipped && "未撤销："+skipped].filter(Boolean).join("\n");
    const updated=new Set(data.updated||[]),rows=undo.rows.filter(r=>!updated.has(r.key));
    if(rows.length)undo.rows=rows;else delete origin.choice.undo;
    if(session.choicePlan===plan)delete session.choicePlan;
  }catch(e){
    origin.text=[origin.text,"撤销失败："+e.message].filter(Boolean).join("\n");
  }finally{
    active.delete(plan);S.store.touch();S.conversations?.publish(ctx.key);
  }
}
function reviewUndo(ctx,session,message){
  const undo=message?.choice?.undo;
  if(!undo?.rows?.length || message.choice.status==="running" || session.archived || !session.messages.includes(message))return;
  const libraryID=ctx.libraryID || ctx.parent.libraryID;
  if(undo.libraryID!==libraryID)return;
  const name=message.choice.value || undo.value;
  const plan={kind:"undo",title:(undo.kind==="tag"?"撤销标签":"撤销归类")+" · "+name,undoRef:undo,origin:message,libraryID,
    targets:undo.rows.map(r=>({key:r.key,title:r.title})),selected:new Set(undo.rows.map(r=>r.key))};
  ctx.study?.clearPlan?.();delete session.arxivPlan;session.choicePlan=plan;
  S.conversations?.publish(ctx.key);
  const panel=ctx.root?.querySelector(".zs-choice-card");
  panel?.scrollIntoView({block:"nearest"});panel?.querySelector("input,select")?.focus();
}
S.choiceCards={open,form,shell,submit,reviewUndo,
  count:(ctx,session)=>run(ctx,session,{kind:"count",libraryID:ctx.libraryID,title:labels.count},"文库"),
  active:id=>[...active.values()].some(entry=>entry.owner===id),
  stop:data=>active.get(data)?.control.abort(),
  stopAll(){for(const entry of active.values())entry.control.abort();}};
})(Scholar);
