// The plan is a separate sibling of the transcript and composer. Never move
// transcript nodes into this view: they own selection, logs and receipts.
(function(S){
"use strict";
const css=`
.zs-shell:has(.zs-template-sheet) :is(.zs-task-strip,.zs-task-form){display:none}
.zs-task-strip{flex:0 1 auto;min-height:0;max-height:44%;display:flex;flex-direction:column;margin:0 12px 5px;background:var(--zs-panel);border:1px solid var(--zs-line);border-radius:12px;overflow:hidden;font-size:12px}
.zs-task-title,.zs-task-tools,.zs-task-live,.zs-task-links{display:flex;align-items:center;min-width:0;gap:4px}
.zs-task-title{flex:none;padding:3px 6px;min-height:33px}
.zs-task-title select,.zs-task-title strong,.zs-task-live span:first-child{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.zs-task-title select{font-size:12px;font-weight:600;background:var(--zs-panel);color:inherit;border:0}
.zs-task-title svg{color:var(--zs-accent)}
.zs-task-title>span{font-size:11px;color:var(--zs-muted);white-space:nowrap}
.zs-task-strip button{padding:4px 6px;color:var(--zs-accent-ink)}
.zs-task-strip button[aria-expanded=true] svg{transform:rotate(180deg)}
.zs-task-live{font-weight:500;font-size:12px;padding:0 9px 5px;flex:none;color:var(--zs-muted)}
.zs-task-strip[data-error] .zs-task-live{color:var(--zs-warn)}
.zs-task-strip progress{width:100%;height:4px;flex:none;accent-color:var(--zs-accent)}
.zs-task-body{min-height:0;overflow:auto;scrollbar-width:thin;overscroll-behavior:contain;border-top:1px solid var(--zs-line);padding:6px 10px;overflow-wrap:anywhere}
.zs-task-body .zs-stage-list{margin:0}
.zs-task-body .zs-stage small{color:var(--zs-muted);font-size:11px}
.zs-task-body .zs-stage[data-child]{margin-inline-start:15px}
.zs-task-editor,.zs-task-edit{display:grid;gap:5px}
.zs-task-editor:empty{display:none}
.zs-task-edit input,.zs-task-edit select{min-width:0;padding:5px;width:100%;background:var(--zs-panel);color:inherit;border:1px solid var(--zs-line-strong);border-radius:6px}
.zs-task-links{flex-wrap:wrap;padding-block:4px}
.zs-task-editor{margin:5px 0;padding:6px 8px;background:var(--zs-bg);border-radius:8px}
.zs-task-strip details summary{cursor:pointer}
.zs-task-strip .zs-revision{margin-top:6px;padding:5px 8px;background:var(--zs-bg);border-radius:8px}
.zs-task-strip .zs-revision small,.zs-task-strip .zs-revision strong{display:block;margin-block:4px}
.zs-task-strip .zs-revision input{width:100%;padding:5px 8px;background:var(--zs-panel);border:1px solid var(--zs-line-strong);border-radius:6px}
.zs-task-strip .zs-work-before{color:var(--zs-danger)}
.zs-task-strip .zs-work-after{color:var(--zs-accent-ink)}
.zs-task-strip .zs-revision,.zs-task-strip .zs-task-log{user-select:text;white-space:pre-wrap}
.zs-task-note{color:var(--zs-muted);font-size:11px}
.zs-ui .zs-task-jump{align-self:center;position:absolute;z-index:2;padding:5px 12px;box-shadow:var(--zs-shadow);background:var(--zs-panel);color:var(--zs-accent-ink)}
@container (max-width:355px){.zs-task-strip{margin-inline:7px}.zs-task-strip button{gap:2px;padding-inline:4px}}
`;
const names={running:"执行中",done:"已完成",pending:"待执行",waiting:"等待处理",invalid:"待重新执行",skipped:"已跳过",choice:"待选择"};
const roles={agent:"智能体",tool:"工具",user:"用户"};
function summary(plan){
  const phases=plan.phases || [],top=phases.filter(p=>!p.parentId);
  const skipped=top.filter(p=>p.state==="skipped").length;
  const count=top.length?top.filter(p=>p.state==="done").length+"/"+top.length+(skipped?" · 跳过 "+skipped:""):"";
  const current=phases.find(p=>p.state==="running" && p.parentId) || phases.find(p=>p.state==="running") ||
    phases.find(p=>["waiting","choice"].includes(p.state));
  return {count,current};
}
function extraStep(plan){
  return plan.phases.find(p=>!p.native && !["done","skipped"].includes(p.state));
}
function marginLabel(info){
  if(info.kind!=="margin")return "";
  const range=info.scope==="range"?"第 "+info.pageFrom+"–"+info.pageTo+" 页":
    info.scope==="all"?"全文":Number.isInteger(info.pageIndex)?"第 "+(info.pageIndex+1)+" 页":"";
  return [info.document?.label,range,info.scope==="selected" && "选段"].filter(Boolean).join(" · ");
}
function marginProgress({marginStats:s}){
  if(!s)return "";
  return [s.processed+"/"+s.total+" 段","待写 "+s.drafts,"已写 "+s.written,
    s.sticky && "其中便签 "+s.sticky,s.duplicates && "已有 "+s.duplicates,
    s.skipped && "跳过 "+s.skipped,s.pending && "未处理 "+s.pending].filter(Boolean).join(" · ");
}
function mount(ctx,{el,sym,button,chat,reveal}){
  const {win,root}=ctx,doc=win.document,composer=root.querySelector(".zs-composer");
  const strip=el("section","zs-task-strip"),title=el("div","zs-task-title"),body=el("div","zs-task-body");
  const tools=el("div","zs-task-tools"),count=el("span"),select=el("select"),single=el("strong");
  const line=el("div","zs-task-live"),live=el("span"),clock=el("span","zs-work-clock"),meter=el("progress");
  const note=el("div","zs-task-note"),steps=el("ol","zs-stage-list"),links=el("div","zs-task-links"),revisions=el("div","zs-revisions");
  const panel=el("div","zs-task-editor");
  const repairUsage=el("small","zs-task-note");
  const log=el("details","zs-task-log"),logTitle=el("summary"),records=el("div");
  log.append(logTitle,records);
  function displayLog(plan){
    if(!log.open || !plan || log._seq===plan.seq)return;
    let since=log._seq || 0;
    const fragments=[],events=[];
    while(since<plan.seq){
      const page=S.core.readEvents(plan,since);
      if(!page.next)break;
      since=page.next;
      events.push(...page.events);
    }
    log._seq=since;
    for(const event of events){
      const time=new Date(event.at).toLocaleTimeString();
      const phase=plan.phases.find(p=>p.id===event.id || p.id===event.op?.id);
      let label;
      if(event.type==="task.progress")label=event.phase;
      else if(event.type==="model.request")label=[event.model,event.goal].filter(Boolean).join(" · ");
      else if(event.type.startsWith("tool."))label=[S.toolLabels?.[event.tool] || event.tool,
        event.type==="tool.started"?"开始":event.status==="completed"?"完成":event.status==="stopped"?"停止":"出错",event.summary].filter(Boolean).join(" · ");
      else if(event.type.startsWith("revision."))label=[{"revision.created":"生成","revision.adopted":"采用","revision.published":"入库"}[event.type],"V"+event.number].join(" ");
      else if(event.type==="plan.updated"){
        const op=event.op;
        const verb={add:"新增",update:"修改",reopen:"重开",move:"调整顺序",skip:"跳过",remove:"移除",complete:"完成",wait:"等待",start:"开始"};
        label=[verb[op.action],op.title || phase?.title || op.id,op.reason || op.instruction].filter(Boolean).join(" · ");
      }else if(event.type.startsWith("phase."))label=[phase?.title || event.id,names[event.type.slice(6)],event.summary].filter(Boolean).join(" · ");
      else label={"task.created":"创建任务","run.started":"开始执行","run.finished":event.status,"run.interrupted":"执行中断"}[event.type];
      if(label)fragments.push(el("div","zs-task-note",time+"  "+label));
    }
    records.prepend(...fragments.reverse());
  }
  log.ontoggle=()=>{if(slot && log.open)displayLog(S.plans.get(session,slot.message));};
  const jump=button("回到最新","arrow",()=>{chat.scrollTop=chat.scrollHeight;track();},"zs-task-jump");
  const chosen=new WeakMap(),newest=new WeakMap(),expanded=new WeakSet();
  let session,slots,slot,interval,lastPlan,lastTools,lastRevisions,editor;
  strip.hidden=body.hidden=jump.hidden=true;
  strip.setAttribute("aria-label","任务计划");
  select.setAttribute("aria-label","切换当前任务");
  live.setAttribute("role","status");
  function track(){
    jump.hidden=!!chat.querySelector(".zs-empty:not([hidden])") || chat.scrollHeight-chat.scrollTop-chat.clientHeight<64;
    if(!jump.hidden)jump.style.top=Math.max(0,chat.offsetTop+chat.offsetHeight-38)+"px";
  }
  chat.addEventListener("scroll",track,{passive:true});
  const resize=win.ResizeObserver && new win.ResizeObserver(track);
  resize?.observe(chat);
  function expand(open){
    if(!slot)return;
    const stick=chat.scrollHeight-chat.clientHeight-chat.scrollTop<48;
    if(!open)closeEditor();
    if(open)expanded.add(slot.message);else expanded.delete(slot.message);
    render();
    if(stick)chat.scrollTop=chat.scrollHeight;
    track();
  }
  const toggle=button("","chevron",()=>expand(body.hidden));
  function collapse(){
    if(panel.childElementCount){closeEditor();return;}
    expand(false);toggle.focus();
  }
  strip.onkeydown=e=>{
    if(e.key==="Escape" && !body.hidden){e.stopPropagation();collapse();}
  };
  select.onchange=()=>focus(select.value,true);
  title.append(sym("summarize"),single,select,count,tools,toggle);
  line.append(live,clock);
  body.append(note,steps,repairUsage,links,revisions,log);
  strip.append(title,line,meter,body);
  composer.before(strip);
  chat.after(jump);
  function closeEditor(){
    const back=editor?.trigger;
    editor=null;panel.replaceChildren();panel.remove();
    if(back?.isConnected)back.focus({preventScroll:true});
  }
  function editPhase(plan,phase,trigger){
    const {message}=slot,owner=session,version=plan.version;
    if(editor?.trigger===trigger)return closeEditor();
    closeEditor();
    const readOnly=owner.archived || plan.readOnly;
    async function proceed(){
      if(S.studyBusy(message))return;
      if(message.study.kind==="custom")return S.templates.resume(ctx,owner,message);
      if(!phase.native && !message.study.failed && extraStep(plan))return S.plans.runExtra(ctx,owner,message);
    }
    editor={trigger,id:phase?.id};
    const row=trigger.closest("li");
    if(row)row.after(panel);else links.after(panel);
    async function apply(op){
      if(owner!==session || slot.message!==message || !owner.messages.includes(message))return;
      await S.plans.edit(owner,message,version,op);
      closeEditor();
      render();
      S.conversations?.publish();
    }
    function form(action,parentId){
      const fields=el("div","zs-task-edit"),title=el("input"),instruction=el("input"),executor=el("select");
      const edit=action==="update";
      title.placeholder=parentId?"子步骤名称":"步骤名称";
      title.setAttribute("aria-label",title.placeholder);
      instruction.placeholder="具体要求（可选）";
      instruction.setAttribute("aria-label","阶段要求");
      executor.setAttribute("aria-label","阶段执行者");
      for(const [value,label] of Object.entries(roles)){
        const option=el("option","",label);option.value=value;executor.append(option);
      }
      if(edit){
        title.value=phase.title;
        instruction.value=phase.instruction || "";
        executor.value=phase.executor;
      }else executor.value="user";
      const tool=el("select");
      tool.setAttribute("aria-label","执行工具");
      for(const [value,label] of Object.entries(S.templates.tools)){
        if(value.includes(".") && value!==phase?.tool)continue;
        const option=el("option","",label);option.value=value;tool.append(option);
      }
      if(edit && phase.tool)tool.value=phase.tool;
      executor.disabled=!!(edit && phase.native);
      executor.onchange=()=>{tool.hidden=executor.value!=="tool" || executor.disabled;};
      executor.onchange();
      const buttons=el("div","zs-task-links");
      const submit=button("保存","check",()=>{
        if(!title.value.trim()){title.focus();return;}
        return apply({action,id:edit?phase.id:undefined,title:title.value.trim(),instruction:instruction.value.trim(),executor:executor.value,parentId,tool:tool.hidden?undefined:tool.value});
      });
      buttons.append(submit,button("取消","close",closeEditor));
      fields.append(title,instruction,executor,tool,buttons);
      panel.replaceChildren(fields);
      title.onkeydown=e=>{if(e.key==="Enter" && !e.isComposing){e.preventDefault();submit.click();}};
      title.focus();
    }
    if(!phase){form("add");return;}
    const actions=el("div","zs-task-links");
    panel.append(el("strong","",phase.title+" · "+(roles[phase.executor] || phase.executor || "自动")),actions);
    if(phase.instruction)panel.append(el("div","",phase.instruction));
    actions.append(button("记录","history",()=>reveal(message.study.id)));
    if(!readOnly && (!phase.native || message.study.kind!=="library")){
      const op=action=>apply({action,id:phase.id,reason:"用户在计划中操作"});
      const retry=message.study.stages?.find(s=>s.key===phase.id);
      if(retry && !S.studyBusy(message) && (retry.state==="done" && retry.key!=="publish" || retry.state==="waiting")){
        const paid=retry.key==="translate" && retry.state==="done" && !message.study.saved;
        actions.append(button("重做","refresh",()=>{
          panel.replaceChildren(el("div","",paid?"将重新请求全文翻译并计费，后续结果需重做。已有附件保留。":"将重做「"+phase.title+"」和依赖此步的后续结果。已有附件保留。"),
            button(paid?"重新翻译":"确认重做","refresh",()=>{
              closeEditor();return S.retryStudy(ctx,owner,message,retry.key);
            }),button("取消","close",closeEditor));
        }));
      }
      const manual=!phase.native || message.study.kind==="full" && ["repair","review"].includes(phase.id);
      if(manual && phase.executor!=="tool" && !["running","done","skipped"].includes(phase.state))
        actions.append(button("完成","check",async()=>{
          await op("complete");
          await proceed();
        }));
      if(manual && !["done","skipped","running"].includes(phase.state))actions.append(button("跳过","arrow",async()=>{
        await op("skip");
        await proceed();
      }));
      if(["done","skipped"].includes(phase.state) && !phase.native)actions.append(button("重开","restore",()=>op("reopen")));
      actions.append(button("修改","edit",()=>form("update")),button("子步骤","add",()=>form("add",phase.id)));
      if(!phase.native && phase.state!=="running"){
        const peers=plan.phases.filter(p=>p.parentId===phase.parentId),i=peers.indexOf(phase);
        if(i>0)actions.append(button("上移","",()=>apply({action:"move",id:phase.id,after:peers[i-2]?.id || null})));
        if(i<peers.length-1)actions.append(button("下移","",()=>apply({action:"move",id:phase.id,after:peers[i+1].id})));
        actions.append(button("移除","delete",()=>op("remove")));
      }
    }
    actions.append(button("关闭","close",closeEditor));
    actions.firstChild.focus({preventScroll:true});
    panel.scrollIntoView({block:"nearest"});
  }
  function renderBody(plan){
    const {message}=slot;
    const info=message.study;
    const sig=JSON.stringify([plan.version,plan.phases,session.archived,plan.readOnly,S.studyBusy(message),S.templates?.active(message)]);
    if(lastPlan!==sig && !editor){
      const top=body.scrollTop,focus=doc.activeElement?.closest?.(".zs-task-body .zs-stage")?.dataset.stage;
      lastPlan=sig;
      steps.replaceChildren();links.replaceChildren();
      note.textContent=[info.title,marginLabel(info),info.main,info.download?.origin].filter(Boolean).join(" · ");
      for(const [i,p] of plan.phases.entries()){
        const row=el("li","zs-stage"),label=el("div"),status=names[p.state] || p.state;
        row.dataset.state=p.state;row.dataset.stage=p.id;
        if(p.parentId)row.dataset.child="";
        const mark=el("span","zs-stage-mark",p.state==="waiting"?"!":p.state==="skipped"?"–":String(i+1));
        if(p.state==="done")mark.replaceChildren(sym("check"));
        label.append(el("strong","",p.title),el("small","",p.summary || status));
        const menu=button("","more",()=>editPhase(plan,p,menu));
        menu.title=p.title+" · "+status+" · 操作";
        menu.setAttribute("aria-label",menu.title);
        row.append(mark,label,menu);steps.append(row);
        if(focus===p.id)menu.focus({preventScroll:true});
      }
      if(!session.archived && !plan.readOnly){
        const add=button("添加步骤","add",()=>editPhase(plan,null,add));
        if(info.kind!=="library")links.append(add);
        if(S.templateUI)links.append(button("存为模板","copy",()=>S.templateUI.open(ctx,session,message)));
      }
      links.append(button("对话记录","history",()=>reveal(info.id)));

      body.scrollTop=top;
    }
    const summaryText=S.usage?.repairSummary(info) || "";
    repairUsage.hidden=!summaryText;
    if(repairUsage.textContent!==summaryText)repairUsage.textContent=summaryText;
    log.hidden=!plan.events?.length;
    logTitle.textContent="执行记录 · "+(plan.runs?.length || 0)+" 轮";
    displayLog(plan);
    const revSig=JSON.stringify([info.edition,info.result,info.status,info.revisions?.map(r=>[r.result,r.adopted]),S.studyBusy(message),info.repairError]);
    if(lastRevisions!==revSig){
      lastRevisions=revSig;revisions.replaceChildren();
      if(info.kind==="full" && S.revisions)renderRevisionHistory(revisions,ctx,session,message);
    }
  }
  function tick(){
    if(!slot)return;
    const {job}=slot;
    const p=job?.writeProgress;
    const start=S.plans.extra?.(slot.message)?S.plans.get(session,slot.message)?.runs?.at(-1)?.start:
      p?.started || job?.started || slot.message.study.startedAt;
    const seconds=Math.max(0,Math.floor((Date.now()-start)/1000));
    clock.textContent=start?Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0"):"";
    const t=job?.running && job.translation;
    const hints=[];
    if(t && !t.finished){
      hints.push("并发 "+t.active+"/"+t.limit);
      if(t.cached)hints.push("复用 "+t.cached+" 处");
      if(t.until>Date.now())hints.push(Math.ceil((t.until-Date.now())/1000)+" 秒后重试");
      else if(t.completed>=t.limit && t.done<t.total)hints.push("约剩 "+Math.ceil((t.total-t.done)/t.completed*(Date.now()-t.started)/1000)+" 秒");
    }
    const text=[live.dataset.label,...hints].join(" · ");
    if(live.textContent!==text)live.textContent=live.title=text;
  }
  function render(){
    if(!slot)return;
    const {job,message}=slot,info=message.study;
    const plan=S.plans.get(session,message);
    if(!plan){strip.hidden=true;return;}
    strip.hidden=false;
    const {count:n,current}=summary(plan),busy=S.studyBusy(message);
    const extra=extraStep(plan);
    const status=plan.status || info.status;
    const decision=plan.phases.find(p=>!p.native && p.state==="waiting" && p.executor==="user");
    const executingExtra=S.plans.extra?.(message);
    const error=executingExtra?undefined:extra && info.extraError || job?.error || info.repairError || info.error;
    const nativeFailure=info.kind!=="custom" && (job?.error || info.failed || info.repairError || info.error || status==="已中断" || status==="已停止");
    const paused=!job?.queued && !executingExtra && (job?.resume || job?.pauseRequested || job?.planPause || status==="已暂停");
    const saving=job?.writeProgress;
    const candidate=status==="待采用";
    const latest=S.revisions?.latest(info);
    const adopted=S.revisions?.adopted(info);
    const revision=candidate?latest:adopted || latest;
    const missing=revision?.untranslated ?? info.untranslated;
    const attention=revision?.attention;
    const removed=info.result && S.tasks.resultKey && !S.tasks.resultKey(info);
    const expandedNow=expanded.has(message);
    const titleText=S.tasks.labels[info.kind] || plan.title || info.title;
    single.textContent=[titleText,marginLabel(info)].filter(Boolean).join(" · ");
    single.title=[info.title,single.textContent].filter(Boolean).join(" · ");
    count.textContent=n;
    body.hidden=!expandedNow;
    toggle.title=expandedNow?"收起任务计划":"展开任务计划";
    toggle.setAttribute("aria-label",toggle.title);
    toggle.setAttribute("aria-expanded",String(expandedNow));
    strip.toggleAttribute("data-error",!!(error || !busy && (missing || removed)));
    const running=busy && !paused;
    const label=job?.queued?"排队中":decision && !error?"等待确认 · "+decision.title:saving?"正在"+saving.action+(info.kind==="migration"?"批注与笔记":"批注")+" · "+saving.done+" / "+saving.total:
      executingExtra?plan.phases.find(p=>!p.native && p.state==="running")?.title || info.extraPhase:
      running?job?.signal?.aborted?"正在停止":job?.running?job.phase:current?.title || info.phase || status:
      paused?(status==="暂停中" || job?.pauseRequested && !job?.resume?"暂停中":"已暂停"):
      error?[revision && ("V"+revision.number+(revision.result?" 已入库":" 可读")),current?.title,error].filter(Boolean).join(" · "):
      removed?"附件已移除 · 可从版本历史恢复":
      missing?(revision?"V"+revision.number+" · ":"")+missing+" 段未译"+(candidate?" · 待采用":info.result?" · 已入库":""):
      candidate?"V"+latest?.number+" 待采用"+(adopted?" · 已采用 V"+adopted.number:""):
      extra?"新增步骤 · "+extra.title:
      info.result?["已入库",attention].filter(Boolean).join(" · "):current?.title || status;
    line.className="zs-task-live"+(running?" zs-work-live":"");
    const progress=marginProgress(info);
    live.dataset.label=progress && !saving && !error && !paused && !executingExtra && !decision?
      [label,progress].filter(Boolean).join(" · "):label || "待执行";
    live.className=running?"zs-activity":"";
    live.title=label || "";
    line.hidden=!!(info.result && !attention && !missing && !removed && !running && !paused && !error && !current && !candidate && !decision && !extra);
    if(line.hidden)count.textContent="已入库";
    clock.hidden=!running;
    tick();
    if(!running && interval){win.clearInterval(interval);interval=null;}
    if(running && !interval)interval=win.setInterval(tick,1000);
    const fraction=executingExtra?null:saving?saving.done/saving.total:
      info.marginStats?.total?info.marginStats.processed/info.marginStats.total:job?.fraction;
    meter.hidden=!running || !Number.isFinite(fraction);
    if(!meter.hidden){meter.value=fraction;meter.setAttribute("aria-label",label);}
    const sig=JSON.stringify([busy,!!job?.queued,missing,removed,executingExtra,decision?.id,extra?.id,extra?.state,!!paused,job?.committing,job?.signal?.aborted,error,info.stage,info.result,revision?.number,info.revisions?.map(r=>r.result),session.archived,plan.readOnly,busy?"running":status,candidate,!!saving]);
    if(lastTools!==sig){
      lastTools=sig;
      tools.replaceChildren();
      const owner=session;
      const control=action=>S.plans.control(ctx,owner,message,action);
      if(info.kind==="margin" && info.document){
        const open=button("打开","page",()=>Zotero.Reader.open(S.documents.open(info.document).item.id),"","打开中");
        open.title="打开 PDF · "+info.title+" · "+marginLabel(info);
        open.setAttribute("aria-label",open.title);
        tools.append(open);
      }else if(revision)tools.append(button("V"+revision.number,"page",()=>S.revisions.open(info,revision),"","打开中"));
      else if(info.result)tools.append(button("打开","page",()=>{
        const pdf=Zotero.Items.getByLibraryAndKey(info.library,info.result);
        if(pdf && !pdf.deleted)return Zotero.Reader.open(pdf.id);
        throw Error("附件已移除。");
      }));
      if(!session.archived && !plan.readOnly){
        if(decision)tools.append(button("核对","check",()=>{
          expand(true);
          const row=Array.from(steps.children).find(item=>item.dataset.stage===decision.id);
          if(row){
            row.scrollIntoView({block:"nearest"});
            row.querySelector("button")?.click();
          }
        }));
        if(executingExtra){
          tools.append(button("停止","stop",()=>control("stop")));
        }else if(busy && !saving && !job?.committing && !job?.signal?.aborted && !job?.adding && !S.revisions?.publishing?.(message)){
          if(!decision && !job?.queued)tools.append(button(paused?"继续":"暂停","",()=>control(paused?"resume":"pause")));
          const stop=button("","stop",()=>control("stop"));
          stop.title="停止任务";stop.setAttribute("aria-label",stop.title);tools.append(stop);
        }else if(!busy && missing && !candidate && !error && info.mode==="tex" && !removed){
          tools.append(button("修复漏译","edit",()=>S.repairOmissions({...ctx,session:owner},info)));
        }else if(!busy && candidate)tools.append(button("对比","",()=>{
          expand(true);
          const versions=revisions.querySelector("details");
          if(versions){versions.open=true;versions.scrollIntoView({block:"nearest"});}
        }));
        else if(!busy && extra && !decision && !nativeFailure && status!=="待选择" && !paused){
          const text=extra.state==="waiting"?"重试步骤":"执行新增步骤";
          tools.append(button(text,"play",async()=>{
            const run=await S.plans.runExtra(ctx,owner,message);
            await run?.done;
          },"","执行中"));
        }
        else if(!busy && status==="待选择")tools.append(button("选择","",()=>reveal(info.id)));
        else if(!busy && !decision && (paused || error || status==="已中断" || status==="已停止")){
          const settings=button("","settings",()=>info.stage==="translate"?S.settings(win,"models","full"):S.settings(win,"oc"));
          settings.title="切换模型";settings.setAttribute("aria-label",settings.title);
          if(info.kind!=="library")tools.append(settings);
          tools.append(button("继续","",()=>control("resume")));
        }else if(!busy && !decision && status==="待确认")tools.append(button("核对","",()=>info.kind==="custom"?expand(true):reveal(info.id)));
      }
    }
    if(expandedNow)renderBody(plan);
    track();
  }
  let unsubscribe,queued;
  function observe(found){
    unsubscribe?.();
    queued=null;
    if(!found || found.message.study.forkOwner || !S.tasks.observe)return;
    const plan=S.plans.get(session,found.message);
    if(!plan)return;
    unsubscribe=S.tasks.observe(plan.id,plan.seq,()=>{
      if(queued)return;
      const request=queued=Promise.resolve().then(()=>{
        if(queued!==request)return;
        queued=null;
        if(slot===found)render();
      }).catch(error=>Zotero.logError(error));
    });
  }
  function focus(id,explicit=false){
    const found=[...slots.values()].findLast(s=>s.message.study.id===id);
    if(!found)return;
    if(slot!==found){
      closeEditor();lastTools=lastPlan=lastRevisions=null;slot=found;log.open=false;log._seq=null;records.replaceChildren();
      observe(found);
      chosen.set(session,id);
      body.scrollTop=0;
    }
    select.value=id;
    render();
    if(explicit){expand(true);S.conversations?.publish();}
  }
  function sync(owner,items){
    session=owner;slots=items;
    const rows=[...slots.values()].filter(s=>s.message.study.id).reverse();
    if(!rows.length){
      strip.hidden=true;closeEditor();slot=null;observe(null);
      if(interval){win.clearInterval(interval);interval=null;}
      return;
    }
    const list=rows.map(({message:m,job})=>[m.study.id,[S.tasks.labels[m.study.kind] || m.study.kind,marginLabel(m.study),m.study.title,job?S.tasks.taskStatus(job):m.study.status].filter(Boolean).join(" · ")]);
    select.hidden=rows.length===1;single.hidden=!select.hidden;
    const sig=JSON.stringify(list);
    if(select._signature!==sig){
      select._signature=sig;select.replaceChildren();
      for(const [id,title] of list){const opt=el("option","",title);opt.value=id;select.append(opt);}
    }
    const previous=newest.get(session);
    newest.set(session,list[0][0]);
    const autoSelect=previous && previous!==list[0][0] && !session.draft?.trim();
    focus(autoSelect?list[0][0]:rows.find(s=>s.message.study.id===chosen.get(session))?.message.study.id || list[0][0]);
  }
  return {sync,focus,current:()=>slot?.message.study.id,destroy(){
    if(interval)win.clearInterval(interval);
    observe(null);
    resize?.disconnect();chat.removeEventListener("scroll",track);jump.remove();strip.remove();
  }};
}
function renderRevisionHistory(container,ctx,session,message){
  const {list,adopted,publication}=S.core.revisionHistory;
  const {attachment,open,compare,publish}=S.revisions;
  const info=message.study,versions=list(info);
  if(!versions.length)return;
  const el=(tag,text="")=>S.el(container.ownerDocument,tag,text);
  const box=el("details");
  box.open=info.status==="待采用";
  box.className="zs-revisions";
  const live=adopted(info);
  box.append(el("summary","版本历史 · "+versions.length+" 版"+(live?" · 已采用 V"+live.number:"")));
  const line=(holder,title,fn)=>{
    const b=el("button",title);
    b.type="button";
    b.onclick=async()=>{
      const error=el("small");
      b.disabled=true;
      b.textContent="处理中…";
      try{await fn();}
      catch(e){error.className="zs-work-error";error.textContent=e.message;holder.append(error);}
      finally{b.disabled=false;b.textContent=title;}
    };
    holder.append(b);
  };
  const writable=!info.forkOwner && !session.archived && !S.studyBusy(message);
  for(const r of [...versions].reverse()){
    const row=el("div"),buttons=el("div"),detail=el("div");
    const stored=attachment(info,r);
    row.className="zs-revision";
    row.append(el("small",["V"+r.number,r.pages && r.pages+" 页",r.adopted && "已采用",
      stored?"已入库":r.result?"附件已移除":"本地",r.issues && r.issues+" 项提示"].filter(Boolean).join(" · ")));
    buttons.style.cssText="display:flex;gap:4px;flex-wrap:wrap";
    line(buttons,"打开",()=>open(info,r));
    if(stored && S.pdfSource?.original(info)){
      line(buttons,"双标签对照",()=>S.pdfSource.compare(ctx,{...info,pageMap:r.pageMap},stored,detail));
    }
    const previous=live && live!==r?live:versions.find(v=>v.number===r.base);
    if(previous){
      line(buttons,"对比 V"+previous.number,async()=>{
        if(detail.childElementCount){detail.replaceChildren();return;}
        const data=await compare(info,previous,r);
        detail.append(el("div","V"+previous.number+" → V"+r.number+" · "+data.changed.length+" 项差异"),
          el("small",data.summary.join("\n→ ")));
        for(const change of data.changed){
          const before=el("div","− "+(change.before??"")),after=el("div","+ "+(change.after??""));
          before.className="zs-work-before";after.className="zs-work-after";
          detail.append(el("strong",change.kind+" · "+change.id),before,after);
        }
      });
    }
    if(writable){
      for(const key of publication(info,r)?.candidates || []){
        line(buttons,"打开 "+key,()=>{
          const pdf=attachment(info,{result:key});
          if(!pdf)throw Error("候选附件已移除。");
          return Zotero.Reader.open(pdf.id);
        });
        line(buttons,"确认 "+key,()=>publish(ctx,session,message,r,null,false,key));
      }
      const keep=r.adopted && info.status==="待采用";
      if(!publication(info,r)?.candidates?.length){
        if(stored && !r.adopted)line(buttons,"切换至此版",()=>publish(ctx,session,message,r,null,true));
        if(keep)line(buttons,"保留此版",()=>publish(ctx,session,message,r,null,!!stored));
        else if(r.result)line(buttons,"核对并重新入库",()=>publish(ctx,session,message,r));
        else line(buttons,info.failed?"先入库":"采用并入库",()=>publish(ctx,session,message,r));
      }
    }
    if(writable && info.mode==="tex"){
      line(buttons,"从此版修订",()=>{
        const form=el("div"),field=el("input");
        field.placeholder="修订 V"+r.number+" 的要求";
        field.className="zs-choice-input";
        form.append(field);
        line(form,"开始修订",()=>{
          if(message.study!==info || !session.messages.includes(message))throw Error("任务已变化。");
          if(!field.value.trim())throw Error("请输入修订要求。");
          return S.recompile({...ctx,session},info,field.value.trim(),false,false,r);
        });
        detail.replaceChildren(form);field.focus();
      });
    }
    if(writable && live && live!==r && stored && attachment(info,live) && r.result!==live.result){
      line(buttons,"迁移至 V"+live.number,()=>{
        const source=attachment(info,r),target=attachment(info,live);
        if(!source || !target)throw Error("所选附件已移除。");
        ctx.study.configure("migration",{migration:{source,target,choices:[source,target]}});
      });
    }
    row.append(buttons,detail);
    box.append(row);
  }
  container.append(box);
}
S.taskDock={mount,summary,extraStep,marginLabel,marginProgress,css};
})(Scholar);
