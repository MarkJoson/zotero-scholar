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
  assert.deepEqual(copy((await new core.Records(db1).open("digest")).state),state);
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
