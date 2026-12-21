const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const S={core:require("./core.cjs")};
for(const module of ["settings","models","translator"])
  new Function("Scholar","Services",fs.readFileSync("plugin/src/"+module+".js","utf8"))(S,{prefs:{getStringPref:()=>"{}"}});
const spec={model:"selected",url:"https://test.invalid/v1/",apiKey:"fake-test-key"};
function fixture(role,respond,opts={}){
  const requests=[],phases=[],controller=new AbortController();
  const win={Uint8Array,TextDecoder,AbortController,setTimeout,clearTimeout,crypto:require("node:crypto").webcrypto,
    async fetch(url,{headers,body,signal}){
      assert.equal(url,"https://test.invalid/v1/chat/completions");
      assert.equal(headers.Authorization,"Bearer fake-test-key");
      assert.ok(!body.includes("fake-test-key"));
      const json=JSON.parse(body);
      assert.equal(json.model,spec.model);
      requests.push(json);
      return respond(json,signal);
    },...opts};
  return {requests,controller,phases,run:()=>S.testModel(win,{...spec,role},controller.signal,p=>phases.push(p))};
}
const reply=content=>Response.json({choices:[{message:{content},finish_reason:"stop"}]});
const call=()=>Response.json({choices:[{message:{tool_calls:[{id:"call1",type:"function",
  function:{name:"scholar_model_test",arguments:"{}"}}]},finish_reason:"tool_calls"}]});
test("chat checks a returned one-time code without access to library tools or real prompts",async()=>{
  const f=fixture("chat",body=>{
    assert.deepEqual(body.tools.map(t=>t.function.name),["scholar_model_test"]);
    const last=body.messages.at(-1);
    if(last.role==="user")return call();
    assert.equal(last.role,"tool");
    const {code}=JSON.parse(last.content);
    assert.ok(!JSON.stringify(f.requests[0]).includes(code));
    return reply(code);
  });
  assert.equal((await f.run()).ok,true);
  assert.equal(f.requests.length,2);
});
test("HTTP 200 without a tool call or with a fabricated tool answer never passes",async()=>{
  const text=fixture("chat",()=>reply("OK"));
  assert.equal((await text.run()).ok,false);
  const fake=fixture("chat",body=>body.messages.length===1?call():reply("I used it"));
  assert.equal((await fake.run()).ok,false);
  const loop=fixture("chat",call);
  assert.equal((await loop.run()).ok,false);
  assert.equal(loop.requests.length,2);
});
test("translation probes only send a fixed sample once and check Chinese and TeX",async()=>{
  for(const [role,answer,expected] of [
    ["translate","The robot walks.",false],["translate","机器人走路。",true],
    ["full","机器人在行走，机器人停止。",false],["full","机器人 $M1$\\par停止。",true],
    ["full","机器人 $M1$\n\n停止。",true]
  ]){
    const f=fixture(role,body=>{
      assert.equal(body.tools,undefined);
      assert.ok(body.messages.at(-1).content.startsWith("The robot walks."));
      return reply(answer);
    });
    assert.equal((await f.run()).ok,expected);
    assert.equal(f.requests.length,1);
  }
});
test("failed probes redact the response and do not retry or switch protocol",async()=>{
  for(const [status,message,hint] of [
    [400,"requires Responses for tool calls",/Responses/],[403,"model_not_found",/模型/],
    [401,"denied",/401/],[429,"slow",/429/],[503,"bad",/503/]
  ]){
    const f=fixture("chat",()=>Response.json({error:{message:message+" PRIVATE"}},{status}));
    const r=await f.run();
    assert.equal(r.ok,false);
    assert.match(r.detail,hint);
    assert.doesNotMatch(r.detail,/PRIVATE|fake-test-key/);
    assert.equal(f.requests.length,1);
  }
});
test("cancel and timeout abort the underlying probe",async()=>{
  const wait=(_,signal)=>new Promise((_,reject)=>signal.addEventListener("abort",()=>reject(Error("PRIVATE"))));
  const f=fixture("translate",wait);
  const active=f.run();f.controller.abort();
  assert.match((await active).detail,/取消/);
  const timeout=fixture("translate",wait,{setTimeout:fn=>setTimeout(fn,3)});
  assert.match((await timeout.run()).detail,/超时/);
});
