(function(S){
  "use strict";
  function rows(project, query = "") {
    const q = String(query ?? "").toLowerCase();
    const out = [];
    const entries=S.store?.taskEntries?.(project) ?? (project?.sessions || []).flatMap(session=>
      (session.messages || []).slice().reverse().map(message=>({session,message})));
    entries.forEach(({session,message}) => {
      if (session?.archived) return;

        const info = message?.study;
        if (!info || !info.id || info.forkOwner) return;
        const job = S.studyJob(message);
        const status = job ? S.tasks.taskStatus(job) : info.status || "已中断";
        const phase = job?.phase || info.error || info.phase || "";
        const agent = S.tasks.labels[info.kind];
        const title = info.title;
        const active = S.studyBusy(message);
        const waiting = !active && status !== "已完成";
        const fields = [title, agent, phase, status, session.title, info.id, info.kind];
        if (q && !fields.some((v) => String(v ?? "").toLowerCase().includes(q))) return;
        out.push({session,message,title,agent,phase,status,active,waiting});
    });
    const rank = (r) => r.active ? 0 : r.waiting ? 1 : 2;
    return out.sort((a, b) => rank(a) - rank(b) || (b.message.study.startedAt || 0) - (a.message.study.startedAt || 0));
  }
  function render(container,project,query,onOpen){
    const doc=container.ownerDocument,top=container.scrollTop,focused=doc.activeElement;
    const existing=new Map(Array.from(container.children,b=>[b.taskMessage,b]));
    let anchor=container.firstChild;
    for(const row of rows(project,query)){
      const {session,message}=row;
      let btn=existing.get(message);
      if(!btn){
        btn=S.el(doc,"button");
        btn.className="zs-task-row";
        btn.append(S.el(doc,"strong"),S.el(doc,"span"),S.el(doc,"small"));
        btn.onclick=()=>onOpen(session,message);
        btn.taskMessage=message;
      }
      const detail=[row.agent,row.phase,session.title].filter(Boolean).join(" · ");
      [row.title || session.title,row.status,detail].forEach((value,i)=>{
        if(btn.children[i].textContent!==value)btn.children[i].textContent=value;
      });
      btn.title=detail;
      if(btn!==anchor)container.insertBefore(btn,anchor);
      anchor=btn.nextSibling;
    }
    while(anchor){
      const next=anchor.nextSibling;
      anchor.remove();
      anchor=next;
    }
    if(!container.firstChild){
      const empty=S.el(doc,"div","没有符合条件的任务");
      empty.className="zs-hist-empty";
      container.append(empty);
    }
    if(focused && focused!==doc.activeElement && container.contains(focused))focused.focus({preventScroll:true});
    container.scrollTop=top;
  }
  async function open(ctx,project,id){
    const {session,message}=S.store.taskEntry(id) || {};
    if(!session || !message || session.archived || message.study.library!==(ctx.libraryID || ctx.parent?.libraryID) ||
       !S.store.openTask(project,session,message))throw Error("原会话已移除或归档。");
    let target=ctx;
    if(ctx.key!==project){
      const win=Zotero.getMainWindow();
      if(project==="library:"+(ctx.libraryID || ctx.parent?.libraryID)){
        if(win.ZoteroPane.getSelectedLibraryIDs()[0]!==(ctx.libraryID || ctx.parent?.libraryID))throw Error("请切换到该文库。");
        win.Zotero_Tabs.select("zotero-pane");
        target=S.openLibrary(win);
      }else{
        const info=message.study,parent=Zotero.Items.getByLibraryAndKey(info.library,info.parent);
        const file=[info.item,info.result].filter(Boolean).map(k=>Zotero.Items.getByLibraryAndKey(info.library,k))
          .find(f=>f && !f.deleted && f.isPDFAttachment() && f.parentID===parent?.id) ||
          Zotero.Items.get(parent?.getAttachments() || []).find(f=>!f.deleted && f.isPDFAttachment());
        if(!file)throw Error("请先打开原论文的 PDF。");
        const reader=await Zotero.Reader.open(file.id);
        target=S.panel(reader);
      }
    }
    S.conversations?.publish(project);
    target.study?.reveal(message.study.id);
  }
  function summary(t){
    return [t.reported?t.total.toLocaleString("en-US")+" tokens":"暂无实报",
      t.missing && t.missing+" 次用量未知"].filter(Boolean).join(" · ");
  }
  function mountQueue({ctx,root,button,el,session,close}){
    const resumeLabels={paused:"继续",preview:"更新预览",queued:"继续排队",unknown:"继续未发送的译段"};
    const labels={priority:"优先",pause:"暂停",cancel:"取消",resume:"继续"};
    const row=(...children)=>{const n=el("div","zs-lab-row");n.append(...children);return n;};
    const plan=el("div"),output=el("div"),remaining=el("details");
    const price=({estimate:e})=>[(e?.requests==null?"请求量未知":"预计 "+e.requests+" 次"),
      e?.cached!=null?"缓存 "+e.cached:null,e?.basis].filter(Boolean).join(" · ");
    const option=(label,checked)=>{
      const node=el("label"),input=el("input");input.type="checkbox";input.checked=checked;
      node.append(input,el("span","",label));return {node,input};
    };
    function taskButton(label,action){
      return button(label,async()=>{await action();render();});
    }
    let disposed=false,busy=false;
    async function planBatch(){
      if(busy)return;
      busy=true;
      plan.replaceChildren(el("small","","正在核对当前选择及本地缓存…"));
      try{
        const origin=session(),draft=await S.batches.estimate(ctx);
        if(disposed)return;
        if(!draft.rows.length){
          plan.replaceChildren(el("div","","未选中有 arXiv 编号的文献。"));return;
        }
        const repair=option("明显问题自动修复",!!S.config().managed),note=option("译后笔记预览",false),
          margin=option("译后全文旁注预览（另计模型用量）",false);
        const launch=button("提交 "+draft.rows.length+" 篇",async()=>{
          if(launch.disabled)return;
          launch.disabled=true;
          try{
            await S.batches.submit(ctx,origin,draft,{repair:repair.input.checked,note:note.input.checked,margin:margin.input.checked});
            plan.replaceChildren();render();
          }finally{launch.disabled=false;}
        });
        const papers=el("details");
        papers.append(el("summary","",draft.rows.length+" 篇 · 跳过 "+draft.skipped.length+" 篇"));
        for(const p of draft.rows)papers.append(el("div","",p.title),el("small","",price(p)));
        plan.replaceChildren(papers,el("small","","按当前选择提交。未缓存正文、修复和实际重试可能计费。"),
          row(repair.node,note.node,margin.node),row(launch,button("取消",()=>plan.replaceChildren())));
      }finally{busy=false;}
    }
    function render(){
      if(disposed)return;
      const top=root.scrollTop;
      const selected=root.ownerDocument?.activeElement?.dataset?.queueAction;
      const identify=(node,key)=>{node.dataset.queueAction=key;return node;};
      const expanded=new Set(Array.from(output.querySelectorAll("details[open]"),node=>node.dataset.id));
      const nodes=[];
      const jump=task=>identify(button("打开任务",async()=>{await open(ctx,task.project,task.job);close();}),task.job+"/open");
      const {batches,other}=S.batches.queue(ctx);
      for(const group of batches){
        const title=el("strong","","批次 · "+new Date(group.created).toLocaleString()+" · "+group.rows.length+" 篇");
        nodes.push(title,el("div","",summary(group.usage)));
        for(const r of group.rows){
          const card=el("div","zs-lab-card"),bar=row();
          card.append(el("strong","",r.title),el("div","",[r.status,r.detail].filter(Boolean).join(" · ")));
          if(r.linked)bar.append(jump(r));
          for(const action of r.actions){
            const label=action==="resume"?resumeLabels[r.resumeKind]:labels[action];
            bar.append(identify(taskButton(label,()=>S.batches.command(ctx,group.batch,r.id,action)),r.id+"/"+action));
          }
          card.append(bar);
          const charges=r.costs;
          if(charges.phases.length){
            const detail=el("details");
            detail.dataset.id="cost-"+r.id;detail.open=expanded.has(detail.dataset.id);
            detail.append(el("summary","",summary(charges)));
            for(const b of charges.phases){
              const phase=S.translationStages?.labels[b.phase] || b.phase;
              detail.append(el("div","","第 "+b.round+" 轮 · "+phase+" · "+summary({total:b.tokens,missing:b.unknown,reported:b.calls})));
            }
            card.append(detail);
          }
          if(r.note && !r.needsUpdate){
            const detail=el("details");
            detail.dataset.id="note-"+r.id;detail.open=expanded.has(detail.dataset.id);
            detail.append(el("summary","","查看笔记预览"),el("div","",r.note),button("送入会话确认",async()=>{
              await S.batches.command(ctx,group.batch,r.id,"preview");await open(ctx,r.project,r.job);close();
            }));
            card.append(detail);
          }
          nodes.push(card);
        }
      }
      if(!nodes.length)nodes.push(el("small","","暂无批次。单篇任务可在下方查看。"));
      output.replaceChildren(...nodes);
      const details=[el("summary","","其他项目任务 · "+other.length)];
      for(const t of other){
        const controls=row(jump(t));
        for(const action of t.actions)
          controls.append(identify(taskButton(labels[action],()=>S.batches.taskCommand(ctx,t.job,action)),t.job+"/"+action));
        details.push(el("div","",[t.title,t.agent,t.status,t.phase].filter(Boolean).join(" · ")),controls);
      }
      remaining.replaceChildren(...details);
      if(selected)Array.from(root.querySelectorAll("[data-queue-action]"))
        .find(node=>node.dataset.queueAction===selected)?.focus({preventScroll:true});
      root.scrollTop=top;
    }
    root.append(row(button(ctx.libraryID?"批量翻译所选文献":"翻译当前论文",planBatch),button("刷新",render)),
      plan,output,remaining);
    render();
    let timer;
    function refresh(){
      if(timer || disposed)return;
      timer=ctx.win.setTimeout(()=>{timer=null;render();},350);
    }
    const unsubscribe=S.tasks.subscribe(refresh);
    return {refresh,destroy(){disposed=true;unsubscribe();if(timer)ctx.win.clearTimeout(timer);}};
  }

  S.taskHub={rows,render,mountQueue};
})(Scholar);
