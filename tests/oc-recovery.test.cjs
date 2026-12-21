const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const core=require("./core.cjs");

function database(){
  const rows=new Map(),entries=new Map();
  return {
    entries,read:async()=>new Map(rows),operations:async()=>new Map(),
    lookup:async id=>structuredClone(entries.get(id)),
    pending:async kind=>[...entries.values()].filter(e=>e.intent.kind===kind && !e.receipt).map(e=>e.intent),
    async commit(put,remove,edits=[]){
      if(this.fail && edits.some(e=>e.entry.receipt))throw Error("lost receipt");
      for(const key of remove)rows.delete(key);
      for(const [key,value] of put)rows.set(key,value);
      for(const {entry} of edits)entries.set(entry.intent.id,structuredClone(entry));
    },async close(){}
  };
}
const room={id:"ses_old",outcome:"succeeded",model:{id:"mock",providerID:"test"},
  permissions:[{action:"*",resource:"*",effect:"deny"}]};
const queued={type:"user",id:"q1",sessionID:room.id};
const step={type:"assistant",id:"a1",sessionID:room.id,parentID:"q1",finish:"tool-calls",tokens:{input:4,output:2},
  content:[{type:"tool",name:"scholar_read",state:{status:"completed",output:"SECRET"}}]};
const final={...step,id:"a2",finish:"stop",tokens:{input:7,output:1},
  content:[{type:"reasoning",text:"SECRET"},{type:"text",text:"找回的答案"}]};
async function open(db){
  const requests=[],S={core,runtime:{version:"fixture"},requests,room,items:[final,step,queued]};
  const io={exists:async()=>false,readUTF8(){},writeUTF8(){}};
  for(const name of ["store","usage","models"])
    new Function("Scholar","IOUtils",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S,io);
  S.withManaged=(_,spec,signal,send)=>send({ocURL:"http://127.0.0.1:8472",ocPassword:"pass",ocModel:"test/mock"});
  await S.store.init("fixture",db);
  const fetch=async(url,req)=>{
    const path=new URL(url).pathname;
    requests.push([req.method || "GET",path,req.headers.Authorization]);
    const ok=data=>Response.json({data});
    if(path==="/api/info")return Response.json({version:S.runtime.version});
    if(path==="/api/session/ses_old")return ok(S.room);
    if(path.endsWith("/message")){await S.wait?.();return ok(S.items);}
    if(path.endsWith("/prompt"))return ok(queued);
    if(path.endsWith("/wait"))return ok({});
    if(path==="/api/session/ses_busy")return ok({...room,id:"ses_busy",time:{busy:1}});
    throw Error("unexpected request "+path);
  };
  S.run=session=>S.generate({win:{URL,fetch,btoa,TextEncoder,AbortSignal},session,usageOwner:session,
    config:{managed:{id:"saved"}},signal:new AbortController().signal,messages:[{role:"user",content:"new"}]});
  // An explicit managed connection is available. Its own room cannot accept
  // a prompt, so every request in this part of the test must be a GET.
  S.connect=()=>assert.rejects(S.run({backend:"opencode",remoteId:"ses_busy"}),/仍在运行/);
  return S;
}
async function interrupted(db){
  const S=await open(db),session=S.store.createLive("p","opencode");
  const task={id:"job",stage:"repair",runId:"r1",runNumber:1};
  session.messages.push({role:"assistant",text:"任务",study:task});
  S.store.registerTask(session,session.messages.at(-1));
  await assert.rejects(S.usage.dispatchCall({usageOwner:session,usageScope:S.usage.attribution(task,true)},
    {kind:"opencode",model:"mock",remoteId:room.id},async ticket=>{
      await ticket.queued(queued.id);
      ticket.meter([step],false);
      throw Error("lost wait");
    }),/lost wait/);
  Object.assign(task,{runId:"r2",runNumber:2,stage:"review"});
  session.remoteId="ses_new";
  await S.store.close();
  return open(db);
}

