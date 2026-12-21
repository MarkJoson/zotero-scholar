"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const core = require("./core.cjs");

test("protocol endpoints reject embedded secrets and map each OpenCode SDK", () => {
  for (const bad of [
    "https://user:pass@example.test/v1",
    "https://example.test/v1?key=hidden",
    "https://example.test/v1#hidden",
    "http://example.test/v1",
    "file:///tmp/a",
    "not a url"
  ]) assert.throws(() => core.endpoint(bad));
  assert.equal(core.endpoint("http://127.0.0.1:1234/v1/"), "http://127.0.0.1:1234/v1");
  assert.equal(core.endpoint("https://API.test/v1///"), "https://api.test/v1");
  assert.throws(() => core.endpoint("https://example.test/v1", true), /本机回环/);
  assert.throws(() => core.endpoint("http://example.test/v1", true), /本机回环/);
  assert.equal(core.endpoint("http://[::1]:11434/v1/", true), "http://[::1]:11434/v1");

  const mapped = {
    chat: ["@ai-sdk/openai-compatible", "/chat/completions"],
    responses: ["@ai-sdk/openai", "/responses"],
    anthropic: ["@ai-sdk/anthropic", "/messages"]
  };
  for (const [protocol, [npm, path]] of Object.entries(mapped)) {
    const provider = core.ocProvider("https://api.test/v1/", protocol);
    assert.equal(provider.npm, npm);
    assert.equal(provider.path, path);
    assert.equal(provider.baseURL, "https://api.test/v1");
    assert.ok(provider.label);
  }
  assert.equal(core.ocProvider("https://api.test/", "anthropic").baseURL, "https://api.test/v1");
  assert.equal(core.ocProvider("https://api.test/proxy/v1", "anthropic").baseURL,
    "https://api.test/proxy/v1");
  for (const bad of ["unknown", "constructor", "__proto__"])
    assert.throws(() => core.ocProvider("https://api.test", bad), /协议/);
});

test("local-only access policy blocks remote and non-loopback transport without leaking URL secrets", () => {
  assert.equal(core.readLocalOnly('{"localOnly":true}'), true);
  assert.equal(core.readLocalOnly('{"localOnly":"true"}'), false);
  assert.equal(core.readLocalOnly("{}"), false);
  assert.doesNotThrow(() => core.checkAccess("https://api.example.test/v1", false));
  assert.throws(() => core.checkAccess("https://api.example.test/v1", true), /仅本机访问/);
  for (const url of [
    "http://127.0.0.1:11434/v1",
    "https://localhost:8443/v1",
    "http://[::1]:11434/v1"
  ]) assert.doesNotThrow(() => core.checkAccess(url, true));
  assert.throws(() => core.checkAccess("ftp://127.0.0.1/v1", true), /仅本机访问/);
  assert.throws(() => core.checkAccess("https://api.example.test/v1", false, true), /仅本机访问/);
  assert.doesNotThrow(() => core.checkAccess("http://localhost:1234/v1", true, true));
  assert.throws(
    () => core.checkAccess("https://user:TOPSECRET@example.test/v1?key=HIDDEN", true),
    error => /仅本机访问/.test(error.message) && !/TOPSECRET|HIDDEN|user/.test(error.message)
  );
  for (const bad of ["not a url", "data:text/plain,x", "file:///tmp/a"])
    assert.throws(() => core.checkAccess(bad, true), /仅本机访问/);
});

