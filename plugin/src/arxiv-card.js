// A confirmed selection is already a complete tool call. The transcript keeps
// its public receipt so the next reader turn can discuss it without replaying it.
(function(S){
"use strict";
const active=new Map();
const modes={metadata:"仅题录",original:"下载原文",translate:"翻译成中文"};
function open(ctx,session,value,mode){
  ctx.study?.clearPlan?.();
  if(mode)delete session.arxivPlan;
  delete session.choicePlan;
  const selected=S.selectedCollection?.(ctx.win);
  const folder=selected?.libraryID===Zotero.Libraries.userLibraryID?selected.id:0;
  const plan=session.arxivPlan ||= {folder,id:"",mode:mode || "metadata",english:false,refresh:false};
  if(value)plan.id=value.trim();
  else if(!plan.id && session.draft){
    try{plan.id=S.parseArxiv(session.draft);}catch{}
  }
  S.conversations?.publish(ctx.key);
  const input=ctx.root.querySelector(".zs-arxiv-id");
  if(input){
    input.value=plan.id;
    input.scrollIntoView({block:"nearest"});
    input.focus();input.select();
  }
}
function describe(data){
  return modes[data.mode]+(data.mode==="translate" && data.english?" + 英文原文":"")+
    (data.mode==="translate" && data.margin?" · 译后生成旁注预览":"")+(data.refresh?" · 联网刷新":"");
}
async function submit(ctx,session,{plan,message}){
  if(session.archived)return;
  if(message){
    if(!session.messages.includes(message) || message.arxiv.state!=="error")return;
  }else{
    if(!plan || session.arxivPlan!==plan)return;
    const data={...plan,id:S.parseArxiv(plan.id)};
    delete session.arxivPlan;
    if(data.mode==="translate")session=S.newTranslationSession(ctx,session,data.id);
    else{
      if(session.pending)S.store.promote(ctx.key,session);
      if(!session.messages.length)session.title="arXiv · "+data.id;
    }
    message={role:"assistant",agent:"translator",local:true,arxiv:data,text:"arXiv "+data.id+" · "+describe(data)};
    session.messages.push(message);
  }
  const data=message.arxiv,control=new ctx.win.AbortController();
  active.set(data,{owner:session.id,control});
  data.state="running";
  const progress=phase=>{data.phase=phase;S.conversations?.publish(ctx.key);};
  S.store.touch();
  progress("检查本地题录与缓存");
  try{
    const collection=data.folder?Zotero.Collections.get(data.folder):null;
    if(data.folder && (!collection || collection.deleted || collection.libraryID!==Zotero.Libraries.userLibraryID))
      throw Error("保存位置已变化，请重新选择分类。");
    const translate=data.mode==="translate";
    const result=await S.agents.delegate(translate?"translation_start":"arxiv_import",
      {ctx,session,translationSession:translate?session:undefined,collection,selected:[],signal:control.signal,progress,importRequest:true},
      {arxiv:data.id,refresh:data.refresh,...(translate && data.margin?{margin:true}:{}),addOriginal:data.mode==="original" || translate && data.english});
    if(result.error)throw Error(result.error);
    Object.assign(data,{state:"done",created:result.created,paperKey:result.paperKey,title:result.title,version:result.arxiv,
      job:result.job,phase:result.background?"已提交翻译，进度见下方任务":result.created?"已导入":"已复用已有条目"});
    message.results=[{key:data.paperKey,title:data.title}];
  }catch(e){
    data.state="error";
    data.phase=control.signal.aborted?"已停止":e.message;
  }finally{
    active.delete(data);
    S.store.touch();S.conversations?.publish(ctx.key);
  }
}
const card=doc=>S.choiceCards.shell(doc,"arXiv · 导入与翻译","import","zs-arxiv-card");
function form(doc,session,api){
  const plan=session.arxivPlan;
  const {el,root,body,button}=card(doc);
  root.plan=plan;
  const input=el("input","zs-arxiv-id");
  input.placeholder="arXiv 编号或链接";input.setAttribute("aria-label",input.placeholder);
  input.value=plan.id;
  const folder=el("select");
  folder.setAttribute("aria-label","保存至");
  for(const choice of S.importDestinations()){
    const opt=el("option",null,choice.path);
    opt.value=choice.id;folder.append(opt);
  }
  folder.value=plan.folder;
  const destination=()=>{
    const path=folder.selectedOptions[0]?.textContent;
    if(path){plan.folder=Number(folder.value);folder.title=plan.path=path;}
  };
  destination();folder.onchange=destination;
  const tabs=el("div","zs-arxiv-modes");
  const tip=el("small");
  function check(key,text){
    const line=el("label","zs-work-check"),box=el("input");
    box.type="checkbox";box.checked=plan[key];
    box.onchange=()=>{plan[key]=box.checked;};
    line.append(box,text);return line;
  }
  const english=check("english","同时添加英文原文");
  const margin=check("margin","译稿入库后生成逐段旁注预览（使用模型）");
  function select(mode){
    plan.mode=mode;
    for(const b of tabs.children)b.setAttribute("aria-pressed",String(b.value===mode));
    english.hidden=margin.hidden=mode!=="translate";
    tip.textContent=mode==="translate"?"在新会话中翻译。只取 LaTeX 源码，翻译正文和图表标题。表格内容、公式、定义和定理保留原文。默认只挂中文 PDF。":
      mode==="original"?"保存题录和英文 PDF，优先复用本地缓存。":"保存题录，已有条目会复用。";
  }
  for(const [key,label] of Object.entries(modes)){
    const b=el("button",null,label);b.type="button";b.value=key;b.onclick=()=>select(key);tabs.append(b);
  }
  select(plan.mode);
  const error=el("div","zs-work-error");
  input.oninput=()=>{plan.id=input.value;error.textContent="";};
  body.append(input,el("small",null,"保存至"),folder,tabs,tip,english,margin,check("refresh","联网刷新题录"),error);
  const cancel=button("取消",()=>{
    if(session.arxivPlan===plan)delete session.arxivPlan;
    S.conversations?.publish();
  });
  const confirm=button("确认",()=>{
    try{plan.id=S.parseArxiv(input.value);}
    catch(e){error.textContent=e.message;input.focus();return;}
    if(!folder.selectedOptions.length){error.textContent="请选择保存位置。";return;}
    api.act("arxivSubmit",{plan});
  },true);
  input.onkeydown=e=>{
    if(e.isComposing)return;
    if(e.key==="Enter" || e.key==="Escape"){
      e.preventDefault();e.stopPropagation();
      (e.key==="Enter"?confirm:cancel).click();
    }
  };
  return root;
}
function receipt(node,message,session,api){
  const data=message.arxiv;
  const sig=JSON.stringify(data);
  if(node._arxiv===sig)return;
  node._arxiv=sig;
  const {el,root,head,body,button}=card(node.ownerDocument);
  const running=data.state==="running",error=data.state==="error";
  if(error)root.dataset.error="";
  head.append(el("span","zs-task-state",running?"进行中":error?"未完成":data.job?"已提交":"已完成"));
  body.append(el("div",null,"用户选择 · "+describe(data)),
    el("small",null,(data.version || data.id)+" · "+data.path),
    el("div",error?"zs-work-error":"",data.phase));
  if(running)button("停止",()=>active.get(data)?.control.abort());
  if(error){
    button("调整选项",()=>{
      session.arxivPlan={id:data.id,mode:data.mode,folder:data.folder,english:data.english,margin:data.margin,refresh:data.refresh};
      api.act("arxiv",data.id);
    });
    button("重试",()=>api.act("arxivSubmit",{message}),true);
  }
  if(data.paperKey){
    const locate=button(data.title,()=>api.act("catalog",{sessionID:session.id,index:session.messages.indexOf(message),choice:0}));
    locate.className="zs-arxiv-locate";locate.title="在文库中定位 · "+data.title;
    locate.prepend(S.icon(node.ownerDocument,"arrow",14));
  }
  node.replaceChildren(root);
}
S.arxivCard={open,form,receipt,submit,
  active:id=>[...active.values()].some(job=>job.owner===id),
  stopAll(){for(const job of active.values())job.control.abort();}};
})(Scholar);
