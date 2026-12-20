const fs = require("node:fs"), path = require("node:path");
const test = require("node:test"), assert = require("node:assert/strict");
const SRC = fs.readFileSync(path.join(__dirname, "../plugin/src/host-command.js"), "utf8");
function harness(opts = {}) {
  const spawns = [], redactions = [], chunks = [...(opts.chunks || [])];
  const Scholar = {
    toolLabels: {}, agents: { registerTools(_g, _d, handler) { Scholar.handler = handler; } },
    access: { localOnly: () => !!opts.localOnly }, confirmHostCommand: opts.confirm || (async () => true),
    events: { redact: s => { redactions.push(s); return s.replaceAll("secret", "[redacted]"); } },
  };
  const Subprocess = { call: async options => {
    spawns.push(options);
    return { stdin: { close: async () => {} }, stdout: { readString: async () => chunks.shift() || "" }, wait: async () => ({ exitCode: opts.exitCode ?? 0 }), kill: async () => {} };
  } };
  const Services = { appinfo: { OS: opts.os || "Linux" } };
  new Function("Scholar", "Services", "ChromeUtils", SRC)(Scholar, Services, { importESModule: () => ({ Subprocess }) });
  return { spawns, redactions, run: (args, scope = {}) => Scholar.handler("host_command", scope, args) };
}
const args = () => ({ command: "echo ok", directory: "/tmp", reason: "test" });
test("per-use authorization and immutable snapshot", async () => {
  const input = args(); let calls = 0;
  const h = harness({ confirm: async (_w, req) => { calls++; assert.equal(Object.isFrozen(req), true); if (calls === 1) { input.command = "echo MUTATED"; input.directory = "/etc"; } return true; } });
  await h.run(input, { ctx: { win: {} } });
  assert.equal(calls, 1);
  assert.equal(h.spawns.length, 1);
  assert.equal(h.spawns[0].workdir, "/tmp");
  assert.equal(h.spawns[0].arguments.at(-1), "echo ok");
  await h.run(args());
  assert.equal(calls, 2); assert.equal(h.spawns.length, 2);
});
test("denial does not spawn", async () => {
  const h = harness({ confirm: async () => false });
  await assert.rejects(h.run(args()), { code: "DENIED" });
  assert.equal(h.spawns.length, 0);
});
test("cancellation while approving does not spawn", async () => {
  const signal = { aborted: false, addEventListener() {}, removeEventListener() {} };
  const h = harness({ confirm: async () => { signal.aborted = true; return true; } });
  await assert.rejects(h.run(args(), { signal }), { code: "ABORTED" });
  assert.equal(h.spawns.length, 0);
});
test("privacy mode and non-Linux reject before approval", async () => {
  let confirms = 0; const confirm = async () => { confirms++; return true; };
  const privacy = harness({ localOnly: true, confirm });
  await assert.rejects(privacy.run(args()), { code: "UNSUPPORTED_ENV" });
  const other = harness({ os: "Darwin", confirm });
  await assert.rejects(other.run(args()), { code: "UNSUPPORTED_ENV" });
  assert.equal(confirms, 0); assert.equal(privacy.spawns.length + other.spawns.length, 0);
});
test("redacts stdout and truncates to the cap", async () => {
  const h = harness({ chunks: ["secret" + "a".repeat(9994), "b".repeat(10000)] });
  const result = await h.run(args());
  assert.equal(result.exitCode, 0); assert.equal(result.truncated, true);
  assert.equal(h.redactions[0].length, 16000); assert.equal(h.redactions[0].includes("secret"), true);
  assert.equal(result.stdout.includes("secret"), false); assert.equal(result.stdout.includes("[redacted]"), true);
});
test("does not inherit host environment", async () => {
  process.env.SECRET_HOST_ENV = "leak"; const h = harness();
  try { await h.run(args()); } finally { delete process.env.SECRET_HOST_ENV; }
  assert.deepEqual(h.spawns[0].environment, { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8" });
  assert.equal(h.spawns[0].command, "/usr/bin/timeout");
  assert.deepEqual(h.spawns[0].arguments, ["--kill-after=2s", "120s", "/usr/bin/bash", "--noprofile", "--norc", "-c", "echo ok"]);
});
