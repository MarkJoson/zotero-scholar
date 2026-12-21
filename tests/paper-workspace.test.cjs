const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function load() {
  const calls = [];
  const dirs = [];
  const events = [];
  const Scholar = {
    core:require("./core.cjs"),toolLabels: {},
    agents: { register() {}, registerTools() {} },
    store: { liveProject() { return { sessions: [] }; } },
    translationDirectory() { return "/translation"; },
    async studyEngine(...args) { calls.push(args); events.push("engine"); return { ok: true }; }
  };
  const Zotero = {
    Profile: { dir: "/profile" },
    Items: {
      getByLibraryAndKey(library, key) {
        return key === "ABCD1234"
          ? { key, libraryID: library, deleted: false, isRegularItem: () => true }
          : null;
      }
    }
  };
  const dirname = path.join(__dirname, "..", "plugin", "src", "project.js");
  vm.runInNewContext(fs.readFileSync(dirname, "utf8"), {
    Scholar, Zotero, console,
    PathUtils: { join: (...parts) => parts.join("/").replace(/\/+/g, "/") },
    IOUtils: {
      exists: async () => false,
      async makeDirectory(dir, opts) { dirs.push([dir, opts]); events.push("makeDirectory"); }
    },
    Services: { dirsvc: { get: () => ({ path: "/profile" }) } },
    Ci: { nsIFile: {} }
  });
  return { Scholar, calls, dirs, events };
}

function scope(parentKey = "CURRENT") {
  return {
    ctx: { win: {}, libraryID: 1, parent: { key: parentKey, libraryID: 1, deleted: false, isRegularItem: () => true } },
    session: { messages: [] },
    signal: { aborted: false, addEventListener() {}, removeEventListener() {} }
  };
}

test("explicit paperKey uses stable profile directory and paper worker mode", async () => {
  const { Scholar, calls, dirs, events } = load();
  await Scholar.projects.invoke(scope(), "project", { paperKey: "ABCD1234", action: "status" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], "/profile/scholar-papers/1/ABCD1234");
  assert.equal(calls[0][2], "paper");
  assert.equal(calls[0][3].action, "status");
  assert.deepEqual(structuredClone(dirs), [["/profile/scholar-papers/1/ABCD1234", { permissions: 0o700, ignoreExisting: true, createAncestors: true }]]);
  assert.deepEqual(events, ["makeDirectory", "engine"]);
});

test("implicit current paper is used when there are no TeX receipts", async () => {
  const { Scholar, calls } = load();
  await Scholar.projects.invoke(scope("CURRENT"), "project", { action: "list" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], "/profile/scholar-papers/1/CURRENT");
  assert.equal(calls[0][2], "paper");
});

test("job and paperKey together are rejected as ambiguous", async () => {
  const { Scholar } = load();
  await assert.rejects(
    Scholar.projects.invoke(scope(), "project", { job: "job1", paperKey: "ABCD1234", action: "list" }),
    /不能同时指定/
  );
});

test("unknown explicit job rejects without creating a workspace", async () => {
  const { Scholar, calls, dirs } = load();
  await assert.rejects(
    Scholar.projects.invoke(scope(), "project", { job: "missing", action: "list" }),
    /找不到/
  );
  assert.equal(calls.length, 0);
  assert.equal(dirs.length, 0);
});

test("paper reset is rejected and never mutates or invokes the engine", async () => {
  const { Scholar, calls, dirs } = load();
  await assert.rejects(
    Scholar.projects.invoke(scope(), "project", { action: "reset" }),
    /不支持/
  );
  assert.equal(calls.length, 0);
  assert.equal(dirs.length, 0);
});
