// Only injected into the disposable integration profile.
function startup() {
  probe();
}

async function probe() {
  const dir = __WORK__;
  const result = { version: Zotero.version, ok: false, checks: [] };
  function check(value, label) {
    if (!value) throw new Error(label);
    result.checks.push(label);
  }
  try {
    await Zotero.uiReadyPromise;
    check(Zotero.Profile.dir === PathUtils.join(dir, "profile") &&
      Zotero.DataDirectory.dir === PathUtils.join(dir, "data"), "isolated profile and library");
    const parent = new Zotero.Item("report");
    parent.setField("title", "Local probe");
    await parent.saveTx();
    const pdf = await Zotero.Attachments.importFromFile({
      file: PathUtils.join(dir, "fixture.pdf"), parentItemID: parent.id
    });
    const hash = () => pdf.getFilePathAsync().then(p => IOUtils.computeHexDigest(p, "sha256"));
    const before = await hash();
    await Zotero.Fulltext.indexItems([pdf.id], { complete: true });
    const term = "freedesktop";
    const win = Zotero.getMainWindow();
    const file = PathUtils.join(dir, "boot.json");
    const boot = await IOUtils.readJSON(file);
    await IOUtils.remove(file);
    const authorization = "Basic " + win.btoa("opencode:" + boot.password);
    async function api(path, data) {
      const headers = { Authorization: authorization, "Content-Type": "application/json" };
      const res = await win.fetch("http://127.0.0.1:" + boot.port + "/api/" + path, {
        headers, method: data === undefined ? "GET" : "POST", body: JSON.stringify(data),
        redirect: "error", credentials: "omit", signal: win.AbortSignal.timeout(15000)
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const body = await res.text();
      return body ? JSON.parse(body) : null;
    }

    check((await api("info")).version === "2.6.4", "pinned runtime");
    const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
    const proc = await Subprocess.call({
      command: boot.python, arguments: ["-I", boot.relay, "--relay"],
      environment: { HOME: dir, PATH: "/usr/bin:/bin", TMPDIR: dir }, workdir: dir, stderr: "pipe"
    });
    let sid;
    const ref = "probe_" + Zotero.Utilities.randomString(14);
    const tools = ["search_fulltext", "read_pdf"];
    async function reply(msg) {
      if (msg.method === "initialize") {
        return { protocolVersion: msg.params.protocolVersion, capabilities: {tools:{}},
          serverInfo: { name: "scholar", version: "1.0.0" } };
      }
      if (msg.method === "tools/list") {
        return { tools: tools.map((name, i) => ({ name, description: "Fixture only",
          inputSchema: { type: "object", properties: { [i ? "docRef" : "query"]: {type:"string"} },
            additionalProperties: false } })) };
      }
      check(msg.method === "tools/call" && sid && msg.params._meta["ai.opencode/sessionID"] === sid,
        "bound tool call");
      let value;
      if (msg.params.name === tools[0]) {
        check(msg.params.arguments.query === term, "fixture query");
        const search = new Zotero.Search();
        search.libraryID = parent.libraryID;
        search.addCondition("fulltextContent", "contains", term);
        check((await search.search()).includes(pdf.id), "fulltext hit");
        value = ref;
      } else {
        check(msg.params.name === tools[1] && msg.params.arguments.docRef === ref, "random docRef");
        const body = await pdf.attachmentText;
        const index = body.indexOf(term);
        check(index >= 0, "read PDF passage");
        value = body.slice(index, index + 45);
      }
      return { content: [{ type: "text", text: value }] };
    }

    async function serve(onList) {
      let buffer = "";
      while (true) {
        const chunk = await proc.stdout.readString();
        if (!chunk) throw new Error("Relay closed");
        buffer += chunk;
        if (buffer.length > 1048576) throw new Error("Oversized frame");
        const lines = buffer.split("\n");
        buffer = lines.pop();
        for (const line of lines) {
          const msg = JSON.parse(line);
          if (!("id" in msg)) continue;
          const response = { jsonrpc: "2.0", id: msg.id, result: await reply(msg) };
          await proc.stdin.write(JSON.stringify(response) + "\n");
          if (msg.method === "tools/list") onList();
        }
      }
    }
    try {
      await proc.stdin.write(JSON.stringify({port: boot.port, authorization}) + "\n");
      let ready;
      const listed = new Promise(resolve => { ready = resolve; });
      const loop = serve(ready);
      await Promise.race([listed, loop]);
      const permissions = [{action:"*", resource:"*", effect:"deny"},
        ...tools.map(name => ({action:"scholar_" + name, resource:"*", effect:"allow"}))];
      const session = await api("session", {title:"Test", model:{providerID:"scholar", id:"agent"}, permissions});
      check(session.data.permissions.length === permissions.length &&
        permissions.every((p, i) => Object.entries(p).every(([k,v]) =>
          session.data.permissions[i][k] === v)), "permissions match");
      sid = session.data.id;
      const path = "session/" + sid;
      const queued = (await api(path + "/prompt", {text:"test"})).data;
      await Promise.race([loop, api("experimental/" + path + "/wait", {})]);
      const history = (await api(path + "/message?order=asc")).data;
      check(history[0].id === queued.id, "message ownership");
      const pieces = history.filter(m => m.type === "assistant").flatMap(m => m.content);
      check(pieces.map(p => p.type).join() === "tool,tool,text" && pieces.at(-1).text === "ok",
        "two calls and answer");
      check(before === await hash(), "unchanged PDF");
      result.ok = true;
    } finally {
      await proc.stdin.close();
    }
  } catch (e) {
    result.error = e.name;
  }
  await IOUtils.writeJSON(PathUtils.join(dir, "result.json"), result, {tmpPath: PathUtils.join(dir, "result.tmp")});
}
