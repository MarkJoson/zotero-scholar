const fs=require("node:fs"),assert=require("node:assert/strict"),test=require("node:test");

function setup(){
  const ctx={key:"library:1",title:"文库",win:{AbortController}};
  const owner={id:"session",backend:"opencode",remoteId:"old",messages:[{role:"user",text:"private"}]};
  const S={config:()=>({baseURL:"test",model:"fixture",apiKey:"fixture-secret"}),store:{touch(){}}};
  for(const module of ["events","agent-turn","lab"]){
    new Function("Scholar",fs.readFileSync("plugin/src/"+module+".js","utf8"))(S);
  }
  return {ctx,owner,S};
}

test("Lab uses the turn runtime, with independent chat history, a redacted receipt and the original usage owner",async()=>{
  const {ctx,owner,S}=setup(),receipt={};
  S.generate=opts=>opts.events.run(opts,async req=>{
    assert.equal(req.usageOwner,owner);
    assert.equal(req.session.backend,"chat");
    assert.ok(!req.session.remoteId && !req.research && !req.steer);
    assert.doesNotMatch(JSON.stringify(req.messages),/private/);
    req.onRequest("fixture",req.messages[0].content,req.messages[1].content);
    return "answer";
  });
  assert.equal(await S.lab.generate(ctx,owner,{goal:"专注阅读",system:"brief",text:"fixture-secret",receipt}),"answer");
  assert.equal(receipt.timeline[0].goal,"专注阅读");
  assert.equal(receipt.status,"completed");
  assert.doesNotMatch(JSON.stringify(receipt),/fixture-secret/);
  assert.equal(owner.messages.length,1);
  assert.equal(owner.remoteId,"old");
});

test("Lab abort supersedes a stalled provider and ignores late deltas",async()=>{
  const {ctx,owner,S}=setup(),receipt={},control=new AbortController();
  let late,resolve;
  S.generate=req=>new Promise(done=>{late=req.onDelta;resolve=done;});
  const pending=S.lab.generate(ctx,owner,{system:"brief",text:"sample",receipt,signal:control.signal,
    onDelta:()=>assert.fail("late stream")});
  control.abort();
  await assert.rejects(pending,/已停止/);
  assert.equal(receipt.status,"cancelled");
  late("late");
  resolve("late");
});
