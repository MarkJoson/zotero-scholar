"use strict";
const assert=require("node:assert/strict"),test=require("node:test"),fs=require("node:fs");
const core=require("./core.cjs");
function db(){
  const db={rows:new Map(),writes:[],async read(){return new Map(this.rows);},async close(){},
    async commit(put,remove){
      if(db.fail)throw Error("disk full");
      db.writes.push([...put.keys(),...remove]);
      for(const k of remove)db.rows.delete(k);
      for(const [k,v] of put)db.rows.set(k,v);
    }};
  return db;
}
const copy=value=>JSON.parse(JSON.stringify(value));
function fixture(){
  const study={id:"t",kind:"full",status:"已完成",result:"ATTACH01",revisions:[{number:1,adopted:true},{number:2,adopted:false}]};
  const messages=[{role:"assistant",text:"translated",study}];
  const s={id:"s",title:"paper",backend:"chat",messages,draft:"旧草稿"};
  const fork={...copy(s),id:"fork"};
  fork.messages[0].study.forkOwner=s.id;
  return {version:1,projects:{p:{active:"s",sessions:[s,fork],composer:{draft:"",backend:"chat",effort:"default"}}},
    plans:[{owner:"s",id:"t",seq:1,phases:[],runs:[{number:1}],events:[{seq:1}]}],research:{watch:{next:42}}};
}
test("V12 atomic import, fork isolation, migration replay, old version divergence and incomplete records",async()=>{
  const db1=db(),r=new core.Records(db1),state=fixture();
  await r.open("digest");
  db1.fail=true;
  await assert.rejects(r.save(state),/disk full/);
  assert.equal(db1.rows.size,0);
  db1.fail=false;
  await r.save(state);
  assert.equal(await r.save(state),0);
  const imported=copy((await new core.Records(db1).open("digest")).state);
  const expected=copy(state),[source,fork]=expected.projects.p.sessions;
  const {study,...view}=source.messages[0];
  expected.tasks=[{id:"t",projectId:"p",owner:"s",backend:"chat",view,study}];
  source.messages[0]={...view,taskRef:{taskId:"t"}};
  fork.messages[0].taskRef={taskId:"t",readOnly:true};
  assert.deepEqual(imported,expected);
  assert.equal((await r.open("other")).changed,true);
  assert.ok(!db1.rows.get('["message","s",0]').includes("ATTACH01"));
  state.projects.p.sessions[0].messages[0].study.status="重新编译";
  assert.equal(await r.save(state),1);
  const stored=await r.read();
  assert.equal(stored.projects.p.sessions[1].messages[0].study.status,"已完成");
  db1.rows.delete('["event","s","t",0]');
  await assert.rejects(r.read(),/缺失记录/);
});
test("V12/V13 store import never writes the legacy source, drafts bypass transcript serialization and failed writes retry",async()=>{
  const database=db(),S={core};
  const legacy=JSON.stringify(fixture());
  let digest="before";
  const io={exists:async()=>true,readUTF8:async()=>legacy,computeHexDigest:async()=>digest,
    writeUTF8(){throw Error("legacy file modified");}};
  new Function("Scholar","IOUtils",fs.readFileSync("plugin/src/store.js","utf8"))(S,io);
  const store=S.store;
  database.fail=true;
  await assert.rejects(store.init("old",database),/disk full/);
  store.touch();
  await store.flush();
  assert.equal(database.rows.size,0);
  database.fail=false;
  await store.init("old",database);
  const session=store.allSessions()[0];
  Object.defineProperty(session.messages[0],"tripwire",{enumerable:true,configurable:true,get(){throw Error("draft accessed transcript");}});
  for(let i=0;i<100;i++){
    session.draft="draft"+i;
    store.touchDraft("p",session);
    await store.flush();
    assert.deepEqual(database.writes.at(-1),['["draft","p","s"]']);
  }
  delete session.messages[0].tripwire;
  const composer=store.compose("p","chat","default");
  composer.draft="pending";
  store.touchDraft("p",composer);
  database.fail=true;
  await assert.rejects(store.flush(),/disk full/);
  database.fail=false;
  await store.flush();
  digest="downgraded";
  await store.init("old");
  assert.match(store.migrationNotice,/未自动合并/);
  assert.equal(store.allSessions()[0].draft,"draft99");
  assert.equal(store.liveProject("p").composer.draft,"pending");
  assert.equal((await store.readPersisted()).plans[0].runs.length,1);
  await store.close();
});

