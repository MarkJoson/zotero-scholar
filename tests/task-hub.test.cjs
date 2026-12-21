const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const S = { studyJob: m => m.live, studyBusy: m => !!m.live?.running, tasks: { taskStatus: j => j.status, labels: { full: "全文翻译", margin: "旁注" } } };
new Function("Scholar", fs.readFileSync("plugin/src/task-hub.js", "utf8"))(S);
const at = n => ({ updatedAt: n, createdAt: n, time: n, lastActive: n, finishedAt: n, completedAt: n });
const rowMsg = (id, kind, title, status, n) => ({ ...at(n), study: { id, kind, title, phase: status === "已完成" ? "done" : "translate", status, ...at(n) }, live: { running: status === "running", status, ...at(n) } });
test("task-hub rows", () => {
  const sOld = { title: "Old Session", updatedAt: 10, createdAt: 10, messages: [] };
  const sNew = { title: "Newer Session", updatedAt: 20, createdAt: 20, messages: [] };
  const sArch = { title: "Archived Session", updatedAt: 30, createdAt: 30, archived: true, messages: [] };
  const a1 = rowMsg("job-one", "full", "Alpha Paper", "running", 1);
  const a2 = rowMsg("job-two", "margin", "Atlas Paper", "running", 2);
  const w2 = rowMsg("job-three", "margin", "Beta Notes", "waiting", 5);
  const w1 = rowMsg("job-four", "full", "Gamma Notes", "waiting", 3);
  const d1 = rowMsg("job-five", "full", "Delta Sheet", "已完成", 6);
  const d2 = rowMsg("job-six", "margin", "Epsilon Sheet", "已完成", 7);
  const arch = rowMsg("job-seven", "full", "Archived Study", "running", 9);
  sOld.messages = [{ text: "hi" }, a1, a2, w1];
  sNew.messages = [w2, d1, d2];
  sArch.messages = [arch];
  const project = { sessions: [sNew, sOld, sArch] };
  const before = JSON.stringify(project);
  const rows = S.taskHub.rows(project);
  assert.equal(JSON.stringify(project), before);
  assert.deepEqual(rows.map(r => r.message), [a2, a1, w2, w1, d2, d1]);
  assert.equal(rows[0].session, sOld);
  assert.equal(rows[0].message, a2);
  assert.deepEqual({ title: rows[0].title, agent: rows[0].agent, phase: rows[0].phase, status: rows[0].status, active: rows[0].active, waiting: rows[0].waiting }, { title: "Atlas Paper", agent: "旁注", phase: "translate", status: "running", active: true, waiting: false });
  const w = rows.find(r => r.message === w2);
  assert.equal(w.agent, "旁注"); assert.equal(w.session, sNew); assert.equal(w.active, false); assert.equal(w.waiting, true);
  const d = rows.find(r => r.message === d2);
  assert.equal(d.active, false); assert.equal(d.waiting, false);
  const ids = q => S.taskHub.rows(project, q).map(r => r.message);
  assert.deepEqual(ids("RUNNING"), [a2, a1]);
  assert.deepEqual(ids("waiting"), [w2, w1]);
  assert.deepEqual(ids("已完成"), [d2, d1]);
  assert.deepEqual(ids("BETA"), [w2]);
  assert.deepEqual(ids("JOB-FOUR"), [w1]);
  assert.deepEqual(ids("NEWER SESSION"), [w2, d2, d1]);
  assert.deepEqual(ids("archived"), []);
});

test("queue view uses snapshots, dispatches stable IDs and drops subscriptions",async()=>{
  class Element {
    constructor(text){this.textContent=text;this.children=[];this.dataset={};}
    append(...children){this.children.push(...children);}
    replaceChildren(...children){this.children=children;}
    querySelectorAll(){return [];}
    all(){return [this,...this.children.flatMap(c=>c.all())];}
  }
  let closed=false,reads=0;
  const root=new Element(),calls=[];
  const data={batches:[{batch:"batch",created:1,usage:{},rows:[
    {id:"row",job:"task",title:"A",status:"进行中",costs:{phases:[]},actions:["pause"]}
  ]}],other:[]};
  const view={tasks:{subscribe(){return ()=>{closed=true;};}},
    batches:{queue(){reads++;return structuredClone(data);},command(ctx,...args){calls.push(args);}}};
  new Function("Scholar",fs.readFileSync("plugin/src/task-hub.js","utf8"))(view);
  const panel=view.taskHub.mountQueue({root,ctx:{libraryID:1},el:(tag,cls,text)=>new Element(text),
    button:(text,run)=>Object.assign(new Element(text),{run})});
  await root.all().find(n=>n.textContent==="暂停").run();
  assert.deepEqual(calls,[["batch","row","pause"]]);
  assert.equal(reads,2);
  panel.destroy();panel.refresh();
  assert.equal(closed,true);
  assert.equal(reads,2);
});
