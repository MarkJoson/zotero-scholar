(function (S) {
  "use strict";
  const DATA_KEY = "scholarSummary", LABEL = "Scholar";
  const index = new Map();
  let columnID = null, timer = null, signature = "", unsubscribe;
  function rebuild(){
    const next=new Map();
    function record(key){
      if(!next.has(key))next.set(key,{count:0,latest:null});
      return next.get(key);
    }
    for(const [key,project] of S.store.entries()){
      if(key.startsWith("library:"))continue;
      const count=project.sessions.filter(session=>!session.archived).length;
      if(count)record(key).count=count;
    }
    // A task may survive deletion of its launch conversation. The task
    // index includes detached work and excludes frozen copies in forks.
    for(const {session,message} of S.store.taskEntries()){
      const study=message.study;
      if(session.archived || study?.kind!=="full" || !study.library || !study.parent)continue;
      const entry=record(study.library+":"+study.parent);
      const at=study.startedAt || 0;
      if(!entry.latest || at>entry.latest.at)entry.latest={at,status:study.status};
    }
    const sig=JSON.stringify([...next]);
    if(sig===signature)return false;
    index.clear();
    for(const [key,value] of next)index.set(key,value);
    signature=sig;
    return true;
  }
  function summary(item){
    if(!item?.isRegularItem?.())return "";
    const rec=index.get(item.libraryID+":"+item.key);
    if(!rec)return "";
    return [rec.count && rec.count+" 个会话",rec.latest?.status && "翻译"+rec.latest.status].filter(Boolean).join(" · ");
  }
  function start() {
    const ITM = Zotero.ItemTreeManager;
    if (columnID || !ITM || typeof ITM.registerColumn !== "function") return;
    rebuild();
    try {
      columnID = ITM.registerColumn({
        pluginID: S.id, dataKey: DATA_KEY, label: LABEL,
        dataProvider: summary,
        zoteroPersist: ["width", "hidden", "sortDirection"]
      }) || null;
      if(columnID)unsubscribe=S.store.onCommit?.(change=>{
        if(change.full || change.tasks.length || change.collections.length)refresh();
      });
    } catch (e) { Zotero.logError(e); }
  }
  function stop() {
    unsubscribe?.();
    unsubscribe=undefined;
    if (timer) { clearTimeout(timer); timer = null; }
    const ITM = Zotero.ItemTreeManager;
    if (columnID) {
      try { if (ITM && typeof ITM.unregisterColumn === "function") ITM.unregisterColumn(columnID); } catch (e) {}
      columnID = null;
    }
    index.clear();
    signature = "";
  }
  function refresh() {
    if (!columnID) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (!rebuild()) return;
      const ITM = Zotero.ItemTreeManager;
      if (columnID && ITM && typeof ITM.refreshColumns === "function") {
        try { ITM.refreshColumns(); } catch (e) {}
      }
    }, 450);
  }
  S.columns = { start, stop, refresh, summary };
})(Scholar);