function schema3(){
  return new Map(Object.entries({
    manifest:{schema:3,legacy:"digest",fields:{version:1},projects:["p"],research:[],plans:[["s","t"]]},
    '["project","p"]':{attrs:{active:"s"},sessions:["s"],composer:false},
    '["session","s"]':{info:{backend:"chat",title:"Paper"},count:1},
    '["draft","p","s"]':"draft",
    '["message","s",0]':{body:{role:"assistant",text:"ready"},task:"t"},
    '["task","s","t"]':{id:"t",projectId:"tex",revisions:[{edition:"v1",result:"A",adopted:true}]},
    '["plan","s","t"]':{plan:{owner:"s",id:"t",seq:1,phases:[]},events:1,runs:1},
    '["event","s","t",0]':{seq:1,type:"created"},
    '["run","s","t",0]':{number:1}
  }).map(([k,v])=>[k,JSON.stringify(v)]));
}

test("V12 frozen schema 3 upgrades atomically once and preserves a task after the last session disappears",async()=>{
  const database=db();database.rows=schema3();
  const records=new core.Records(database);
  database.fail=true;
  await assert.rejects(records.open("digest"),/disk full/);
  assert.deepEqual(database.rows,schema3());
  database.fail=false;
  const {state}=await records.open("digest");
  assert.equal(JSON.parse(database.rows.get("manifest")).schema,4);
  assert.equal(state.tasks[0].projectId,"p");
  assert.equal(state.tasks[0].study.projectId,"tex");
  assert.deepEqual(state.projects.p.sessions[0].messages[0].taskRef,{taskId:"t"});
  assert.ok(!database.rows.has('["task","s","t"]'));
  assert.equal((await records.open("digest")).changed,false);
  assert.equal(database.writes.length,1);
  state.projects.p={sessions:[],active:null};
  await records.save(state);
  assert.equal(records.hasOwner("s","t"),true);
  assert.equal(records.hasOwner("other","t"),false);
  await records.saveUsage("s",{full:{total:4}},{id:"t",costs:[{round:1}]},{});
  const reopened=(await new core.Records(database).open("digest")).state;
  assert.equal(reopened.projects.p.sessions.length,0);
  assert.deepEqual(reopened.tasks[0].study.revisions,[{edition:"v1",result:"A",adopted:true}]);
  assert.deepEqual(reopened.tasks[0].study.costs,[{round:1}]);
  assert.deepEqual(reopened.tasks[0].detachedUsage,{full:{total:4}});
  assert.equal(reopened.plans[0].events.length,1);
});

