"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const noop = () => {};
function createHarness(followUp) {
  const errors = [];
  const alerts = [];
  const requests = [];
  let resolveDone;
  const donePromise = new Promise(resolve => { resolveDone = resolve; });

  const session = {
    id: "parent-session",
    title: "会话",
    messages: [],
    status: "idle",
    draft: "",
    backend: "chat",
    effort: "default",
    endpoint: null,
    archived: false,
    remoteIds: []
  };
  const project = { sessions: [session], active: session.id };

  const job = {id:"abc", done:donePromise};
  let toolCallback;
  const S = {
    store:{liveProject:()=>project, touch:noop},
    studyJob:m=>m.study?.id==="abc"?job:null,
    config:()=>({baseURL:"https://api.example.test/v1",model:"test-model"}),
    endpoint(url) { return String(url); },
    toolLabels: {},
    mount() {
      return { render: noop, destroy: noop };
    },
    alert(win, message) { alerts.push(String(message)); },
    researchTurn(ctx, source, targets, collection, onTool) {
      toolCallback = onTool;
      return { description: "研究助手", refs: new Map() };
    },
    agentRuntime: {
      async run(request) {
        requests.push(request);
        if (requests.length === 1) {
          const study={id:"abc",kind:"migration",status:"进行中"};
          session.messages.push({role:"assistant",agent:"migration",local:true,study,text:"迁移"});
          const finish = toolCallback("migration_preview", { action: "preview", followUp });
          assert.equal(typeof finish, "function", "researchTurn onTool must return a completion handler");
          finish({result:{job:"abc",agent:"migration",background:true}});
        }
        return requests.length === 1 ? "父任务完成" : "续接完成";
      }
    }
  };

  for(const name of ["agents","delegation","controller"]){
    const src=fs.readFileSync(path.join(__dirname,"../plugin/src",name+".js"),"utf8");
    new Function("Scholar","Zotero",src)(S,{logError:e=>errors.push(e)});
  }
  const ctx={key:"test",win:{AbortController},title:"测试文献"};
  function finishJob(){
    const child=session.messages.find(m=>m.study);
    Object.assign(child.study,{status:"已完成",caption:"迁移预览完成"});
    resolveDone();
  }
  const receiptMessages=()=>session.messages.filter(m=>m.delegation);
  return {
    S, ctx, session, project, job, errors, alerts, requests,
    receiptMessages, finishJob
  };
}

async function runScenario(followUp) {
  const h = createHarness(followUp);
  const view = h.S.connect(h.ctx, null);
  assert.ok(view && typeof view.act === "function");

  await view.act("send", "test");
  assert.deepEqual(h.alerts, []);
  assert.equal(h.requests.length, 1, "initial turn must make one request");
  assert.equal(h.errors.length, 0);

  h.session.draft = "keep this draft";
  h.finishJob();

  await new Promise(resolve=>setImmediate(resolve));
  const receipts = h.receiptMessages();
  assert.equal(receipts.length, 1, "exactly one passive receipt must be delivered");
  assert.match(receipts[0].text,/迁移预览完成/);
  assert.ok(!receipts[0].text.includes("abc"));
  assert.equal(h.session.messages.filter(message => message.hidden).length, 0);
  assert.equal(h.session.messages.filter(message => message.role === "user").length, 1);
  assert.ok(Array.isArray(receipts[0].childTasks), "receipt must carry childTasks metadata");
  assert.equal(receipts[0].childTasks.length, 1, "receipt must list each child task once");
  assert.equal(receipts[0].childTasks[0].job, "abc");
  assert.equal(receipts[0].childTasks[0].sessionId, "parent-session");
  assert.equal(typeof receipts[0].childTasks[0].title, "string");
  assert.deepEqual(Object.keys(receipts[0].childTasks[0]).sort(), ["job", "sessionId", "title"]);
  assert.equal(receipts[0].childTasks.filter(task => task.job === "abc").length, 1,
    "duplicate child task IDs must be excluded");

  if (!followUp) {
    assert.equal(h.requests.length, 1, "followUp:false must not start another model request");
    assert.equal(h.session.draft, "keep this draft");
  } else {
    assert.equal(h.requests.length, 2, "followUp:true must start exactly one resumed request");

    assert.equal(h.session.draft, "keep this draft", "resumed turn must preserve the draft");
    assert.equal(h.project.active, h.session.id, "resumed work must not switch the active session");
    assert.equal(h.project.sessions.length, 1);

    const second = h.requests[1];
    const lastMessage = second.messages[second.messages.length - 1];
    assert.equal(lastMessage.role, "user", "resumed provider messages must end with a transient user message");
    const content = String(lastMessage.content || "");
    assert.ok(content.includes("test"), "transient message must include the original goal");
    assert.ok(content.includes("abc"), "transient message must include the child job receipt");
    assert.ok(content.includes("{"), "transient receipt should be serialized as JSON");

    assert.equal(h.session.messages.filter(message => message.role === "user").length, 1,
      "resumed request must not create a visible duplicate user message");
    if (second.session && second.session.id) {
      assert.equal(second.session.id, h.session.id);
    }
  }
}

test("reader delegation delivers one passive receipt when followUp is false", async () => {
  await runScenario(false);
});

test("reader delegation resumes exactly once with a transient receipt when followUp is true", async () => {
  await runScenario(true);
});
