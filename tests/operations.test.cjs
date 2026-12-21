const test=require("node:test"),assert=require("node:assert/strict");
const {TaskBook,Operations,signature,appendEvent,readEvents}=require("./core.cjs");

test("V03 in-flight and persisted submissions compare the bound request and release failures",async()=>{
  const op=new Operations(),saved=new Map();
  const a={target:{a:1,b:2},params:{notes:[3,1]}};
  const b={params:{notes:[3,1]},target:{b:2,a:1}};
  assert.equal(signature(a),signature(b));
  let calls=0,fail=false;
  const store={operation:id=>saved.get(id),async acceptOperation(id,entry){
    if(fail)throw Error("offline");
    saved.set(id,entry);
  }};
  const request=(args,id="first")=>op.submit({origin:"s",requestId:id,kind:"paper.translate",...args},{
    store,digest:async text=>text,prepare:operationId=>({value:{operationId,taskId:"one"},dispatch:()=>calls++})});
  const first=request(a),again=request(b);
  await assert.rejects(request({...a,target:{}}),/不同/);
  assert.equal((await first).reused,false);
  assert.equal((await again).reused,true);
  assert.equal((await request(b)).reused,true);
  await assert.rejects(request({...b,params:{notes:[1,3]}}),/不同/);
  saved.get((await first).operationId).fingerprint="";
  await assert.rejects(request(a),/不同/);
  fail=true;
  await assert.rejects(request(a,"next"),/offline/);
  assert.equal(calls,1);
  fail=false;
  await request(a,"next");
  assert.equal(calls,2);
});
const fs=require("node:fs");
function fixture(){
  let serial=0;
  const Zotero={Utilities:{randomString:()=>"generated"+(++serial)}};
  const ctx={libraryID:1,key:"library:1",win:{}},session={id:"s",messages:[]};
  const S={core:require("./core.cjs"),toolLabels:{},refreshStudySessions(){},targets:()=>[{key:"A"},{key:"B"}],
    store:{allSessions:()=>[session],touch(){}}};
  require("./operation-store.cjs")(S,ctx);
  for(const name of ["agents","plans","choice-cards","plan-tools"])
    new Function("Scholar","Zotero",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S,Zotero);
  return {S,ctx,session};
}
test("library.organize stores a single proposal, preserves edits and replays the processed outcome",async()=>{
  const {S,ctx,session}=fixture();
  const args={template:"library.organize",requestId:"organize",target:{kind:"tag",value:"待阅"}};
  const submit=(scope={},opts=args)=>S.plans.create(ctx,session,opts,scope);
  const p=submit();
  S.targets=()=>[{key:"Z"}];
  const first=await p;
  assert.ok(first.proposalId);
  assert.deepEqual(session.choicePlan.targets.map(r=>r.key),["A","B"]);
  session.choicePlan.value="已编辑";
  const scope={selected:[{key:"B"},{key:"A"},{key:"B"}]};
  assert.equal((await submit(scope)).proposalId,first.proposalId);
  assert.equal(session.choicePlan.value,"已编辑");
  await assert.rejects(submit(),/不同/);
  await assert.rejects(submit(scope,{...args,target:{kind:"tag",value:"改动"}}),/不同/);
  delete session.choicePlan;
  session.messages[0].proposal.done="已修改";
  assert.equal((await submit(scope)).status,"已修改");
  assert.equal(session.choicePlan,undefined);
  assert.equal(session.messages.length,1);
  await submit({selected:[]},{...args,requestId:"empty"});
  assert.deepEqual(session.choicePlan.targets,[]);
});
test("implicit translation selection is frozen before waiting, same number cannot retarget",async()=>{
  const {S,ctx,session}=fixture(),started=[];
  S.agents.register({id:"test",tools:[{name:"translation_start"}],actions:{
    translation_start({ctx},args){
      const message={study:{id:"job",kind:"full"}};
      Object.assign(ctx.operation,{apply:()=>session.messages.push(message),dispatch:()=>started.push(args.paperKey)});
      return {job:"job"};
    }
  }});
  const turn=S.agents.bindTools("reader");
  const args={template:"paper.translate",requestId:"X"};
  S.targets=()=>[{key:"A"}];
  const run=()=>turn.invoke("task_create",{ctx,session},args);
  const p=run();
  S.targets=()=>[{key:"B"}];
  await assert.rejects(run(),/不同/);
  await p;
  await assert.rejects(run(),/不同/);
  assert.deepEqual(started,["A"]);
  const replay=await turn.invoke("translation_start",{ctx,session},{requestId:"X",paperKey:"A"});
  assert.equal(replay.reused,true);
  assert.deepEqual(started,["A"]);
});
test("Receipt aliases see the same live task but forks have no authority",()=>{
  const book=new TaskBook();
  const m={study:{id:"t"}},alias={study:{id:"t"}},fork={study:{id:"t",forkOwner:"a"}};
  book.bind("a",m);book.bind("a",alias);book.bind("b",fork);
  book.set(m,123);m.study={id:"t",round:2};
  assert.equal(alias.study.round,2);
  assert.equal(book.get(alias),123);
  assert.equal(book.get(fork),undefined);
  assert.throws(()=>book.set(fork,1));
  book.drop(m);
  assert.equal(book.get(alias),undefined);
  assert.equal(m.study.round,2);
});
test("Event queries resume by sequence, cannot forge sequence or mutate prior entries",()=>{
  const p={events:[],seq:15,version:2,runs:[{}]};
  for(let n=0;n<53;n++)appendEvent(p,"tool.finished",{seq:-1,result:{n}},n);
  const batch=readEvents(p,0);
  assert.equal(batch.next,65);
  batch.events[0].result.n=999;
  assert.equal(p.events[0].result.n,0);
  assert.deepEqual(readEvents(p,65).events.map(e=>e.seq),[66,67,68]);
});
test("O2 old task and batch numbers remain reserved after the original cards are removed",async()=>{
  const S={core:require("./core.cjs")};
  let file=JSON.stringify({version:1,projects:{p:{active:"s",sessions:[{id:"s",backend:"chat",
    messages:[{role:"assistant",study:{id:"T",requestId:"origin/old",templateRequest:"custom"}}]}]}},
    research:{batches:{groups:[{library:1,request:"batch"}]}}});
  const io={exists:async()=>true,readUTF8:async()=>file,writeUTF8:async(_,d)=>{file=d;}};
  new Function("Scholar","IOUtils",fs.readFileSync("plugin/src/store.js","utf8"))(S,io);
  await S.store.init("profile");
  S.store.allSessions()[0].messages=[];
  S.store.research("batches").groups=[];
  S.store.touch();await S.store.flush();
  await S.store.init("profile");
  for(const [origin,requestId] of [["origin","old"],["s","custom"],[["library",1],"batch"]]){
    await assert.rejects(new Operations().submit({origin,requestId,kind:"test",target:{},params:{}},
      {store:S.store,digest:async()=>"hash",prepare:()=>assert.fail("unsafe legacy replay")}),/新编号/);
  }
  await S.store.close();
});