test("V12 migration disambiguates independent jobs and resolves earlier forks and batch links without mutating the source",async()=>{
  const input=fixture();
  const sessions=input.projects.p.sessions;
  const duplicate=copy(sessions[0]);
  duplicate.id="d";
  duplicate.usage={full:{calls:{"call/old":{task:"t",total:73}}}};
  duplicate.messages.push({parentTask:"t",revisionRef:{id:"t",edition:"v2"}});
  sessions.unshift(sessions.pop());
  sessions[0].messages[0].study.forkOwner="d";
  sessions.push(duplicate);
  input.plans.push({...copy(input.plans[0]),owner:"d"},{...copy(input.plans[0]),owner:"missing"});
  input.research.batches={groups:[{rows:[{session:"d",job:"t"}]}]};
  const original=copy(input);
  const state=core.migrateTasks(input);
  assert.deepEqual(input,original);
  assert.deepEqual(state.tasks.map(t=>t.id),["t","t-2"]);
  assert.deepEqual(state.plans.map(p=>p.id),["t","t-2"]);
  assert.deepEqual(state.projects.p.sessions[2].usage.full.calls["call/old"],{task:"t-2",total:73});
  assert.deepEqual(state.migration.aliases,[["d","t","t-2"]]);
  assert.equal(state.migration.quarantined[0].owner,"missing");
  assert.match(state.migration.issues[0],/missing/);
  assert.equal(state.research.batches.groups[0].rows[0].job,"t-2");
  assert.deepEqual(state.projects.p.sessions[0].messages[0].taskRef,{taskId:"t-2",readOnly:true});
  assert.deepEqual(state.projects.p.sessions[2].messages[1],{parentTask:"t-2",revisionRef:{id:"t-2",edition:"v2"}});
  const database=db(),records=new core.Records(database);
  await records.open("digest");
  await records.save(state);
  assert.deepEqual((await records.open("digest")).state.migration,state.migration);
});

test("V13 save one session, one message and one event without reading unrelated history, retaining numeric page order",async()=>{
  const database=db(),r=new core.Records(database);
  const state=core.migrateTasks(fixture());
  const [s,other]=state.projects.p.sessions;
  s.messages.push(...Array.from({length:112},(_,i)=>({role:"user",text:String(i+1)})));
  const plan=state.plans[0];
  plan.events=Array.from({length:140},(_,i)=>({seq:i+1}));
  plan.seq=140;
  await r.open(null);
  await r.save(state);
  const trap={enumerable:true,get(){throw Error("serialized unrelated data");}};
  Object.defineProperty(other.messages[0],"tripwire",trap);
  Object.defineProperty(s.messages[2],"tripwire",trap);
  Object.defineProperty(plan.events[0],"tripwire",trap);
  s.title="Updated";
  assert.equal(await r.commit({sessions:[s]}),true);
  assert.deepEqual(database.writes.at(-1),['["session","s"]']);
  const update={messages:[{sessionId:"s",seq:113,body:{role:"user",text:"last"}}]};
  database.fail=true;
  await assert.rejects(r.commit(update),/disk full/);
  assert.equal((await r.messages("s")).at(-1).seq,112);
  database.fail=false;
  await r.commit(update);
  assert.deepEqual(database.writes.at(-1).sort(),['["message","s",113]','["session","s"]']);
  const last=await r.messages("s"),previous=await r.messages("s",last[0].seq);
  assert.equal(last.at(-1).body.text,"last");
  assert.deepEqual([...previous,...last].map(m=>m.seq),Array.from({length:100},(_,i)=>14+i));
  plan.events.push({seq:++plan.seq});
  assert.equal(await r.commit({plans:[plan]}),true);
  assert.deepEqual(database.writes.at(-1).sort(),['["event","s","t",140]','["plan","s","t"]']);
  assert.deepEqual((await r.events("t",138)).map(e=>e.seq),[139,140,141]);
  const [newest]=await r.sessions("p",undefined,1);
  assert.equal(newest.title,"Updated");
  assert.equal((await r.sessions("p",newest))[0].id,"fork");
  assert.equal(await r.commit({messages:[{sessionId:"missing",seq:0,body:{}}]}),false);
});

test("V12 legacy divergence separates changed drafts, new sessions and conflicting rules without rewriting either side",async()=>{
  const database=db(),records=new core.Records(database),before=fixture();
  before.research.watch={rules:[{id:"rule",query:"common"}]};
  await records.open("original");
  records.importLegacy(before);
  const normalized=core.migrateTasks(before);
  normalized.projects.p.sessions[0].status="idle";
  await records.save(normalized);
  assert.deepEqual(await records.compareLegacy(before),[]);
  const after=copy(before);
  after.projects.p.sessions[0].draft="saved in old version";
  after.research.watch.rules[0].query="old edit";
  normalized.projects.p.sessions.push({id:"extra",draft:"",messages:[],title:"New"});
  normalized.research.watch.rules[0].query="current edit";
  await records.save(normalized);
  const upgraded=new core.Records(database);
  await upgraded.open("other");
  const previous=new Map(database.rows);
  const changes=await upgraded.compareLegacy(after);
  assert.deepEqual(changes.sort((a,b)=>a.kind.localeCompare(b.kind)),[
    {kind:"draft",key:"s",change:"legacy"},
    {kind:"session",key:"extra",change:"current"},
    {kind:"watch",key:"rule",change:"conflict"}
  ]);
  assert.deepEqual(database.rows,previous);
  after.research.watch.rules[0].query="current edit";
  assert.equal((await upgraded.compareLegacy(after)).length,2);
});

