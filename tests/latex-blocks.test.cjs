const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const S={};
for(const file of ["models","agent-turn","study","translator"])
  new Function("Scholar",fs.readFileSync("plugin/src/"+file+".js","utf8"))(S);

const rows=texts=>texts.map((text,i)=>({id:"b-"+i,text}));
function task(n=4){
  const controller=new AbortController();
  return {win:{AbortController,TextDecoder},controller,signal:controller.signal,opts:{mode:"tex"},
    config:{translationConcurrency:n,fullModel:"paper",fullURL:"https://test.invalid"},update(){}};
}
function disk(){
  const data=new Map();
  return {key:(items,v)=>v+JSON.stringify(items),read:k=>data.get(k),drop:k=>data.delete(k),write:(k,v)=>data.set(k,v),data};
}
const source=String.raw`The \textit{motion tracking} term includes $q_z$, foot height $\mathbf{e}_z$, or terrain height $\delta_z$.
These terms provide the robot with better knowledge during training.`;
const target=String.raw`\textit{运动跟踪}项包括 $q_z$、足部高度 $\mathbf{e}_z$ 或地形高度 $\delta_z$。
这些项让机器人在训练中更好地了解环境。`;

const gap="\n\n\\par\n\n";
const masked=source.replace("$q_z$","$M1$").replace("$\\mathbf{e}_z$","$M2$").replace("$\\delta_z$","$M3$");
const maskedTarget=target.replace("$q_z$","$M1$").replace("$\\mathbf{e}_z$","$M2$").replace("$\\delta_z$","$M3$");
test("short blocks share one raw request without IDs, duplicate cells reuse translations",async()=>{
  const job=task(),cache=disk(),input=rows([source,"Walking","Walking","Running"]);
  const sent=[];
  job.win.fetch=async(url,{body})=>{
    const {messages,model}=JSON.parse(body);
    const text=messages[1].content;
    assert.equal(model,"paper");
    assert.equal(url,"https://test.invalid/chat/completions");
    assert.match(messages[0].content,/LaTeX/);
    assert.equal(text,[masked,"Walking","Running"].join(gap));
    sent.push(text);
    const content=[maskedTarget,"行走","跑步"].join(gap);
    return new Response(JSON.stringify({choices:[{message:{content}}]}),{headers:{"Content-Type":"application/json"}});
  };
  const out=await S.translateBlocks(job,input,cache,S.askStudy);
  assert.deepEqual([...out.values()],[target,"行走","行走","跑步"]);
  assert.equal(sent.length,1);
  assert.equal(job.translation.requests,1);
  assert.equal(job.translation.supplements,0);
  assert.ok([...cache.data.keys()].every(k=>k.startsWith("tex-block-")));
  await S.translateBlocks(task(),input,cache,()=>assert.fail("cache miss"));
  await S.discardFallbacks(cache,input,{issues:[{id:"b-0",kind:"inline_fallback"}]});
  const next=task();
  await S.translateBlocks(next,input,cache,async(j,p,text)=>{assert.equal(text,masked);return maskedTarget;});
  assert.equal(next.translation.requests,1);
});
test("interrupted service resumes at whole-block boundaries without accepting old fragments",async()=>{
  const first="Start ".repeat(599);
  const input=rows([first,source,"End"]),cache=disk(),job=task(1);
  const old=[{id:"b-1",text:"串段"}];
  cache.write(cache.key(input,"zh-3"),old);
  await assert.rejects(S.translateBlocks(job,input,cache,async(j,p,text)=>{
    if(text!==first)throw Object.assign(Error("HTTP 401"),{status:401});
    return "开始";
  }),/401/);
  assert.equal(job.translation.saved,1);
  assert.equal(job.translation.requests,2);
  const sent=[];
  const out=await S.translateBlocks(task(1),input,cache,async(j,p,text)=>{
    sent.push(text);
    return [maskedTarget,"结束"].join("\n\n");
  });
  assert.deepEqual(sent,[[masked,"End"].join(gap)]);
  assert.deepEqual([...out.values()],["开始",target,"结束"]);
  assert.deepEqual(cache.read(cache.key(input,"zh-3")),old);
});
test("16 requests can be in flight, capped and ordered even when batches finish out of order",async()=>{
  const input=rows(Array.from({length:180},(_,i)=>"Input "+i));
  for(const configured of [undefined,16,30]){
    const job=task();
    job.config.translationConcurrency=configured;
    let active=0,peak=0;
    const result=await S.translateBlocks(job,input,null,async(j,p,text)=>{
      peak=Math.max(peak,++active);
      await new Promise(r=>setTimeout(r,text.startsWith("Input 0")?20:2));
      active--;
      return text.replaceAll("Input","译文");
    });
    assert.equal(peak,16);
    assert.equal(job.translation.total,18);
    assert.equal(job.translation.requests,18);
    assert.equal(job.translation.done,18);
    assert.deepEqual([...result.values()],input.map((r,i)=>"译文 "+i));
  }
});
test("a malformed batch never triggers new paid requests or shifts text between positions",async()=>{
  const input=rows(Array.from({length:12},(_,i)=>"Cell "+i)),cache=disk(),job=task(1),sent=[];
  const result=await S.translateBlocks(job,input,cache,async(j,p,text)=>{
    sent.push(text);
    if(text==="Cell 10"+gap+"Cell 11")return "合并的单元格";
    return text.replaceAll("Cell","单元格");
  });
  assert.deepEqual([...result.values()],input.map((r,i)=>i<10?"单元格 "+i:""));
  assert.equal(sent.length,2);
  assert.equal(job.translation.splits,0);
  assert.equal(job.translation.retries,0);
  assert.equal(cache.data.size,10);
  assert.deepEqual(job.unaligned,[{ids:["b-10","b-11"],text:"合并的单元格"}]);
});
test("a 0.15.2 cache hit inside a batch is never resent",async()=>{
  const cache=disk(),job=task(1);
  cache.write(cache.key(["b-1",source],"tex-block-1"),target);
  const input=rows(["One",source,"Two"]);
  const out=await S.translateBlocks(job,input,cache,async(j,p,text)=>{
    assert.equal(text,"One"+gap+"Two");
    return "一"+gap+"二";
  });
  assert.deepEqual([...out.values()],["一",target,"二"]);
  assert.equal(job.translation.cached,1);
  const next=task();
  await S.translateBlocks(next,input,cache,()=>assert.fail("cache miss"));
  assert.equal(next.translation.requests,0);
});
test("truncated service output and empty answers are not cached or spliced into neighbors",async()=>{
  const input=rows(["Start ".repeat(600),source,"End ".repeat(900)]),cache=disk(),job=task(1);
  job.win.fetch=async(url,{body})=>{
    const text=JSON.parse(body).messages[1].content;
    const choice={delta:{content:text===input[2].text?'{"text":"结束"}':text===masked?"半段":""},finish_reason:text===masked?"length":"stop"};
    return new Response("data: "+JSON.stringify({choices:[choice]})+"\n\ndata: [DONE]\n");
  };
  const out=await S.translateBlocks(job,input,cache,S.askStudy);
  assert.deepEqual([...out.values()],["","","结束"]);
  assert.equal(cache.data.size,1);
  assert.equal(job.translation.requests,3);
  await assert.rejects(S.translateBlocks(task(),rows(["Hi"]),null,async()=>""),/未返回可用/);
});

