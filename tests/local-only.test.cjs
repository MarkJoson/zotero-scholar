"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const PREF = "extensions.zotero.scholar.config";
const src = name => fs.readFileSync(path.join(__dirname, "..", "plugin", "src", name), "utf8");
const code = src("settings.js");

function load(prefs) {
  const S = {core:require("./core.cjs")};
  const ctx = {
    URL,
    Zotero: { Prefs: { get: k => prefs.get(k) }, Scholar: S },
    Services: { prefs: { getStringPref: k => prefs.get(k) ?? "" } },
  };
  ctx.globalThis = ctx;
  ctx.Scholar = S;
  vm.runInNewContext(code, ctx, { filename: "settings.js" });
  return S;
}

test("S.access.check re-reads persisted localOnly and allows only loopback", () => {
  const prefs = new Map([[PREF, JSON.stringify({ localOnly: true })]]);
  const S = load(prefs);
  assert.throws(() => S.access.check("https://api.example.com/v1"), /仅本机访问/);
  assert.doesNotThrow(() => S.access.check("http://127.0.0.1:11434/v1"));
  assert.doesNotThrow(() => S.access.check("https://localhost:8443/v1"));
  assert.doesNotThrow(() => S.access.check("http://[::1]:11434/v1"));
  assert.throws(() => S.access.check("ftp://127.0.0.1/v1"), /仅本机访问/);

  prefs.set(PREF, JSON.stringify({ localOnly: false }));
  assert.doesNotThrow(() => S.access.check("https://api.example.com/v1"));
  assert.throws(() => S.access.check("https://api.example.com/v1", true), /仅本机访问/);
  assert.doesNotThrow(() => S.access.check("http://localhost:1234/v1", true));
});

test("S.access.check errors do not expose credentials", () => {
  const prefs = new Map([[PREF, JSON.stringify({ localOnly: false })]]);
  const S = load(prefs);
  assert.throws(
    () => S.access.check("https://user:TOPSECRET@example.com/v1?key=HIDDEN", true),
    error => /仅本机访问/.test(error.message) && !/TOPSECRET|HIDDEN|user/.test(error.message)
  );
});

test("blocked providers never reach fetch or managed OpenCode", async () => {
  const S=load(new Map([[PREF,JSON.stringify({localOnly:true})]]));
  for(const name of ["models","managed"])new Function("Scholar",src(name+".js"))(S);
  let sent=0;
  const win={fetch(){sent++;throw Error("unexpected fetch");}};
  const signal=new AbortController().signal,url="https://127.0.0.1.example.org/v1";
  await assert.rejects(S.indexModels(win,{url},"",signal),/仅本机访问/);
  await assert.rejects(S.generate({win,config:{baseURL:url,model:"example"},messages:[{role:"user",content:"text"}],session:{},signal}),/仅本机访问/);
  await assert.rejects(S.withManaged(win,{url},signal,()=>{}),/仅本机访问/);
  await assert.rejects(S.withModelTest(win,{url},signal,()=>{}),/仅本机访问/);
  assert.equal(sent,0);
});