test("V13 research records use stable keys, preserve order and remove deleted members",async()=>{
  const database=db(),r=new core.Records(database),state=core.migrateTasks(fixture());
  state.research.watch={rules:[{id:"first",enabled:true},{id:"next",enabled:true}],active:"first"};
  await r.open(null);
  await r.save(state);
  const [first,next]=state.research.watch.rules;
  first.enabled=false;
  assert.equal(await r.commit({items:[{kind:"watch",id:first.id,value:first}]}),true);
  assert.deepEqual(database.writes.at(-1),['["item","watch","first"]']);
  assert.deepEqual((await r.read()).research,state.research);
  await r.commit({research:{watch:{rules:[next],active:"next"}}});
  assert.equal(database.rows.has('["item","watch","first"]'),false);
  assert.deepEqual((await r.read()).research.watch,{rules:[next],active:"next"});
  await r.commit({research:{watch:{rules:[{legacy:true}]}}});
  assert.deepEqual((await r.read()).research.watch,{rules:[{legacy:true}]});
  assert.equal(database.rows.has('["item","watch","next"]'),false);
});

test("V13 store loads older pages only on request, drops stale UI responses and keeps hidden history across save",async()=>{
  const database=db(),S={core};
  const rows=Array.from({length:121},(_,i)=>({role:i%2?"assistant":"user",text:"turn"+i}));
  const raw={version:1,projects:{p:{active:"s",sessions:[{id:"s",backend:"chat",title:"history",draft:"",messages:rows}]}}};
  const records=new core.Records(database);
  await records.open(null);
  await records.save(raw);
  database.readWindow=async()=>{
    const recent=await database.read();
    for(let i=0;i<71;i++)recent.delete(JSON.stringify(["message","s",i]));
    return {rows:recent,offsets:new Map([["s",71]])};
  };
  const cursors=[];
  database.messages=async(id,before,size)=>{
    cursors.push(before);
    const page=[];
    for(let i=Math.max(0,before-size);i<before;i++)
      page.push({seq:i,body:JSON.parse(database.rows.get(JSON.stringify(["message",id,i]))).body});
    return page;
  };
  const io={exists:async()=>false,readUTF8(){},writeUTF8(){throw Error("old file changed");}};
  new Function("Scholar","IOUtils",fs.readFileSync("plugin/src/store.js","utf8"))(S,io);
  await S.store.init("old",database);
  const session=S.store.allSessions()[0];
  assert.equal(session.messages.length,50);
  assert.equal(session.historyOffset,71);
  assert.equal(session.messages[0].text,"turn71");
  S.store.touch();
  await S.store.flush();
  assert.equal((await records.read()).projects.p.sessions[0].messages.length,121);
  const history=await S.store.earlier(session,{all:true});
  assert.equal(history.length,71);
  assert.equal(session.messages.length,50);
  await S.store.earlier(session,{prepend:true,current:()=>false});
  assert.equal(session.historyOffset,71);
  await Promise.all([S.store.earlier(session,{prepend:true}),S.store.earlier(session,{prepend:true})]);
  assert.deepEqual(cursors,[71,71,71,21]);
  assert.deepEqual(session.messages,rows);
  assert.equal(session.historyOffset,0);
  await S.store.close();
});

