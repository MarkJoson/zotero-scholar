const fs=require("node:fs"),test=require("node:test"),assert=require("node:assert/strict");
function fixture(...modules){
  const S={};
  for(const name of ["usage",...modules])new Function("Scholar",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S);
  return S;
}
const {usage}=fixture();
const tokens={input:17692,output:1437,reasoning:662,cache:{read:84928,write:0}};
const chat={prompt_tokens:100,completion_tokens:30,total_tokens:130,prompt_tokens_details:{cached_tokens:50},
  completion_tokens_details:{reasoning_tokens:7}};
test("OpenCode snapshots are per prompt, repeated polls never add to the final answer",()=>{
  const owner={},preview=usage.turn(owner);
  const a={id:"a",type:"assistant",finish:"tool-calls",tokens};
  const b={id:"b",type:"assistant",tokens:{input:0,output:0}};
  preview([a,b]);preview([a,b]);
  const info=usage.describe(owner.usage);
  assert.equal(info.badge,"104.7K");
  assert.deepEqual(info.lines.map(l=>l[1]),["104,719","102,620","84,928 · 82.8%","2,099","662","104,719"]);
  preview([a,{...b,tokens:{input:50,output:10,cache:{write:3}}}],true);
  assert.equal(owner.usage.opencode.total,104782);
  assert.equal(owner.usage.opencode.reported,2);
  assert.equal(owner.usage.opencode.write,3);
});
test("mixed API totals include reasoning and cache exactly once, missing and total-only reports stay explicit",()=>{
  const owner={};
  usage.record(owner,"quick");
  assert.equal(usage.describe(owner.usage).badge,"—");
  usage.record(owner,"chat",chat);
  usage.record(owner,"full",{total_tokens:40});
  usage.record(owner,"opencode",tokens);
  const rows=Object.fromEntries(usage.describe(owner.usage).lines);
  assert.equal(rows["本会话 · Tokens"],"104,889");
  assert.equal(rows["输出"],"2,129");
  assert.equal(rows["其中推理"],"669");
  assert.equal(rows["仅上报合计"],"1 次");
  assert.equal(rows["未计入用量"],"1 次未上报");
  assert.equal(rows["划词快译 · 1 次"],"未上报");
});
const event=data=>"data: "+JSON.stringify(data)+"\n\n";
const stream=()=>new Response(event({usage:null,choices:[{delta:{content:"done"}}]})+
  event({choices:[],usage:chat})+event({choices:[],usage:chat})+"data: [DONE]\n\n");
function direct(S,owner,fetch,kind="full",extra={}){
  return S.generate({usageOwner:owner,usageKind:kind,session:{backend:"chat"},win:{fetch,TextDecoder},
    config:{baseURL:"https://example.invalid",model:"test"},signal:new AbortController().signal,
    messages:[{role:"user",content:"test"}],...extra});
}
test("parallel translation streams and a tool loop account each HTTP completion once",async()=>{
  const S=fixture("models"),owner={};
  const send=async(_,opts)=>{
    assert.equal(JSON.parse(opts.body).stream_options.include_usage,true);
    return stream();
  };
  await Promise.all(Array.from({length:16},()=>direct(S,owner,send)));
  assert.equal(owner.usage.full.total,2080);
  let calls=0;
  await direct(S,owner,async()=>++calls===1?Response.json({usage:chat,choices:[{finish_reason:"tool_calls",
    message:{tool_calls:[{id:"c",function:{name:"scholar_ls",arguments:"{}"}}]}}]}):stream(),"chat",
    {research:{tools:[{name:"ls"}],invoke:async()=>({ok:true})}});
  assert.equal(owner.usage.chat.total,260);
  assert.equal(owner.usage.chat.reported,2);
});
test("only explicit rejection of stream options enables compatibility mode and no successful body is replayed",async()=>{
  const S=fixture("models"),owner={},requests=[];
  const send=async(_,opts)=>{
    const body=JSON.parse(opts.body);
    requests.push(!!body.stream_options);
    return body.stream_options?Response.json({error:{message:"Unsupported parameter stream_options"}},{status:400}):
      Response.json({choices:[{message:{content:"hi"}}]});
  };
  await direct(S,owner,send);
  await direct(S,owner,send);
  assert.deepEqual(requests,[true,false,false]);
  assert.equal(owner.usage.full.missing,2);
  let attempts=0;
  await assert.rejects(direct(fixture("models"),owner,async()=>{
    attempts++;
    return Response.json({error:{message:"Invalid model"}},{status:400});
  }),/400/);
  assert.equal(attempts,1);
});
test("repair attribution excludes initial translation and never duplicates session usage",()=>{
  const owner={},scope={};
  usage.record(owner,"full",chat);
  const watch=usage.turn(owner,scope);
  const steps=[{id:"a",type:"assistant",finish:"tool-calls",tokens}];
  watch(steps);watch(steps,true);
  usage.record(owner,"full",undefined,scope);
  assert.equal(scope.repairUsage.full.missing,1);
  assert.equal(scope.repairUsage.full.reported,0);
  assert.equal(owner.usage.full.total,130);
  assert.equal(scope.repairUsage.opencode.total,104719);
  assert.equal(usage.repairSummary(scope),"OpenCode 1 次 · 104,719 tokens · 定向补译 1 次 · 1 次用量未知");
  assert.equal(owner.usage.opencode.total,104719);
});
test("task phase snapshots retain call ownership across retries and OpenCode mirrors",()=>{
  const session={},task={round:1,stage:"translate"};
  usage.record(session,"full",chat,usage.attribution(task));
  task.stage="repair";
  const watch=usage.turn(session,usage.attribution(task,true));
  const steps=[{type:"assistant",id:"done",tokens,finish:"stop"}];
  watch(steps);watch(steps,true);
  task.round=2;
  usage.record(session,"full",undefined,usage.attribution(task,true));
  assert.deepEqual(task.costs.map(r=>[r.round,r.phase]),[[1,"translate"],[1,"repair"],[2,"repair"]]);
  assert.equal(task.costs[0].usage.full.total,130);
  assert.equal(task.costs[1].usage.opencode.total,104719);
  assert.equal(task.costs[2].usage.full.missing,1);
  assert.equal(session.usage.opencode.total,104719);
});