test("a cancelled repair trial restores the adopted translation, layout and diagnostics",async()=>{
  const files=new Map();
  const session={id:"repair",messages:[]};
  const job=Object.assign(task(),{ctx:{parent:{}},refresh(){}});
  job.config.managed={};
  job.opts.repair=true;
  const app={endpoint(){},store:{touch(){},createLive:()=>session},
    agents:{async invoke(a,b,c,{compile}){
      await compile({x:"未采用的试排"},{fig:"move"});
      job.controller.abort();
      throw Error("取消");
    }}};
  const chrome={importESModule:()=>({Subprocess:{async call(opts){
    const mode=opts.arguments.at(-2);
    let json=JSON.stringify({issues:[{kind:"inline_fallback",severity:"error",id:"x",message:mode}],pdfReady:true});
    files.set("quality.json",json);
    return {stdout:{readString(){const out=json;json="";return out;}},stderr:{readString(){return "";}},wait:()=>({exitCode:0})};
  }}})};
  const io={writeUTF8:(name,value)=>files.set(name,value)};
  new Function("Scholar",fs.readFileSync("plugin/src/repair-policy.js","utf8"))(app);
  new Function("Scholar","ChromeUtils","PathUtils","IOUtils",fs.readFileSync("plugin/src/translation.js","utf8"))(
    app,chrome,{join:(dir,file)=>file},io);
  job.message={study:{}};
  app.editions={checkpoint:async()=>{}};
  const work={job,dir:"work",segments:[{id:"x",text:"Hello"}],zh:{x:"原译文"},layout:{},api:{check:j=>j.signal.throwIfAborted()}};
  await app.translationHandlers.compileDraft(work);
  await assert.rejects(app.translationHandlers.repairDraft(work),/abort/i);
  assert.deepEqual(JSON.parse(files.get("zh.json")),{x:"原译文"});
  assert.deepEqual(JSON.parse(files.get("layout.json")),{});
  assert.equal(JSON.parse(files.get("quality.json")).issues[0].message,"compile");
});

test("math stays local across reordered equations and repeated symbols",async()=>{
  const a=String.raw`For $x+42$ and \(f(x)\), use $x+42$ and pay \$10.`;
  const input=rows([a,"Take $x+99$ now."]);
  const result=await S.translateBlocks(task(),input,null,async(j,p,text)=>{
    assert.equal(text,String.raw`For $M1$ and $M2$, use $M1$ and pay \$10.`+gap+"Take $M1$ now.");
    return "给定 $M2$ 和 $M1$，使用 $M1$ 并付费。"+gap+"取 $M1$。";
  });
  assert.deepEqual([...result.values()],[String.raw`给定 \(f(x)\) 和 $x+42$，使用 $x+42$ 并付费。`,"取 $x+99$。"]);
});

test("reference keys stay local across repeated and reordered citations, including directed drafts",async()=>{
  const raw="See \\citep[Fig. 3]{real2022, next} and \\ref{fig:demo}, again \\ref{fig:demo} and $x$.";
  const masked="See \\citep[Fig. 3]{R1} and \\ref{R2}, again \\ref{R2} and $M1$.";
  const target="图 \\ref{fig:demo}，另见 \\citep[Fig. 3]{real2022, next}、\\ref{fig:demo} 和 $x$。";
  const plan=S.mathPlan(raw),reply=plan.mask(target);
  assert.equal(plan.text,masked);
  assert.equal(plan.restore(reply),target);
  const job=task();
  const out=await S.translateBlocks(job,rows([raw]),null,async(j,p,text)=>{
    assert.equal(text,masked);
    return reply;
  });
  assert.equal(out.get("b-0"),target);
  assert.equal(job.translation.requests,1);
});