test("V13 prompts and memory tools read the same history before and after loading an earlier UI page",async()=>{
  async function ask(loadEarlier){
    const data={},requests=[],database=db();
    const S={core,lab:{register:feature=>S.feature=feature,data:()=>data,mount(){}}};
    const io={exists:async()=>false,readUTF8(){},writeUTF8(){throw Error("unexpected legacy write");}};
    for(const name of ["store","memory","controller"])
      new Function("Scholar","IOUtils",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S,io);
    const history=Array.from({length:120},(_,i)=>({role:i%2?"assistant":"user",text:"turn "+i,contextUsage:{keys:[]}}));
    history[1].contextUsage.keys=["forgotten.1"];
    const r=new core.Records(database);
    await r.open(null);
    await r.save({version:1,projects:{p:{active:"s",sessions:[{id:"s",backend:"chat",title:"test",draft:"",messages:history}]}}});
    database.readWindow=async()=>{
      const rows=await database.read();
      for(let i=0;i<70;i++)rows.delete(JSON.stringify(["message","s",i]));
      return {rows,offsets:new Map([["s",70]])};
    };
    database.messages=async(id,before,size)=>history.slice(Math.max(0,before-size),before)
      .map((body,i)=>({seq:Math.max(0,before-size)+i,body}));
    await S.store.init("old",database);
    S.config=()=>({baseURL:"https://example.invalid",model:"fixture"});
    S.mount=()=>({render(){},destroy(){}});
    S.endpoint=value=>value;
    S.alert=(_,msg)=>assert.fail(msg);
    const ctx={key:"p",win:{AbortController},title:"paper",parent:{libraryID:1,key:"key"}};
    S.agentRuntime={async run({messages,onContextInput,session}){
      const read=number=>S.feature.invoke(ctx,session,{action:"read",number},{onContextInput});
      assert.throws(()=>read(2),/未找到/);
      requests.push({messages,first:read(1).text});
      return "answer";
    }};
    const view=S.connect(ctx);
    const session=view.state().session;
    if(loadEarlier)await view.act("earlier",session);
    const offset=session.historyOffset;
    await view.act("send","latest question");
    assert.equal(session.historyOffset,offset);
    assert.equal(session.messages.at(-1).text,"answer");
    assert.equal(requests[0].first,"turn 0");
    assert.match(requests[0].messages[0].content,/turn 0/);
    await view.act("fork",session.messages.length-1);
    assert.equal(view.state().session.messages.length,122);
    assert.equal(view.state().session.messages[0].text,"turn 0");
    await S.store.close();
    return requests;
  }
  assert.deepEqual(await ask(true),await ask(false));
});

test("V12 schema 3 orphan rows are preserved for inspection, never silently dropped or claimed",async()=>{
  const database=db();database.rows=schema3();
  const sourceKey='["task","deleted","orphan"]',value=JSON.stringify({id:"orphan",result:"hidden"});
  database.rows.set(sourceKey,value);
  const first=(await new core.Records(database).open("digest")).state;
  assert.deepEqual(first.tasks.map(t=>t.id),["t"]);
  assert.deepEqual(first.migration.quarantined,[{sourceKey,value}]);
  const retry=(await new core.Records(database).open("digest")).state;
  assert.deepEqual(retry.migration,first.migration);
  assert.match(retry.migration.issues[0],/orphan/);
});

test("V12 never switch schema before validating the source dataset version and referenced rows",async()=>{
  const database=db();
  database.rows=schema3();
  const m=JSON.parse(database.rows.get("manifest"));
  m.fields.version=42;
  database.rows.set("manifest",JSON.stringify(m));
  const unknown=new Map(database.rows);
  await assert.rejects(new core.Records(database).open(null),/旧会话数据版本/);
  assert.deepEqual(database.rows,unknown);
  database.rows=schema3();
  database.rows.delete('["task","s","t"]');
  const damaged=new Map(database.rows);
  await assert.rejects(new core.Records(database).open(null),/缺失记录/);
  assert.deepEqual(database.rows,damaged);
  assert.equal(database.writes.length,0);
});
