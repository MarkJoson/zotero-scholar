const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
function load(...modules){
  const S={core:require("./core.cjs"),changeTools:[],toolLabels:{}};
  for(const name of modules)
    new Function("Scholar","Zotero",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S,{version:"10"});
  return S;
}
function direct(responses){
  const S=load("models"),requests=[],frames=[],invocations=[];
  const options={
    win:{TextDecoder,fetch:async(_,init)=>{
      requests.push(JSON.parse(init.body));
      assert.ok(responses.length,"unexpected provider request");
      return responses.shift();
    }},
    config:{baseURL:"http://localhost/v1",model:"test"},session:{backend:"chat"},
    messages:[{role:"user",content:"下载并翻译"}],signal:new AbortController().signal,
    onProgress:frame=>frames.push(frame),
    research:{tools:[{name:"translation_start",inputSchema:{type:"object"}}],
      async invoke(name,args){invocations.push({name,args});return {job:"job1",background:true};}}
  };
  return {run:()=>S.generate(options),requests,frames,invocations,options};
}
const tool=(id="call_1",name="scholar_translation_start",args="{}")=>({id,type:"function",function:{name,arguments:args}});
const json=(message,finish_reason="stop")=>Response.json({choices:[{message,finish_reason}]});
const sse=(frames,reason)=>new Response([...frames.map(delta=>({delta})),{delta:{},finish_reason:reason}]
  .map(choice=>"data: "+JSON.stringify({choices:[choice]})+"\r\n\r\n").join("")+"data: [DONE]\n\n");
