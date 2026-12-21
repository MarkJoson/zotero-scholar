/* Scholar · 右侧会话栏（A 版） · 中文 UI
   Classic script IIFE. Exposes Scholar.mount(root, api) -> { render, destroy }.
   No window/document globals; all DOM work uses root.ownerDocument. */
(function (S) {
  'use strict';

  var XHTML = 'http://www.w3.org/1999/xhtml';
  var mounted = new WeakMap();
  const tools={
    host_command:["agent","宿主机命令"],bash:["agent","运行命令"],project:["folder","任务工程"],
    arxiv_import:["import","导入 arXiv"],task_control:["settings","诊断与处理任务"],task_continue:["edit","委托修订预览"],task_read:["page","查阅任务结果"],
    read:["page","读取文件"],ls:["folder","查看目录"],grep:["search","检索正文"],catalog:["search","查询文库"],
    propose_note:["note","起草笔记"],propose_comment:["quote","起草批注"],
    repair_start:["edit","委托排版修复"],repair_decide:["check","选择试排版本"],repair_report:["search","读取排版报告"],repair_read:["page","查看修复目标"],repair_apply:["edit","试排并复验"],
    migration_preview:["migration","委托迁移批注与笔记"],translation_start:["translate","启动全文翻译"],translation_read:["page","查阅原译文"],translation_draft:["translate","定向补译"]
  };
  const states={running:"进行中",completed:"已完成",stopped:"已停止",error:"失败",failed:"失败"};
  const format=value=>typeof value==="string"?value:JSON.stringify(value,null,2);
  function timelineDuration(events){
    const list=Array.isArray(events)?events:[events];
    const starts=list.map(event=>event.at).filter(value=>typeof value==="number" && Number.isFinite(value));
    if(!starts.length)return null;
    const start=Math.min(...starts);
    let end;
    if(list.some(event=>event.status==="running"))end=Date.now();
    else{
      const ends=list.map(event=>event.endedAt).filter(value=>typeof value==="number" && Number.isFinite(value));
      if(!ends.length)return null;
      end=Math.max(...ends);
    }
    return end>=start?end-start:null;
  }
  function formatElapsed(ms){
    if(!Number.isFinite(ms))return "";
    if(ms<1000)return Math.round(ms)+" 毫秒";
    if(ms<60000)return (ms/1000).toFixed(1)+" 秒";
    const seconds=Math.round(ms/1000);
    return Math.floor(seconds/60)+" 分 "+(seconds%60)+" 秒";
  }
  function bodyDiffCounts(diff){
    if(typeof diff!=="string" || !diff)return null;
    let added=0,removed=0,found=false;
    for(const line of diff.split(/\r?\n/)){
      if(/^(?:---|\+\+\+)(?:[ \t]|$)/.test(line))continue;
      if(line.startsWith("+")){added++;found=true;}
      else if(line.startsWith("-")){removed++;found=true;}
    }
    return found?{added,removed}:null;
  }
  function eventChangeCounts(event){
    const result=event.result;
    if(!result || typeof result!=="object")return null;
    let added=0,removed=0,found=false;
    if(Array.isArray(result.changes)){
      for(const change of result.changes){
        const counts=bodyDiffCounts(change?.diff);
        if(counts){added+=counts.added;removed+=counts.removed;found=true;}
      }
    }else{
      const counts=bodyDiffCounts(result.diff);
      if(counts){added=counts.added;removed=counts.removed;found=true;}
    }
    return found?{added,removed}:null;
  }
  function groupChangeCounts(events){
    let added=0,removed=0,found=false;
    for(const event of events){
      const counts=eventChangeCounts(event);
      if(counts){added+=counts.added;removed+=counts.removed;found=true;}
    }
    return found?{added,removed}:null;
  }
  function changeSummary(counts){
    return counts?"+"+counts.added+" -"+counts.removed:"";
  }
  function write(node,text){
    if(node.textContent!==text)node.textContent=text;
  }
  function field(doc,title){
    const row=S.el(doc,"section"),label=S.el(doc,"header",title),copy=S.el(doc,"button","复制"),raw=S.el(doc,"pre");
    copy.title="复制"+title;
    copy.onclick=()=>{
      Zotero.Utilities.Internal.copyTextToClipboard(raw.textContent);
      copy.textContent="已复制";
      doc.defaultView.setTimeout(()=>{copy.textContent="复制";},1200);
    };
    label.append(copy);
    row.append(label,raw);
    return row;
  }
  function payload(event){
    if(event.type==="request")return [
      ["目标",event.goal],[event.batch?"共享指令":"模型输入",event.text],
      ["历史消息",event.historyCount?event.historyCount+" 条，此处省略":""],
      ["声明的工具",event.tools && (event.tools.join("、") || "无")]
    ];
    if(event.type==="diagnostic" && !event.result?.compiler)return [["诊断",event.result]];
    const diagnostic=event.type==="diagnostic";
    const command=event.args?.command;
    const args=command?Object.fromEntries(Object.entries(event.args).filter(([k])=>k!=="command" && k!=="args")):event.args;
    const fields=diagnostic?[["错误",event.result.error]]:
      [["工具",event.name || event.tool],["命令",command],["参数",command && !Object.keys(args).length?undefined:args]];
    const result=diagnostic?event.result.compiler:event.result;
    if(typeof result?.stdout==="string" || typeof result?.stderr==="string" || Array.isArray(result?.changes)){
      const {stdout,stderr,...metadata}=result;
      if(command && metadata.command===command){
        delete metadata.command;
        delete metadata.args;
      }
      if(Array.isArray(metadata.changes)){
        for(const change of metadata.changes){
          fields.push(["文件变更 · "+change.path,change.diff || change.status]);
        }
        delete metadata.changes;
      }
      fields.push(["标准输出",stdout],["标准错误",stderr]);
      if(Object.keys(metadata).length)fields.push(["返回信息",metadata]);
    }else fields.push(["输出",result]);
    return fields;
  }
  // Details can include entire prompts or logs. Materialize payloads on
  // demand and keep each <pre> in place as the next event arrives.
  function renderPayload(body,event,full=true){
    let count=0;
    const fields=full?payload(event):[["工具",event.name || event.tool]];
    for(const [label,value] of fields){
      if(value===undefined || value==="")continue;
      let row=body.children[count++];
      if(!row || row.dataset.field!==label){
        const next=field(body.ownerDocument,label);
        next.dataset.field=label;
        if(row)row.replaceWith(next);else body.append(next);
        row=next;
      }
      write(row.lastChild,format(value));
    }
    while(body.children.length>count)body.lastChild.remove();
  }
  function disclosure(doc,kind,icon){
    const el=S.el(doc,"details"),title=S.el(doc,"summary"),label=S.el(doc,"span"),state=S.el(doc,"span");
    const body=S.el(doc,"section"),note=S.el(doc,"div");
    el.className="zs-event zs-step-"+kind;
    body.className="zs-event-body";
    label.className="zs-event-label";
    note.className="zs-event-note";
    title.append(S.icon(doc,icon,14),label,state,S.icon(doc,"chevron",12));
    el.append(title,body);
    el.ontoggle=()=>{if(el.open && el.event)renderPayload(body,el.event);};
    return {el,label,state,body,note};
  }
  function toolInfo(event){
    const name=event.tool;
    const [icon,label]=Object.hasOwn(tools,name)?tools[name]:["agent",S.toolLabels?.[name] || name];
    const args=event.args;
    if(name==="project"){
      const action={read:"读取文件",list:"查看目录",check:"编译验证",reset:"丢弃草稿",status:"工程状态",report:"工程报告",
        build:"构建排版依赖",diff:"查看修改",environment:"检查执行环境",search:"检索工程",edit:"编辑文件",write:"写入文件"}[args?.action];
      return {icon:({edit:"edit",write:"edit",search:"search",environment:"settings"})[args?.action] || icon,
        label:action || label,subject:args?.action==="build"?[args.tool,args.font,args.path].filter(Boolean).join(" · "):args?.path || args?.query || ""};
    }
    if(!event.name && args?.args && args.command)return {icon,label:"运行命令",subject:args.command};
    const subject=args?.command || args?.path || args?.query || args?.pattern || args?.arxiv;
    return {icon,label,subject:typeof subject==="string"?subject:""};
  }
  function updateEvent(row,event,group,reuse){
    const {el,label,state,body,note}=row;
    if(event.type==="request"){
      const title=event.batch?"翻译指令 · "+event.count+" 批":"模型请求";
      write(label,[title,S.agents?.label(event.agent) || event.agent,event.model].filter(Boolean).join(" · "));
    }else if(event.type==="diagnostic"){
      write(label,"查看诊断详情");
    }else{
      const info=toolInfo(event);
      const failed=group?.filter(e=>e.status==="error" || e.status==="failed");
      const active=group?.findLast(e=>e.status==="running");
      const current=active || failed?.at(-1) || group?.find(e=>e.status==="stopped") || group?.at(-1) || event;
      const latest=group?active || group.at(-1):event;
      const subject=toolInfo(latest).subject;
      write(label,[info.label,subject,group?group.length+" 次":""].filter(Boolean).join(" · "));
      const duration=timelineDuration(group || event);
      const changes=group?groupChangeCounts(group):eventChangeCounts(event);
      write(state,[active || !failed?.length?states[current.status]:"",failed?.length?failed.length+" 次失败":"",
        formatElapsed(duration),changeSummary(changes)].filter(Boolean).join(" · "));
      state.className=current.status==="running"?"zs-activity":"";
      el.dataset.status=failed?.length?"error":current.status;
      const live=current.status==="running" && (current.result?.stderr || current.result?.stdout);
      const line=live && live.trimEnd().split(/[\r\n]/).at(-1)?.slice(-180);
      write(note,line || ((group && !failed?.length && !active) || current.result?.exitCode===0?"":current.summary || ""));
    }
    if(group){
      renderRows(body,group,false,reuse);
    }else{
      el.event=event;
      if(el.open || !body.firstChild && event.type==="tool")renderPayload(body,event,!!el.open);
    }
  }
  // Use the ordered public event stream directly. Only adjacent calls to
  // the same tool fold together. Text and user guidance break a group.
  function renderRows(box,events,fold,reuse=new Map()){
    const doc=box.ownerDocument,old=box._rows,rows=new Map();
    // A preamble inserted between two tools can split a previously folded
    // group. Its leaves still belong to the same command events.
    if(fold)for(const [event,row] of old || []){
      if(!row.group)reuse.set(event,row);
      else for(const [tool,leaf] of row.body._rows)reuse.set(tool,leaf);
    }
    let anchor=box.firstChild;
    for(let i=0;i<events.length;i++){
      const event=events[i],kind=event.type;
      const expandable=["tool","request","diagnostic"].includes(kind);
      let group;
      if(fold && kind==="tool"){
        const start=i;
        while(events[i+1]?.type==="tool" && events[i+1].tool===event.tool &&
          (event.tool!=="project" || events[i+1].args?.action===event.args?.action))i++;
        if(i>start)group=events.slice(start,i+1);
      }
      let row=group?old?.get(event):reuse.get(event);
      if(!row || row.group!==!!group){
        const icon=kind==="request"?"send":kind==="diagnostic"?"page":kind==="tool"?toolInfo(event).icon:null;
        const next=expandable?disclosure(doc,kind,icon):{el:S.el(doc,"div")};
        next.group=!!group;
        if(group){
          next.el.className+=" zs-event-group";
          next.el.open=!!reuse.get(event)?.el.open;
        }
        row=next;
      }
      rows.set(event,row);
      // A late public preamble can be inserted before an already open
      // tool. Only move nodes whose position changed.
      if(anchor!==row.el){
        box.insertBefore(row.el,anchor);
        if(row.note)box.insertBefore(row.note,anchor);
      }
      if(expandable)updateEvent(row,event,group,reuse);
      else{
        row.el.className=kind==="guidance"?"zs-event-guide":kind==="progress"?"zs-event-progress":"zs-step-text";
        if(kind==="guidance"){
          row.el.title=(event.from?S.agents.label(event.from)+" 转交":"用户引导")+" · 已随工具结果返回";
          row.el.dataset.delivery=row.el.title;
        }
        write(row.el,event.text || "");
      }
      anchor=(row.note || row.el).nextSibling;
    }
    for(const [event,row] of old || []){
      if(rows.get(event)===row || row.el.parentNode!==box)continue;
      row.el.remove();row.note?.remove();
    }
    box._rows=rows;
  }
  S.renderTimeline=(box,timeline)=>{
    if(box._stepsSig!==undefined){box.replaceChildren();delete box._stepsSig;}
    renderRows(box,timeline,true);
  };
  S.renderSteps=(box,steps=[],trace=[],events=[])=>{
    if(box._rows){box.replaceChildren();delete box._rows;}
    const doc=box.ownerDocument;
    let toolIndex=0;
    const remaining=[...events];
    const combined=steps.map(step=>{
      const index=remaining.findIndex(e=>e.tool===step.tool);
      return index<0?step:remaining.splice(index,1)[0];
    });
    const rows=[...combined,...remaining].map(step=>{
      if(step.text)return {text:step.text};
      const [icon,label]=Object.hasOwn(tools,step.tool)?tools[step.tool]:["agent",S.toolLabels?.[step.tool] || "调用工具"];
      const detail=trace[toolIndex++] || "scholar_"+step.tool;
      const state=step.status==="running"?"进行中":step.status==="completed"?
        (detail.startsWith("候选未通过")?"已回滚":detail.startsWith("已复验本次修改")?"已采用":"完成"):
        step.status==="stopped"?"已中断":"未完成";
      return {icon,label,state,summary:step.summary,detail,tool:step.tool};
    });
    for(const extra of trace.slice(toolIndex)){
      const [label]=extra.split(" · ");
      rows.push({icon:"search",label,detail:extra});
    }
    const signature=JSON.stringify(rows);
    if(box._stepsSig===signature)return;
    const expanded=Array.from(box.children).filter(n=>!n.classList.contains("zs-tool-result")).map(n=>n.open);
    box._stepsSig=signature;
    box.replaceChildren();
    for(const [i,row] of rows.entries()){
      if(row.text){
        const line=S.el(doc,"div",row.text);line.className="zs-step-text";box.append(line);
      }else{
        const item=S.el(doc,"details");item.className="zs-step-tool";item.open=!!expanded[i];
        const title=S.el(doc,"summary");
        title.append(S.icon(doc,row.icon,14),row.label);
        if(row.state)title.append(S.el(doc,"span",row.state));
        title.append(S.icon(doc,"chevron",12));
        const name=row.tool?"scholar_"+row.tool:"";
        item.append(title,S.el(doc,"div",row.detail+(name && name!==row.detail?"\n"+name:"")));
        if(row.summary){
          const receipt=S.el(doc,"div",row.summary);
          receipt.className="zs-tool-result";
          box.append(item,receipt);
        }else box.append(item);
      }
    }
  };
  var CSS = `
.zs-ui{
 --zs-sans:system-ui,"Noto Sans CJK SC","Microsoft YaHei UI",sans-serif;--zs-serif:var(--zs-sans);
 --zs-bg:#fafbfb;--zs-panel:white;--zs-ink:#1b2a30;--zs-muted:#586972;--zs-faint:#859497;
 --zs-line:#e3e9e9;--zs-line-strong:#cbd6d7;--zs-accent:#087769;--zs-accent-ink:#056457;
 --zs-accent-soft:#e4f5ef;--zs-user:#edf2f3;--zs-warn:#975d0c;--zs-danger:#b03636;
 --zs-danger-soft:#fbecec;--zs-shadow:0 10px 30px #122c3420,0 2px 6px #122c340c;
 color-scheme:light dark;position:relative;display:flex;flex-direction:column;box-sizing:border-box;
 height:100%;min-height:0;min-width:0;overflow:hidden;background:var(--zs-bg);color:var(--zs-ink);
 font:13px/1.55 var(--zs-sans);container-type:inline-size;text-align:left;
}
.zs-ui *{box-sizing:border-box}
.zs-ui [hidden]{display:none!important}
.zs-ui :where(button,input,textarea,select){font:inherit;color:inherit}
.zs-ui button{display:inline-flex;align-items:center;justify-content:center;gap:5px;font:500 12px/1.5 var(--zs-sans);color:var(--zs-muted);background:transparent;cursor:pointer;appearance:none;white-space:nowrap;padding:5px 7px;margin:0;border:none;border-radius:7px;min-width:0;min-height:0;box-shadow:none}
.zs-ui button:not(:disabled):hover{color:var(--zs-accent-ink);background:var(--zs-accent-soft)}
.zs-ui button:disabled{opacity:.48;cursor:default}
.zs-ui :is(select,button,.zs-grip):focus-visible{outline:2px solid var(--zs-accent);outline-offset:-2px}
.zs-grip:hover,.zs-grip:active{background:linear-gradient(to right,var(--zs-accent) 2px,transparent 2px)}
.zs-shell{display:flex;flex-direction:column;flex:1;min-height:0}
.zs-head,.zs-switch,.zs-brand,.zs-head-actions,.zs-rename-row,.zs-selection,.zs-quick,.zs-composer-row,.zs-effort,.zs-tools,.zs-role,.zs-menu-item>span{display:flex;align-items:center;gap:6px}
.zs-head{padding:14px 12px 8px 16px;background:var(--zs-panel)}
.zs-head-actions{gap:3px}
.zs-brand{flex:1;min-width:0;gap:9px}
.zs-brand strong{font:700 16px/1.25 var(--zs-sans);letter-spacing:-.35px}
.zs-caption,.zs-cur-label,.zs-title,.zs-result span,.zs-result small{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.zs-title{display:block;font-size:12px;color:var(--zs-muted);margin-top:2px}
.zs-ui .zs-new,.zs-ui .zs-quick-btn,.zs-ui .zs-proposal{background:var(--zs-accent-soft);color:var(--zs-accent-ink)}
.zs-ui .zs-new{padding:5px 8px;gap:3px;font-weight:600}
.zs-ui .zs-new:hover,.zs-ui .zs-proposal:hover{box-shadow:inset 0 0 0 1px var(--zs-accent)}
.zs-busy{color:var(--zs-accent);font-size:11px;white-space:nowrap}
.zs-switch,.zs-rename-row{background:var(--zs-panel);padding:3px 10px 8px;border-bottom:1px solid var(--zs-line);gap:3px}
.zs-ui .zs-current{flex:1;justify-content:flex-start;text-align:left;gap:7px}
.zs-cur-label{color:var(--zs-ink);font-weight:600;flex:1}
.zs-cur-meta{font-size:11px}
.zs-rename-input{min-width:0;flex:1;border:1px solid var(--zs-line-strong);padding:5px;border-radius:5px}
.zs-chat{min-height:0;flex:1;overflow:auto;scrollbar-width:thin;padding:16px;user-select:text}
.zs-ui .zs-chat :is(article,.zs-work,.zs-work-body,.zs-text,.zs-steps,div,small,strong,summary,span){user-select:text!important;cursor:text}
.zs-ui .zs-chat :is(button,button *,summary,summary *){cursor:pointer}
.zs-ui .zs-chat :is(button,button *){user-select:none!important}
.zs-ui .zs-actions-menu{max-width:min(300px,95%)}
.zs-ui .zs-agent-picker{font-size:16px;font-weight:600;color:var(--zs-accent-ink);min-width:26px}
.zs-empty{min-height:100%;display:flex;align-items:center;justify-content:center;flex-direction:column;text-align:center;margin:auto;max-width:330px;padding-bottom:16px}
.zs-lab:not([hidden]) ~ .zs-chat .zs-empty[data-welcome]{display:none}
.zs-shell:has(.zs-empty[data-welcome]:not([hidden])) .zs-lab{max-height:60%}
.zs-empty-title{font-size:18px;font-weight:650;margin:13px 0 6px}
.zs-empty-hint{font-size:12px;color:var(--zs-muted);line-height:1.85;max-width:23em;white-space:pre-line}
.zs-shortcuts{width:100%;margin-top:22px;display:grid;grid-template-columns:1fr 1fr;gap:8px}
.zs-ui .zs-shortcuts button,.zs-ui .zs-result{background:var(--zs-panel);border:1px solid var(--zs-line);color:var(--zs-ink);justify-content:flex-start;padding:11px 10px;border-radius:10px;gap:8px}
.zs-shortcuts svg,.zs-result svg,.zs-selection>svg{color:var(--zs-accent)}
.zs-msg{display:flex;flex-direction:column;gap:6px;margin-bottom:20px;align-items:flex-start}
.zs-role{font-weight:600;font-size:12px;flex-wrap:wrap}
.zs-child-log{margin-inline-start:auto}
.zs-progress{display:flex;align-items:center;gap:8px;max-width:100%;font-size:12px;color:var(--zs-accent-ink);padding:5px 0}
.zs-progress-label{overflow-wrap:anywhere}
.zs-steps{max-width:100%;width:100%;display:flex;flex-direction:column;gap:7px}
.zs-steps:empty{display:none}
.zs-step-text{white-space:pre-wrap;overflow-wrap:anywhere;font-size:14px;line-height:1.75}
.zs-ui .zs-steps .zs-step-tool{margin:0;color:var(--zs-muted);font-size:12px}
.zs-step-tool>summary{display:flex;gap:6px;align-items:center;cursor:pointer;list-style:none;width:fit-content}
.zs-step-tool>summary span{font-size:11px}
.zs-step-tool[open]>summary svg:last-child{transform:rotate(180deg)}
.zs-step-tool>div{padding:4px 0 4px 20px;white-space:pre-wrap;overflow-wrap:anywhere}
.zs-ui .zs-steps .zs-event{margin:0;color:var(--zs-muted);font-size:12px;min-width:0}
.zs-event>summary{display:flex;align-items:center;gap:6px;max-width:100%;width:fit-content;list-style:none;line-height:1.7}
.zs-event>summary:hover{color:var(--zs-accent-ink)}
.zs-event>summary:focus-visible{outline:2px solid var(--zs-accent);outline-offset:2px}
.zs-event[open]>summary svg:last-child{transform:rotate(180deg)}
.zs-event-label{overflow:hidden;min-width:0;white-space:nowrap;text-overflow:ellipsis}
.zs-event>summary span:last-of-type{flex:none;white-space:nowrap}
.zs-event>summary span:empty,.zs-event-note:empty,.zs-event-group[open]+.zs-event-note{display:none}
.zs-event[data-status=running]>summary{color:var(--zs-accent-ink)}
.zs-event[data-status=error]>summary,.zs-event[data-status=error]+.zs-event-note{color:var(--zs-danger)}
.zs-event-body{padding-left:12px;border-left:1px solid var(--zs-line-strong);margin:4px 0 6px 7px}
.zs-event-body>.zs-event{padding:3px 0}
.zs-event-body header{display:flex;align-items:center;justify-content:space-between;color:var(--zs-muted);font-size:11px}
.zs-ui .zs-event-body header button{font-size:11px;padding:3px 6px}
.zs-event-body pre{font:12px/1.65 ui-monospace,monospace;color:var(--zs-ink);margin:0 0 4px;white-space:pre-wrap;overflow-wrap:anywhere;overflow:auto;max-height:18em;scrollbar-width:thin;user-select:text!important}
.zs-event-note,.zs-event-progress{color:var(--zs-muted);font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}
.zs-event-note{padding-left:20px}
.zs-steps>.zs-event-note{margin-top:-5px}
.zs-event-guide{align-self:flex-end;background:var(--zs-user);border-radius:12px 12px 3px 12px;white-space:pre-wrap;overflow-wrap:anywhere;padding:8px 13px;max-width:94%;font-size:14px}
.zs-event-guide::before{display:block;content:attr(data-delivery);color:var(--zs-accent-ink);font-size:11px}
.zs-meter{display:flex;gap:3px}
.zs-meter i{width:5px;height:5px;border-radius:50%;background:var(--zs-accent);animation:zs-pulse 1.1s ease-in-out infinite}
.zs-meter i:nth-child(2){animation-delay:.16s}
.zs-meter i:nth-child(3){animation-delay:.32s}
.zs-elapsed{white-space:nowrap;color:var(--zs-muted);font:11px var(--zs-sans);font-variant-numeric:tabular-nums}
.zs-text:empty{display:none}
.zs-msg.is-user{align-items:flex-end}
.zs-msg.is-user .zs-role{display:none}
.zs-msg.is-guidance .zs-role{display:flex;color:var(--zs-accent-ink);font-weight:500;max-width:100%;align-items:center}
.zs-msg.is-guidance .zs-role span:first-of-type{overflow-wrap:anywhere}
.zs-msg.is-guidance .zs-role button{flex:none}
.zs-msg.is-guidance.is-unsent .zs-role{color:var(--zs-muted)}
.zs-msg.is-guidance .zs-text{background:var(--zs-accent-soft)}
.zs-steering{display:flex;align-items:center;gap:5px;padding:4px 5px;margin-bottom:4px;border-radius:8px;background:var(--zs-accent-soft);color:var(--zs-accent-ink);font-size:12px}
.zs-steering select{max-width:45%;min-width:0;border:0;background:transparent;color:inherit;text-overflow:ellipsis}
.zs-steering span{flex:1;font-size:11px}
.zs-ui .zs-steer{color:var(--zs-panel);background:var(--zs-accent);padding:4px 10px}
.zs-ui .zs-steer:hover:not(:disabled){color:var(--zs-panel);background:var(--zs-accent-ink)}
.zs-excerpt,.zs-sel-text{font-size:12px;line-height:1.65;overflow-wrap:anywhere;color:var(--zs-muted)}
.zs-excerpt{border-left:2px solid var(--zs-accent);padding:1px 9px;margin:3px 0;width:100%}
.zs-text{max-width:100%;font-size:14px;line-height:1.8;white-space:pre-wrap;overflow-wrap:anywhere}
.zs-msg.is-user .zs-text{max-width:94%;padding:8px 13px;background:var(--zs-user);border-radius:12px 12px 3px 12px}
.zs-tools{gap:1px;flex-wrap:wrap}
.zs-past{width:100%;font-size:12px;color:var(--zs-muted)}
.zs-past summary{cursor:pointer}
.zs-past p{white-space:pre-wrap;overflow-wrap:anywhere;border-left:2px solid var(--zs-line);padding-left:10px}
.zs-ui .zs-tool,.zs-ui .zs-source{font-size:11px;padding:4px 6px}
.zs-ui .zs-change{width:100%;min-width:0;max-width:450px;box-sizing:border-box;background:var(--zs-panel);color:var(--zs-ink);border:1px solid var(--zs-line);border-radius:10px;box-shadow:0 2px 10px color-mix(in srgb,var(--zs-ink) 8%,transparent);overflow:hidden;font:inherit;line-height:1.5}
.zs-ui .zs-change *{box-sizing:border-box}
.zs-ui .zs-change .zs-change-head{display:flex;align-items:center;gap:8px;padding:7px 11px;border-bottom:1px solid var(--zs-line);font-size:12px;font-weight:600;color:var(--zs-muted)}
.zs-ui .zs-change .zs-target{margin-left:auto;max-width:55%;padding:2px 8px;border-radius:999px;background:var(--zs-accent-soft);color:var(--zs-accent-ink);font-size:11px;letter-spacing:0;text-transform:none;overflow-wrap:anywhere}
.zs-ui .zs-change .zs-content{max-height:min(45vh,260px);overflow:auto;padding:8px 11px;overflow-wrap:anywhere;word-break:break-word;white-space:pre-wrap;font-size:13px}
.zs-ui .zs-change .zs-content::-webkit-scrollbar{width:6px}
.zs-ui .zs-change .zs-content::-webkit-scrollbar-thumb{background:var(--zs-line);border-radius:3px}
.zs-ui .zs-change .zs-actions{display:flex;justify-content:flex-end;gap:5px;flex-wrap:wrap;padding:8px 10px;border-top:1px solid var(--zs-line)}
.zs-ui .zs-change .zs-actions button{font:inherit;font-size:12px;padding:6px 14px;border-radius:7px;border:1px solid transparent;cursor:pointer;transition:background .15s,color .15s,border-color .15s}
.zs-ui .zs-change .zs-accept{background:var(--zs-accent);color:var(--zs-panel);border-color:var(--zs-accent)}
.zs-ui .zs-change .zs-accept:hover{filter:brightness(1.08)}
.zs-ui .zs-change .zs-dismiss{background:transparent;color:var(--zs-ink);border-color:var(--zs-line)}
.zs-ui .zs-change .zs-dismiss:hover{background:var(--zs-accent-soft);color:var(--zs-accent);border-color:var(--zs-accent-soft)}
.zs-ui .zs-change .zs-actions button:focus-visible{outline:2px solid var(--zs-accent);outline-offset:2px}
.zs-changes{display:grid;width:100%;min-width:0;gap:10px;grid-template-columns:minmax(0,1fr)}
.zs-ui .zs-change .zs-where{padding:7px 11px 0;color:var(--zs-muted);font-size:12px;overflow-wrap:anywhere}
.zs-ui .zs-change .zs-where strong{color:var(--zs-ink);display:block;font-size:13px}
.zs-ui .zs-change .zs-content>div{padding:6px 9px;border-inline-start:2px solid var(--zs-accent);background:var(--zs-accent-soft);white-space:pre-wrap}
.zs-ui .zs-change .zs-content .zs-old{background:var(--zs-danger-soft);border-color:var(--zs-danger);margin-bottom:5px}
.zs-ui .zs-change .zs-actions .zs-accept:hover{background:var(--zs-accent);color:var(--zs-panel)}
.zs-ui .zs-change .zs-actions button{padding:5px 9px}
.zs-ui .zs-change .zs-warn{font-size:12px;color:var(--zs-warn);padding:0 12px 10px;overflow-wrap:anywhere}
.zs-ui .zs-trace{color:var(--zs-muted);font-size:11px;line-height:1.7;margin-block:5px;overflow-wrap:anywhere}
.zs-ui .zs-trace summary{cursor:pointer}
.zs-ui .zs-trace div{white-space:pre-wrap}
.zs-ui .zs-source{display:inline;margin-left:4px;background:var(--zs-accent-soft);color:var(--zs-accent-ink)}
.zs-results{display:grid;width:100%;gap:6px;grid-template-columns:minmax(0,1fr)}
.zs-results:empty,.zs-status:empty{display:none}
.zs-ui .zs-result{width:100%;text-align:left;justify-content:space-between}
.zs-result>span{white-space:normal;overflow-wrap:anywhere}
.zs-result small{display:block;color:var(--zs-muted);margin-top:3px}
.zs-ui .zs-proposal{justify-self:start}
.zs-context{margin:0 12px 8px;padding:8px;background:var(--zs-panel);border:1px solid var(--zs-line);border-radius:12px}
.zs-selection{gap:7px;padding-left:3px}
.zs-sel-text{flex:1;min-width:0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.zs-sel-page{font-size:11px;color:var(--zs-muted);white-space:nowrap}
.zs-quick{gap:4px;margin-top:7px;flex-wrap:wrap}
.zs-ui .zs-quick-btn{padding:4px 9px}
.zs-quick-btn:hover{box-shadow:inset 0 0 0 1px var(--zs-accent)}
.zs-composer{margin:0 12px 13px;padding:8px;background:var(--zs-panel);border:1px solid var(--zs-line-strong);border-radius:14px;box-shadow:0 3px 10px #13283908}
.zs-composer:focus-within{border-color:var(--zs-accent);box-shadow:0 0 0 3px var(--zs-accent-soft)}
.zs-status{font-size:11px;color:var(--zs-accent);margin:0 5px 4px}
.zs-status.is-error,.zs-ui .zs-stop{color:var(--zs-danger)}
.zs-composer .zs-input{appearance:none;display:block;box-shadow:none;outline:none!important;margin:0;padding:4px 5px;width:100%;min-height:58px;line-height:1.55;font:14px/1.6 var(--zs-sans);resize:none;border:none;color:var(--zs-ink);background:transparent}
.zs-composer-row{gap:3px;margin-top:5px;flex-wrap:wrap;position:relative}
.zs-usage{display:flex;font-variant-numeric:tabular-nums}
.zs-ui .zs-usage button{font:600 11px var(--zs-sans);padding:6px 5px;cursor:help}
.zs-usage-detail{display:none;position:absolute;z-index:25;right:0;bottom:100%;width:min(245px,100%);max-height:60vh;overflow:auto;padding:10px 13px;background:var(--zs-panel);border:1px solid var(--zs-line);border-radius:12px;box-shadow:var(--zs-shadow);color:var(--zs-ink);font-size:12px}
.zs-usage:not(.is-dismissed):is(:hover,:focus-within) .zs-usage-detail{display:block}
.zs-usage-detail>div{display:flex;justify-content:space-between;gap:6px;padding:2px 0}
.zs-usage-detail>div:first-child{color:var(--zs-accent-ink);font-weight:650;margin-bottom:4px}
.zs-usage-detail .zs-usage-sub{color:var(--zs-muted);padding-left:10px;font-size:11px}
.zs-usage-detail .zs-usage-source{border-top:1px solid var(--zs-line);margin-top:6px;padding-top:7px}
.zs-effort{color:var(--zs-muted);font-size:12px;gap:4px;padding-left:6px}
.zs-mode{display:inline-flex;align-items:center;position:relative;color:var(--zs-accent-ink)}
.zs-mode svg{position:absolute;right:6px;pointer-events:none}
.zs-ui .zs-backend{appearance:none;min-width:0;max-width:112px;border:0;border-radius:7px;padding:4px 21px 4px 7px;background:var(--zs-accent-soft);color:var(--zs-accent-ink);font:600 12px var(--zs-sans);cursor:pointer}
.zs-effort select{font:inherit;border:none;background:transparent;color:var(--zs-ink);cursor:pointer;padding:2px}
.zs-spacer{flex:1}
.zs-ui .zs-send{color:white;background:#087769;width:32px;height:32px;border-radius:10px}
.zs-ui .zs-send:not(:disabled):hover{color:white;background:#075c54}
.zs-ui .zs-send:disabled{opacity:1;background:var(--zs-user);color:var(--zs-faint)}
.zs-pinned{margin:0 12px 6px;padding:5px 9px;background:var(--zs-user);border-radius:10px;font-size:12px;min-height:0;overflow:auto}
.zs-pinned-head{justify-content:space-between;font-weight:600;color:var(--zs-accent-ink)}
.zs-pinned-badge,.zs-pinned-hint{color:var(--zs-muted);font-size:11px}
.zs-ui .zs-pinned button{padding:3px;font-size:11px}
.zs-commands{display:flex;align-items:center;flex-wrap:wrap;gap:3px;margin:0 12px 6px}
.zs-ui .zs-commands button{padding:5px 6px}
.zs-ui .zs-commands .zs-attach{color:var(--zs-accent-ink);margin-right:auto}

.zs-dot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--zs-faint)}
.zs-dot.is-running{background:var(--zs-accent);animation:zs-pulse 1.5s ease-in-out infinite}
.zs-dot.is-error{background:var(--zs-danger)}
.zs-dot.is-stopped{background:var(--zs-warn)}
.zs-dot.is-archived,.zs-dot.is-none{background:var(--zs-faint);opacity:.6}
.zs-pop{position:absolute;z-index:30;background:var(--zs-panel);color:var(--zs-ink);border:1px solid var(--zs-line-strong);border-radius:10px;box-shadow:var(--zs-shadow);overflow:hidden}
.zs-menu{min-width:152px;max-width:calc(100% - 10px);max-height:270px;overflow:auto;padding:5px}
.zs-ui .zs-menu-item{display:flex;flex-direction:column;align-items:flex-start;gap:1px;width:100%;text-align:left;padding:6px 9px;border-radius:6px;font-size:12.5px}
.zs-menu-item small{font-size:10px;line-height:1.4;color:var(--zs-muted);font-weight:400}
.zs-menu-head{padding:5px 9px 4px;font:600 11.5px/1.45 var(--zs-serif);color:var(--zs-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.zs-menu-sep{height:1px;margin:4px 3px;background:var(--zs-line)}
.zs-menu-danger{color:var(--zs-danger)}
.zs-menu-danger:not(:disabled):hover{background:var(--zs-danger-soft)}
.zs-history{left:6px;right:6px;display:flex;flex-direction:column;min-height:0}
.zs-hist-head{display:flex;align-items:center;gap:6px;padding:7px 9px 4px;font:600 12px/1.45 var(--zs-serif)}
.zs-hist-close{margin-left:auto;flex:none;font-size:14px;line-height:1;padding:1px 6px;color:var(--zs-muted)}
.zs-history-search{display:block;margin:0 8px 5px;padding:5px 8px;font-size:12px;color:var(--zs-ink);background:var(--zs-bg);border:1px solid var(--zs-line-strong);border-radius:7px;outline:none}
.zs-history-search:focus{border-color:var(--zs-accent)}
.zs-filters{display:flex;gap:3px;padding:0 8px 5px;flex:none}
.zs-filter{font-size:10.5px;padding:2px 8px;border-radius:999px;color:var(--zs-muted);background:var(--zs-bg);border:1px solid transparent}
.zs-filter.is-active{color:var(--zs-accent-ink);background:var(--zs-accent-soft);border-color:var(--zs-line)}
.zs-hist-list{flex:1 1 auto;min-height:0;overflow-y:auto;scrollbar-width:thin;padding:2px 5px 6px}
.zs-hist-row{display:flex;align-items:stretch;gap:1px;border-radius:6px}
.zs-hist-row:hover,.zs-ui .zs-task-row:hover{background:var(--zs-accent-soft)}
.zs-ui .zs-task-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:3px 7px;width:100%;padding:8px;text-align:left;border-radius:8px}
.zs-task-row strong,.zs-task-row small{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.zs-task-row strong{font-size:12px;font-weight:550}
.zs-task-row span{font-size:11px;color:var(--zs-accent-ink)}
.zs-task-row small{grid-column:1/-1;font-size:11px;color:var(--zs-muted)}
.zs-ui .zs-hist-main{display:flex;flex-direction:column;align-items:flex-start;gap:1px;flex:1 1 auto;min-width:0;text-align:left;padding:5px 7px;border-radius:6px}
.zs-hist-title{width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:var(--zs-ink)}
.zs-hist-row.is-active .zs-hist-title{font-weight:600;color:var(--zs-accent-ink)}
.zs-hist-row.is-archived .zs-hist-title{color:var(--zs-muted);font-style:italic}
.zs-hist-meta{display:flex;align-items:center;gap:4px;max-width:100%;font-size:10px;color:var(--zs-muted);overflow:hidden}
.zs-badge{flex:none;font-size:9.5px;padding:0 4px;border-radius:3px;background:var(--zs-user);color:var(--zs-muted);white-space:nowrap}
.zs-badge.is-running{background:var(--zs-accent-soft);color:var(--zs-accent-ink)}
.zs-badge.is-error{background:var(--zs-danger-soft);color:var(--zs-danger)}
.zs-badge.is-stopped{background:var(--zs-user);color:var(--zs-warn)}
.zs-hist-more{flex:none;font-size:11px;letter-spacing:1px;padding:2px 5px;color:var(--zs-muted);border-radius:5px}
.zs-hist-empty{padding:10px 8px;font-size:11.5px;line-height:1.6;color:var(--zs-muted)}
@keyframes zs-pulse{0%,100%{opacity:1}50%{opacity:.35}}

.zs-ui .zs-menu-item small{font-size:11px;margin-left:21px}
.zs-ui .zs-filter.is-active{background:var(--zs-accent-soft);color:var(--zs-accent-ink)}
@container (max-width:385px){
 .zs-composer-row:has(.zs-usage:not([hidden])) .zs-page{font-size:0;gap:0}
 .zs-head{padding:10px 7px 7px 12px}.zs-head-actions{gap:0}
 .zs-ui .zs-icon{padding:5px}.zs-chat{padding:13px}
 .zs-ui .zs-shortcuts button{gap:5px;padding:10px 7px}
 .zs-busy{font-size:10px}.zs-ui .zs-quick-btn{padding:4px 7px}
}
@container (max-width:315px){
 .zs-ui .zs-new svg:last-child,.zs-effort span,.zs-cur-meta{display:none}
 .zs-shortcuts{grid-template-columns:1fr}.zs-head .zs-busy{position:absolute;top:61px;right:84px;background:var(--zs-panel)}
 .zs-ui .zs-quick-btn{font-size:11px;padding:4px}
 .zs-ui .zs-commands button{padding:5px 4px}
 .zs-ui .zs-page,.zs-ui .zs-stop{font-size:0;gap:0}
 .zs-composer,.zs-context{margin-inline:7px}
}
@media (prefers-color-scheme:dark){
 .zs-ui{--zs-bg:#1e2125;--zs-panel:#272b30;--zs-ink:#eef4f3;--zs-muted:#b7c4c8;--zs-line:#384046;--zs-line-strong:#4c575c;--zs-accent:#69d6be;--zs-accent-ink:#8de4cd;--zs-user:#31393f;--zs-accent-soft:#1c403d;--zs-danger:#ff9c92;--zs-warn:#efc382}
}
@media (prefers-reduced-motion:reduce){.zs-ui *{animation:none!important;transition:none!important}}
  `;

  S.mount = function (root, api) {
    if (!root || !root.ownerDocument) throw new TypeError('Scholar UI requires a DOM container');
    var previous = mounted.get(root);
    if (previous) previous.destroy();

    var doc = root.ownerDocument;
    const library=api.state().library;
    const icon=(name,size)=>S.icon(doc,name,size);
    const glyphs={'翻译':'translate','解释':'explain','概括':'summarize','复制':'copy','分叉':'fork','保存为笔记':'note',
      '停止':'stop','修改名称':'edit','归档':'archive','恢复':'restore','删除会话':'delete',
      '对话':'chat','OpenCode':'agent','当前页':'page','加入所选':'quote','新建':'add'};
    var destroyed = false;
    var hadUiClass = !!(root.classList && root.classList.contains('zs-ui'));

    /* DOM refs */
    var styleEl, shell, headEl, markEl, titleEl, busyEl, settingsBtn, newBtn;
    var switchRow, curBtn, curDot, curLabel, curMeta, allBtn, moreBtn;
    var renameRow, renameInput, renameOk, renameCancel;
    var contextEl, selectionEl, selText, selPage, clearSelBtn;
    var translateBtn, explainBtn, summarizeBtn;
    var chatEl, earlierBtn, emptyEl, emptyTitle, emptyHint;
    let shownOffset=0;
    let steering,steerTo,steerButton,steerTip,lanes=[];
    const recipients=new WeakMap();
    var composer, taskForm, statusEl, textarea, backendSel, effortSel, stopBtn, sendBtn;
    let usageWrap,usageBadge,usageDetail,usageData=null;
    var attachBtn, pinnedEl, pinnedSig = null;
    var newMenu, newChatBtn, newAgentBtn;
    var historyEl, historySearch, historyList, filterBtns = {}, historyCloseBtn;
    var actionMenu,contextMenu;
    var created = [];

    /* per-render state */
    var lastSession = null;
    var renderSessionId = null;
    var msgNodes = [];
    let progress, phaseLabel, elapsed, ticking;
    var busyCount = 0;

    /* popover / rename state */
    var newOpen = false, historyOpen = false, actionsOpen = false;
    var historyAnchor = null, actionAnchor = null, actionId = null;
    var historyFilter = 'all';
    var historySig = null;

    var renameState = null;
    var renameFocusPending = false;
    var renameCancelPointer = false;

    /* helpers */
    function el(tag, cls, txt) {
      var n = doc.createElementNS(XHTML, tag);
      if (cls) n.setAttribute('class', cls);
      if (txt !== undefined && txt !== null) n.textContent = String(txt);
      return n;
    }
    function btn(label, cls) {
      var b = el('button', cls, label);
      if (glyphs[label]) b.prepend(icon(glyphs[label],14));
      b.setAttribute('type', 'button');
      return b;
    }
    function iconBtn(title,name,cls='zs-icon') {
      const b=btn('',cls);
      b.title=title;
      b.setAttribute('aria-label',title);
      b.append(icon(name,name==='send'?19:16));
      return b;
    }
    function add(parent) {
      for (var i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]);
      return parent;
    }
    function show(n, visible) {
      if (!n) return;
      if (visible) n.removeAttribute('hidden'); else n.setAttribute('hidden', '');
    }
    function clearNode(n) {
      while (n.firstChild) n.removeChild(n.firstChild);
    }
    function setText(n, value) {
      var s = value === undefined || value === null ? '' : String(value);
      if (n.textContent !== s) n.textContent = s;
    }
    function act(action, value) { return api.act(action, value); }
    function backendLabel(b) { return b === 'opencode' ? 'OpenCode' : '对话'; }
    function statusClass(s) {
      if (!s) return 'is-none';
      if (s.archived) return 'is-archived';
      if (s.status === 'running') return 'is-running';
      if (s.status === 'error') return 'is-error';
      if (s.status === 'stopped') return 'is-stopped';
      return '';
    }
    function statusLabel(s) {
      if (!s) return '';
      if (s.archived) return '已归档';
      if (s.status === 'running') return '运行中';
      if (s.status === 'error') return '出错';
      if (s.status === 'stopped') return '已停止';
      return '就绪';
    }
    function findSession(id) {
      var st = api.state();
      var list = st && st.project && st.project.sessions || [];
      for (var i = 0; i < list.length; i++) if (list[i] && list[i].id === id) return list[i];
      return null;
    }
    function currentState() { return api.state() || {}; }
    function pageText(p) {
      return (typeof p === 'number' && isFinite(p)) ? '第 ' + (p + 1) + ' 页' : '';
    }
    function sourceLabel(src) {
      var pg = src && pageText(src.pageIndex);
      return '来源 1' + (pg ? ' · ' + pg : '') + ' ↗';
    }

    function menuItem(label, desc, handler, cls) {
      var b = btn('', 'zs-menu-item' + (cls ? ' ' + cls : ''));
      b.setAttribute('role', 'menuitem');
      var span = el('span', null, label);
      if(glyphs[label])span.prepend(icon(glyphs[label],15));
      b.appendChild(span);
      if (desc) {
        var small = el('small', null, desc);
        b.appendChild(small);
      }
      b.addEventListener('click', handler);
      return b;
    }

    function build() {
      styleEl = el('style');
      styleEl.textContent = CSS+S.activityCSS;

      shell = el('div', 'zs-shell');

      /* Header */
      headEl = el('div', 'zs-head');
      var brand = el('div', 'zs-brand');
      markEl = icon('logo',29);
      markEl.setAttribute('aria-hidden', 'true');
      titleEl = el('span', 'zs-title', 'Scholar');
      add(brand, markEl, add(el('div','zs-caption'),el('strong',null,'Scholar'),titleEl));

      var actions = el('div', 'zs-head-actions');
      busyEl = el('span', 'zs-busy');
      busyEl.setAttribute('role', 'status');
      busyEl.setAttribute('aria-live', 'polite');
      show(busyEl, false);
      settingsBtn = iconBtn('设置','settings');
      settingsBtn.title = '设置';
      settingsBtn.setAttribute('aria-label', '设置');
      settingsBtn.addEventListener('click', function () { act('settings'); });
      newBtn = btn('新建', 'zs-new'); newBtn.append(icon('chevron',11));
      newBtn.title = '新建会话';
      newBtn.setAttribute('aria-haspopup', 'menu');
      newBtn.setAttribute('aria-expanded', 'false');
      newBtn.addEventListener('click', function () {
        if (newOpen) closeNew(false); else openNew();
      });
      const collapse=iconBtn('收起侧栏','panel','zs-icon zs-collapse');
      collapse.onclick=()=>act('close');
      add(actions, busyEl, settingsBtn, newBtn, collapse);
      add(headEl, brand, actions);

      /* Session switcher */
      switchRow = el('div', 'zs-switch');
      curBtn = btn('', 'zs-current');
      curBtn.setAttribute('aria-haspopup', 'dialog');
      curBtn.setAttribute('aria-expanded', 'false');
      curDot = el('span', 'zs-dot');
      curDot.setAttribute('aria-hidden', 'true');
      curLabel = el('span', 'zs-cur-label');
      curMeta = el('span', 'zs-cur-meta');
      add(curBtn, curDot, curLabel, curMeta);
      curBtn.addEventListener('click', function () { toggleHistory(curBtn); });

      allBtn = iconBtn('全部会话','history','zs-all'); allBtn.append(el('span'));
      allBtn.title = '显示全部会话';
      allBtn.setAttribute('aria-haspopup', 'dialog');
      allBtn.setAttribute('aria-expanded', 'false');
      allBtn.addEventListener('click', function () { toggleHistory(allBtn); });

      moreBtn = iconBtn('管理当前会话','more','zs-more');
      moreBtn.title = '管理当前会话';
      moreBtn.setAttribute('aria-label', '管理当前会话');
      moreBtn.setAttribute('aria-haspopup', 'menu');
      moreBtn.addEventListener('click', function () {
        if (!lastSession) return;
        openActions(moreBtn, lastSession.id);
      });

      add(switchRow, curBtn, allBtn, moreBtn);

      /* Inline rename row */
      renameRow = el('div', 'zs-rename-row');
      show(renameRow, false);
      var renameLabel = el('span', 'zs-rename-label', '重命名');
      renameInput = el('input', 'zs-rename-input');
      renameInput.setAttribute('type', 'text');
      renameInput.setAttribute('aria-label', '会话名称');
      renameInput.setAttribute('placeholder', '会话名称');
      renameInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          commitRename();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          cancelRename();
        }
      });
      renameInput.addEventListener('blur', function (e) {
        if (!renameState) return;
        if (e && e.relatedTarget && renameRow.contains(e.relatedTarget)) return;
        if (renameCancelPointer) { renameCancelPointer = false; cancelRename(); }
        else commitRename();
      });
      renameOk = btn('确定', 'zs-rename-ok');
      renameOk.addEventListener('click', function () { commitRename(); });
      renameCancel = btn('取消', 'zs-rename-cancel');
      renameCancel.addEventListener('pointerdown', function () { renameCancelPointer = true; });
      renameCancel.addEventListener('click', function () {
        renameCancelPointer = false;
        cancelRename();
      });
      add(renameRow, renameLabel, renameInput, renameOk, renameCancel);

      /* Selection + quick actions */
      contextEl = el('div', 'zs-context');
      selectionEl = el('div', 'zs-selection');
      selText = el('span', 'zs-sel-text');
      selPage = el('span', 'zs-sel-page');
      show(selPage, false);
      clearSelBtn = iconBtn('清除选区','close','zs-clear');
      clearSelBtn.title = '清除选区';
      clearSelBtn.setAttribute('aria-label', '清除选区');
      clearSelBtn.addEventListener('click', function () {
        act('clearSelection');
        render();
      });
      add(selectionEl, icon("quote"), selText, selPage, clearSelBtn);

      var quick = el('div', 'zs-quick');
      translateBtn = btn('翻译', 'zs-quick-btn');
      translateBtn.title = '翻译选中文字';
      translateBtn.addEventListener('click', function () { act('translate'); });
      explainBtn = btn('解释', 'zs-quick-btn');
      explainBtn.title = '解释选中文字';
      explainBtn.addEventListener('click', function () { act('explain'); });
      summarizeBtn = btn('概括', 'zs-quick-btn');
      summarizeBtn.title = '概括所选内容';
      summarizeBtn.addEventListener('click', function () { act('summarize'); });
      const pageBtn = btn('当前页','zs-page');
      pageBtn.title = '把当前页文字放入选区，发送前可移除';
      pageBtn.onclick = () => S.buttonTask(pageBtn,'读取中',()=>act('page'));
      add(quick, translateBtn, explainBtn, summarizeBtn);
      add(contextEl, selectionEl, quick);

      /* Transcript */
      chatEl = el('div', 'zs-chat');
      chatEl.addEventListener("contextmenu",openCopyMenu);
      chatEl.setAttribute('role', 'log');
      chatEl.setAttribute('aria-live', 'polite');
      chatEl.setAttribute('aria-relevant', 'additions text');
      progress=el('div','zs-progress');
      progress.setAttribute("role","status");
      const meter=el('span','zs-meter');
      meter.setAttribute('aria-hidden','true');
      add(meter,el('i'),el('i'),el('i'));
      phaseLabel=el('span','zs-progress-label');
      elapsed=el('span','zs-elapsed');
      elapsed.setAttribute('aria-hidden','true');
      add(progress,meter,phaseLabel,elapsed);
      emptyEl = el('div', 'zs-empty');
      emptyTitle = el('div', 'zs-empty-title');
      emptyHint = el('div', 'zs-empty-hint');
      add(emptyEl, icon('logo',44), emptyTitle, emptyHint);
      const commands=el('div','zs-commands');
      if(library) {
        attachBtn=btn('加入所选','zs-attach');
        const attach=attachBtn;
        attach.title='把当前选中的文献固定为本会话的资料';
        attach.onclick=()=>{act('attach');focusComposer();};
        commands.append(attach);
        pinnedEl=el('div','zs-pinned');
        pinnedEl.hidden=true;

        const grid=el('div','zs-shortcuts');
        for(const [name,label,cmd] of [
          ['search','检索当前文库','检索'],['online','搜索 arXiv','搜索'],
          ['tag','标记所选文献','标记'],['folder','加入已有分类','归类'],['import','导入 arXiv ID','导入'],
          ['effort','统计文库总数','统计']
        ]) {
          const shortcut=iconBtn(label,name);
          if(cmd==="导入"){
            shortcut.onclick=()=>act("arxiv");
            commands.append(shortcut);
            continue;
          }
          if(cmd==='统计'){
            shortcut.onclick=()=>act('count');
            commands.append(shortcut);
            continue;
          }
          shortcut.onclick=()=>act("choice",{kind:name});
          commands.append(shortcut);
          const example=btn(label);
          example.prepend(icon(name));
          example.onclick=shortcut.onclick;
          grid.append(example);
        }
        emptyEl.append(grid);
      }
      earlierBtn=btn('加载更早的消息','zs-tool');
      earlierBtn.style.cssText='margin:0 auto 10px';
      earlierBtn.onclick=async()=>{
        if(!lastSession?.historyOffset || earlierBtn.disabled)return;
        const session=lastSession;
        earlierBtn.disabled=true;
        earlierBtn.textContent="正在读取历史…";
        try{await act("earlier",session);}
        finally{earlierBtn.disabled=false;earlierBtn.textContent="加载更早的消息";}
      };
      chatEl.addEventListener("scroll",()=>{
        if(chatEl.scrollTop<=1 && chatEl.scrollHeight>chatEl.clientHeight && lastSession?.historyOffset)
          earlierBtn.onclick();
      });
      add(chatEl,earlierBtn,emptyEl);

      /* Composer */
      taskForm=el("div","zs-task-form");
      composer = el('div', 'zs-composer');
      statusEl = el('div', 'zs-status');
      statusEl.setAttribute('role', 'status');
      statusEl.setAttribute('aria-live', 'polite');
      textarea = el('textarea', 'zs-input');
      textarea.setAttribute('rows', '3');
      textarea.setAttribute('aria-label', '对话输入');
      textarea.setAttribute('placeholder', '就当前论文提问…');
      textarea.addEventListener('input', function () {
        if(!lanes.length && steering.hidden && textarea.value.trim())recipients.set(lastSession,{id:"chat"});
        act('draft', textarea.value);
        if(!textarea.value.trim() && (!steerTo.value || steerTo.value==="chat" && !recipients.get(lastSession)?.explicit)){
          recipients.delete(lastSession);
          updateComposer(lastSession);
        }
        updateSendDisabled();
      });
      textarea.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
        if(steeringActive()){
          e.preventDefault();steerNow();return;
        }
        if (!canSend()) return;
        e.preventDefault();
        sendNow();
      });
      var composerRow = el('div', 'zs-composer-row');
      backendSel=el('select','zs-backend');
      backendSel.setAttribute('aria-label','对话模式');
      for(const mode of ['chat','opencode']){
        const option=el('option',null,backendLabel(mode));
        option.value=mode;
        backendSel.append(option);
      }
      backendSel.addEventListener('change',()=>{
        act('create',backendSel.value);
        focusComposer();
      });
      var effortWrap = el('label', 'zs-effort');
      add(effortWrap,icon('effort',14),el('span',null,'思考'));
      effortSel = el('select');
      effortSel.setAttribute('aria-label', '思考等级');
      var effortOpts = [['default', '自动'], ['low', '低'], ['medium', '中'], ['high', '高']];
      for (var i = 0; i < effortOpts.length; i++) {
        var o = el('option', null, effortOpts[i][1]);
        o.setAttribute('value', effortOpts[i][0]);
        effortSel.appendChild(o);
      }
      effortSel.addEventListener('change', function () { act('effort', effortSel.value); });
      effortWrap.appendChild(effortSel);
      textarea.title='Enter 发送 · Shift+Enter 换行';
      stopBtn = btn('停止', 'zs-stop');
      stopBtn.title = '停止本轮运行';
      show(stopBtn, false);
      stopBtn.addEventListener('click', function () { act('stop'); });
      sendBtn = iconBtn('发送','send','zs-send zs-primary');
      sendBtn.title = '发送 (Enter)';
      sendBtn.addEventListener('click', function () { sendNow(); });
      const mode=add(el('label','zs-mode'),backendSel,icon('chevron',12));
      const agentBtn=btn("@","zs-agent-picker");
      agentBtn.title="选择 Agent 或命令";
      agentBtn.setAttribute("aria-label",agentBtn.title);
      agentBtn.onclick=()=>{
        closePopups();
        for(const command of S.agents.commands()){
          const prefix="/"+command.name+" ";
          contextMenu.append(menuItem(prefix+" · "+S.agents.label(command.agent),command.hint,()=>{
            closePopups();
            if(command.name==="阅读")focusComposer();
            else act("command",command.name);
          }));
        }
        const rect=agentBtn.getBoundingClientRect();
        placeContextMenu(rect.left,rect.top,true);
      };
      const createTask=iconBtn("创建任务","add","zs-create-task");
      createTask.onclick=()=>{
        closePopups();
        const handler=(title,iconName,fn)=>{
          const item=menuItem(title,"",()=>{closePopups();fn();});
          item.firstChild.prepend(icon(iconName,15));
          contextMenu.append(item);
        };
        handler("全文翻译","translate",()=>act("command","翻译"));
        handler("迁移批注与笔记","migration",()=>act("command","迁移"));
        handler("段落旁注","note",()=>act("command","旁注"));
        if(library){
          handler("批量标记","tag",()=>act("choice",{kind:"tag"}));
          handler("加入分类","folder",()=>act("choice",{kind:"folder"}));
          handler("在 Zotero 核对重复条目","search",()=>act("choice",{kind:"duplicates"}));
        }
        handler("自定义任务与模板","summarize",()=>api.study?.templates());
        const box=createTask.getBoundingClientRect();
        placeContextMenu(box.left,box.top,true);
        contextMenu.firstChild.focus();
      };
      usageBadge=btn("","zs-usage-badge");
      usageDetail=el("div","zs-usage-detail");
      usageDetail.setAttribute("role","tooltip");
      usageWrap=add(el("div","zs-usage"),usageBadge,usageDetail);
      usageWrap.onmouseenter=usageBadge.onfocus=()=>usageWrap.classList.remove("is-dismissed");
      add(composerRow, createTask, mode, agentBtn,library?null:pageBtn, el('span', 'zs-spacer'),usageWrap, effortWrap, stopBtn, sendBtn);
      steerTo=el("select");
      steerTo.setAttribute("aria-label","引导对象");
      steerTo.onchange=()=>{
        if(steerTo.value)recipients.set(lastSession,{id:steerTo.value,explicit:true});
        updateComposer(lastSession);
      };
      steerButton=btn("引导","zs-steer");
      steerButton.onclick=steerNow;
      steerTip=el("span");
      steering=add(el("div","zs-steering"),steerTo,steerTip,steerButton);
      add(composer, statusEl, steering, textarea, composerRow);

      add(shell, headEl, switchRow, renameRow, chatEl, library?commands:contextEl, taskForm, composer);

      if(library)commands.before(pinnedEl);

      /* New-session menu */
      newMenu = el('div', 'zs-pop zs-menu');
      newMenu.setAttribute('role', 'menu');
      newMenu.setAttribute('aria-label', '新建会话');
      show(newMenu, false);
      newChatBtn = menuItem('对话', library?'使用对话模型处理文库任务':'围绕当前论文提问', function () {
        closeNew(false);
        act('create', 'chat');
        render();
        focusComposer();
      });
      newAgentBtn = menuItem('OpenCode', library?'插件托管 · 文库助手':'插件托管 · 阅读对话', function () {
        closeNew(false);
        act('create', 'opencode');
        render();
        focusComposer();
      });
      add(newMenu, newChatBtn, newAgentBtn);

      /* All-sessions popover */
      historyEl = el('div', 'zs-pop zs-history');
      historyEl.setAttribute('role', 'dialog');
      historyEl.setAttribute('aria-label', '会话列表');
      show(historyEl, false);
      var histHead = el('div', 'zs-hist-head');
      histHead.appendChild(el('span', null, '会话'));
      historyCloseBtn = iconBtn('关闭会话列表','close','zs-hist-close');
      historyCloseBtn.title = '关闭会话列表';
      historyCloseBtn.setAttribute('aria-label', '关闭会话列表');
      historyCloseBtn.addEventListener('click', function () { closeHistory(true); });
      histHead.appendChild(historyCloseBtn);
      historySearch = el('input', 'zs-history-search');
      historySearch.setAttribute('type', 'search');
      historySearch.setAttribute('placeholder', '搜索会话…');
      historySearch.setAttribute('aria-label', '搜索会话');
      historySearch.addEventListener('input', function () {
        historySig = null;
        renderHistoryList();
      });
      var filters = el('div', 'zs-filters');
      var filterDefs = [['all', '全部'], ['running', '运行中'], ['tasks', '任务'], ['archived', '已归档']];
      for (var f = 0; f < filterDefs.length; f++) {
        (function (key) {
          var b = btn(filterDefs[f][1], 'zs-filter');
          b.setAttribute('aria-pressed', key === historyFilter ? 'true' : 'false');
          b.addEventListener('click', function () {
            historyFilter = key;
            historySig = null;
            updateFilters();
            renderHistoryList();
          });
          filterBtns[key] = b;
          filters.appendChild(b);
        })(filterDefs[f][0]);
      }
      historyList = el('div', 'zs-hist-list');
      add(historyEl, histHead, historySearch, filters, historyList);

      /* Action menu */
      actionMenu = el('div', 'zs-pop zs-menu');
      actionMenu.setAttribute('role', 'menu');
      actionMenu.setAttribute('aria-label', '会话管理');
      show(actionMenu, false);
      contextMenu=el("div","zs-pop zs-menu zs-actions-menu");
      contextMenu.setAttribute("role","menu");
      show(contextMenu,false);

      if (root.classList) root.classList.add('zs-ui');
      add(root, styleEl, shell, newMenu, historyEl, actionMenu,contextMenu);
      created = [styleEl, shell, newMenu, historyEl, actionMenu,contextMenu];

      doc.addEventListener('pointerdown', onDocPointerDown, true);
      doc.addEventListener('keydown', onDocKeyDown, true);
    }

    function focusComposer() {
      if (textarea && !textarea.disabled) textarea.focus();
    }

    function render() {
      if (destroyed) return;
      var st = api.state() || {};
      var title = typeof st.title === 'string' ? st.title : '';
      var project = st.project || {};
      var sessions = Array.isArray(project.sessions) ? project.sessions : [];
      var session = st.session || null;
      var selection = st.selection || null;
      busyCount = typeof st.busyCount === 'number' ? st.busyCount : 0;
      lastSession = session;

      setText(titleEl, title || 'Scholar');
      titleEl.title = title || 'Scholar';
      if (busyCount > 0) {
        setText(busyEl, busyCount + ' 个任务');
        show(busyEl, true);
      } else {
        show(busyEl, false);
      }

      if (renameState) {
        var exists = false;
        for (var r = 0; r < sessions.length; r++) {
          if (sessions[r] && sessions[r].id === renameState.id) { exists = true; break; }
        }
        if (!exists) renameState = null;
      }
      show(switchRow, !renameState && (sessions.length>0 || st.hasTasks));
      show(moreBtn, !session.pending);
      show(newBtn, !session.pending || session.taskView);
      show(renameRow, !!renameState);
      if (renameState && renameFocusPending) {
        renameFocusPending = false;
        renameInput.focus();
        if (renameInput.select) renameInput.select();
      }

      setText(curLabel, !sessions.length && st.hasTasks && !session.taskView ? "项目任务" : session.title || '未命名会话');
      setText(curMeta, session.pending ? '' : backendLabel(session.backend));
      curBtn.title = session.title + ' · 打开会话列表';
      curBtn.setAttribute('aria-label', curBtn.title);
      curDot.setAttribute('class', 'zs-dot ' + statusClass(session));
      show(curDot,!session.pending);
      moreBtn.setAttribute('aria-label', '管理会话 ' + session.title);
      setText(allBtn.lastChild,!sessions.length && st.hasTasks ? "任务" : sessions.length);
      allBtn.title = !sessions.length && st.hasTasks ? '查看项目任务' : '显示全部 ' + sessions.length + ' 个会话';
      allBtn.setAttribute('aria-expanded', historyOpen ? 'true' : 'false');
      curBtn.setAttribute('aria-expanded', historyOpen ? 'true' : 'false');
      newBtn.setAttribute('aria-expanded', newOpen ? 'true' : 'false');

      updateSelection(selection, session);

      var switched = renderSessionId !== (session ? session.id : null);
      if(switched)root.querySelector(".zs-template-sheet")?.remove();
      var chatTop = chatEl.scrollTop;
      var chatStick = (chatEl.scrollHeight - chatEl.scrollTop - chatEl.clientHeight) < 56;
      renderSessionId = session ? session.id : null;
      const offset=session?.historyOffset || 0;
      const expanded=!switched && offset<shownOffset;
      const previousHeight=chatEl.scrollHeight;
      show(earlierBtn,!!offset);
      updateTranscript(session, switched || expanded);
      shownOffset=offset;
      updateProgress(st);
      if (switched) chatEl.scrollTop = chatEl.scrollHeight;
      else if (expanded) chatEl.scrollTop = chatTop + chatEl.scrollHeight - previousHeight;
      else if (chatStick) chatEl.scrollTop = chatEl.scrollHeight;
      else chatEl.scrollTop = chatTop;

      updateComposer(session);

      if (newOpen) positionPop(newMenu, newBtn, 'right');
      if (historyOpen) {
        positionHistory();
        updateFilters();
        renderHistoryList();
      }
      if (actionsOpen) renderActionMenu();
    }

    function updateSelection(selection, session) {
      var has = !!(selection && typeof selection === 'object');
      show(contextEl, has);
      if (has) {
        var full = typeof selection.text === 'string' ? selection.text : '';
        var clipped = full.length > 140 ? full.slice(0, 140) + '…' : full;
        setText(selText, clipped || '（空选区）');
        selText.title = full;
        var pg = pageText(selection.pageIndex);
        setText(selPage, pg);
        show(selPage, !!pg);
      }
      var blocked = !session || !!session.archived || session.status === 'running';
      translateBtn.disabled = blocked || !has;
      explainBtn.disabled = blocked || !has;
      summarizeBtn.disabled = blocked || !has;
    }

    function clearMessageNodes() {
      for (var i = 0; i < msgNodes.length; i++) {
        if (msgNodes[i].root.parentNode) msgNodes[i].root.parentNode.removeChild(msgNodes[i].root);
      }
      msgNodes = [];
    }

    let optionForm;
    function updateTranscript(session, switched) {
      var msgs = session && Array.isArray(session.messages) ? session.messages : [];
      const delivered=new Set();
      for(const msg of msgs){
        for(const owner of [msg,msg.study,...(msg.study?.activity || [])]){
          for(const item of owner?.timeline || [])
            if(item.type==="guidance" && item.guideId)delivered.add(item.guideId);
        }
      }
      // A stage retry can remove generated turns before another task receipt.
      if (switched || msgNodes.some((node,i)=>node.receipt && msgs[i]!==node.receipt)) clearMessageNodes();
      if(msgs.length < msgNodes.length){
        const remaining=new Set(msgs);
        msgNodes=msgNodes.filter(node=>{
          if(!node.receipt || remaining.has(node.receipt))return true;
          node.root.remove();
          return false;
        });
      }
      for (var i = msgNodes.length - 1; i >= msgs.length; i--) {
        if (msgNodes[i].root.parentNode) msgNodes[i].root.parentNode.removeChild(msgNodes[i].root);
        msgNodes.splice(i, 1);
      }
      for (var j = 0; j < msgs.length; j++) {
        var m = msgs[j] || {};
        var node = msgNodes[j];
        const taskReceipt=m.study && !m.choice;
        if (!node) {
          node = taskReceipt || m.arxiv?{root:el("article","zs-study-message"),index:j,receipt:m}:createMsgNode(j);
          msgNodes.push(node);
          chatEl.appendChild(node.root);
        }
        node.index=j;
        if(m.arxiv)S.arxivCard.receipt(node.root,m,session,api);
        else if(!taskReceipt){
          show(node.root,!delivered.has(m.guide?.id));
          updateMsgNode(node, m, session ? session.backend : 'chat');
        }
      }
      const plan=session.arxivPlan || session.choicePlan;
      updateEmpty(session, msgs.length || !!plan);
      api.study?.sync(session,msgNodes);
      if(optionForm?.plan!==plan){
        optionForm?.remove();
        optionForm=plan && (session.arxivPlan?S.arxivCard:S.choiceCards).form(doc,session,api);
      }
      if(optionForm && taskForm.lastChild!==optionForm)taskForm.append(optionForm);
    }

    function stopClock(){
      if(ticking)doc.defaultView.clearInterval(ticking.id);
      ticking=null;
      progress.remove();
    }
    function updateProgress(st){
      const last=msgNodes.findLast(n=>n.text && st.session?.messages[n.index]?.partial);
      if(!last || st.session?.status!=='running' || !st.startedAt){stopClock();return;}
      if(ticking?.start!==st.startedAt || progress.parentNode!==last.root){
        stopClock();
        last.text.after(progress);
        const start=st.startedAt;
        const tick=()=>setText(elapsed,Math.max(0,Math.floor((Date.now()-start)/1000))+' 秒');
        tick();
        ticking={start,id:doc.defaultView.setInterval(tick,1000)};
      }
      setText(phaseLabel,st.progress || '思考中');
    }

    function createMsgNode(index) {
      var r = el('article', 'zs-msg');
      var role = el('div', 'zs-role');
      var txt = el('div', 'zs-text');
      var tools = el('div', 'zs-tools');

      var copyB = btn('复制', 'zs-tool');
      copyB.title = '复制这条消息';
      copyB.addEventListener('click', function () { copyText(copyB,messageAt(node.index)?.text); });
      var forkB = btn('分叉', 'zs-tool');
      forkB.title = '从这条消息开始分叉';
      forkB.addEventListener('click', function () { act('fork', node.index); });
      var noteB = btn('保存为笔记', 'zs-tool');
      noteB.title = '把这条消息保存为笔记';
      noteB.addEventListener('click', function () { act('note', node.index); });
      var sourceB = btn('', 'zs-source');
      sourceB.title = '在阅读器中定位来源';
      sourceB.setAttribute('aria-label', '定位来源');
      show(sourceB, false);
      sourceB.onclick=()=>S.buttonTask(sourceB,'定位中',()=>sourceMessage(node.index));
      const excerpt=el('div','zs-excerpt');
      const retry=btn("重新回答","zs-tool zs-retry");
      retry.onclick=()=>act("retry",{index:node.index,sessionID:renderSessionId});
      const past=el("details","zs-past");
      const fix=btn("检查接入点","zs-tool");
      fix.prepend(icon("settings",13));
      add(tools, copyB, forkB, noteB,retry,fix);
      const tasks=el('div','zs-child-tasks');
      const catalog=el('div','zs-results');
      const trace=el('details','zs-trace');
      trace.append(el('summary'),el('div'));
      const steps=el('div','zs-steps');
      const changes=el('div','zs-changes');
      add(r, role, excerpt, steps, trace, txt, changes, tasks, catalog, tools,past);
      const node={ root: r, excerpt, steps, trace, changes, tasks, catalog,index, retry,past,role: role, text: txt, tools: tools, source: sourceB, lastText: null, lastSource: null, taskRefs: [] };
      return node;
    }

    function updateChanges(node,m){
      const cards=m.partial || m.failed ? null : m.changes;
      show(node.changes,!!cards?.length);
      const resolvedTasks=[];
      for(const ref of m.childTasks || []){
        const session=findSession(ref.sessionId);
        const message=session?.messages.find(x=>x.study?.id===ref.job);
        if(message && !session.archived)resolvedTasks.push({session,message,title:ref.title || session.title});
      }
      if(node.taskRefs.length!==resolvedTasks.length ||
          resolvedTasks.some(({message,title},i)=>node.taskRefs[i].message!==message || node.taskRefs[i].title!==title)){
        node.taskRefs=resolvedTasks;
        clearNode(node.tasks);
        for(const item of resolvedTasks){
          const b=btn('','zs-result zs-open-study');
          b.append(S.icon(doc,"page",14),el('span',null,'查看任务 · '+item.title));
          b.title=item.title;
          b.onclick=()=>act("openStudy",item);
          node.tasks.append(b);
        }
      }
      show(node.tasks,!!resolvedTasks.length);
      if(!cards?.length){node.cardKey=null;return;}
      const sig=JSON.stringify(cards.map(c=>[c.status,c.error]));
      if(node.cards===cards && node.cardKey===sig)return;
      node.cards=cards;
      node.cardKey=sig;
      clearNode(node.changes);
      const sessionID=renderSessionId;
      cards.forEach((card,which)=>{
        const live=S.changeAvailable(card);
        const label={pending:live?'待确认':'历史草稿',saving:live?'保存中':'请核对结果',
          applied:'已保存',dismissed:'已忽略',undone:'已撤销'}[card.status];
        const box=el('section','zs-change');
        const head=add(el('div','zs-change-head'),icon(card.action==='comment'?'quote':'note',16),
          el('span',null,card.label),el('span','zs-target',label));
        const where=add(el('div','zs-where'),el('strong',null,card.title),el('span',null,card.location));
        const lines=el('div','zs-content');
        if(card.before)lines.append(el('div','zs-old',card.before));
        let text=card.text;
        for(const src of card.sources || [])text=text.replaceAll(src.token,()=> '〔'+src.label+'〕');
        lines.append(el('div',null,text));
        add(box,head,where,lines);
        if(card.error)box.append(el('div','zs-warn',card.error));
        const actions=el('div','zs-actions');
        function button(label,action,primary=false){
          const b=btn(label,primary?'zs-accept':'zs-dismiss');
          const decide=()=>act('change',{index:node.index,which,card,action,sessionID});
          b.onclick=action==='open'?()=>S.buttonTask(b,'打开中',decide):decide;
          actions.append(b);
          return b;
        }
        if(live && card.status==='pending'){
          button(card.reply?'取消':'忽略','dismiss');
          if(card.reply)button('保存并打开','applyOpen').classList.add('zs-apply-open');
          button(card.error?'重试':'确认写入','apply',true).prepend(icon('check',13));
        }else if(live && card.status==='applied'){
          button(card.action==='create'?'移入回收站':'撤销','undo').prepend(icon('restore',13));
          button(card.action==='comment'?'查看批注':Zotero.BetterNotes?.hooks?.onOpenNote?'用 Better Notes 打开':'打开笔记','open',true);
        }else if(!live && ['pending','applied','saving'].includes(card.status)){
          const copy=btn('复制草稿','zs-dismiss');
          copy.onclick=()=>copyText(copy,text);
          actions.append(copy);
        }
        if(actions.childElementCount)box.append(actions);
        node.changes.append(box);
      });
    }

    function updateMsgNode(node, m, backend) {
      updateChanges(node,m);
      var isUser = m.role === 'user';
      var cls = 'zs-msg' + (isUser ? ' is-user' : '')+(m.guide?' is-guidance':'');
      if(["interrupted","missed"].includes(m.guide?.state))cls+=' is-unsent';
      if(m.choice)cls+=' zs-choice-receipt';
      if (node.root.getAttribute('class') !== cls) node.root.setAttribute('class', cls);
      var role = isUser ? '你' : m.local ? '文库助手' : (backend === 'opencode' ? 'OpenCode' : 'Scholar');
      if (!node.role.childNodes.length) {
        node.roleLabel=el('span');
        node.duration=el('span','zs-elapsed');
        add(node.role,icon(m.choice?.kind==='count'?'effort':m.choice?.kind || (m.translation?'translate':isUser?'chat':'logo'),17),node.roleLabel,node.duration);
      }
      setText(node.roleLabel,m.translation?'快译':S.agents?.label(m.agent) || role);
      if(m.repairRound){
        setText(node.roleLabel,"排版修复 · 第 "+m.repairRound+" 轮"+(m.partial?" · 进行中":""));
        if(!node.parentTask){
          node.parentTask=btn("翻译任务","zs-tool zs-parent-task");
          node.parentTask.prepend(icon("arrow",13));
          node.childLog=btn("收起记录","zs-tool zs-child-log");
          node.childLog.onclick=()=>{
            node.steps.hidden=!node.steps.hidden;
            node.childLog.setAttribute("aria-expanded",String(!node.steps.hidden));
            setText(node.childLog,node.steps.hidden?"展开记录":"收起记录");
          };
          node.childLog.setAttribute("aria-expanded","true");
          node.role.append(node.childLog,node.parentTask);
          node.outcome=el("small","zs-task-note");
          node.text.after(node.outcome);
        }
        const parent=lastSession.messages.find(row=>row.study?.id===m.parentTask);
        show(node.parentTask,!!parent && !lastSession.archived);
        node.parentTask.onclick=()=>act("openStudy",{session:lastSession,message:parent});
        show(node.childLog,!!(m.timeline?.length || m.steps?.length));
        show(node.outcome,!!m.repairSummary);
        setText(node.outcome,m.repairSummary || "");
      }else if(node.parentTask){
        show(node.parentTask,false);show(node.childLog,false);show(node.outcome,false);
        node.steps.hidden=false;
      }
      if(m.choice){
        const c=m.choice;
        const status={running:"进行中",done:"已完成",error:"未完成"}[c.status];
        setText(node.roleLabel,c.title+" · "+status);
        if(!node.summary){
          node.summary=el("small");
          node.role.after(node.summary);
          node.stopSearch=btn("停止");
          node.role.append(node.stopSearch);
        }
        setText(node.summary,"用户选择 · "+c.value+(c.targets?" · "+c.targets.length+" 篇":""));
        show(node.stopSearch,c.kind==="online" && c.status==="running");
        node.stopSearch.onclick=()=>S.choiceCards.stop(c);
        if(!node.undo){
          node.undo=btn("预览撤销","zs-proposal zs-undo-catalog");
          node.role.append(node.undo);
        }
        node.undo.onclick=()=>act("undoCatalog",m);
        show(node.undo,!!c.undo?.rows?.length && c.status!=="running" && !lastSession.archived);
      }
      if(m.guide){
        const state=S.guidance.stateLabels[m.guide.state] || S.guidance.stateLabels.interrupted;
        setText(node.roleLabel,"引导 "+m.guide.name+" · "+state);
        if(!node.cancelGuide){
          node.cancelGuide=btn("撤回");
          node.role.append(node.cancelGuide);
        }
        node.cancelGuide.onclick=()=>act("unsteer",m);
        if(!node.restoreGuide){
          node.restoreGuide=btn("填回输入框");
          node.role.append(node.restoreGuide);
        }
        node.restoreGuide.onclick=()=>{
          if(lastSession.archived || messageAt(node.index)!==m)return;
          const draft=textarea.value.trim();
          if(draft!==m.text)textarea.value=(draft?draft+"\n":"")+m.text;
          act("draft",textarea.value);
          updateSendDisabled();focusComposer();
        };
      }
      show(node.cancelGuide,["queued","deferred"].includes(m.guide?.state));
      show(node.restoreGuide,!lastSession.archived && ["missed","interrupted"].includes(m.guide?.state));
      const timed=!isUser && !m.partial && !m.local && Number.isFinite(m.durationMs);
      show(node.duration,timed);
      const timeline=!!m.timeline?.length;
      const steps=!!m.steps || !!m.toolEvents || m.partial;
      if(timeline)S.renderTimeline(node.steps,m.timeline);
      else S.renderSteps(node.steps,m.steps,steps?m.trace:[],m.toolEvents);
      show(node.trace,!timeline && !steps && !!m.trace?.length);
      if(!timeline && !steps && m.trace?.length){
        setText(node.trace.firstChild,(m.changes?.length?'操作记录 · ':'查阅记录 · ')+m.trace.length);
        setText(node.trace.lastChild,m.trace.join('\n'));
      }
      if(timed)setText(node.duration,'· 用时 '+(m.durationMs<100?'< 0.1':(m.durationMs/1000).toFixed(1))+' 秒');
      const links=[...new Set((m.toolEvents || []).map(e=>e.translationSession).filter(Boolean))]
        .map(findSession).filter(s=>s && !s.archived);
      const linkKey=JSON.stringify(links.map(s=>[s.id,s.title]));
      if(node.links!==linkKey || node.results!==m.results || node.plan!==m.proposal || node.done!==m.proposal?.done){
        node.links=linkKey;
        const plan=m.proposal;
        node.results=m.results;node.plan=plan;node.done=plan?.done;
        clearNode(node.catalog);
        const sessionID=renderSessionId;
        const choose=choice=>act('catalog',{index:node.index,choice,sessionID});
        for(const s of links){
          const b=btn('','zs-result zs-open-translation');
          add(b,add(el('span',null,'打开翻译会话'),el('small',null,s.title)),icon('arrow'));
          b.onclick=()=>act('select',s.id);
          node.catalog.append(b);
        }
        (m.results || []).forEach((item,i)=>{
          const b=btn('','zs-result');
          b.title=(item.id?'导入选项 · ':'定位文献 · ')+item.title;
          const text=el('span',null,item.title);
          if(item.meta)text.append(el('small',null,item.meta));
          add(b,text,icon(item.id?'import':'arrow'));
          b.onclick=item.id?()=>act("arxiv",item.id):()=>S.buttonTask(b,'正在定位文献',()=>choose(i));
          node.catalog.append(b);
        });
        if(plan){
          const b=btn(plan.done || (plan.kind==='online'?'确认搜索':'预览变更'),'zs-proposal');
          b.disabled=!!plan.done;
          b.prepend(icon(plan.done?'check':plan.kind==='online'?'online':plan.kind));
          b.onclick=()=>choose(-1);
          node.catalog.append(b);
        }
      }
      var text = typeof m.text === 'string' ? m.text : '';
      // Older generated repair prompts omitted page numbers. Preserve their
      // stored content and show the occurrence count without inventing pages.
      if(isUser && m.local && m.agent==="repair" && m.editionRef){
        const rows=[];
        for(const line of text.split("\n")){
          const last=rows.at(-1);
          if(line && last?.line===line)last.count++;
          else rows.push({line,count:1});
        }
        text=rows.map(r=>r.line+(r.count>1?" × "+r.count:"")).join("\n");
      }
      if (node.lastText !== text || node.lastCitations!==m.citations) {
        node.lastCitations=m.citations;
        if(!isUser && m.citations){
          clearNode(node.text);
          for(const piece of text.split(/(\[[A-Z0-9]{8}:\d+\])/)){
            const ref=Object.hasOwn(m.citations,piece) && m.citations[piece];
            if(!ref){node.text.append(piece);continue;}
            const b=btn('第 '+(ref.pageIndex+1)+' 页','zs-source');
            b.title=ref.title;
            b.onclick=()=>S.buttonTask(b,'定位中',()=>act('citation',ref));
            node.text.append(b);
          }
        } else node.text.textContent = text;
        if (!isUser && m.source) node.text.appendChild(node.source);
        node.lastText = text;
      }
      var src = m.source || null;
      show(node.tools,!!text && !m.partial && m.choice?.status!=="running");
      show(node.tools.children[1], !isUser && !m.partial && !m.failed);
      show(node.tools.children[2], !library && !m.choice && !m.partial && !m.failed &&
        !m.changes?.some(c=>!c.reply || S.changeAvailable(c)));
      if(m.revisionRef && S.revisions){
        const info=lastSession.messages.find(n=>n.study?.id===m.revisionRef.id)?.study;
        const version=info && S.revisions.list(info).find(r=>r.edition===m.revisionRef.edition);
        if(!node.revision){
          node.revision=btn("","zs-tool");
          node.tools.append(node.revision);
        }
        show(node.revision,!!version);
        if(version){
          setText(node.revision,"打开 V"+version.number);
          node.revision.onclick=()=>S.buttonTask(node.revision,"打开中",()=>S.revisions.open(info,version))
            .catch(e=>S.alert(doc.defaultView,e.message));
        }
      }else show(node.revision,false);
      const question=lastSession.messages[node.index-1];
      const canRetry=!isUser && !m.local && question?.role==="user" &&
        (!question.local || S.guidance?.retryable(question,m)) && (!m.partial || m.failed);
      show(node.retry,canRetry);
      const fix=node.tools.children[4];
      show(fix,canRetry && !!m.authRole);
      fix.onclick=()=>act("settings",m.authRole);
      if(canRetry){
        const label=m.failed?"重试":"重新回答";
        if(node.retry.textContent!==label || !node.retry.firstElementChild)
          node.retry.replaceChildren(icon("refresh",13),label);
        node.retry.disabled=lastSession.status==="running" || lastSession.archived;
        node.retry.title=lastSession.messages.slice(node.index+1).some(a=>!a.study)?
          "从这条问题分叉并重新回答，后续对话保留在原会话":m.failed?"使用原问题和原选段重试":"保留原回答，按当前配置重新生成";
      }
      show(node.past,!!m.past?.length);
      if(node.previous!==m.past){
        node.previous=m.past;node.past.open=false;
        node.past.replaceChildren(el("summary",null,"之前的回答 · "+(m.past?.length || 0)),
          ...(m.past || []).map(text=>el("p",null,text)));
      }
      show(node.source, !isUser && !!src && !!text);
      show(node.excerpt, isUser && !!src);
      if (isUser && src) {
        node.excerpt.title=src.text;
        node.excerpt.textContent=src.text.length > 155 ? src.text.slice(0,155)+'…' : src.text;
      }
      if (src) {
        var label = sourceLabel(src);
        if (node.lastSource !== label) {
          setText(node.source, label); node.source.title=src.text;
          node.lastSource = label;
        }
      }
    }

    function updateEmpty(session, count) {
      if (count > 0) {
        show(emptyEl, false);
        return;
      }
      emptyEl.toggleAttribute("data-welcome", !session.archived && session.status !== "running");
      show(emptyEl, true);
      if (session.archived) {
        setText(emptyTitle, '会话已归档');
        setText(emptyHint, '在上方「全部」中恢复此会话后可以继续发送。');
        return;
      }
      if (session.status === 'running') {
        setText(emptyTitle, '正在处理');
        setText(emptyHint, '本轮结束后可以继续发送。');
        return;
      }
      const agent=session.backend==='opencode';
      setText(emptyTitle,library?'想找什么文献？':currentState().selection?'想了解这段话的什么内容？':'想了解这篇论文的什么内容？');
      setText(emptyHint, library
        ? agent?'可以搜正文、查笔记，或整理选中的文献。':'可以检索题录、添加标签，或整理分类。'
        : agent?'可以直接问全文，也可以划选一句话追问。'
        : currentState().selection?'直接提问，或选择翻译、解释和概括。':'划选文字或加入当前页，切换到 OpenCode 可以查阅全文。');
    }

    function updateSteerTip(){
      const lane=lanes.find(l=>l.id===steerTo.value);
      const tip=steerTo.value==="chat"?"发送普通提问":lane?{tool:"随下一次工具结果发送",follow:"当前回答结束后续问",batch:"仅影响后续批次",defer:"下一次调用模型时送达"}[lane.mode]:"原任务结束，请选择目标";
      steerTo.title=lane?.name || tip;
      setText(steerTip,lane?.pending?"排队中 · "+lane.pending+" 条":tip);
      steerButton.title=tip;
    }
    function steerNow(){
      const text=textarea.value.trim();
      if(!text || !steerTo.value || steerTo.value==="chat")return;
      act("steer",{id:steerTo.value,text});
      textarea.focus();
    }
    function renderPinned(session) {
      if (!pinnedEl) return;
      const papers = Array.isArray(session && session.papers) ? session.papers : [];
      const disabled = !!(session && (session.status === 'running' || session.archived));
      if (attachBtn) attachBtn.disabled = disabled;
      const sig = (disabled ? '1|' : '0|') + papers.map(p => [p && p.key, p && p.title, p && p.noPDF ? 1 : 0].join('\u0001')).join('\u0002');
      if (pinnedSig === sig) return;
      pinnedSig = sig;
      pinnedEl.replaceChildren();
      pinnedEl.hidden = !papers.length;
      if (!papers.length) return;
      const head = el('div','zs-pinned-head');
      head.style.display='flex'; head.style.alignItems='center'; head.style.gap='6px';
      head.append(el('span','zs-pinned-count','已固定 '+papers.length+' 篇'));
      const clear = el('button','zs-pinned-clear','清空');
      clear.type='button';
      clear.disabled=disabled;
      clear.title='清空已加入的文献';
      clear.setAttribute('aria-label','清空已加入的文献');
      clear.onclick=()=>act('unpin',null);
      head.append(clear);
      const list = el('div','zs-pinned-list');
      list.style.maxHeight='110px'; list.style.overflowY='auto';
      for (const p of papers) {
        const row = el('div','zs-pinned-row');
        row.style.display='flex'; row.style.alignItems='center'; row.style.gap='6px';
        const title = el('span','zs-pinned-title',(p && (p.title || p.key)) || '');
        title.style.flex='1'; title.style.minWidth='0'; title.style.overflow='hidden';
        title.style.textOverflow='ellipsis'; title.style.whiteSpace='nowrap';
        row.append(title);
        if (p && p.noPDF) row.append(el('span','zs-pinned-badge','仅题录'));
        const remove = el('button','zs-pinned-remove');
        remove.type='button';
        remove.disabled=disabled;
        remove.title='移除 '+((p && (p.title || p.key)) || '');
        remove.setAttribute('aria-label',remove.title);
        remove.append(icon('close',14));
        remove.onclick=()=>act('unpin',p && p.key);
        row.append(remove);
        list.append(row);
      }
      const hint = el('div','zs-pinned-hint','更改范围后从新上下文提问');
      pinnedEl.append(head,list,hint);
    }
    function updateUsage(usage,session) {
      const extras=S.memory?.describe(session) || [];
      const key=JSON.stringify([usage,extras]);
      if(key===usageData)return;
      usageData=key;
      const info=S.usage?.describe(usage);
      show(usageWrap,!!info);
      if(!info)return;
      info.lines.push(...extras);
      setText(usageBadge,info.badge);
      usageBadge.setAttribute("aria-label",info.lines.map(row=>row.slice(0,2).join(" ")).join("，"));
      clearNode(usageDetail);
      for(const [name,value,style] of info.lines){
        usageDetail.append(add(el("div",style && "zs-usage-"+style),el("span",null,name),el("span",null,value)));
      }
    }
    function updateComposer(session) {
      updateUsage(session.usage,session);
      lanes=S.guidance?.choices(session) || [];
      const task=api.study?.taskId?.();
      if(task)lanes.sort((a,b)=>Number(b.jobId===task)-Number(a.jobId===task));
      const selected=recipients.get(session);
      const writing=!!session.draft?.trim();
      const chat=selected?.id==="chat" && session.status!=="running" && (writing || selected.explicit);
      const preferred=selected?.explicit || writing?null:lanes.find(l=>l.jobId===task && task);
      const id=chat?"chat":preferred?.id || (lanes.length?S.guidance.recipient(lanes,selected?.id,session.draft,selected?.explicit):"");
      const stale=!!(writing && !id && selected?.id);
      if(id && id!==selected?.id)recipients.set(session,{id});
      else if(!id && !writing)recipients.delete(session);
      show(steering,(lanes.length || stale) && !session.archived);
      show(steerButton,session.status==="running");
      const sig=lanes.map(l=>l.id).join(",")+"|"+id+"|"+session.status+"|"+stale;
      if(steerTo._signature!==sig){
        steerTo._signature=sig;steerTo.replaceChildren();
        if(!id && (lanes.length || stale)){
          const option=el("option","","选择 Agent");
          option.value="";option.disabled=true;steerTo.append(option);
        }
        if(lastSession.status!=="running"){
          const normal=el("option","","普通提问");
          normal.value="chat";steerTo.append(normal);
        }
        for(const lane of lanes){
          const option=el("option","","引导 · "+lane.name);
          option.value=lane.id;steerTo.append(option);
        }
        steerTo.value=id;
      }
      updateSteerTip();
      var draft = session && typeof session.draft === 'string' ? session.draft : '';
      if (textarea.value !== draft) textarea.value = draft;
      show(backendSel.parentElement,!!session.pending && !session.taskView);
      renderPinned(session);
      backendSel.value=session.backend;
      var canChat = !session.archived;
      textarea.disabled = !canChat;
      effortSel.disabled = !canChat;
      var effort = session && session.effort;
      if (effort !== 'low' && effort !== 'medium' && effort !== 'high') effort = 'default';
      effortSel.value = effort;

      statusEl.setAttribute('class', 'zs-status');
      composer.setAttribute('class', 'zs-composer');
      if (session.archived) {
        setText(statusEl, '已归档 · 可在会话列表中恢复');
        statusEl.setAttribute('class', 'zs-status is-warn');
      } else if (session.status === 'running') {
        setText(statusEl, '可切换会话，任务将在后台继续');
        statusEl.setAttribute('class', 'zs-status is-running');
      } else if (session.status === 'error') {
        setText(statusEl, '请求未完成，可在消息下方重试');
        statusEl.setAttribute('class', 'zs-status is-error');
        composer.setAttribute('class', 'zs-composer has-error');
      } else if (session.status === 'stopped') {
        setText(statusEl, '已停止 · 可重新发送');
        statusEl.setAttribute('class', 'zs-status is-warn');
      } else {
        setText(statusEl,'');
      }

      show(stopBtn, !!(session && session.status === 'running'));
      show(sendBtn,session.status!=="running" || !lanes.length);
      var ph = steeringActive()?"输入补充要求，Enter 引导…":session.archived ? '会话已归档'
          : session.messages.findLast(m=>m.study)?.study.kind==="migration" ? '追问迁移结果，或发送「确认迁移」…'
          : session.messages.some(m=>m.study?.kind==="full") ? '追问译文，或输入「/修复 具体要求」…'
          : library ? '检索文献、添加标签或整理分类…' : session.backend === 'opencode' ? '向 OpenCode 提问…'
            : '就当前论文提问…';
      if (textarea.getAttribute('placeholder') !== ph) textarea.setAttribute('placeholder', ph);
      updateSendDisabled();
    }

    function canSend() {
      var s = lastSession;
      return !!(s && !s.archived && s.status !== 'running' && textarea.value.trim());
    }
    function steeringActive(){
      return !steering.hidden && steerTo.value!=="chat";
    }

    function updateSendDisabled() {
      sendBtn.disabled = !canSend() || (steeringActive() && !steerTo.value);
      sendBtn.title=steeringActive()?"引导选定任务":"发送普通提问";
      if(steerButton)steerButton.disabled=!steerTo.value || steerTo.value==="chat" || !textarea.value.trim();
    }

    function sendNow() {
      if (!canSend()) return;
      if(steeringActive())return steerNow();
      var text = textarea.value.trim();
      if (!text) return;
      act('send', text);
      textarea.value = currentState().session?.draft || "";
      updateSendDisabled();
      if (!textarea.disabled) textarea.focus();
    }

    function messageAt(index) {
      var st = api.state() || {};
      var s = st.session;
      if (!s || !Array.isArray(s.messages)) return null;
      return s.messages[index] || null;
    }

    async function copyText(button,text) {
      if(typeof text!=='string' || !await act('copy',text) || button.dataset.copied)return;
      button.dataset.copied='true';
      const old=Array.from(button.childNodes);
      const check=icon('check',13);
      button.replaceChildren(check,'已复制');
      doc.defaultView.setTimeout(()=>{
        delete button.dataset.copied;
        if(button.firstChild===check)button.replaceChildren(...old);
      },1300);
    }

    function sourceMessage(index) {
      var m = messageAt(index);
      if (m && m.source) return act('source', m.source);
    }

    function positionPop(menu, anchor) {
      const pos = anchor.getBoundingClientRect(), box = root.getBoundingClientRect();
      const top = pos.bottom-box.top+4;
      menu.style.right = "7px";
      menu.style.top = Math.max(4,Math.min(top,box.height-menu.offsetHeight-8))+"px";
    }
    function closeNew() { newOpen=false; show(newMenu,false); newBtn.setAttribute("aria-expanded","false"); }
    function closeHistory() {
      historyOpen=false;
      show(historyEl,false);
      allBtn.setAttribute("aria-expanded","false");
      curBtn.setAttribute("aria-expanded","false");
    }
    function closePopups() {
      if(contextMenu){show(contextMenu,false);clearNode(contextMenu);}
      closeNew();
      closeHistory();
      actionsOpen=false;
      show(actionMenu,false);
    }
    function placeContextMenu(x,y,above=false){
      show(contextMenu,true);
      const box=root.getBoundingClientRect();
      contextMenu.style.left=Math.max(4,Math.min(x-box.left,box.width-contextMenu.offsetWidth-6))+"px";
      contextMenu.style.top=Math.max(4,Math.min(y-box.top-(above?contextMenu.offsetHeight+5:0),
        box.height-contextMenu.offsetHeight-6))+"px";
    }
    function selectionText(){
      const sel=doc.defaultView.getSelection();
      return sel && !sel.isCollapsed && chatEl.contains(sel.anchorNode) && chatEl.contains(sel.focusNode)
        ?sel.toString():"";
    }
    function openCopyMenu(e){
      if(e.target.closest("input,textarea,select"))return;
      const article=e.target.closest("article");
      const node=msgNodes.find(n=>n.root===article);
      if(!node)return;
      e.preventDefault();e.stopPropagation();
      const selected=selectionText(),m=messageAt(node.index);
      closePopups();
      const option=(label,text)=>{
        if(text)contextMenu.append(menuItem(label,"",()=>{closePopups();act("copy",text);}));
      };
      option("复制选中文字",selected);
      if(m?.study){
        option("复制错误信息",m.study.repairError || m.study.error || article.querySelector(".zs-repair-error")?.textContent);
        option("复制完整报告",S.reportText(m));
      }else option("复制消息",m?.text);
      if(contextMenu.childElementCount)placeContextMenu(e.clientX,e.clientY);
    }
    function openNew() {
      closePopups();
      newOpen=true;
      show(newMenu,true);
      newBtn.setAttribute("aria-expanded","true");
      positionPop(newMenu,newBtn);
    }
    function toggleHistory(anchor) {
      if (historyOpen) return closePopups();
      closePopups();
      historyAnchor=anchor;
      historyOpen=true;
      historyFilter=api.state().project.sessions.length?"all":"tasks";
      historySearch.value="";
      historySig=null;
      show(historyEl,true);
      render();
      historySearch.focus();
    }
    function positionHistory() {
      const top=historyAnchor.getBoundingClientRect().bottom-root.getBoundingClientRect().top+4;
      historyEl.style.top=top+'px';
      historyEl.style.maxHeight=Math.max(120,root.clientHeight-top-8)+'px';
    }
    function updateFilters() {
      historySearch.placeholder=historyFilter==="tasks"?"搜索任务、论文或状态…":"搜索会话…";
      for (const [k,b] of Object.entries(filterBtns)) {
        b.classList.toggle("is-active",k===historyFilter);
        b.setAttribute("aria-pressed",String(k===historyFilter));
      }
    }
    function renderHistoryList() {
      const query=historySearch.value.trim().toLowerCase();
      const p=api.state().project;
      if(historyFilter==="tasks"){
        historySig=null;
        S.taskHub.render(historyList,p,query,(session,message)=>{
          closePopups();
          act("openStudy",{session,message});
        });
        return;
      }
      const rows=p.sessions.filter(s=>s.archived===(historyFilter==="archived") &&
        (historyFilter!=="running" || s.status==="running" || S.studyActive?.(s.id)) &&
        (s.title+" "+backendLabel(s.backend)).toLowerCase().includes(query));
      const sig=JSON.stringify([p.active,rows.map(s=>[s.id,s.title,s.status,s.archived,S.studyActive?.(s.id)])]);
      if (historySig===sig) return;
      historySig=sig;
      const top=historyList.scrollTop;
      clearNode(historyList);
      for (const s of rows) {
        const row=el('div','zs-hist-row'+(s.id===p.active?' is-active':''));
        const main=btn('','zs-hist-main');
        add(main,el('span','zs-hist-title',s.title),el('span','zs-hist-meta',backendLabel(s.backend)+' · '+(S.studyActive?.(s.id)?'阅读任务进行中':statusLabel(s))));
        main.title=s.title;
        main.onclick=()=>{closePopups(); if (s.archived) act("archive",{id:s.id,flag:false}); act("select",s.id);};
        const more=iconBtn("管理 "+s.title,"more","zs-hist-more");
        more.title="管理 "+s.title;
        more.onclick=()=>openActions(more,s.id);
        add(historyList,add(row,main,more));
      }
      if (!rows.length) historyList.append(el("div","zs-hist-empty","没有符合条件的会话"));
      historyList.scrollTop=top;
    }
    function openActions(anchor,id) {
      actionAnchor=anchor;
      actionId=id;
      actionsOpen=true;
      show(actionMenu,true);
      renderActionMenu();
    }
    function renderActionMenu() {
      const s=findSession(actionId);
      if (!s) return closePopups();
      const id=s.id;
      clearNode(actionMenu);
      const option=(label,fn)=>{
        const b=menuItem(label,"",()=>{ closePopups();fn(); });
        b.disabled=s.status==="running";
        actionMenu.append(b);
      };
      actionMenu.append(el("div","zs-menu-head",s.status==="running"?"请先停止会话":s.title));
      option("修改名称",()=>{
        renameState={id};
        renameFocusPending=true;
        renameInput.value=s.title;
        render();
      });
      option(s.archived?"恢复":"归档",()=>{act("archive",{id,flag:!s.archived});focusComposer();});
      option("导出 Markdown…",()=>act("export",s));
      const remove=menuItem("删除会话","",()=>{
        const anchor=remove.getBoundingClientRect();
        closePopups();
        act("remove",{anchor,session:s});
      });
      remove.classList.add("zs-menu-danger");
      remove.disabled=s.status==="running";
      actionMenu.append(remove);
      positionPop(actionMenu,actionAnchor);
    }
    function cancelRename() { renameState=null;render(); }
    function commitRename() {
      if(!renameState) return;
      const id=renameState.id, title=renameInput.value.trim();
      renameState=null;
      if(title) act("rename",{id,title});
      render();
    }
    function onDocPointerDown(e) {
      if(contextMenu.contains(e.target))return;
      if(actionsOpen && actionMenu.contains(e.target)) return;
      if(historyOpen && historyEl.contains(e.target)) {
        actionsOpen=false;show(actionMenu,false);return;
      }
      if (newOpen && (newMenu.contains(e.target)||newBtn.contains(e.target))) return;
      if (historyOpen && (curBtn.contains(e.target)||allBtn.contains(e.target))) return;
      closePopups();
    }
    function onDocKeyDown(e) {
      if(e.key==="Escape" && usageWrap.matches(":hover,:focus-within"))usageWrap.classList.add("is-dismissed");
      if(e.key==="Escape" && !contextMenu.hidden){closePopups();return;}
      if((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==="c" && !e.altKey &&
          !e.target.closest?.("input,textarea,select,[contenteditable=true]")){
        const text=selectionText();
        if(text){e.preventDefault();e.stopPropagation();act("copy",text);return;}
      }
      if(e.key==="Escape" && (historyOpen||actionsOpen||newOpen)) {e.stopPropagation();closePopups();}
    }
    const unsubscribe=S.tasks?.subscribe?.(()=>{
      if(historyOpen && historyFilter==="tasks")renderHistoryList();
    });
    function destroy() {
      unsubscribe?.();
      destroyed=true;
      root.querySelector(".zs-delete-pop")?.remove();
      stopClock();
      doc.removeEventListener("pointerdown",onDocPointerDown,true);
      doc.removeEventListener("keydown",onDocKeyDown,true);
      mounted.delete(root);
      for (const node of created) node.remove();
      if(!hadUiClass) root.classList.remove("zs-ui");
    }
    build();
    mounted.set(root,{destroy});


    return { render: render, destroy: destroy };
  };
})(Scholar);
