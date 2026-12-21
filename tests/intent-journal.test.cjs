const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const core=require("./core.cjs");
const {webcrypto}=require("node:crypto");
function database(){
  const entries=new Map(),accepted=new Map(),rows=new Map();
  return {
    entries,accepted,rows,
    read:async()=>new Map(rows),operations:async()=>new Map(accepted),
    lookup:async id=>structuredClone(entries.get(id)),
    pending:async kind=>[...entries.values()].filter(e=>e.intent.kind===kind && !e.receipt).map(e=>e.intent),
    async commit(put,remove,edits=[]){
      await this.before?.(edits);
      for(const key of remove)rows.delete(key);
      for(const [k,v] of put)rows.set(k,v);
      for(const {operation,value,entry} of edits){
        if(operation)accepted.set(operation,value);
        else entries.set(entry.intent.id,structuredClone(entry));
      }
    },async close(){}
  };
}
async function load(db){
  const S={core},io={exists:async()=>false,readUTF8(){},writeUTF8(){throw Error("unexpected JSON write")}};
  for(const name of ["store","usage","models","study","agent-turn","translator"])
    new Function("Scholar","IOUtils",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S,io);
  await S.store.init("fixture",db);
  return S;
}
function submit(S,session,fetch,extra={}){
  return S.generate({win:{fetch,TextDecoder,TextEncoder,crypto:webcrypto},session,signal:new AbortController().signal,
    usageOwner:session,usageKind:"full",config:{model:"test",baseURL:"https://example.invalid",apiKey:"not-for-ledger"},
    messages:[{role:"user",content:"private prompt"}],...extra});
}
const answer=()=>Response.json({usage:{total_tokens:25},choices:[{message:{content:"hello"}}]});

test("operation receipt and session commit together, failed prepare rolls back and reopen deduplicates",async()=>{
  const db=database(),S=await load(db),store=S.store;
  const owner=store.createLive("p","chat"),id="operation/test";
  const receipt={fingerprint:"same",value:{taskId:"t"}};
  const before=owner.title;
  const apply=()=>{owner.title="saved";};
  db.before=()=>{throw Error("disk full");};
  await assert.rejects(store.acceptOperation(id,receipt,apply,()=>{owner.title=before;}),/disk full/);
  assert.equal(owner.title,before);
  assert.equal(store.operation(id),undefined);
  db.before=null;
  await store.acceptOperation(id,receipt,apply);
  await store.close();
  const reopened=(await load(db)).store;
  assert.equal(reopened.allSessions()[0].title,"saved");
  assert.deepEqual(reopened.operation(id),receipt);
  assert.equal(await reopened.acceptOperation(id,receipt,()=>assert.fail("already committed")),false);
  await assert.rejects(reopened.acceptOperation(id,{fingerprint:"different"}),/请求编号/);
  await reopened.close();
});

test("no POST before durable intent, aborted prompt is unsent and stream negotiation has its own receipt",async()=>{
  const db=database(),S=await load(db),owner=S.store.createLive("p","chat");
  let posts=0,announced=0;
  const onRequest=()=>announced++;
  const fetch=async()=>++posts===1?Response.json({error:{message:"Unsupported stream_options"}},{status:400}):answer();
  db.before=edits=>{if(edits.length)throw Error("no space");};
  await assert.rejects(submit(S,owner,fetch,{onRequest}),/no space/);
  assert.equal(posts,0);
  db.before=null;
  const context=()=>{};
  context.check=()=>{throw Error("forgotten");};
  await assert.rejects(submit(S,owner,fetch,{onContextInput:context,onRequest}),/forgotten/);
  assert.equal(posts,0);
  assert.equal(announced,0);
  assert.equal(await submit(S,owner,fetch,{onRequest}),"hello");
  assert.equal(announced,1);
  assert.equal(posts,2);
  assert.deepEqual([...db.entries.values()].map(e=>e.receipt.state),["unsent","rejected","returned"]);
  assert.equal(owner.usage.full.total,25);
  assert.equal(owner.usage.full.missing,0);
  assert.doesNotMatch(JSON.stringify([...db.entries]),/not-for-ledger|private prompt/);
  await S.store.close();
});

