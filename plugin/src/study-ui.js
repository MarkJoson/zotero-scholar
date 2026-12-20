(function(S){
"use strict";
const {labels,names,digest,taskStatus,roleFor,requestStats,latest}=S.tasks;
const icons={margin:"note",migration:"migration",full:"translate"};
const style=`
.zs-arxiv-card,.zs-choice-card{margin-bottom:14px}
.zs-choice-input{min-height:35px;margin:4px 0}
.zs-choice-card .zs-work-actions{border-top:0}
.zs-choice-list{max-height:180px;overflow:auto}
.zs-choice-list .zs-work-check{font-size:12px;font-weight:400;padding:5px 0;align-items:flex-start}
.zs-choice-list input{flex:none}
.zs-msg.zs-choice-receipt{border:1px solid var(--zs-line);padding:12px;border-radius:12px;background:var(--zs-bg)}
.zs-choice-receipt small{color:var(--zs-muted);overflow-wrap:anywhere;margin-bottom:6px}
.zs-choice-card .zs-work-error:empty{display:none}
.zs-arxiv-card .zs-work-body{max-height:none}
.zs-work .zs-choice-input,.zs-arxiv-card .zs-arxiv-id{display:block;width:100%;min-width:0;background:var(--zs-bg);color:var(--zs-ink);padding:9px;border-radius:8px;border:1px solid var(--zs-line-strong)}
.zs-arxiv-card .zs-arxiv-id:focus{outline:1px solid var(--zs-accent)}
.zs-arxiv-modes{display:flex;gap:3px;background:var(--zs-bg);border:1px solid var(--zs-line);padding:3px;border-radius:10px;margin:12px 0 8px}
.zs-arxiv-modes button{flex:1;min-width:0;padding:6px 2px;font-size:12px;white-space:normal}
.zs-arxiv-modes [aria-pressed=true]{color:var(--zs-accent-ink);background:var(--zs-accent-soft);font-weight:650}
.zs-arxiv-card .zs-work-check{cursor:pointer;font-size:12px;margin:6px 0}
.zs-arxiv-card .zs-arxiv-locate{color:var(--zs-accent-ink);text-align:left;white-space:normal;overflow-wrap:anywhere;width:100%;justify-content:flex-start}
.zs-arxiv-locate svg{flex:none}
.zs-arxiv-card .zs-work-error{color:var(--zs-danger)}
.zs-arxiv-card .zs-work-error:empty{display:none}
.zs-arxiv-card .zs-work-actions{border-top:0}
.zs-study-message .zs-arxiv-card{margin-bottom:0}
.zs-dock,.zs-work-head,.zs-work-actions,.zs-work-check,.zs-work-line{display:flex;align-items:center;gap:6px}
.zs-dock{padding:6px 10px;flex-wrap:wrap;gap:1px;justify-content:space-evenly;border-bottom:1px solid var(--zs-line);background:var(--zs-panel)}
.zs-dock:empty{display:none}
.zs-ui .zs-dock button svg{color:var(--zs-accent)}
.zs-ui .zs-dock .zs-has-work{background:var(--zs-accent-soft);color:var(--zs-accent-ink)}
 .zs-chat:has(.zs-plan) .zs-empty{display:none}
.zs-study-message,.zs-plan{margin:4px 0 18px;min-width:0}
.zs-work{border:1px solid var(--zs-line);background:var(--zs-panel);color:var(--zs-ink);border-radius:14px;font-size:13px;overflow:hidden}
.zs-work-head{padding:11px 12px;gap:7px}
.zs-study-message .zs-translation{border:0;background:transparent;border-radius:0}
.zs-translation .zs-work-head{padding:0 0 7px}
.zs-translation .zs-work-body{padding:0;max-height:none;overflow:visible}
.zs-translation .zs-work-actions{padding:6px 0;border:0;justify-content:flex-start}
.zs-translation .zs-work-actions .zs-work-primary{margin-left:auto}
.zs-translation .zs-diagnosis{line-height:1.7;margin:6px 0}
.zs-translation .zs-diagnostic-list{padding:6px 10px;border-left:2px solid var(--zs-line-strong)}
.zs-translation .zs-repair-error{color:var(--zs-warn);line-height:1.6}
.zs-stage-list{display:grid;gap:0;margin:8px 0 10px;padding:0;list-style:none}
.zs-stage{display:grid;grid-template-columns:20px minmax(0,1fr) auto;align-items:center;gap:8px;position:relative;padding:3px 0;min-height:27px}
.zs-stage:not(:last-child)::after{content:"";position:absolute;left:9px;top:calc(50% + 11px);height:calc(100% - 22px);width:1px;background:var(--zs-line-strong)}
.zs-stage-mark{display:grid;place-items:center;background:var(--zs-accent-soft);color:var(--zs-accent-ink);width:19px;height:19px;border-radius:50%;font:600 11px system-ui}
.zs-stage:is([data-state=running],[data-state=choice]) .zs-stage-mark{background:var(--zs-accent);color:white}
.zs-stage[data-state=choice] strong{color:var(--zs-accent-ink)}
.zs-work .zs-main-path{overflow-wrap:anywhere;white-space:pre-wrap}
.zs-main-list{display:grid;gap:5px;max-height:190px;overflow:auto;scrollbar-width:thin}
.zs-main-list .zs-work-check{padding:8px;border-radius:7px;border:1px solid var(--zs-line);background:var(--zs-panel);font:12px system-ui}
.zs-main-list .zs-work-check:has(:checked){border-color:var(--zs-accent);background:var(--zs-accent-soft);color:var(--zs-accent-ink)}
.zs-main-list input{flex:none}
.zs-stage:has(>button+button){grid-template-columns:20px minmax(0,1fr) auto auto}
.zs-stage[data-state=waiting] .zs-stage-mark{background:var(--zs-danger-soft);color:var(--zs-danger)}
.zs-stage[data-state=waiting] strong{color:var(--zs-danger)}
.zs-stage strong{font:550 12px system-ui}
.zs-stage>div{display:flex;gap:1px 8px;flex-wrap:wrap;align-items:baseline}
.zs-work .zs-stage small{margin:0;color:var(--zs-muted);font-size:11px;line-height:1.4}
.zs-stage:is([data-state=pending],[data-state=invalid],[data-state=skipped]){color:var(--zs-muted)}
.zs-stage:is([data-state=pending],[data-state=invalid],[data-state=skipped]) .zs-stage-mark{color:var(--zs-muted);background:var(--zs-line)}
.zs-stage button{font-size:11px;padding:4px;color:var(--zs-muted)}
.zs-stage button:hover{color:var(--zs-accent-ink)}
.zs-translation .zs-stage-tip{border-left:2px solid var(--zs-warn);padding:4px 9px;margin:8px 0;font-size:12px;line-height:1.6}
.zs-work-head>svg{color:var(--zs-accent)}
.zs-work-head strong{font-size:13px;flex:1}
.zs-work-head button{padding:3px}
.zs-ui .zs-work-head .zs-delete-record:hover{color:var(--zs-danger);background:var(--zs-danger-soft)}
@container (max-width:355px){.zs-work-head .zs-delete-record span{display:none}}
.zs-work-head .zs-task-state{font-size:11px;font-weight:600;background:var(--zs-accent-soft);color:var(--zs-accent-ink);padding:2px 7px;border-radius:7px}
.zs-work[data-error] .zs-task-state{background:var(--zs-danger-soft);color:var(--zs-danger)}
.zs-work-body{max-height:min(44vh,420px);overflow:auto;padding:0 13px 8px;overflow-wrap:anywhere;scrollbar-width:thin}
.zs-work-body>strong{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-weight:500;color:var(--zs-muted);font-size:12px;line-height:1.5;margin-bottom:9px}
.zs-work-actions{padding:9px;flex-wrap:wrap;justify-content:flex-end;border-top:1px solid var(--zs-line)}
.zs-work-actions:empty{display:none}
.zs-work summary{cursor:pointer;font-size:12px;color:var(--zs-muted)}
.zs-work details{white-space:pre-wrap;font-size:12px;margin:6px 0}
.zs-work .zs-work-error{font-weight:600}
.zs-work .zs-task-tip{color:var(--zs-ink);font-size:12px;margin:5px 0 9px}
.zs-work .zs-work-primary{background:var(--zs-accent);color:var(--zs-panel);padding:7px 12px}
.zs-work .zs-work-primary:hover:not(:disabled){color:var(--zs-panel);background:var(--zs-accent-ink)}
.zs-work small{display:block;color:var(--zs-muted);font-size:12px;line-height:1.65;margin:6px 0}
.zs-work .zs-work-card{display:grid;gap:7px;padding:12px;margin:12px 0;border:1px solid var(--zs-line);border-radius:12px;background:var(--zs-bg)}
.zs-work-card{min-width:0;grid-template-columns:minmax(0,1fr)}
.zs-chat:has(.zs-transfer-list){container-type:size}
.zs-transfer-list{max-height:clamp(122px,100cqh - 244px,410px);overflow:auto;scrollbar-width:thin}
.zs-transfer-list .zs-work-card{gap:4px;margin:0 0 7px;padding:8px 10px}
.zs-transfer-list .zs-work-card small{margin:1px 0}
.zs-transfer-list .zs-work-after{padding:5px 8px}
.zs-pair{display:flex;align-items:center;gap:6px;padding:4px 0;font-size:12px}
.zs-pair span{white-space:nowrap;text-overflow:ellipsis;overflow:hidden;flex:1}
.zs-pair b{color:var(--zs-accent-ink)}
.zs-pair code{font-size:11px;color:var(--zs-muted)}
.zs-pdf-search{min-width:0;flex:1;padding:7px;border-radius:6px;border:1px solid var(--zs-line-strong);background:var(--zs-panel);color:inherit}
.zs-work select{width:100%;min-width:0;min-height:35px;background:var(--zs-panel);color:inherit;padding:3px 8px;border-radius:7px;border:1px solid var(--zs-line-strong)}
.zs-work input,.zs-work progress{accent-color:var(--zs-accent)}
.zs-work-check{font-weight:600;cursor:pointer}
.zs-work-check input{margin:0 3px 0 0}
.zs-work .zs-work-after{padding:8px 10px;border-left:3px solid var(--zs-accent);border-radius:0 6px 6px 0;background:var(--zs-accent-soft);white-space:pre-wrap}
.zs-work .zs-work-before{white-space:pre-wrap;max-height:8em;overflow:auto;color:var(--zs-muted);font-size:12px}
.zs-work-error{color:var(--zs-danger);margin:8px 0 3px}
.zs-work progress{width:100%;height:8px}
.zs-work-live{display:flex;align-items:center;justify-content:space-between;gap:8px;color:var(--zs-accent-ink);font-weight:600}
.zs-work-live .zs-activity{white-space:normal;min-width:0}
.zs-work-clock{flex:none;font-size:12px;font-variant-numeric:tabular-nums;color:var(--zs-muted)}
.zs-work-receipt{margin-right:auto;color:var(--zs-accent-ink);font-size:12px}
@container (max-width:330px){.zs-dock button{padding:4px;font-size:11px;gap:3px}}
`;
// Merge host operations and agent turns by start time, keeping equal-time
// preambles before their tools. A turn's final answer lives outside its log.
S.renderStudyTimeline=(box,info)=>{
  const events=[...(info.timeline || [])];
  const replies=box._replies ||= new WeakMap();
  for(const turn of info.activity || []){
    if(!turn.timeline?.length)continue;
    events.push(...turn.timeline);
    if(turn.text){
      const reply=replies.get(turn) || {type:"text"};
      const last=turn.timeline.at(-1);
      reply.text=turn.text;
      reply.at=last.endedAt || last.at;
      replies.set(turn,reply);
      events.push(reply);
    }
  }
  events.sort((a,b)=>a.at-b.at);
  if(info.diagnostic){
    const diagnostic=box._diagnostic ||= {type:"diagnostic"};
    diagnostic.result=info.diagnostic;
    events.push(diagnostic);
  }
  S.renderTimeline(box,events);
};
S.studyDock=ctx=>{
  const {root,win}=ctx,doc=win.document;
  const el=(tag,cls="",text="")=>{const e=S.el(doc,tag,text);if(cls)e.className=cls;return e;};
  const sym=name=>S.icon(doc,name,15);
  function button(label,name,click,cls="",pending=""){
    const b=el("button",cls,label);
    if(name)b.prepend(sym(name));
    b.onclick=async()=>{
      if(b.disabled || !b.isConnected)return;
      try{if(pending)await S.buttonTask(b,pending,click);else await click();}
      catch(e){S.alert(win,e.message);}
    };
    return b;
  }
  const dock=el("div","zs-dock");
  const chat=root.querySelector(".zs-chat");
  chat.before(dock);
  const css=el("style","",style);
  root.append(css);
  let currentSession,planNode;
  const slots=new Map();
  function dispose(slot){
    win.clearInterval(slot.clock);
    slots.delete(slot.message);
  }
  function clearPlan(){
    planNode?.remove();planNode=null;
  }
  function reveal(id){
    const slot=[...slots.values()].find(s=>s.message.study.id===id);
    if(!slot)return;
    if(slot.collapsed){slot.collapsed=false;paint(slot);}
    slot.root.scrollIntoView({block:"nearest"});
  }
  function showPlan(kind,initial){
    if(currentSession?.choicePlan || currentSession?.arxivPlan){
      delete currentSession.choicePlan;
      delete currentSession.arxivPlan;
      S.refreshStudySessions();
    }
    const view=ctx.reader?._internalReader;
    const page=(view?._lastView || view?._primaryView)?._iframeWindow?.PDFViewerApplication?.pdfViewer?.currentPageNumber;
    const parent=initial?.parent || ctx.parent;
    clearPlan();
    const plan={kind,selection:ctx.selection && {...ctx.selection},parent,arxiv:kind==="full" && (initial?.arxiv || S.arxivID(parent)),page,initial};
    planNode=el("article","zs-plan");planNode.dataset.kind=kind;chat.append(planNode);
    paint({root:planNode,plan});
    chat.scrollTop=chat.scrollHeight;
  }
  function open(kind,initial){
    const entry=[...slots.values()].reverse().find(s=>s.message.study.kind===kind &&
      (!initial || s.message.study.parent===initial.parent?.key));
    if(entry && !initial && !(kind==="margin" && ctx.selection) && (kind!=="full" || entry.job?.running))
      return reveal(entry.message.study.id);
    showPlan(kind,initial);
  }
  function toolbar(){
    dock.replaceChildren();
    if(ctx.libraryID)return;
    for(const [kind,label] of Object.entries(labels)){
      const slot=[...slots.values()].reverse().find(s=>s.message.study.kind===kind);

      const job=slot?.job;
      const b=button(label,icons[kind],()=>open(kind),slot?"zs-has-work":"");
      b.dataset.study=kind;b.title=label+(job?" · "+(job.running?job.phase:taskStatus(job)):"");
      dock.append(b);
    }
  }
  function sync(session,nodes){
    if(currentSession!==session){
      currentSession=session;
      clearPlan();
      for(const slot of slots.values())dispose(slot);
    }
    let changed=false;
    for(const slot of slots.values()){
      if(slot.root.parentNode!==chat){dispose(slot);changed=true;}
    }
    session.messages.forEach((message,i)=>{
      if(!message.study)return;
      const live=S.studyJob(message);
      let slot=slots.get(message);
      if(slot && slot.root===nodes[i].root){
        if(slot.job===live && slot.result===message.study.result)return;
        slot.job=live;slot.result=message.study.result;
        paint(slot);changed=true;return;
      }
      if(slot)dispose(slot);
      slot={message,job:live,root:nodes[i].root,result:message.study.result};
      slots.set(message,slot);paint(slot);changed=true;
    });
    if(changed || dock._session!==session){dock._session=session;toolbar();}
    if(planNode && chat.lastChild!==planNode)chat.append(planNode);
  }
  function refresh(job){
    const slot=slots.get(job.message);
    if(!slot || slot.job!==job)return;
    const top=chat.scrollTop,stick=chat.scrollHeight-top-chat.clientHeight<48;
    paint(slot);toolbar();
    chat.scrollTop=stick?chat.scrollHeight:top;
  }
  function paint(slot){
    const previous=slot.root.querySelector(".zs-work-body");
    const top=previous?.scrollTop || 0;
    const stick=previous && previous.scrollHeight-previous.clientHeight-top<32;
    const focus=doc.activeElement;
    const scroll=Array.from(previous?.querySelectorAll(".zs-event[open] pre") || [],p=>[p,p.scrollTop]);
    paintPanel(slot);
    const body=slot.root.querySelector(".zs-work-body");
    if(!body || !previous)return;
    if(focus && slot.timeline?.contains(focus))focus.focus({preventScroll:true});
    body.scrollTop=stick?body.scrollHeight:top;
    for(const [p,y] of scroll)if(y)p.scrollTop=y;
  }
  function paintPanel(slot){
    const {job,message,plan:setupPlan}=slot;
    const info=message?.study;
    const mode=info?.kind || setupPlan.kind;
    const sheet=el("section","zs-work"),head=el("div","zs-work-head"),body=el("div","zs-work-body"),
      actions=el("div","zs-work-actions");
    win.clearInterval(slot.clock);
    sheet.append(head,body,actions);
    slot.root.replaceChildren(sheet);
    const render=()=>paint(slot);
    const action=(text,icon,click,primary=false,pending="")=>{
      const b=button(text,icon,click,primary?"zs-work-primary":"",pending);actions.append(b);return b;
    };
    function select(box,label,values){
      const f=el("select");
      f.setAttribute("aria-label",label);
      for(const [id,title] of values){
        const opt=el("option","",title);
        opt.value=id;f.append(opt);
      }
      box.append(el("strong","",label),f);
      return f;
    }
    function requirements(box,placeholder,value=""){
      const field=el("input","zs-choice-input");
      field.placeholder=placeholder+"（可选）";
      field.value=value;
      field.setAttribute("aria-label",field.placeholder);
      box.append(field);
      return field;
    }
    function choosePair(initial){
      const files=S.migrationFiles;
      const {choices,selected}=files.selection(ctx);
      const all=new Map([...choices,...(initial?.choices || [])].map(p=>[p.key,p]));
      const source=initial?initial.source:ctx.item || selected[0];
      const target=initial?initial.target:choices.find(p=>p.id!==source?.id);
      const box=el("div","zs-work-card");
      const from=select(box,"A · 来源 PDF",[]),to=select(box,"B · 目标 PDF",[]);
      const hint=el("small"),search=el("input","zs-pdf-search");
      search.placeholder="查找文库中的题名或附件键";
      const fill=(a,b)=>{
        for(const [picker,key] of [[from,a],[to,b]]){
          picker.replaceChildren();
          for(const pdf of [null,...all.values()]){
            const opt=el("option","",pdf?files.describe(pdf):"选择 PDF");
            opt.value=pdf?.key || "";picker.append(opt);
          }
          picker.value=key || "";
        }
        sync();
      };
      const find=button("查找","search",async()=>{
        if(!search.value.trim())return;
        const found=await files.search(files.library(ctx),search.value.trim(),choices);
        for(const pdf of found)all.set(pdf.key,pdf);
        fill(from.value,to.value);
        hint.textContent=found.length?"找到 "+found.length+" 份 PDF，已加入上方列表。":"没有找到 PDF，试试题名关键词。";
      },"","查找中");
      search.onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();e.stopPropagation();find.click();}};
      const line=el("div","zs-work-line");line.append(search,find);
      box.append(line,hint);
      const instruction=requirements(box,"迁移要求",initial?.hint);
      body.append(box,el("small","","OpenCode 自主查阅批注、笔记和两份 PDF，选择迁移位置。按需发送给所选模型。可逐项核对、撤销，原件保留。"));
      action("交换方向","migration",()=>fill(to.value,from.value));
      const submit=action("开始匹配","migration",()=>{
        S.migration.start(ctx,currentSession,from.value,to.value,null,instruction.value.trim(),"迁移批注和笔记 · 保留原件");
        clearPlan();
      },true);
      function sync(){
        from.title=from.selectedOptions[0]?.textContent || "";
        to.title=to.selectedOptions[0]?.textContent || "";
        submit.disabled=!from.value || !to.value || from.value===to.value;
        hint.textContent=submit.disabled?"请选择两份不同的 PDF。":files.label(all.get(from.value))+" → "+files.label(all.get(to.value));
      }
      from.onchange=to.onchange=sync;
      fill(source?.key,target?.key);
    }
    function setup(){
      const {kind,selection,parent,arxiv,page,initial}=setupPlan;
      const cfg=S.config();
      if(kind==="migration")return choosePair(initial?.migration);
      body.append(el("strong","",parent.getField("title")));
      const box=el("div","zs-work-card");
      body.append(box);
      let picker,model,help,repair;
      if(kind==="margin"){
        picker=select(box,"生成范围",[...(selection?[["selected","选中文字所在的段落"]]:[]),
          ["page","当前页"+(page?" · 第 "+page+" 页":"")],["all","全文 · 逐段生成"]]);
        model=cfg.managed?.model || cfg.model;
        help=(cfg.managed?"OpenCode 查阅所选范围，自主选择段落与重点。":"向对话模型发送所选范围的段落，生成简短中文旁注。")+"确认后优先写在页边，空间不足时保留为便签。";
      }else{
        picker=select(box,"翻译方式",[...(arxiv?[["tex","arXiv "+arxiv+" · 保留原稿版式"]]:[]),
          ...(initial?[]:[["current","当前 PDF · 仅文字重排"]]),...(arxiv?[["pdf","arXiv "+arxiv+" · 仅文字重排"]]:[])]);
        if(arxiv && cfg.managed){
          const label=el("label","zs-work-check","允许修复 Agent 查阅整份原译文、委托补译并重新编译");
          repair=el("input");repair.type="checkbox";repair.checked=true;
          label.prepend(repair);box.append(label);
          picker.onchange=()=>{label.hidden=picker.value!=="tex";};picker.onchange();
        }
        model=cfg.fullModel;
        const info=el("small");
        const explain=()=>{info.textContent=picker.value==="tex"?
          "只下载 LaTeX 源码。翻译正文和图表标题，保留表格内容、图内文字、公式、定义和定理原文。用本地编译稿核对排版。":
          "仅重排可提取文字，会丢失图表和原版面。需要保留版式时，请从文库导入带版本的 arXiv 论文并使用源码翻译。";};
        picker.addEventListener("change",explain);explain();box.append(info);
        help="确认后将在新会话中翻译。";
      }
      const instruction=requirements(box,kind==="full"?"翻译要求":"旁注要求");
      const name=kind==="full"?"全文翻译":cfg.managed?"OpenCode":"对话";
      box.append(el("small","",name+" · "+(model || "尚未配置模型")));
      body.append(el("small","",help));
      const setupButton=button("模型设置","settings",()=>S.settings(win,"models"));
      body.append(setupButton);
      action(kind==="full"?"翻译并入库":"生成预览",icons[kind],()=>{
        const value=picker.value;
        const opts={instruction:instruction.value.trim(),repair:value==="tex" && !!repair?.checked,
          choice:picker.selectedOptions[0].textContent+(value==="tex" && repair?(repair.checked?" · 自动修复":" · 不自动修复"):""),
          scope:value,pageIndex:value==="selected"?selection.pageIndex:page-1,selection,
          mode:value,arxiv:kind==="full" && value!=="current"?arxiv:null};
        const forContext=initial?{...ctx,parent,title:parent.getField("title")}:ctx;
        clearPlan();
        S.startStudy({...forContext,session:currentSession},kind,opts);
      },true);
    }
    function review(job){
      if(job.receipt)actions.append(el("span","zs-work-receipt",job.receipt));
      const {cards}=job;
      const saved=cards.filter(c=>c.item).length;
      const choices=cards.filter(c=>!c.item && !c.duplicate && (c.p || c.note));
      let n=choices.filter(c=>c.checked).length;
      const commit=action("写入 "+n+" 条","check",()=>S.changeMarks(job,false),true);
      const sync=()=>{commit.textContent="写入 "+n+" 条";commit.disabled=job.saving || !n;};
      sync();
      if(!choices.length)commit.remove();
      if(saved){
        const undo=action("撤销 "+saved+" 条","restore",()=>S.changeMarks(job,true));
        undo.disabled=job.saving;
      }
      if(job.kind!=="migration" && job.target)body.append(el("small","","写入目标 · "+(job.target.getField("title") || job.target.attachmentFilename)+" · "+job.target.key));
      if(choices.length>1){
        const toggleAll=button(n===choices.length?"取消全选":"全部选中","check",()=>{
          S.tasks.select(job,choices.map(c=>c.number),n!==choices.length);
        });
        if(job.kind==="migration")actions.insertBefore(toggleAll,commit);
        else body.append(toggleAll);
      }
      const list=job.kind==="migration"?el("div","zs-transfer-list"):body;
      if(list!==body){
        body.append(list);
        if(cards.some(c=>c.source && !c.item && !c.duplicate))
          body.append(el("small","","点击「重定位」可指定目标 PDF 中的原句。"));
      }
      for(const card of cards){
        const box=el("div","zs-work-card");
        const page=card.p?"第 "+(card.p.pageIndex+1)+" 页":"未定位";
        const title=card.note?"笔记 · "+card.title:card.source?
          "#"+card.number+" · "+(card.source.annotationPageLabel?"第 "+card.source.annotationPageLabel+" 页 → ":"")+(card.duplicate?"已有批注":page):(card.number?"#"+card.number+" · ":"")+page;
        const label=el("label","zs-work-check",title+(card.decision==="skip"?" · 已跳过":card.decision==="review"?" · 请核对":"")+(card.item?" · 已保存":card.duplicate && !card.source?" · 已有":""));
        if(!card.item && !card.duplicate && (card.note || card.p)){
          const input=el("input");input.type="checkbox";input.checked=card.checked;
          input.disabled=job.saving;
          input.onchange=()=>S.tasks.select(job,[card.number],input.checked);
          label.prepend(input);
        }else label.prepend(sym(card.item || card.duplicate?"check":"page"));
        const line=el("div","zs-work-line");line.style.justifyContent="space-between";
        line.append(label);
        if(card.p)line.append(button("定位","page",()=>Zotero.Reader.open(job.target.id,
          {pageIndex:card.p.pageIndex,...(card.item?{annotationID:card.item.key}:{})}),"","定位中"));
        if(job.kind==="migration" && card.source && !card.item && !card.duplicate)
          line.append(button("重定位","edit",()=>ctx.view.act("command",{name:"重定位",message,number:card.number})));
        box.append(line);
        if(card.method){
          const type={underline:"下划线",highlight:"高亮",text:"文字旁注",note:"便签"}[card.source.annotationType];
          const method=el("small","",(type || "批注")+" · "+card.method);
          if(card.method.length<=5 && !card.item)label.after(method);
          else box.append(method);
        }
        const after=card.options?.text || card.options?.comment;
        if(card.original && (card.original!==after || !card.p))box.append(el("div","zs-work-before",card.original));
        if(after && (card.p || !card.source))box.append(el("div","zs-work-after",after));
        if(card.options?.comment && card.options.comment!==card.original && card.options.text)
          box.append(el("small","","评论 · "+card.options.comment));
        for(const text of [card.rationale,card.reason,card.warning,card.error])if(text)box.append(el("small","",text));
        list.append(box);
      }
    }
    function runningPanel(job){
      const p=job.writeProgress;
      const live=el("div","zs-work-live"),phase=el("span","zs-activity"),elapsed=el("span","zs-work-clock");
      phase.setAttribute("role","status");
      live.append(phase,elapsed);
      const meter=el("progress");
      const detail=el("small");
      const tick=()=>{
        const seconds=Math.max(0,Math.floor((Date.now()-(p?.started || job.started))/1000));
        elapsed.textContent=Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0");
        const fraction=p?p.done/p.total:job.fraction;
        if(fraction!=null && Number.isFinite(fraction))meter.value=fraction;
        else meter.removeAttribute("value");
        const t=job.translation;
        if(t && !t.finished){
          const hints=["并发 "+t.active+" / "+t.limit];
          if(t.cached)hints.push("复用 "+t.cached+(t.blocks?" 处译文":" 个片段"));
          if(t.until>Date.now())hints.push(Math.ceil((t.until-Date.now())/1000)+" 秒后重试");
          else if(t.completed>=t.limit && t.done<t.total){
            const left=(Date.now()-t.started)*(t.total-t.done)/t.completed;
            hints.push("翻译约剩 "+(left<60000?Math.ceil(left/1000)+" 秒":Math.ceil(left/60000)+" 分钟"));
          }
          detail.textContent=hints.join(" · ");
        }else detail.textContent="可以继续提问或切换会话。";
        const text=p?"正在"+p.action+(job.kind==="migration"?"批注与笔记":"批注")+" · "+p.done+" / "+p.total:
          job.signal.aborted?"正在停止":job.phase;
        if(phase.textContent!==text){
          phase.textContent=text;meter.setAttribute("aria-label",text);
        }
      };
      tick();
      slot.clock=win.setInterval(tick,1000);
      body.append(live,meter,detail);
    }
    if(mode!=="margin" && !setupPlan)sheet.classList.add("zs-translation");
    head.append(sym(icons[mode]),el("strong","",!setupPlan?(S.agents.label(message.agent) || labels[mode]):labels[mode]));
    if(setupPlan){
      head.append(button("取消","close",clearPlan));
      setup();return;
    }
    const omissions=info.untranslated ?? !!info.samples?.inline_fallback;
    const status=job?taskStatus(job):info.repairError?"等待处理":info.status==="进行中"?"已中断":
      omissions && info.status==="已完成"?"部分未译":info.status;
    if(omissions)sheet.dataset.error="true";
    const toggle=button(slot.collapsed?"展开":"收起","chevron",()=>{slot.collapsed=!slot.collapsed;render();});
    toggle.setAttribute("aria-expanded",String(!slot.collapsed));
    head.append(el("span","zs-task-state",status));
    if(mode!=="margin"){
      const copy=button("","copy",()=>{
        Zotero.Utilities.Internal.copyTextToClipboard(S.reportText(message));
        copy.replaceChildren(sym("check"),"已复制");
        win.setTimeout(()=>copy.replaceChildren(sym("copy")),1300);
      },"zs-report-copy");
      copy.title=mode==="migration"?"复制迁移报告":"复制完整翻译报告";
      copy.setAttribute("aria-label",copy.title);
      head.append(copy);
    }
    head.append(toggle);
    if(!S.studyBusy(message)){
      const remove=button("","delete",()=>S.confirmDeletion(ctx,remove.getBoundingClientRect(),currentSession,message),"zs-delete-record");
      remove.append(el("span","","删除"));
      remove.title="删除任务记录";
      remove.setAttribute("aria-label",remove.title);
      head.append(remove);
    }
    if(slot.collapsed){body.remove();actions.remove();return;}
    if(mode==="migration" && info.target){
      for(const [prefix,key] of [["A · 来源",info.item],["B · 目标",info.target]]){
        const pdf=Zotero.Items.getByLibraryAndKey(info.library,key);
        const line=el("div","zs-pair");
        const label=pdf && !pdf.deleted?S.migrationFiles.describe(pdf):"附件已移除";
        const name=pdf && !pdf.deleted && pdf.getField("title");
        const visible=name && name!=="PDF"?name:label;
        line.append(el("b","",prefix),el("span","",visible),el("code","",key));
        line.title=label;body.append(line);
      }
    }else{
      const title=el("strong","",info.title);title.title=info.title;body.append(title);
    }
    if(info.choice)body.append(el("small","","用户选择 · "+info.choice+(info.instruction?" · "+info.instruction:"")));
    const steps=info.stages;
    const canAct=!S.studyBusy(message);
    const retryAt=(stage,options)=>S.retryStudy(ctx,currentSession,message,stage,options);
    if(canAct && info.result && info.mode==="tex" && info.edition && omissions){
      body.append(el("div","zs-repair-error","部分段落在 PDF 中仍为原文。可复用已存译稿，仅修复漏译处。"));
      action("修复漏译","edit",()=>S.recompile({...ctx,session:currentSession},info,
        "仅修复暂用原文和原样返回的段落。优先修正已有译文的公式、引用和格式，复编并报告剩余漏译。"));
    }
    function chooseMain(changing){
      const box=el("div","zs-work-card"),options=el("div","zs-main-list");
      box.append(el("strong","",changing?"更换 TeX 主文件":"哪一个文件是论文正文？"));
      const submit=action(changing?"更换并重新翻译":"确认并继续","check",
        ()=>retryAt("source",{main:options.querySelector(":checked").value}),true);
      submit.disabled=true;
      for(const path of info.mainChoices){
        const label=el("label","zs-work-check"),radio=el("input");
        radio.type="radio";radio.name="main-"+info.id;radio.value=path;
        radio.checked=info.main===path;
        radio.onchange=()=>{submit.disabled=path===info.main;};
        label.append(radio,el("span","zs-main-path",path));options.append(label);
      }
      box.append(options,el("small","",changing?"更换后从原稿重新开始，可能产生翻译费用。已有附件保留。":"源码已缓存，确认后开始编译和翻译。"));
      body.append(box);
    }
    if(steps){
      const choosing=steps[0]?.state==="choice" || slot.changeMain;
      const list=el("ol","zs-stage-list");
      for(const [i,step] of steps.entries()){
        if(choosing && i>0)break;
        const line=el("li","zs-stage");
        line.dataset.state=step.state;
        line.dataset.stage=step.key;
        const mark=el("span","zs-stage-mark",step.state==="waiting"?"!":String(i+1));
        if(step.state==="done")mark.replaceChildren(sym("check"));
        const text=el("div");
        const label=step.key==="translate" && info.saved?"读取已存译稿":
          step.key==="compile" && info.mode!=="tex"?"生成阅读版":S.translationStages.labels[step.key];
        text.append(el("strong","",label));
        const note={invalid:"旧结果已作废",waiting:"已暂停，等待处理",running:"进行中",pending:"待执行"}[step.state] ||
          step.summary || (step.state==="skipped"?"已跳过":"已完成");
        text.append(el("small","",note));
        if(step.key==="source"){
          if(info.download)text.append(el("small","",info.download.id+" · "+info.download.origin));
          if(info.main)text.append(el("small","zs-main-path",(info.mainReason || "主文件")+" · "+info.main));
        }
        line.append(mark,text);
        if(canAct && !choosing && step.key==="source" && info.main && info.mainChoices?.length>1 && !info.saved){
          line.append(button("更换","",()=>{slot.changeMain=true;render();}));
        }
        if(canAct && !choosing && (step.state==="done" && step.key!=="publish" || step.state==="waiting")){
          const paid=step.key==="translate" && step.state==="done" && !info.saved;
          const b=button(paid?"重新翻译":"重试","refresh",()=>retryAt(step.key));
          b.title=paid?"重新请求全文翻译服务，会产生费用。后续阶段作废。":"从「"+label+"」重试，后续阶段作废。";
          b.setAttribute("aria-label","重试"+label);
          line.append(b);
        }
        list.append(line);
      }
      body.append(list);
      if(canAct && choosing){
        if(slot.changeMain)action("取消","close",()=>{slot.changeMain=false;render();});
        return chooseMain(slot.changeMain);
      }
      if(canAct && steps.some(s=>s.state==="done" && s.key!=="publish"))
        body.append(el("small","","重试会作废后续结果，保留已有附件。"+(steps.some(s=>s.key==="translate" && s.state==="done") && !info.saved?"重新翻译会计费。":"")));
    }
    const stats=job?.translation || info.requests;
    if(stats?.requests){
      const causes=Object.entries(stats.causes || {});
      if(causes.length){
        const details=el("details","zs-request-stats");
        details.open=!!slot.expandRequests;
        details.ontoggle=()=>{if(details.isConnected)slot.expandRequests=details.open;};
        details.append(el("summary","",requestStats(stats)));
        for(const [reason,n] of causes)
          details.append(el("div","",reason+" · "+n+(reason.startsWith("HTTP ")?" 次":" 项")));
        body.append(details);
      }else body.append(el("small","",requestStats(stats)));
    }
    slot.previous ||= new WeakMap();
    for(const run of info.previousRuns || []){
      let history=slot.previous.get(run);
      if(!history){
        history=el("details","zs-previous-run");
        history.append(el("summary","","上次执行 · "+(S.translationStages.labels[run.stage] || "全文翻译")));
        history.ontoggle=()=>{
          if(!history.open || history.childElementCount>1)return;
          const timeline=el("div","zs-steps");
          S.renderStudyTimeline(timeline,run);
          history.append(timeline);
          if(run.error)history.append(el("div","zs-stage-tip",run.error));
        };
        slot.previous.set(run,history);
      }
      body.append(history);
    }
    slot.timelines ||= new WeakMap();
    for(const turn of info.activity || []){
      if(turn.timeline?.length)continue;
      const steps=slot.timelines.get(turn) || el("div","zs-steps");
      slot.timelines.set(turn,steps);
      const history=turn.steps || [];
      const collapsed=mode!=="full" && !job?.running && history.length;
      S.renderSteps(steps,turn.text && !collapsed?[...history,{text:turn.text}]:history,turn.trace);
      if(collapsed){
        const detail=el("details");
        detail.append(el("summary","","查看执行过程 · "+turn.steps.filter(s=>s.tool).length+" 次工具调用"),steps);
        if(turn.text)body.append(el("div","zs-diagnosis",turn.text));
        body.append(detail);
      }else body.append(steps);
    }
    if(info.timeline?.length || info.diagnostic || info.activity?.some(t=>t.timeline?.length)){
      const timeline=slot.timeline ||= el("div","zs-steps");
      S.renderStudyTimeline(timeline,info);
      body.append(timeline);
    }
    const parent=job?.ctx.parent || Zotero.Items.getByLibraryAndKey(info.library,info.parent);
    function balanceOption(){
      if(!info.balanceAvailable || !parent || parent.deleted)return;
      body.append(el("small","","可在本机试排。分页改善后另存修订 PDF，已有附件和批注保留。"));
      action("关闭双栏平衡并试排","page",()=>S.recompile(ctx,info,"",true,true));
    }
    const restart=()=>showPlan(mode,mode==="migration"?null:ctx.libraryID?{parent,arxiv:info.arxiv}:null);
    const retry=()=>S.retryStudy(ctx,currentSession,message);
    if(mode==="full" && canAct && (info.repairError || steps?.some(s=>s.state==="waiting"))){
      const stage=info.repairError?"repair":info.stage;
      const repair=stage==="repair";
      const reason=info.repairError || info.error || "上次任务已中断。";
      const auth=/401|API Key/.test(reason);
      sheet.dataset.error="true";
      if(auth || !steps)body.append(el("div","zs-work-error",auth?"服务认证失败":"OpenCode 修复未完成"));
      body.append(el("div","zs-stage-tip",reason));
      if(repair){
        body.append(el("small","","改好设置后继续，复用已存译稿。"));
        action("OpenCode 设置","settings",()=>S.settings(win,"oc"));
        if(steps?.some(s=>s.pdf))action("跳过修复并入库","page",()=>retryAt("repair",{resume:true,skip:true}));
      }else if(stage==="source" && info.mode==="tex" && info.diagnostic){
        action("OpenCode 设置","settings",()=>S.settings(win,"oc"));
        action("让 Agent 修复","edit",()=>retryAt("source",{resume:true,repair:true}));
      }else if(stage==="translate"){
        action(auth?"检查接入点":"翻译设置","settings",()=>S.settings(win,"models","full"));
        if(stats?.saved)body.append(el("small","","已缓存 "+stats.saved+" 处译文。同一模型和要求下只请求缺失内容。"));
      }
      if(info.result){
        const existing=Zotero.Items.getByLibraryAndKey(info.library,info.result);
        if(existing && !existing.deleted)action("打开原有译本","page",()=>Zotero.Reader.open(existing.id));
      }
      if(info.summary){
        const report=el("details","zs-diagnostic-list");
        report.append(el("summary","","查看阶段报告"),el("div","zs-diagnosis",info.summary));
        body.append(report);
      }
      const text={source:"继续准备",translate:"继续翻译",compile:"继续编译",repair:"继续修复",publish:"继续入库"}[stage];
      action(text || "继续","arrow",()=>retryAt(stage,{resume:true}),true);
      return;
    }
    if(!job){
      for(const line of [info.caption,info.error,info.repairError,info.layoutNote,info.summary])
        if(line)body.append(el("div","zs-diagnosis",line));
      const result=info.result && Zotero.Items.getByLibraryAndKey(info.library,info.result);
      if(result && !result.deleted)balanceOption();
      if(result && !result.deleted)action("打开中文 PDF","page",()=>Zotero.Reader.open(result.id),true,"打开中");
      if(parent && !parent.deleted){
        if(S.tasks.canRestore(message)){
          body.append(el("small","","从原始 PDF 恢复候选和勾选，仅在本机核对。"));
          action("恢复预览","restore",()=>S.tasks.restore({ctx,session:currentSession,message}),true);
          action("重新生成","refresh",restart);
        }else if(mode==="migration" && info.target)action("重新匹配","refresh",retry,true);
        else if(mode==="full" && !result){
          action("重试","refresh",retry,true);
          if(info.mode==="tex" && info.arxiv && /v\d+$/.test(info.arxiv)){
            const dir=S.translationDirectory(parent,info.arxiv);
            IOUtils.exists(PathUtils.join(dir,"zh.json")).then(async available=>{
              if(!available || !sheet.isConnected)return;
              body.append(el("small","","已找到同版译文，可在本机复编入库，无需调用模型。"));
              actions.lastChild?.classList.remove("zs-work-primary");
              action("复编并入库","page",()=>S.recompile(ctx,info,"",true),true);
              if(info.summary || message!==latest(currentSession))return;
              const cached=JSON.parse(await IOUtils.readUTF8(PathUtils.join(dir,"quality.json")));
              if(!sheet.isConnected || !cached.pages)return;
              info.summary="同版最近一次编译 · "+digest(cached);
              body.append(el("div","zs-diagnosis",info.summary));
            }).catch(()=>{});
          }
        }
        else if(ctx.libraryID || ctx.item?.key===info.item)action("新任务","add",restart);
      }
      if(!result && !info.error && !info.summary && !S.tasks.canRestore(message))body.append(el("small","","历史记录 · "+(info.failed?"上次任务未完成。":"实时预览已结束。")));
      return;
    }
      if(job.running || job.saving){
        runningPanel(job);
        if(job.saving || job.signal.aborted)return;
        if(job.sourceRepair || job.repair?.status==="running"){
          if(job.resume){
            const note=el("textarea","zs-input");note.placeholder="补充排版指令…";
            const field=job.sourceRepair?"sourceDirective":"hint";
            note.value=job[field] || "";note.oninput=()=>{job[field]=note.value;};
            body.append(note);
            action("继续修复","arrow",()=>S.tasks.control(job,"resume",note.value),true);
          }else if(job.pauseRequested)body.append(el("small","","当前步骤完成后暂停"));
          else action("暂停修复","edit",()=>S.tasks.control(job,"pause"));
          body.append(el("small","",job.sourceRepair?"原稿修复过程保存在当前会话。":"可在论文会话列表查看修复记录。"));
        }
        if(!job.committing)action("停止","stop",()=>S.tasks.control(job,"stop"));
        return;
      }
      if(job.caption)body.append(el("small","",job.caption));
      const report=job.report;
      if(job.repairError)body.append(el("div","zs-repair-error","OpenCode 修复未完成 · "+job.repairError));
      if(job.layoutNote)body.append(el("div","zs-diagnosis",job.layoutNote));
      if(report){
        body.append(el("div","zs-diagnosis",digest(report)));
        const groups=new Map();
        for(const issue of report.issues){
          if(!groups.has(issue.kind))groups.set(issue.kind,[]);
          groups.get(issue.kind).push(issue);
        }
        if(groups.size){
          const box=el("details","zs-diagnostic-list");
          box.append(el("summary","","核对原文和译文 · "+groups.size+" 类"));
          for(const [kind,items] of groups){
            const group=el("details");
            group.append(el("summary","",(names[kind] || items[0].message)+" · "+items.length));
            for(const issue of items){
              const row=el("div","zs-diagnosis",(issue.page?"第 "+issue.page+" 页 · ":"")+issue.message);
              if(issue.pair)row.append(el("small","","原文  "+issue.pair.source),el("div","",(kind==="inline_fallback"?"未采用的译文  ":"译文  ")+issue.pair.translation));
              if(issue.page && job.result)row.append(button("定位","page",()=>Zotero.Reader.open(job.result.id,{pageIndex:issue.page-1}),"","定位中"));
              group.append(row);
            }
            box.append(group);
          }
          body.append(box);
        }
      }
      if(job.warning)body.append(el("small","",job.warning));
      const resumeMargin=()=>S.agents.invoke("margin","resume",{ctx,session:currentSession,message:job.message},"");
      if(job.error && !job.cards){
        const auth=job.missingKey || /\b401\b|API Key/i.test(job.error);
        const stopped=job.signal.aborted;
        const role=job.authRole || (job.repair?"oc":roleFor(mode));
        const service={full:"全文翻译",oc:"OpenCode",chat:"对话"}[role];
        if(!stopped)sheet.dataset.error="true";
        if(!stopped)body.append(el("div","zs-work-error",auth?
          (job.missingKey?"请补填 "+service+" 的 API Key":service+"服务认证失败"):"任务未完成"));
        const tip=stopped?"可以按原设置重试。":auth?
        (job.missingKey?"未读取到已保存的密钥，请检查接入点。":"请核对接入点地址和 API Key。")+"保存后在此重试，无需重新选择文献。":job.error;
        body.append(el("div","zs-task-tip",tip));
        if(job.translation?.saved && job.translation.done<job.translation.total)
          body.append(el("small","","已保留 "+job.translation.saved+(job.translation.blocks?" 处译文。用相同接入点、模型和要求重试可复用。":" 个译文片段。使用相同接入点和模型重试时，只补齐缺失内容。")));
        if(auth){
          const details=el("details");
          details.append(el("summary","","查看错误详情"),job.error);body.append(details);
        }
        if(!stopped)action(auth?"检查接入点":"模型设置","settings",()=>S.settings(win,"models",role));
        if(!auth)action("调整任务","edit",restart);
        if(job.margin)action("继续旁注","refresh",resumeMargin,true);
        else action("重试","refresh",retry,true);
        return;
      }
      if(job.error)body.append(el("div","zs-work-error",job.error));
      if(job.result && job.opts.arxiv){
        const addOriginal=button(job.added?"原文已入库":"添加同版原文","import",async()=>{
          if(job.adding || job.added)return;
          job.adding=true;job.refresh();
          try{
            await S.importRecord({id:job.opts.arxiv},job.ctx.parent,true);
            job.added=true;
          }finally{job.adding=false;job.refresh();}
        });
        addOriginal.disabled=!!job.added;
        if(job.adding)S.busyButton(addOriginal,"添加原文");
        if(job.ctx.parent.libraryID===Zotero.Libraries.userLibraryID)body.append(addOriginal);
      }
      if(job.repairError)action("OpenCode 设置","settings",()=>S.settings(win,"oc"));
      if(job.result)balanceOption();
      action("新任务","add",restart);
      if(mode==="migration" && job.cards && (job.error || job.warning || job.signal.aborted)){
        action("继续迁移","refresh",()=>S.agents.invoke("migration","resume",{ctx,session:currentSession,message:job.message},""));
        if(job.error)action("OpenCode 设置","settings",()=>S.settings(win,"oc"));
      }
      if(mode==="margin" && job.margin){
        if(job.error || job.warning || job.signal.aborted)action("继续旁注","refresh",resumeMargin);
        const first=job.cards?.find(c=>!c.item && !c.duplicate);
        if(first)body.append(button("修订旁注","edit",()=>ctx.view.act("command",{name:"继续旁注",message})));
      }
      if(job.cards)review(job);
      if(job.result)action("打开中文 PDF","page",()=>Zotero.Reader.open(job.result.id),true,"打开中");
  }
  const dockAPI={open,configure:showPlan,clearPlan,sync,refresh,reveal,
    dismiss(kind,session){if(currentSession===session && planNode?.dataset.kind===kind)clearPlan();},
    destroy(){
    for(const slot of slots.values())dispose(slot);
    unsubscribe();clearPlan();dock.remove();css.remove();
  }};
  const unsubscribe=S.tasks.subscribe(refresh);
  return dockAPI;
};
})(Scholar);
