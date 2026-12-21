var Scholar = {};
function install() {}
function uninstall() {}
async function startup({ id, rootURI, version }) {
  Scholar.id = id;
  Scholar.version = version;
  for (let name of ["icons", "papers", "usage", "store", "columns", "runtime", "files", "context", "mcp", "bridge", "changes", "agents", "research", "managed", "events", "models", "ui", "credentials", "settings", "library", "arxiv", "catalog", "anchors", "study", "translator", "pdf-source", "guidance", "agent-turn", "project", "translation-agent", "choice-cards", "arxiv-card", "margin-agent", "migration-files", "alignment", "migration-tools", "migration-marks", "migration-notes", "migration-agent", "repair-policy", "repair", "translation-stages", "translation", "revisions", "deletion", "tasks", "plan-graph", "plans", "templates", "template-ui", "plan-tools", "export", "task-results", "delegation", "task-hub", "host-approval", "host-command", "task-dock", "study-ui", "lab", "focus", "memory", "evidence", "research-notes", "batches", "watch", "controller", "host"]) {
    Services.scriptloader.loadSubScriptWithOptions(rootURI + "src/" + name + ".js", {
      target: globalThis, ignoreCache: true
    });
  }
  await Scholar.store.init(PathUtils.join(Zotero.Profile.dir, "scholar-sessions.json"));
  Scholar.start();
}
function onMainWindowLoad({ window }) {
  Scholar.addWindow?.(window);
}
function onMainWindowUnload({ window }) {
  Scholar.removeWindow?.(window);
}
async function shutdown() {
  Scholar.stop?.();
  await Scholar.runtime?.stop();
  await Scholar.stopManaged?.();
  await Scholar.store?.flush();
}
