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
function open(ctx,session,{kind,proposal,command,value="",message,number}){
  if(session.archived)return;
  const libraryID=ctx.libraryID || ctx.parent.libraryID;
  const plan={kind,proposal,libraryID,command,message,number,value:proposal?.value || value,title:command?.name || labels[kind]};
  if(kind==="tag" || kind==="folder"){
    plan.targets=proposal?.targets || S.targets(ctx);
    plan.selected=new Set(plan.targets.map(t=>t.key));
    if(kind==="folder"){
      plan.options=S.importDestinations(libraryID).slice(1);
      const found=plan.options.filter(c=>c.name===plan.value);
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
  S.refreshStudySessions();
  const panel=ctx.root?.querySelector(".zs-choice-card");
  panel?.scrollIntoView({block:"nearest"});
  panel?.querySelector("input,select")?.focus();
}
function form(doc,session,api){
  const plan=session.choicePlan,{kind,command}=plan;
  const {el,root,body,button}=shell(doc,plan.title,command?"agent":kind);
  root.plan=plan;
  const editing=!!plan.targets;
  const error=el("div","zs-work-error");
  function close(){
    if(session.choicePlan===plan)delete session.choicePlan;
    S.refreshStudySessions();
  }
  if(plan.message)body.append(el("small",null,(plan.message.study || plan.message.editionRef).title));
  let field,number,page;
  function numeric(label){
    const input=el("input","zs-choice-input");
    input.placeholder=label;input.setAttribute("aria-label",label);input.inputMode="numeric";
    body.append(input);
    return input;
  }
  if(kind==="folder"){
    field=el("select");field.setAttribute("aria-label","选择已有分类");
    const first=el("option",null,plan.value?"请核对分类 · "+plan.value:"选择已有分类");
    first.value="";field.append(first);
    for(const c of plan.options){
      const option=el("option",null,c.path);option.value=c.id;field.append(option);
    }
    field.value=plan.folder || "";
    field.onchange=()=>{plan.folder=Number(field.value);error.textContent="";};
    body.append(field);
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
    body.append(field);
  }
  if(editing){
    const count=el("small");
    const update=()=>{count.textContent=plan.targets.length?
      "已选 "+plan.selected.size+" / "+plan.targets.length+" 篇 · 保留已有标签和分类":"请先在文库中选择文献。";};
    const list=el("div","zs-choice-list");
    for(const target of plan.targets){
      const row=el("label","zs-work-check"),check=el("input");
      check.type="checkbox";check.checked=plan.selected.has(target.key);
      check.onchange=()=>{if(check.checked)plan.selected.add(target.key);else plan.selected.delete(target.key);update();};
      row.append(check,target.title);list.append(row);
    }
    update();body.append(count,list);
    if(!plan.proposal)button("更新所选",()=>api.act("choice",{kind,value:plan.options?.find(c=>c.id===plan.folder)?.name || plan.value}));
  }else if(!command)body.append(el("small",null,kind==="online"?"只向 arXiv 发送关键词，优先使用缓存。":"在当前文库中查找，点击结果定位条目。"));
  body.append(error);
  const cancel=button("取消",close);
  const submit=button(editing?"确认写入":command?"确认":"检索",()=>{
    if(session.choicePlan!==plan || submit.disabled)return;
    const folder=plan.options?.find(c=>c.id===plan.folder);
    let value=folder?.name || field.value.trim();
    if(kind==="folder" && !folder){error.textContent="请选择已有分类。";return;}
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
  const {proposal,command}=plan;
  if(proposal && (proposal.done || !session.messages.some(m=>m.proposal===proposal)))throw Error("原提议已变化，请重新选择。");
  if(plan.message && !session.messages.includes(plan.message))throw Error("原任务已移除。");
  delete session.choicePlan;
  if(command){
    S.refreshStudySessions();
    return S.agents.perform(ctx,session,command.name,value,plan.message);
  }
  return run(ctx,session,plan,value,folder);
}
async function run(ctx,session,plan,value,folder){
  const {kind,libraryID,title,proposal}=plan;
  const targets=plan.targets?.filter(t=>plan.selected.has(t.key));
  const choice={kind,title,value:folder?.path || value,status:"running"};
  if(targets)choice.targets=targets.map(t=>t.key);
  if(session.pending)S.store.promote(ctx.key,session);
  if(!session.messages.length)session.title=title+" · "+value.slice(0,26);
  const message={local:true,role:"assistant",text:targets?"写入中…":kind==="count"?"统计中…":"检索中…",choice};
  session.messages.push(message);
  const control=new ctx.win.AbortController();
  active.set(choice,{owner:session.id,control});
  S.store.touch();S.refreshStudySessions();
  try{
    const data=targets?await S.applyCatalog(libraryID,{kind,targets,value,folder:folder?.id}):
      await S.runCatalog({win:ctx.win,libraryID},{kind,value},[],control.signal);
    message.text=data.text;
    if(data.results)message.results=data.results;
    if(data.updated)choice.updated=data.updated;
    choice.status="done";
    if(proposal)proposal.done=data.text;
  }catch(e){
    choice.status="error";message.text=control.signal.aborted?"检索已停止":e.message;
  }finally{
    active.delete(choice);
    S.store.touch();S.refreshStudySessions();
  }
}
S.choiceCards={open,form,shell,submit,
  count:(ctx,session)=>run(ctx,session,{kind:"count",libraryID:ctx.libraryID,title:labels.count},"文库"),
  active:id=>[...active.values()].some(entry=>entry.owner===id),
  stop:data=>active.get(data)?.control.abort(),
  stopAll(){for(const entry of active.values())entry.control.abort();}};
})(Scholar);