test("preference migration drops retired endpoints, preserves independent routes and sanitizes defaults", () => {
  const legacy = core.readPreferences(JSON.stringify({
    baseURL: "https://chat.example.test/v1", model: "chat", apiKey: "legacy-secret",
    translateURL: "https://quick.example.test/v1", translateModel: "quick",
    ocURL: "http://localhost:4096", ocModel: "test/a",
    translationConcurrency: 4, localOnly: true,
    maxTranslationRequests: -2, maxTranslationChars: 5000000
  }));
  assert.deepEqual(legacy.endpoints.map(ep => [ep.id, ep.url]), [
    ["chat", "https://chat.example.test/v1"],
    ["translate", "https://quick.example.test/v1"]
  ]);
  assert.deepEqual(legacy.routes.chat, {endpoint: "chat", model: "chat"});
  assert.deepEqual(legacy.routes.translate, {endpoint: "translate", model: "quick"});
  assert.deepEqual(legacy.routes.full, {endpoint: "", model: ""});
  assert.deepEqual(legacy.routes.oc, {endpoint: "", model: ""});
  assert.equal(legacy.translationConcurrency, 16);
  assert.equal(legacy.localOnly, true);
  assert.equal(legacy.maxTranslationRequests, 0);
  assert.equal(legacy.maxTranslationChars, 5000000);
  assert.deepEqual(legacy.openCode, {
    effort: "default", timeout: 180, auto: true, background: true, instructions: ""
  });

  const v2 = core.readPreferences(JSON.stringify({
    version: 2,
    endpoints: [
      {id: "direct", name: "Direct", url: "https://api.example.test/v1",
        models: ["old"], keyUsed: true},
      {id: "retired", name: "Retired", url: "http://127.0.0.1:4096", oc: true}
    ],
    routes: {
      chat: {endpoint: "direct", model: "chat-model"},
      translate: {endpoint: "retired", model: "quick"},
      oc: {endpoint: "retired", model: "old/model"}
    },
    openCode: {effort: "high", timeout: 300, auto: false, background: false,
      instructions: "x".repeat(4100), permissions: "allow"},
    translationConcurrency: 2,
    maxTranslationRequests: 12
  }));
  assert.deepEqual(v2.endpoints.map(ep => ep.id), ["direct"]);
  assert.equal(v2.endpoints[0].ocProtocol, "chat");
  assert.deepEqual(v2.endpoints[0].models, ["old"]);
  assert.equal(v2.endpoints[0].keyUsed, true);
  assert.deepEqual(v2.routes.chat, {endpoint: "direct", model: "chat-model"});
  assert.deepEqual(v2.routes.translate, {endpoint: "", model: ""});
  assert.deepEqual(v2.routes.full, {endpoint: "", model: ""});
  assert.deepEqual(v2.routes.oc, {endpoint: "", model: ""});
  assert.deepEqual(v2.openCode, {
    effort: "high", timeout: 300, auto: false, background: false,
    instructions: "x".repeat(4000)
  });
  assert.equal(v2.translationConcurrency, 2);
  assert.equal(v2.maxTranslationRequests, 12);
  assert.equal(v2.maxTranslationChars, 0);

  const invalid = core.readPreferences(JSON.stringify({
    version: 3,
    endpoints: [{id: "a", name: "A", url: "https://a.test/v1", ocProtocol: "constructor"}],
    routes: {},
    openCode: {effort: "max", timeout: -1, instructions: []},
    translationConcurrency: 17,
    maxTranslationRequests: 1.5
  }));
  assert.equal(invalid.endpoints[0].ocProtocol, "chat");
  assert.equal(invalid.openCode.effort, "default");
  assert.equal(invalid.openCode.timeout, 180);
  assert.equal(invalid.openCode.instructions, "");
  assert.equal(invalid.translationConcurrency, 16);
  assert.equal(invalid.maxTranslationRequests, 0);

  const empty = core.readPreferences("{}");
  assert.deepEqual(empty.endpoints, [{id: "chat", name: "对话服务", url: "", models: []}]);
  assert.deepEqual(empty.routes.chat, {endpoint: "chat", model: ""});
});