test("direct chat reassembles SSE calls, displays public progress and sends the result to the matching tool id",async()=>{
  const d=direct([sse([{reasoning_content:"PRIVATE"},{content:"我来下载。"},
    {tool_calls:[{index:0,...tool("call_1","scholar_translation_",'{"arxiv":')}]},
    {tool_calls:[{index:0,function:{name:"start",arguments:'"2401.16889v2"}'}}]}],"tool_calls"),
    json({content:"后台已提交"})]);
  assert.equal(await d.run(),"后台已提交");
  assert.deepEqual(d.invocations,[{name:"translation_start",args:{arxiv:"2401.16889v2"}}]);
  assert.equal(d.requests[1].messages.at(-1).tool_call_id,"call_1");
  assert.equal(JSON.parse(d.requests[1].messages.at(-1).content).job,"job1");
  assert.deepEqual(d.frames.map(f=>f.steps.at(-1).status),["running","completed"]);
  assert.equal(d.frames[0].steps[0].text,"我来下载。");
  assert.equal(d.options.messages.length,1);
  assert.ok(!JSON.stringify([d.frames,d.requests]).includes("PRIVATE"));
});
test("truncated calls, unregistered tools and unadvertised calls cannot execute",async()=>{
  for(const [call,reason,enabled] of [[tool(),"length",true],[tool("id","other"),"tool_calls",true],[tool(),"tool_calls",false]]){
    const d=direct([json({tool_calls:[call]},reason)]);
    if(!enabled)d.options.research=null;
    await assert.rejects(d.run(),/工具/);
    assert.equal(d.invocations.length,0);
  }
});
test("same registered delegation across a turn runs only once and reports actual result on duplicate",async()=>{
  const S=load("agents","files","context","research");
  let calls=0;
  S.agents.register({id:"example",tools:[{name:"example_start"}],once:{example_start:true},actions:{
    async example_start(){calls++;return {job:"abc",background:true};}
  }});
  const events=[];
  const turn=S.researchTurn({libraryID:1},null,[],null,()=>e=>events.push(e),()=>{},{messages:[]});
  assert.ok(turn.tools.some(t=>t.name==="example_start"));
  const signal=new AbortController().signal;
  const [first,second]=await Promise.all([turn.invoke("example_start",{a:1,b:2},signal),turn.invoke("example_start",{b:2,a:1},signal)]);
  assert.equal(first.job,second.job);assert.ok(second.reused);
  assert.equal(events.length,2);assert.equal(calls,1);
});
test("plugin and task diagnostics omit credentials, detect cache and disallow control of another session",async()=>{
  const S=load("agents","alignment","task-results");
  S.runtime={status:()=>({ready:true})};
  S.managedStatus=()=>({state:"未启动",clients:0});
  S.config=()=>({fullModel:"translator",fullKey:"PRIVATE",managed:{model:"reader",apiKey:"PRIVATE"}});
  S.arxiv={inspect:async()=>({cooldownUntil:null,source:true})};
  S.studyJob=()=>null;
  const message={study:{id:"A",kind:"full",mode:"tex",status:"未完成",phase:"编译",error:"未找到字体",failed:true,summary:"缓存可用"}};
  const session={messages:[message]};
  const control=(action,job)=>S.agents.delegate("task_control",{session},{action,job});
  const general=await control("diagnose"),local=await control("diagnose","A");
  assert.ok(general.runtime.ready && local.cache.source && !local.error);
  assert.equal(local.failure,"未找到字体");
  assert.ok(!JSON.stringify([general,local]).includes("PRIVATE"));
  assert.ok((await control("retry","B")).error);
  S.studyBusy=()=>false;
  S.retryStudy=(_,thread,m)=>{assert.equal(thread,session);assert.equal(m,message);return {message:{agent:"translator"},id:"retry"};};
  assert.equal((await control("retry","A")).job,"retry");
});
test("agent can read a pending TeX selection and resume only with a specified path",async()=>{
  const S=load("agents","alignment","task-results");
  const mainChoices=["a/main.tex","b/main.tex"];
  const message={study:{id:"A",kind:"full",mode:"tex",status:"待选择",mainChoices,stages:[{key:"source",state:"choice"}]}};
  const session={messages:[message]},calls=[];
  S.studyJob=()=>null;
  S.studyBusy=()=>false;
  S.retryStudy=(_,thread,m,stage,opts)=>{
    assert.equal(thread,session);assert.equal(m,message);
    calls.push(opts.main);
    return {id:"A",message:{agent:"translator"}};
  };
  const resume=main=>S.agents.delegate("task_control",{session},{action:"resume",job:"A",main});
  assert.deepEqual(S.agents.delegate("task_read",{session},{job:"A"}).mainChoices,mainChoices);
  assert.deepEqual((await resume()).mainChoices,mainChoices);
  assert.deepEqual(calls,[]);
  assert.equal((await resume(mainChoices[1])).job,"A");
  assert.deepEqual(calls,[mainChoices[1]]);
});
test("requesting the paper in the reader uses the correct parent and no separate English attachment",async()=>{
  const S=load("agents","translation-agent"),launches=[];
  const parent={libraryID:1,id:3,key:"A1234567",getField:()=>"My paper"};
  const session={messages:[]},ctx={parent,item:{key:"PDF00001"}};
  S.config=()=>({managed:{model:"repair"}});
  S.parseArxiv=id=>id;
  S.arxivID=()=>"2401.16889v2";
  S.startStudy=(context,kind,opts)=>{
    launches.push({context,kind,opts});return {id:"job",owner:"translation",thread:{title:"全文翻译"},phase:"读取文献",ctx:context,opts};
  };
  const receipt=await S.agents.delegate("translation_start",{session,ctx},{arxiv:"2401.16889"});
  assert.equal(receipt.paperKey,parent.key);
  assert.equal(receipt.translationSession,"translation");
  assert.ok(receipt.background && !receipt.originalAttached);
  assert.equal(launches[0].opts.arxiv,"2401.16889v2");
  assert.equal(launches[0].context.session,session);
  assert.ok(launches[0].opts.repair);
  await assert.rejects(S.agents.delegate("translation_start",{session,ctx},{source:"pdf",arxiv:"2401.00010v1"}),/纯文字重排/);
  assert.equal(launches.length,1);
});
test("blocked connection reported as a tool error can be inspected locally even without a configured model",async()=>{
  const S=load("agents","alignment","task-results","managed","mcp");
  S.config=()=>({fullMissingKey:true,fullModel:"test",fullKey:"PRIVATE"});
  S.runtime={version:"test",status:()=>({version:"test"})};
  S.arxiv={inspect:async()=>({httpStatus:429,cooldownUntil:"2026-12-20T01:00:00Z"})};
  S.store={touch(){}};S.refreshStudySessions=()=>{};
  const session={messages:[{role:"assistant",toolEvents:[{status:"error",tool:"arxiv_import",summary:"HTTP 429"}]}]};
  const ctx={win:{AbortController}};
  await S.agents.route(ctx,session,"/诊断");
  const report=session.messages.at(-1).text;
  assert.match(report,/未读取到密钥/);
  assert.match(report,/arxiv_import.*HTTP 429/);
  assert.doesNotMatch(report,/PRIVATE/);
  await S.agents.route(ctx,session,"/重连");
  assert.match(session.messages.at(-1).text,/未运行/);
});
