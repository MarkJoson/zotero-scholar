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
.zs-work-head,.zs-work-actions,.zs-work-check,.zs-work-line{display:flex;align-items:center;gap:6px}
.zs-task-form:empty{display:none}
.zs-task-form{min-height:0;max-height:42%;overflow:auto;margin:0 12px 5px;scrollbar-width:thin}
.zs-task-form:not(:empty):not(:has([data-waiting]))+.zs-task-strip{display:none}
.zs-shell:has(.zs-task-form:not(:empty)) .zs-empty{display:none}
.zs-task-form :is(.zs-plan,.zs-choice-card,.zs-arxiv-card){margin:0}
.zs-task-form .zs-work-body{max-height:none}
.zs-page-range{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:6px}
.zs-page-range[hidden]{display:none}
.zs-document-label{color:var(--zs-accent-ink);font-weight:500}
.zs-task-form .zs-work-actions{background:var(--zs-panel);position:sticky;bottom:0}
.zs-task-form .zs-work{overflow:visible}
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
  const chat=root.querySelector(".zs-chat"),form=root.querySelector(".zs-task-form");
  const css=el("style","",style+S.taskDock.css);
  root.append(css);
  let currentSession,planNode,documentPlan;
  const slots=new Map();
  const strip=S.taskDock.mount(ctx,{chat,el,sym,button,reveal});
  function dispose(slot){
    slots.delete(slot.message);
  }
  function unmountPlan(){
    planNode?.remove();planNode=null;documentPlan=null;
  }
  function clearPlan(){
    const pending=documentPlan;
    unmountPlan();
    if(pending && currentSession?.documentPlan===pending){
      S.documentWork?.dismiss(currentSession,pending);
      if(currentSession.documentPlan===pending)delete currentSession.documentPlan;
      S.store.touch({session:currentSession});
      S.conversations?.publish(ctx.key);
    }
  }
  function reveal(id,expand=false){
    const slot=[...slots.values()].find(s=>s.message.study.id===id);
    if(!slot)return;
    strip.focus(id,expand);
    if(slot.collapsed){slot.collapsed=false;paint(slot);}
    slot.root.scrollIntoView({block:"nearest"});
  }
  function showPlan(kind,initial,prompt=false){
    if(currentSession?.choicePlan || currentSession?.arxivPlan){
      delete currentSession.choicePlan;
      delete currentSession.arxivPlan;
      S.conversations?.publish();
    }
    const page=S.readingPage(ctx);
    const parent=initial?.parent || ctx.parent;
    unmountPlan();
    if(prompt)documentPlan=initial;
    const plan={kind,selection:ctx.selection && {...ctx.selection},parent,arxiv:kind==="full" && (initial?.arxiv || S.arxivID(parent)),page,initial};
    planNode=el("article","zs-plan");planNode.dataset.kind=kind;form.append(planNode);
    paint({root:planNode,plan});
    if(!prompt)planNode.querySelector("select,input")?.focus();
  }
  function open(kind,initial){
    const entry=[...slots.values()].reverse().find(s=>s.message.study.kind===kind &&
      (!initial || s.message.study.parent===initial.parent?.key));
    if(entry && !initial && kind!=="margin" && (kind!=="full" || entry.job?.running))
      return reveal(entry.message.study.id);
    showPlan(kind,initial);
  }
  function sync(session,nodes){
    if(currentSession!==session){
      currentSession=session;
      unmountPlan();
      for(const slot of slots.values())dispose(slot);
    }
    const pending=!session.archived && !session.choicePlan && !session.arxivPlan && session.documentPlan;
    if(documentPlan && documentPlan!==pending)unmountPlan();
    if(pending && !planNode)showPlan("margin",pending,true);
    planNode?.reportUpstream?.();
    for(const slot of slots.values()){
      if(slot.root.parentNode!==chat){dispose(slot);}
    }
    session.messages.forEach((message,i)=>{
      if(!message.study)return;
      const live=S.studyJob(message);
      let slot=slots.get(message);
      if(slot && slot.root===nodes[i].root){
        const changed=S.tasks.versionChange(message.study)?.attachmentKey;
        if(slot.job===live && slot.result===message.study.result && slot.error===message.study.error &&
           slot.status===message.study.status && slot.changed===changed)return;
        slot.changed=changed;
        slot.error=message.study.error;slot.status=message.study.status;
        slot.job=live;slot.result=message.study.result;
        paint(slot);return;
      }
      if(slot)dispose(slot);
      slot={message,job:live,root:nodes[i].root,result:message.study.result};
      slots.set(message,slot);paint(slot);
    });
    strip.sync(session,slots);
  }
  function refresh(job){
    const slot=slots.get(job.message);
    if(!slot || slot.job!==job)return;
    const top=chat.scrollTop,stick=chat.scrollHeight-top-chat.clientHeight<48;
    paint(slot);strip.sync(currentSession,slots);
    chat.scrollTop=stick?chat.scrollHeight:top;
  }
  function paint(slot){
    if(slot.message?.choice)return;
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
    if(mode==="custom" || mode==="library"){
      const entry=el("div","zs-role");
      entry.append(sym("summarize"),button(info.title || "查看计划","",()=>strip.focus(info.id,true)));
      slot.root.replaceChildren(entry);
      if(info.timeline?.length || info.activity?.length){
        const timeline=slot.timeline ||= el("div","zs-steps");
        S.renderStudyTimeline(timeline,info);slot.root.append(timeline);
      }
      if(info.error)slot.root.append(el("div","zs-work-error",info.error));
      return;
    }
    const sheet=el("section","zs-work"),head=el("div","zs-work-head"),body=el("div","zs-work-body"),
      actions=el("div","zs-work-actions");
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
      const submit=action("开始匹配","migration",async()=>{
        await S.plans.create(ctx,currentSession,{template:"paper.migrate",instructions:instruction.value.trim(),
          target:{source:from.value,target:to.value,choice:"迁移批注和笔记 · 保留原件"}});
        clearPlan();
      },true,"正在提交");
      function sync(){
        from.title=from.selectedOptions[0]?.textContent || "";
        to.title=to.selectedOptions[0]?.textContent || "";
        submit.disabled=!from.value || !to.value || from.value===to.value;
        hint.textContent=submit.disabled?"请选择两份不同的 PDF。":files.label(all.get(from.value))+" → "+files.label(all.get(to.value));
      }
      from.onchange=to.onchange=sync;
      fill(source?.key,target?.key);
    }
    function documentForm({initial={},selection,page},cfg){
      const owner=currentSession;
      const focus=initial.action==="focus";
      let resolved=initial.resolution || S.documents.resolve(ctx,owner,{scope:"all"});
      const box=el("div","zs-work-card"),hint=el("small");
      hint.setAttribute("role","status");
      if(resolved.message)box.append(el("div","zs-task-tip",resolved.message));
      body.append(box);
      const upstream=resolved.job && S.store.taskEntry(resolved.job,ctx.key);
      if(upstream){
        const info=upstream.message.study;
        action("查看翻译任务","history",async()=>{
          await ctx.view.act("openStudy",upstream);
          ctx.study.reveal(info.id,true);
        });
        if(initial.request?.original && info.arxiv){
          action("添加原文","import",async()=>{
            const parent=Zotero.Items.getByLibraryAndKey(info.library,info.parent);
            await S.importRecord({id:info.arxiv},parent,true);
            if(planNode!==slot.root)return;
            initial.resolution=S.documents.resolve(ctx,owner,initial.request);
            showPlan("margin",initial,!!documentPlan);
          },false,"正在添加");
        }
      }
      if(resolved.kind==="waiting"){
        slot.root.dataset.waiting="";
        if(upstream){
          const t=upstream.message.study;
          box.append(el("strong","",t.title));
          const progress=el("small");
          function report(){
            const task=upstream.message.study;
            progress.textContent=[task.status,task.error || task.phase].filter(Boolean).join(" · ");
          }
          report();
          box.append(progress);
          slot.root.reportUpstream=report;
        }
        if(initial.instructions)box.append(el("small","",initial.instructions));
        if(!documentPlan && resolved.job){
          const instruction=requirements(box,"旁注要求");
          action("入库后生成全文旁注","note",async()=>{
            const result=await S.plans.create(ctx,owner,{template:"paper.margin",
              target:{scope:"all",job:resolved.job},instructions:instruction.value.trim()},{panel:true});
            if(!result.pending && slot.root===planNode)clearPlan();
          },true,"正在提交");
        }
        return;
      }
      if(resolved.kind==="unavailable" && !ctx.reader && ["selected","page"].includes(initial.scope)){
        resolved=S.documents.resolve(ctx,owner,{...initial.request,scope:"all"});
      }
      const chosen=resolved.kind==="ready"?resolved.ref:null;
      const choices=new Map((resolved.candidates || []).map(ref=>[ref.attachmentKey,ref]));
      if(chosen)choices.set(chosen.attachmentKey,chosen);
      if(!choices.size){
        box.append(el("small","","请在文库中选中含 PDF 的文献，再选择目标。"));
        if(ctx.libraryID)action("使用文库所选","refresh",()=>{
          const selected=S.targets(ctx);
          const resolution=S.documents.resolve(ctx,{messages:[]},{scope:"all"},{selected,libraryID:ctx.libraryID});
          if(documentPlan)documentPlan.resolution=resolution;
          showPlan("margin",documentPlan || {...initial,resolution},!!documentPlan);
        });
        return;
      }
      const name=ref=>[ref.label,ref.adopted && "已采用",ref.title,ref.attachmentKey].filter(Boolean).join(" · ");
      const heading=el("div","zs-document-label");
      box.append(heading);
      const samePDF=ref=>ctx.item && ref?.attachmentKey===ctx.item.key;
      const interactive=samePDF(chosen);
      const ranges=[...(interactive && selection?[["selected","选中文字所在的段落"]]:[]),
        ...(interactive && page?[["page","当前页 · 第 "+page+" 页"]]:[]),
        ["all","全文 · 逐段生成"],["range","指定 PDF 页码"]];
      const scope=!focus && select(box,"生成范围",ranges);
      const picker=choices.size>1 || !chosen ? select(box,"目标 PDF",
        [...(chosen?[]:[["","请选择目标 PDF"]]),...Array.from(choices,([key,ref])=>[key,name(ref)])]) : null;
      if(picker)picker.value=chosen?.attachmentKey || "";
      const current=()=>picker?choices.get(picker.value):chosen;
      let range,from,to,instruction;
      if(!focus){
        range=el("div","zs-page-range");
        const input=(label,value)=>{
          const n=el("input","zs-choice-input");n.type="number";n.min="1";n.placeholder=label;n.value=value || "";
          n.setAttribute("aria-label",label);return n;
        };
        from=input("起始页",initial.pageFrom);to=input("结束页",initial.pageTo);
        range.append(from,el("span","","至"),to);
        box.append(range);
        if(initial.scope)scope.value=ranges.some(([v])=>v===initial.scope)?initial.scope:"range";
        if(!interactive && ["selected","page"].includes(initial.scope)){
          action("打开 PDF","page",()=>{
            if(!current())throw Error("请选择目标 PDF。");
            return Zotero.Reader.open(S.documents.open(current()).item.id);
          });
        }
        instruction=requirements(box,"旁注要求",initial.instructions);
        const provider=cfg.managed?"OpenCode":"对话";
        box.append(el("small","",provider+" · "+(cfg.managed?.model || cfg.model || "尚未配置模型")+" · 先生成预览，确认后写入页边，空间不足时保留为便签。"));
        action("模型设置","settings",()=>S.settings(win,"models"));
      }
      box.append(hint);
      const submit=action(focus?"进入专注阅读":"生成预览",focus?"page":"note",async()=>{
        const ref=current();
        if(!ref)return;
        try{
          if(focus)await S.focus.openDocument(ref,ctx,owner);
          else{
            const target={scope:scope.value,paperKey:ref.parentKey};
            if(scope.value==="range"){
              target.pageFrom=Number(from.value);target.pageTo=Number(to.value);
              if(!Number.isSafeInteger(target.pageFrom) || target.pageFrom<1 ||
                 !Number.isSafeInteger(target.pageTo) || target.pageTo<target.pageFrom){
                hint.textContent="请输入有效的起始页和结束页，第一页填 1。";return;
              }
            }
            if(ref.libraryID!==(ctx.libraryID || ctx.parent?.libraryID))throw Error("目标文库已变化，请重新选择。");
            if(ref.taskId)target.job=ref.taskId;
            if(ref===chosen && ref.followAdopted && ref.taskId && ["all","range"].includes(scope.value)){
              if(!S.documents.isCurrent(ref)){
                const resolution=S.documents.resolve(ctx,owner,{job:ref.taskId,scope:scope.value});
                const values={scope:scope.value,pageFrom:target.pageFrom,pageTo:target.pageTo,
                  instructions:instruction.value,resolution:{...resolution,message:"采用版本已变化，请核对目标。"}};
                showPlan("margin",Object.assign(initial,values),!!documentPlan);
                return;
              }
            }else{
              target.attachmentKey=ref.attachmentKey;
              if(ref.version!=null)target.version=ref.version;
            }
            S.documents.open(ref);
            const receipt=await S.plans.create(ctx,owner,{template:"paper.margin",target,
              instructions:instruction.value.trim(),requestId:initial.requestId},{panel:true,page,source:selection,origin:initial.origin});
            if(receipt?.error)throw Error(receipt.error);
            if(receipt?.pending)return;
          }
          if(owner===currentSession && slot.root===planNode)clearPlan();
        }catch(error){hint.textContent=error.message;}
      },true,focus?"打开中":"正在提交");
      function sync(){
        const ref=current();
        heading.textContent=ref?name(ref):"";
        submit.disabled=!ref;
        if(scope){
          for(const option of scope.options){
            if(option.value!=="page" && option.value!=="selected")continue;
            option.disabled=!samePDF(ref);
            if(option.selected && option.disabled)scope.value="range";
          }
          range.hidden=scope.value!=="range";
        }
        hint.textContent="";
      }
      if(picker)picker.onchange=sync;
      if(scope)scope.onchange=sync;
      sync();
    }
    function setup(){
      const {kind,selection,parent,arxiv,page,initial}=setupPlan;
      const cfg=S.config();
      if(kind==="migration")return choosePair(initial?.migration);
      if(kind==="margin")return documentForm(setupPlan,cfg);
      body.append(el("strong","",parent.getField("title")));
      const box=el("div","zs-work-card");
      body.append(box);
      let repair;
      const attachments=new Map();
      for(const pdf of Zotero.Items.get(parent.getAttachments())){
        if(!pdf.deleted && pdf.id!==ctx.item?.id && pdf.isPDFAttachment?.() && !pdf.getField("title").startsWith("中文译文 · "))
          attachments.set("attachment:"+pdf.key,pdf);
      }
      const picker=select(box,"翻译方式",[...(arxiv?[["tex","arXiv "+arxiv+" · 保留原稿版式"]]:[]),
        ...(initial?[]:[["current","当前 PDF · "+ctx.item?.key+" · 文字重排"]]),...(arxiv?[["pdf","arXiv "+arxiv+" · 文字重排"]]:[]),
        ...Array.from(attachments,([key,pdf])=>[key,(pdf.getField("title") || pdf.attachmentFilename)+" · "+pdf.key+" · 文字重排"]),
        ["local","本地 TeX 工程 · 保留原稿版式"]]);
      if(!initial && ctx.item && !/^https?:\/\/(?:www\.)?arxiv\.org\/pdf\//i.test(ctx.item.getField("url")) &&
         !ctx.item.getField("title").startsWith("中文译文 · "))picker.value="current";
      const ocrLabel=el("label","zs-work-check","本机 OCR · 对文字过少的页面尝试英文识别（需 Tesseract）");
      const ocr=el("input");ocr.type="checkbox";ocrLabel.prepend(ocr);box.append(ocrLabel);
      if(cfg.managed){
        const label=el("label","zs-work-check","自动修复编译失败、正文漏译、引用和明显的排版问题");
        repair=el("input");repair.type="checkbox";repair.checked=true;
        label.prepend(repair);box.append(label);
        picker.onchange=()=>{label.hidden=!["tex","local"].includes(picker.value);};picker.onchange();
      }
      const info=el("small");
      const explain=()=>{
        ocrLabel.hidden=["tex","local"].includes(picker.value);
        info.textContent=picker.value==="local"?
        "点击翻译后选择 .tar.gz、.tar、.zip 工程或独立 .tex 文件。只处理所选副本，译段会发送给翻译模型。":
        picker.value==="tex"?
        "只下载 LaTeX 源码。翻译正文和图表标题，保留表格内容、图内文字、公式、定义和定理原文。用本地编译稿核对排版。":
        "文字重排会改变版式。识别到图表标题的页面附原页缩略图。请核对双栏、公式和逐页报告。";};
      picker.addEventListener("change",explain);explain();box.append(info);
      const instruction=requirements(box,"翻译要求");
      const marginLabel=el("label","zs-work-check","译稿入库后生成逐段旁注预览（使用模型）");
      const margin=el("input");margin.type="checkbox";marginLabel.prepend(margin);box.append(marginLabel);
      box.append(el("small","","全文翻译 · "+(cfg.fullModel || "尚未配置模型")));
      body.append(el("small","","确认后将在新会话中翻译。"));
      const setupButton=button("模型设置","settings",()=>S.settings(win,"models"));
      body.append(setupButton);
      action("翻译并入库",icons[kind],async()=>{
        const value=picker.value;
        const session=currentSession;
        const selected=attachments.get(value);
        if(selected && (selected.deleted || selected.parentID!==parent.id))throw Error("所选 PDF 已变化，请重新选择。");
        const local=value==="local" && await S.pdfSource.localTex(win,parent);
        if(value==="local" && (!local || session!==currentSession || !picker.isConnected))return;
        const opts={instruction:instruction.value.trim(),repair:value==="tex" && !!repair?.checked,
          choice:picker.selectedOptions[0].textContent+(value==="tex" && repair?(repair.checked?" · 自动修复":" · 不自动修复"):""),
          mode:value,arxiv:value!=="current"?arxiv:null};
        const forContext=initial?{...ctx,parent,title:parent.getField("title")}:ctx;
        if(selected)Object.assign(opts,{mode:"current",arxiv:null});
        if(local){
          Object.assign(opts,{mode:"tex",arxiv:null,repair:!!repair?.checked,choice:"本地 TeX · "+local.name});
        }else if(ocr && value!=="tex")opts.ocr=ocr.checked;
        const {instruction:instructions,...options}=opts;
        const target={...options,paperKey:parent.key,margin:margin.checked};
        await S.plans.create({...forContext,item:local?.item || selected || forContext.item},session,
          {template:"paper.translate",instructions,target},{panel:true,page,source:selection});
        clearPlan();
      },true,"正在提交");
    }
    function review(job){
      if(job.receipt)actions.append(el("span","zs-work-receipt",job.receipt));
      const {cards}=job;
      const saved=cards.filter(c=>c.item).length;
      const choices=cards.filter(c=>!c.item && !c.duplicate && (c.p || c.note));
      let n=choices.filter(c=>c.checked).length;
      const commit=action("写入 "+n+" 条","check",()=>S.changeMarks(job,false),true);
      const changed=S.tasks.versionChange(info);
      if(changed && choices.length){
        const panel=el("div","zs-work-card");
        panel.append(el("strong","","当前采用 "+changed.label+"，预览仍属于 "+info.document.label),
          el("small","","保留原版无需重新生成。为新版生成旁注将另计费用。"),
          button("保留 "+info.document.label,"check",()=>S.tasks.keepVersion(message)),
          button("按 "+changed.label+" 重新生成","refresh",async()=>{
            const target={scope:info.scope,job:changed.taskId,pageFrom:info.pageFrom,pageTo:info.pageTo};
            if(!S.documents.isCurrent({...changed,followAdopted:true})){
              render();return;
            }
            await S.plans.create(ctx,currentSession,{template:"paper.margin",target,instructions:info.instruction},{panel:true});
          },"","正在提交"));
        body.append(panel);
      }
      const sync=()=>{commit.textContent="写入 "+n+" 条";commit.disabled=job.saving || !n || !!changed;};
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
        const savedAs=job.kind==="margin" && card.item?.annotationType==="note"?"已保存为便签":"已保存";
        const label=el("label","zs-work-check",title+(card.decision==="skip"?" · 已跳过":card.decision==="review"?" · 请核对":"")+(card.item?" · "+savedAs:card.duplicate && !card.source?" · 已有":""));
        if(!card.item && !card.duplicate && (card.note || card.p)){
          const input=el("input");input.type="checkbox";input.checked=card.checked;
          input.disabled=job.saving;
          input.onchange=()=>S.tasks.select(job,[card.number],input.checked);
          label.prepend(input);
        }else label.prepend(sym(card.item || card.duplicate?"check":"page"));
        const line=el("div","zs-work-line");line.style.justifyContent="space-between";
        line.append(label);
        if(card.p)line.append(button("定位","page",()=>{
          const {pageIndex,rects}=card.p;
          const location=card.item?{annotationID:card.item.key,pageIndex}:
            rects?.length?{position:{pageIndex,rects}}:{pageIndex};
          return Zotero.Reader.open(job.target.id,location);
        },"","定位中"));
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
    if(!setupPlan)sheet.classList.add("zs-translation");
    if(info?.pdfPages?.length){
      const report=el("details","zs-diagnostic-list");
      const missing=info.pdfPages.filter(p=>p.missing).length;
      report.append(el("summary","","原文逐页报告 · "+info.pdfPages.length+" 页 · "+missing+" 页缺失"));
      for(const p of info.pdfPages)report.append(el("small","",[
        "第 "+p.page+" 页",p.order,p.missing?"缺少正文":p.count+" 段",
        p.visual?"含图表题注":null,p.sparse?"文字较少":null,p.ocr].filter(Boolean).join(" · ")));
      body.append(report);
    }
    head.append(sym(icons[mode]),el("strong","",setupPlan?.initial?.action==="focus"?"专注阅读":labels[mode]));
    if(setupPlan){
      head.append(button(documentPlan?.resolution?.kind==="waiting"?"取消等待":"取消","close",clearPlan));
      setup();return;
    }
    const omissions=info.untranslated ?? !!info.samples?.inline_fallback;
    if(omissions)sheet.dataset.error="true";
    const toggle=button(slot.collapsed?"展开":"收起","chevron",()=>{slot.collapsed=!slot.collapsed;render();});
    toggle.setAttribute("aria-expanded",String(!slot.collapsed));

    const copy=button("","copy",()=>{
      Zotero.Utilities.Internal.copyTextToClipboard(S.reportText(message));
      copy.replaceChildren(sym("check"),"已复制");
      win.setTimeout(()=>copy.replaceChildren(sym("copy")),1300);
    },"zs-report-copy");
    copy.title=mode==="migration"?"复制迁移报告":mode==="margin"?"复制旁注报告":"复制完整翻译报告";
    copy.setAttribute("aria-label",copy.title);
    head.append(copy);
    head.append(toggle);
    const planLink=button("计划","summarize",()=>strip.focus(info.id,true));
    planLink.title="在输入框上方查看计划";
    head.append(planLink);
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
    if(mode==="margin"){
      body.append(el("div","zs-document-label",S.taskDock.marginLabel(info)));
      if(info.instruction)body.append(el("small","",info.instruction));
      if(info.marginStats)body.append(el("small","",S.taskDock.marginProgress(info)));
    }else if(info.choice)body.append(el("small","","用户选择 · "+info.choice+(info.instruction?" · "+info.instruction:"")));
    const steps=info.stages;
    const canAct=!S.studyBusy(message) && !info.forkOwner && !currentSession.archived;
    const retryAt=(stage,options)=>S.retryStudy(ctx,currentSession,message,stage,options);
    if(canAct && info.result && info.mode==="tex" && info.edition && omissions){
      body.append(el("div","zs-repair-error","部分段落在 PDF 中仍为原文。可复用已存译稿，仅修复漏译处。"));
      action("修复漏译","edit",()=>S.repairOmissions({...ctx,session:currentSession},info));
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
      const choosing=steps.find(s=>s.key==="source")?.state==="choice" || slot.changeMain;
      if(canAct && !choosing && info.main && info.mainChoices?.length>1){
        const source=el("div","zs-work-line");
        source.append(el("small","zs-main-path","主文件 · "+info.main),button("更换","edit",()=>{slot.changeMain=true;render();}));
        body.append(source);
      }
      if(canAct && choosing){
        if(slot.changeMain)action("取消","close",()=>{slot.changeMain=false;render();});
        return chooseMain(slot.changeMain);
      }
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
        history.append(el("summary","",run.repairDecision?.round?"排版修复 · 第 "+run.repairDecision.round+" 轮":
          "上次执行 · "+(S.translationStages.labels[run.stage] || "全文翻译")));
        history.ontoggle=()=>{
          if(!history.open || history.childElementCount>1)return;
          const timeline=el("div","zs-steps");
          const repair=[run.repairDecision?.reason,S.usage?.repairSummary(run)].filter(Boolean).join(" · ");
          if(repair)history.append(el("small","",repair));
          if(run.repairDecision?.summary && !run.error)history.append(el("small","",run.repairDecision.summary));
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
    if(info.forkOwner || currentSession.archived){
      if(info.summary)body.append(el("div","zs-diagnosis",info.summary));
      return;
    }
    const parent=job?.ctx.parent || Zotero.Items.getByLibraryAndKey(info.library,info.parent);
    function balanceOption(){
      if(!info.balanceAvailable || !parent || parent.deleted)return;
      body.append(el("small","","可在本机试排。分页改善后另存修订 PDF，已有附件和批注保留。"));
      action("关闭双栏平衡并试排","page",()=>S.recompile(ctx,info,"",true,true));
    }
    const restart=()=>showPlan(mode,mode==="migration"?null:mode==="margin"?
      {resolution:S.documents.resolve(ctx,currentSession,{attachmentKey:info.item}),scope:info.scope,
        pageFrom:info.pageFrom,pageTo:info.pageTo,instructions:info.instruction}:ctx.libraryID?{parent,arxiv:info.arxiv}:null);
    const retry=()=>S.retryStudy(ctx,currentSession,message);
    if(info.status==="待采用"){
      body.append(el("div","zs-diagnosis","修订稿已生成，打开计划查看与已采用版的差异。"));
      action("查看修订稿","page",()=>strip.focus(info.id,true),true);
      return;
    }
    if(mode==="full" && canAct && (info.repairError || steps?.some(s=>s.state==="waiting"))){
      const stage=info.repairError?"repair":info.stage;
      const repair=stage==="repair";
      const reason=info.repairError || info.error || "上次任务已中断。";
      const auth=/401|API Key/.test(reason);
      sheet.dataset.error="true";
      if(auth || !steps)body.append(el("div","zs-work-error",auth?"服务认证失败":"OpenCode 修复未完成"));
      body.append(el("div","zs-stage-tip",reason));
      if(repair){
        body.append(el("small","",info.waitingReason==="unchanged"?"可补充修改要求后继续，或结束本轮并保留原稿。":"改好设置后继续，复用已存译稿。"));
        action("OpenCode 设置","settings",()=>S.settings(win,"oc"));
        if(S.revisions?.latest(info) && !S.revisions.latest(info).result){
          const revision=S.revisions.latest(info);
          action("先入库 V"+revision.number,"page",()=>S.revisions.publish(ctx,currentSession,message,revision),"","入库中");
        }
        if(steps?.some(s=>s.pdf))action(info.waitingReason==="unchanged"?"结束修改并保留原稿":"跳过修复并入库","page",()=>retryAt("repair",{resume:true,skip:true}));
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
      const text={acquire:"继续获取",review:"继续核对",source:"继续准备",translate:"继续翻译",compile:"继续编译",repair:"继续修复",publish:"继续入库"}[stage];
      if(stage==="translate" && info.unconfirmedTranslation){
        body.append(el("small","","上次请求的结果或费用无法确认。重试会先读缓存，只重发缺失部分，可能再次计费。"));
        action("重试缺失译文","refresh",()=>retryAt(stage,{resume:true,retryUnknown:true}),true);
      }else action(text || "继续","arrow",()=>retryAt(stage,{resume:true}),true);
      return;
    }
    if(!job){
      for(const line of [info.caption,info.error,info.repairError,info.layoutNote,info.summary,info.warning])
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
      if(job.running || job.saving)return;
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
            for(const issue of S.reportRows(items)){
              const pages=issue.pages || (issue.page?[issue.page]:[]);
              const prefix=pages.length && !job.result?"第 "+pages.join("、")+" 页 · ":"";
              const row=el("div","zs-diagnosis",prefix+issue.message);
              if(issue.pair)row.append(el("small","","原文  "+issue.pair.source),el("div","",(kind==="inline_fallback"?"未采用的译文  ":"译文  ")+issue.pair.translation));
              if(job.result)for(const page of pages)row.append(button("第 "+page+" 页","page",()=>Zotero.Reader.open(job.result.id,{pageIndex:page-1}),"","定位中"));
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
  const dockAPI={open,configure:showPlan,clearPlan:unmountPlan,sync,refresh,reveal,
    taskId:strip.current,
    templates:()=>S.templateUI.open(ctx,currentSession),
    dismiss(kind,session){if(currentSession===session && planNode?.dataset.kind===kind)clearPlan();},
    destroy(){
    for(const slot of slots.values())dispose(slot);
    unsubscribe();strip.destroy();unmountPlan();css.remove();
  }};
  const unsubscribe=S.tasks.subscribe(refresh);
  return dockAPI;
};
})(Scholar);