test("config resolves credentials per endpoint and keeps every route independent", () => {
  const raw = {
    version: 3,
    endpoints: [
      {id: "direct", name: "Direct", url: "https://chat.example.test/v1", models: ["chat"], keyUsed: true},
      {id: "quick", name: "Quick", url: "https://quick.example.test/v1", models: ["quick"], keyUsed: true},
      {id: "full", name: "Full", url: "https://full.example.test/v1", models: ["full"]},
      {id: "agent-ep", name: "Agent", url: "https://agent.example.test/v1", models: ["agent"],
        keyUsed: true, ocProtocol: "responses"}
    ],
    routes: {
      chat: {endpoint: "direct", model: "chat"},
      translate: {endpoint: "quick", model: "quick"},
      full: {endpoint: "full", model: "full"},
      oc: {endpoint: "agent-ep", model: "org/agent"}
    },
    openCode: {effort: "medium", timeout: 600, auto: true, background: false, instructions: "system"},
    translationConcurrency: 2,
    localOnly: true,
    maxTranslationRequests: 10,
    maxTranslationChars: 20000
  };
  let seen;
  const resolved = core.config(JSON.stringify(raw), endpoints => {
    seen = endpoints.map(ep => ep.id);
    return {values: new Map([["direct", "chat-key"], ["agent-ep", "agent-key"]])};
  });
  assert.deepEqual(seen, ["direct", "quick", "full", "agent-ep"]);
  assert.equal(resolved.chatEndpointId, "direct");
  assert.equal(resolved.baseURL, "https://chat.example.test/v1");
  assert.equal(resolved.model, "chat");
  assert.equal(resolved.apiKey, "chat-key");
  assert.equal(resolved.translateEndpointId, "quick");
  assert.equal(resolved.translateURL, "https://quick.example.test/v1");
  assert.equal(resolved.translateModel, "quick");
  assert.equal(resolved.translateKey, "");
  assert.equal(resolved.translateMissingKey, true);
  assert.equal(resolved.fullEndpointId, "full");
  assert.equal(resolved.fullURL, "https://full.example.test/v1");
  assert.equal(resolved.fullModel, "full");
  assert.equal(resolved.fullKey, "");
  assert.equal(resolved.fullMissingKey, undefined);
  assert.deepEqual(resolved.managed, {
    options: resolved.openCode, id: "agent-ep", url: "https://agent.example.test/v1",
    protocol: "responses", model: "org/agent", apiKey: "agent-key", missingKey: false
  });
  assert.equal(resolved.openCode.effort, "medium");
  assert.equal(resolved.openCode.timeout, 600);
  assert.equal(resolved.openCode.auto, true);
  assert.equal(resolved.openCode.background, false);
  assert.equal(resolved.openCode.instructions, "system");
  assert.equal(resolved.translationConcurrency, 2);
  assert.equal(resolved.localOnly, true);
  assert.equal(resolved.maxTranslationRequests, 10);
  assert.equal(resolved.maxTranslationChars, 20000);

  const missing = core.config(JSON.stringify(raw), () => ({values: new Map()}));
  assert.equal(missing.managed.apiKey, "");
  assert.equal(missing.managed.missingKey, true);
  assert.equal(missing.translateMissingKey, true);
  assert.equal(missing.fullMissingKey, undefined);
  assert.equal(missing.baseURL, "https://chat.example.test/v1");
  assert.equal(missing.fullURL, "https://full.example.test/v1");

  const disabled = {
    ...raw,
    routes: {...raw.routes, oc: {endpoint: "agent-ep", model: ""}}
  };
  const none = core.config(JSON.stringify(disabled), () => ({values: new Map()}));
  assert.equal(none.managed, undefined);
  assert.equal(none.chatEndpointId, "direct");
  assert.equal(none.fullModel, "full");
});

