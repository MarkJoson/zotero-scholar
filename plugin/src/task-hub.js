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
  S.taskHub={rows,render};
})(Scholar);