test("offline policy issues no call and an interrupted stream retains its provider reference",async()=>{
  const db=database(),S=await load(db),owner=S.store.createLive("p","chat");
  S.access={check(){throw Error("offline");}};
  await assert.rejects(submit(S,owner,()=>assert.fail("network")),/offline/);
  assert.equal(db.entries.size,0);
  delete S.access;
  const response=new Response(new ReadableStream({start(c){c.error(Error("interrupted"));}}),
    {headers:{"x-request-id":"provider-123","Content-Type":"text/event-stream"}});
  await assert.rejects(submit(S,owner,async()=>response),/interrupted/);
  assert.equal((await db.pending("model"))[0].payload.requestId,"provider-123");
  await S.store.close();
});

test("a second instance sees unknown billing during an outstanding HTTP call, no replay or duplicate charge",async()=>{
  const db=database(),S=await load(db),owner=S.store.createLive("p","chat");
  const task={id:"t",kind:"full",round:4,runId:"r",stage:"translate"};
  owner.messages.push({role:"assistant",text:"task",study:task});
  S.store.registerTask(owner,owner.messages.at(-1));
  let posts=0;
  await assert.rejects(submit(S,owner,async()=>{
    posts++;
    const [row]=await db.pending("model");
    assert.equal(row.owner.runId,"r");
    assert.deepEqual(row.payload.blocks,["b","c"]);
    const other=await load(db);
    const recovered=other.store.allSessions()[0];
    assert.equal(recovered.usage.full.missing,1);
    assert.equal(recovered.messages[0].study.costs[0].round,4);
    other.usage.recover([row]);
    assert.equal(recovered.usage.full.missing,1);
    await other.store.close();
    throw Error("lost network");
  },{blockIds:["b","c"],usageScope:S.usage.attribution(task)}),/lost network/);
  assert.equal(posts,1);
  await S.store.close();
  const next=await load(db);
  assert.equal(next.store.allSessions()[0].usage.full.missing,1);
  const lines=Object.fromEntries(next.usage.describe(next.store.allSessions()[0].usage).lines);
  assert.equal(lines["结果和费用未知"],"1 次");
  assert.equal(lines["未计入用量"],undefined);
  await next.store.close();
});

test("journal never serializes provider waits and restores 16 metered calls",async()=>{
  const db=database(),S=await load(db),owner=S.store.createLive("p","chat");
  let release,started=0;
  const gate=new Promise(resolve=>{release=resolve;});
  const fetch=async()=>{
    if(++started===16)release();
    await gate;
    return answer();
  };
  await Promise.all(Array.from({length:16},()=>submit(S,owner,fetch)));
  assert.equal(db.entries.size,16);
  assert.equal((await db.pending("model")).length,0);
  assert.equal((await S.store.readPersisted()).projects.p.sessions[0].usage.full.total,400);
  await S.store.close();
});

test("a completed OpenCode preview step is not confirmation of the whole prompt",async()=>{
  const db=database(),S=await load(db),owner=S.store.createLive("p","opencode");
  await assert.rejects(S.usage.dispatchCall({usageOwner:owner},{kind:"opencode",model:"test"},async ticket=>{
    await ticket.queued("u1");
    ticket.meter([{type:"assistant",finish:"tool_calls",id:"step",tokens:{input:4,output:2}}],false);
    throw Error("lost wait");
  }),/lost wait/);
  assert.equal((await db.pending("model"))[0].payload.promptId,"u1");
  await S.store.close();
  const reopened=await load(db),usage=reopened.store.allSessions()[0].usage.opencode;
  assert.equal(usage.total,6);
  assert.equal(usage.missing,1);
  await reopened.store.close();
});