test("indexModels uses the injected network adapter, protocol auth and local-only policy", async () => {
  function reply(body, {status = 200, type = "application/json"} = {}) {
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: {get: name => name.toLowerCase() === "content-type" ? type : null},
      async json() {return typeof body === "string" ? JSON.parse(body) : body;}
    };
  }
  for (const [protocol, authorization, anthropicKey] of [
    ["chat", "Bearer secret", undefined],
    ["responses", "Bearer secret", undefined],
    ["anthropic", undefined, "secret"]
  ]) {
    const requests = [];
    const network = {
      fetch: async (url, options) => {
        requests.push({url, options});
        return reply({data: [{id: "b"}, {id: "a"}, "a", {id: ""}, {id: 123},
          {id: "x".repeat(512)}, "c"]});
      }
    };
    const models = await core.indexModels({
      network,
      endpoint: {url: protocol === "anthropic" ? "https://api.test/" : "https://api.test/v1/",
        ocProtocol: protocol},
      apiKey: "secret"
    });
    assert.deepEqual(models, ["a", "b", "c"]);
    assert.equal(requests.length, 1);
    const {url, options} = requests[0];
    assert.equal(url, "https://api.test/v1/models");
    assert.equal(options.headers.Authorization, authorization);
    assert.equal(options.headers["x-api-key"], anthropicKey);
    assert.equal(options.headers["anthropic-version"],
      protocol === "anthropic" ? "2023-06-01" : undefined);
    assert.equal(options.headers.Accept, "application/json");
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    assert.ok(!url.includes("secret"));
  }

  let calls = 0;
  const blocked = {
    fetch: async () => {
      calls++;
      return reply({data: [{id: "a"}]});
    }
  };
  await assert.rejects(core.indexModels({
    network: blocked, endpoint: {url: "https://api.test/v1"}, apiKey: "k", localOnly: true
  }), /仅本机访问/);
  assert.equal(calls, 0);
  await assert.rejects(core.indexModels({
    network: blocked, endpoint: {url: "https://api.test/v1"}, apiKey: "k", required: true
  }), /仅本机访问/);
  assert.equal(calls, 0);
  await assert.rejects(core.indexModels({
    network: blocked, endpoint: {url: "https://api.test/v1?key=hidden"}
  }), /凭据或参数/);
  assert.equal(calls, 0);

  const loop = {
    fetch: async url => {
      calls++;
      assert.equal(url, "http://127.0.0.1:11434/v1/models");
      return reply({data: [{id: "local"}]});
    }
  };
  assert.deepEqual(await core.indexModels({
    network: loop, endpoint: {url: "http://127.0.0.1:11434/v1"}, localOnly: true
  }), ["local"]);
  assert.equal(calls, 1);

  for (const [response, expected] of [
    [reply({error: "x"}, {status: 401}), /HTTP 401/],
    [reply({data: [{id: "a"}]}, {type: "text/plain"}), /模型列表/],
    [reply({data: []}), /列表为空/]
  ]) {
    const network = {fetch: async () => response};
    await assert.rejects(core.indexModels({
      network, endpoint: {url: "https://api.test/v1"}
    }), expected);
  }
});

test("config adapters delegate protocol, config and model access without rendering a dialog", async () => {
  const S = {core};
  const preferences = new Map([[core.CONFIG_PREF, JSON.stringify({
    version: 3,
    endpoints: [{id: "direct", name: "Direct", url: "https://api.test/v1",
      models: ["m"], keyUsed: true}],
    routes: {chat: {endpoint: "direct", model: "m"}},
    localOnly: false
  })]]);
  S.credentials = {read: () => ({values: new Map([["direct", "key"]])})};
  const context = {
    Scholar: S,
    URL,
    Services: {prefs: {getStringPref: key => preferences.get(key) ?? "{}"}}
  };
  vm.runInNewContext(fs.readFileSync("plugin/src/config.js", "utf8"), context);
  assert.equal(S.endpoint("https://api.test/v1/"), "https://api.test/v1");
  assert.equal(S.ocProvider("https://api.test", "anthropic").baseURL, "https://api.test/v1");
  assert.equal(S.config().managed, undefined);
  assert.equal(S.config().baseURL, "https://api.test/v1");
  assert.equal(S.config().apiKey, "key");
  assert.doesNotThrow(() => S.access.check("https://api.test/v1"));

  const requests = [];
  const win = {
    fetch: async (url, options) => {
      requests.push([url, options]);
      return {
        ok: true, status: 200,
        headers: {get: name => name === "content-type" ? "application/json" : null},
        json: async () => ({data: [{id: "m"}]})
      };
    }
  };
  assert.deepEqual(await S.indexModels(win, {url: "https://api.test/v1"}, "key"), ["m"]);
  assert.equal(requests[0][0], "https://api.test/v1/models");
  assert.equal(requests[0][1].headers.Authorization, "Bearer key");

  preferences.set(core.CONFIG_PREF, JSON.stringify({localOnly: true}));
  assert.throws(() => S.access.check("https://api.test/v1"), /仅本机访问/);
});

test("settings installs only its view, leaving shared controls and service adapters intact", () => {
  const Scholar = {core};
  const context = vm.createContext({Scholar});
  for(const name of ["controls","config"]) {
    vm.runInContext(fs.readFileSync("plugin/src/"+name+".js", "utf8"), context);
  }
  for(const name of ["el","dialog","alert","busyButton","buttonTask","editConfig","config","indexModels"]) {
    assert.equal(typeof Scholar[name],"function");
  }
  const installed = {...Scholar};
  vm.runInContext(fs.readFileSync("plugin/src/settings.js", "utf8"), context);
  assert.equal(typeof Scholar.settings, "function");
  assert.deepEqual({...installed, settings:Scholar.settings}, Scholar);
});
