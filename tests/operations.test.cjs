const test=require("node:test"),assert=require("node:assert/strict");
const {TaskBook,Operations,signature,appendEvent,readEvents}=require("./core.cjs");

test("V03 task_create coalesces reordered arguments, rejects mismatched retries and recovers after failed dispatch",async()=>{
  const op=new Operations();
  const a=signature({target:{a:1,b:2},notes:[3,1]});
  const b=signature({notes:[3,1],target:{b:2,a:1}});
  assert.equal(a,b);
  let calls=0;
  const send=async()=>++calls;
  const request=s=>op.run("s/first",s,()=>null,send);
  const first=request(a);
  assert.equal(first,request(b));
  await assert.rejects(request("other"),/不同/);
  assert.equal(await first,1);
  assert.equal(await op.run("s/first",b,()=>({fingerprint:a,value:1}),send),1);
  await assert.rejects(op.run("s/first","other",()=>({fingerprint:a,value:1}),send),/不同/);
  await assert.rejects(op.run("s/next",a,()=>null,()=>{throw Error("offline")}));
  assert.equal(await op.run("s/next",a,()=>null,send),2);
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