test("OpenCode records one prompt, binds queued id before tools, counts assistant messages only once",async()=>{
  const db=database(),S=await load(db),owner=S.store.createLive("p","opencode");
  const room={id:"ses_probe",permissions:[{action:"*",resource:"*",effect:"deny"}],
    model:{id:"test",providerID:"provider"},outcome:"succeeded"};
  owner.remoteId=room.id;
  S.runtime={version:"demo"};
  S.withManaged=(_win,_config,_signal,send)=>send({ocURL:"http://127.0.0.1:41000",ocModel:"provider/test"});
  const fetch=async url=>{
    const path=new URL(url).pathname;
    const ok=data=>Response.json({data});
    if(path.endsWith("/info"))return Response.json({version:"demo"});
    if(path.endsWith("/prompt")){
      assert.equal((await db.pending("model")).length,1);
      return ok({type:"user",id:"q",sessionID:room.id});
    }
    if(path.endsWith("/wait")){
      assert.equal((await db.pending("model"))[0].payload.promptId,"q");
      return ok({});
    }
    if(path.endsWith("/message"))return ok([
      {id:"a2",type:"assistant",tokens:{input:3,output:4},content:[{type:"text",text:"ok"}]},
      {id:"a1",type:"assistant",tokens:{input:1,output:2}},
      {id:"q",type:"user"}
    ]);
    return ok(room);
  };
  assert.equal(await submit(S,owner,fetch,{config:{managed:{id:"ep-1"}},win:{URL,fetch}}),"ok");
  assert.equal(db.entries.size,1);
  const [entry]=db.entries.values();
  assert.equal(entry.intent.payload.promptId,"q");
  assert.equal(entry.intent.payload.provider,"ep-1");
  assert.equal(entry.receipt.calls.length,2);
  assert.equal(owner.usage.opencode.total,10);
  assert.equal(owner.usage.opencode.reported,2);
  await S.store.close();
});

function batchFixture(S,storage,fetch,mode="tex"){
  const owner=S.store.allSessions()[0] || S.store.createLive("p","chat");
  if(!owner.messages.length)owner.messages.push({role:"assistant",text:"translate",
    study:{id:"translation-1",kind:"full",round:1,stage:"translate",runId:"run-1"}});
  S.store.registerTask(owner,owner.messages[0]);
  const win={AbortController,TextDecoder,TextEncoder,crypto:webcrypto,fetch};
  const job={id:"translation-1",thread:owner,message:owner.messages[0],win,opts:{mode},update(){},
    config:{fullModel:"test",fullURL:"https://model.invalid",fullEndpointId:"test-ep",translationConcurrency:1},
    signal:new AbortController().signal};
  const cache={key:(data,v)=>S.studyAPI.fingerprint(win,JSON.stringify([v,data])),
    read:key=>storage.get(key),write:async(key,value)=>{storage.set(key,value);}};
  const translate=rows=>mode==="tex"?S.translateBlocks(job,rows,cache,S.askStudy)
    :S.translateRows(job,rows,null,cache,S.askStudy);
  return {job,cache,translate};
}
const translated=content=>Response.json({usage:{total_tokens:20},choices:[{message:{content}}]});
const paper=[{id:"a",text:"Test $x$"},{id:"b",text:"Other"}];

test("TeX is restored and cached before the receipt; a lost SQLite commit does not trigger another POST",async()=>{
  const db=database(),S=await load(db),disk=new Map();
  const first=batchFixture(S,disk,async()=>translated("测试 $M1$\n\n其他"));
  let atReceipt;
  db.before=edits=>{
    if(!edits[0]?.entry?.receipt)return;
    atReceipt=edits[0].entry.receipt.cacheKeys.map(k=>disk.get(k));
    throw Error("receipt unavailable");
  };
  const result=await first.translate(paper);
  assert.deepEqual(atReceipt,["测试 $x$","其他"]);
  assert.deepEqual([...result.values()],atReceipt);
  assert.equal((await db.pending("model")).length,1);
  db.before=null;
  await S.store.close();
  const next=await load(db);
  const recovery=batchFixture(next,disk,()=>assert.fail("unexpected POST"));
  assert.deepEqual(await recovery.translate(paper),result);
  assert.equal(recovery.job.translation.requests,0);
  assert.ok(!recovery.job.message.study.unconfirmedTranslation);
  await next.store.close();
});

