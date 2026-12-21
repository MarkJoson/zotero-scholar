"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const core=require("./core.cjs");
function fixture(){
  const S={core},rows=new Map(),timers=new Map();
  const writes=[];
  let fail=false;
  const db={
    read:async()=>new Map(rows),
    async commit(changed,removed){
      if(fail)throw Error("disk full");
      for(const k of removed)rows.delete(k);
      for(const [k,v] of changed)rows.set(k,v);
      writes.push([...changed.keys()]);
    },
    async close(){}
  };
  const io={exists:async()=>false,readUTF8(){},writeUTF8(){throw Error("unexpected legacy write");}};
  const host={ItemTreeManager:{registerColumn:()=>"column",unregisterColumn(){},refreshColumns(){}}};
  const schedule=(fn,delay)=>{timers.set(delay,fn);return delay;};
  function install(name){
    new Function("Scholar","IOUtils","Zotero","setTimeout","clearTimeout",fs.readFileSync("plugin/src/"+name+".js","utf8"))
      (S,io,host,schedule,k=>timers.delete(k));
  }
  install("store");
  return {S,db,install,writes,fail:value=>{fail=value;},timers,run(delay){
    const fn=timers.get(delay);
    timers.delete(delay);
    fn();
  }};
}

test("the store runs restorers before import, notifies readers after durability and retains no dependency on a UI or agent",async()=>{
  const {S,db,writes}=fixture(),events=[];
  for(const name of ["usage","plans","columns","revisions"])
    Object.defineProperty(S,name,{get(){throw Error("unexpected business dependency "+name);}});
  const store=S.store;
  const remove=store.onRestore(({projects})=>{
    events.push(["restore",writes.length]);
    projects.set("p",{active:null,sessions:[]});
  });
  store.onOpen(async()=>{
    events.push(["open",writes.length]);
    assert.ok((await store.readPersisted()).projects.p);
  });
  await store.init("profile",db);
  remove();
  await store.init("profile",db);
  assert.deepEqual(events,[["restore",0],["open",1],["open",1]]);
  await store.close();
});

test("rolled back writes do not refresh columns, detached tasks survive in the summary, and stop unsubscribes",async()=>{
  const {S,db,install,fail,timers,run}=fixture();
  install("usage");
  install("columns");
  const {store,columns}=S,events=[];
  await store.init("profile",db);
  const item={libraryID:1,key:"ABCDEFGH",isRegularItem:()=>true};
  const session=store.createLive("1:ABCDEFGH","chat");
  const message={role:"assistant",text:"job",study:{kind:"full",id:"delivery",library:1,parent:item.key,status:"已完成"}};
  session.messages.push(message);
  store.registerTask(session,message);
  await store.flush();
  columns.start();
  assert.equal(columns.summary(item),"1 个会话 · 翻译已完成");
  const off=store.onCommit(e=>events.push(e));
  message.study.status="待处理";
  store.touch({task:"delivery"});
  fail(true);
  await assert.rejects(store.flush(),/disk full/);
  assert.deepEqual(events,[]);
  assert.equal(timers.has(450),false);
  fail(false);
  await store.flush();
  assert.deepEqual(events,[{full:true}]);
  run(450);
  assert.equal(columns.summary(item),"1 个会话 · 翻译待处理");
  store.detach("1:ABCDEFGH",session,[message]);
  await store.flush();
  run(450);
  assert.equal(columns.summary(item),"翻译待处理");
  columns.stop();
  off();
  message.study.status="已完成";
  store.touch({task:"delivery"});
  await store.flush();
  assert.equal(timers.has(450),false);
  assert.equal(events.length,2);
  await store.close();
});

test("a rejected restore does not arm ordinary writes or call downstream readers",async()=>{
  const {S,db,writes}=fixture(),store=S.store;
  let opened=0;
  store.onOpen(()=>{opened++;});
  const off=store.onRestore(()=>{throw Error("recovery failed");});
  await assert.rejects(store.init("profile",db),/recovery failed/);
  store.touch();
  await store.flush();
  assert.equal(opened,0);
  assert.equal(writes.length,0);
  off();
  await store.init("profile",db);
  assert.equal(opened,1);
  await store.close();
});

test("the production composition persists and reopens call totals without a settings window",async()=>{
  const bundle=await require("../packaging/application.cjs")();
  const io={exists:async()=>false,readUTF8(){},writeUTF8(){throw Error("unexpected JSON write");}};
  const app=new Function("IOUtils",bundle+"\nreturn ScholarApplication;")(io);
  const {db}=fixture(),S=app.compose({id:"test"});
  await S.store.init("profile",db);
  const session=S.store.createLive("p","chat");
  session.title="Usage";
  S.usage.record(session,"chat",{prompt_tokens:5,completion_tokens:2},undefined,undefined,"test");
  await S.store.flush();
  await S.store.init("profile",db);
  const saved=S.store.allSessions()[0].usage;
  assert.equal(saved?.chat.total,7);
  assert.equal(saved.chat.calls["call/test"].total,7);
  await S.store.close();
});