test("reopening is offline, then concurrent managed clients recover exactly one earlier turn and its original costs",async()=>{
  const db=database(),S=await interrupted(db),[owner]=S.store.allSessions();
  assert.equal(S.requests.length,0);
  assert.equal(owner.usage.opencode.missing,1);
  S.items=[{...final,parentID:"q2",content:[{type:"text",text:"UNRELATED"}]},{...queued,id:"q2"},...S.items];
  await Promise.all([S.connect(),S.connect()]);
  assert.ok(S.requests.every(([method,,auth])=>method==="GET" && auth==="Basic "+btoa("opencode:pass")));
  assert.equal(S.requests.filter(([,path])=>path.endsWith("/message")).length,1);
  const task=owner.messages[0].study;
  assert.deepEqual([owner.remoteId,task.runId,task.stage],["ses_new","r2","review"]);
  assert.deepEqual(task.costs.map(row=>[row.runId,row.phase]),[["r1","repair"]]);
  for(const row of [owner.usage.opencode,task.costs[0].usage.opencode,task.repairUsage.opencode])
    assert.deepEqual([row.reported,row.missing,row.total],[2,0,14]);
  const [entry]=db.entries.values();
  assert.equal(entry.receipt.calls.length,2);
  const saved=(await S.store.readPersisted()).projects.p.sessions[0];
  assert.equal(saved.messages.length,2);
  assert.equal(saved.messages[1].local,true);
  assert.equal(saved.messages[1].runId,"r1");
  assert.match(saved.messages[1].text,/找回的答案/);
  assert.doesNotMatch(JSON.stringify(saved),/SECRET|UNRELATED/);
  await S.store.close();
  const next=await open(db);
  await next.connect();
  assert.ok(next.requests.every(([,path])=>!path.includes("ses_old")));
  assert.equal(next.store.allSessions()[0].messages.length,2);
  await next.store.close();
});

test("unmatched and incomplete replies remain pending, confirmed replies with no tokens report missing usage",async()=>{
  const db=database(),S=await interrupted(db),[owner]=S.store.allSessions();
  for(const [state,items] of [
    [{...room,id:"ses_other"},S.items],
    [{...room,time:{busy:1}},S.items],
    [room,[final,{...queued,id:"q2"}]],
    [room,[final,{...queued,sessionID:"ses_other"}]],
    [room,[{...final,sessionID:"ses_other"},queued]],
    [room,[{...final,parentID:"q2"},queued]],
    [room,[step,queued]]
  ]){
    S.room=state;
    S.items=items;
    await S.connect();
    assert.equal(owner.messages.length,1);
    assert.equal((await db.pending("model")).length,1);
  }
  S.items=[{...final,id:undefined,tokens:undefined},step,queued];
  db.fail=true;
  await S.connect();
  db.fail=false;
  await S.connect();
  assert.equal(owner.messages.length,2);
  assert.equal((await db.pending("model")).length,0);
  assert.ok(S.requests.every(([method])=>method==="GET"));
  assert.equal(owner.usage.opencode.total,6);
  assert.equal(owner.usage.opencode.missing,1);
  const lines=Object.fromEntries(S.usage.describe(owner.usage).lines);
  assert.equal(lines["结果和费用未知"],undefined);
  assert.equal(lines["未计入用量"],"1 次未上报");
  await S.store.close();
});

test("if the response was already delivered but its receipt failed, recovery never duplicates it",async()=>{
  const db=database(),S=await open(db),session=S.store.createLive("p","opencode");
  session.remoteId=room.id;
  const message={role:"assistant",text:"",partial:true};
  session.messages.push(message);
  db.fail=true;
  message.text=await S.run(session);
  delete message.partial;
  assert.equal(message.text,"找回的答案");
  assert.equal((await db.pending("model")).length,1);
  await S.store.close();
  db.fail=false;
  const next=await open(db);
  await next.connect();
  const [owner]=next.store.allSessions();
  assert.equal(owner.messages.length,1);
  assert.equal(owner.usage.opencode.total,14);
  assert.equal(owner.usage.opencode.missing,0);
  assert.equal((await db.pending("model")).length,0);
  await next.store.close();
});

test("deleting a task during recovery does not restore its answer",async()=>{
  const db=database(),S=await interrupted(db),[owner]=S.store.allSessions();
  S.wait=()=>owner.messages.pop();
  await S.connect();
  assert.equal(owner.messages.length,0);
  assert.equal((await db.pending("model")).length,1);
  await S.store.close();
});