test("an automatic resume holds only uncertain blocks; one explicit retry records the original dispatch",async()=>{
  const db=database(),S=await load(db),disk=new Map();
  const first=batchFixture(S,disk,async()=>{throw Error("network interrupted");});
  await assert.rejects(first.translate(paper.slice(0,1)),/network interrupted/);
  const [unknown]=await db.pending("model");
  assert.equal(first.job.message.study.unconfirmedTranslation,true);
  await S.store.close();
  const next=await load(db),sent=[];
  const resume=batchFixture(next,disk,async(url,{body})=>{
    const text=JSON.parse(body).messages[1].content;
    sent.push(text);
    return translated(text==="Other"?"其他":"测试 $M1$");
  });
  await assert.rejects(resume.translate(paper),/1 个译段/);
  assert.deepEqual(sent,["Other"]);
  resume.job.opts.retryUnknown=true;
  const values=await resume.translate(paper);
  assert.ok(!resume.job.message.study.unconfirmedTranslation);
  assert.deepEqual([...values.values()],["测试 $x$","其他"]);
  assert.deepEqual(sent,["Other","Test $M1$"]);
  const entries=[...db.entries.values()];
  assert.deepEqual(entries.at(-1).intent.payload.retryOf,[unknown.id]);
  assert.equal(entries.at(-1).receipt.cacheKeys.length,1);
  assert.equal(resume.job.thread.usage.full.total,40);
  assert.equal(resume.job.thread.usage.full.missing,1);
  await next.store.close();
});

test("PDF reflow keeps previously accepted rows when a targeted supplement writes the same cache key",async()=>{
  const db=database(),S=await load(db),disk=new Map(),writes=[];
  let calls=0;
  const request=batchFixture(S,disk,async()=>translated(++calls===1?'[{"id":"2","text":"其他"}]':"测试"),"pdf");
  db.before=edits=>{
    const receipt=edits[0]?.entry?.receipt;
    if(receipt)writes.push(disk.get(receipt.cacheKeys[0]).map(r=>r.id));
  };
  const values=await request.translate(paper);
  assert.deepEqual([...values.values()],["测试","其他"]);
  assert.deepEqual(writes,[["b"],["a","b"]]);
  assert.equal(calls,2);
  assert.deepEqual(await request.translate(paper),values);
  assert.equal(calls,2);
  await S.store.close();
});

test("a live turn, event, and focus edit commit without traversing unrelated transcripts",async()=>{
  const db=database(),S=await load(db);
  const other=S.store.createLive("elsewhere","chat");
  other.messages.push({role:"user",text:"not touched"});
  const session=S.store.createLive("p","chat"),card={role:"assistant",study:{id:"t",title:"first"}};
  session.messages.push(card);
  S.store.registerTask(session,card);
  const plan={id:"t",owner:session.id,phases:[],seq:0,runs:[],events:[],version:1};
  S.store.plans().set(session.id+"/t",plan);
  const focus=S.store.research("focus");
  focus.marks={};
  await S.store.flush();
  let visits=0;
  Object.defineProperty(other.messages[0],"probe",{enumerable:true,get(){visits++;}});
  const q={role:"user",text:"continue"},answer={role:"assistant",text:"in progress"};
  session.messages.push(q,answer);
  S.store.touch({session,messages:[q,answer]});
  S.store.touchDraft("p",session);
  await S.store.flush();
  answer.text="complete";
  S.store.touch({session,messages:[answer]});
  card.study.title="updated";
  core.appendEvent(plan,"phase.done",{},1);
  S.store.touch({task:"t"});
  focus.marks.one={question:"why?"};
  S.store.touch({collection:"focus"});
  await S.store.flush();
  assert.equal(visits,0);
  const disk=await S.store.readPersisted();
  assert.equal(disk.projects.p.sessions[0].messages.at(-1).text,"complete");
  assert.deepEqual(disk.projects.p.sessions[0].messages[0].taskRef,{taskId:"t"});
  assert.equal(disk.tasks[0].study.title,"updated");
  assert.equal(disk.plans[0].events[0].type,"phase.done");
  assert.equal(disk.research.focus.marks.one.question,"why?");
  await S.store.close();
});
