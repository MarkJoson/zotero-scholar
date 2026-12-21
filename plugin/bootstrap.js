var Scholar = {};
function install() {}
function uninstall() {}
async function startup({ id, rootURI, version }) {
  Scholar.id = id;
  Scholar.version = version;
  for (let name of ["icons", "papers", "usage", "store", "columns", "runtime", "files", "context", "mcp", "bridge", "note-receipts", "changes", "agents", "research", "managed", "events", "models", "ui", "credentials", "settings", "library", "arxiv", "catalog", "anchors", "study", "translator", "pdf-source", "guidance", "agent-turn", "project", "translation-agent", "choice-cards", "arxiv-card", "margin-agent", "migration-files", "alignment", "migration-tools", "migration-marks", "migration-notes", "migration-agent", "repair-policy", "repair", "translation-stages", "translation", "revisions", "deletion", "tasks", "plans", "templates", "template-ui", "plan-tools", "export", "task-results", "delegation", "task-hub", "host-approval", "host-command", "task-dock", "study-ui", "lab", "focus", "memory", "evidence", "research-notes", "batches", "watch", "controller", "host"]) {
    Services.scriptloader.loadSubScriptWithOptions(rootURI + "src/" + name + ".js", {
      target: globalThis, ignoreCache: true
    });
  }
  const {Sqlite}=ChromeUtils.importESModule("resource://gre/modules/Sqlite.sys.mjs");
  const path=PathUtils.join(Zotero.Profile.dir,"scholar-v3.sqlite");
  // The host can begin quitting while the initial database read is still
  // pending, before it has registered our extension shutdown callback.
  let closing;
  const ready=Scholar.core.openJournal(()=>Sqlite.openConnection({path})).then(async db=>{
    await Scholar.store.init(PathUtils.join(Zotero.Profile.dir,"scholar-sessions.json"),db);
    // Reconcile previous host writes before a window can submit a retry.
    // Never let one unavailable library disable the rest of the plugin.
    for(const recover of [Scholar.recoverNotes,Scholar.recoverImports,Scholar.recoverCatalog,Scholar.recoverMarks,Scholar.recoverTrash]){
      if(closing)break;
      try{await recover?.();}
      catch(error){Zotero.logError?.(error);}
    }
  });
  const close=()=>closing ||= ready.catch(()=>{}).then(()=>Scholar.store.close());
  Sqlite.shutdown.addBlocker("Scholar: finish pending writes",close);
  Scholar.closeStore=async()=>{
    try { await close(); }
    finally { Sqlite.shutdown.removeBlocker(close); }
  };
  try {
    await ready;
    if(!closing)Scholar.start();
  } catch(error) {
    await Scholar.closeStore();
    throw error;
  }
}
function onMainWindowLoad({ window }) {
  Scholar.addWindow?.(window);
}
function onMainWindowUnload({ window }) {
  Scholar.removeWindow?.(window);
}
async function shutdown() {
  try {
    Scholar.stop?.();
    await Scholar.runtime?.stop();
    await Scholar.stopManaged?.();
  } finally {
    await Scholar.closeStore?.();
  }
}
