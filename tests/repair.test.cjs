const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const S={};
for(const file of ["mcp","agents","agent-turn","translation-agent","repair-policy","repair"])new Function("Scholar",fs.readFileSync("plugin/src/"+file+".js","utf8"))(S);

function fixture(){
  const events=[],called=[],abort=new AbortController();
  const job={signal:abort.signal,config:{managed:{model:"test"}},win:{AbortController},update(){}};
  const session={backend:"opencode"};
  const report={issues:[{id:"s",message:"bad"}],layoutTargets:[{id:"t",kind:"table",actions:["fit"],preview:"safe table text"}]};
  const args={report,segments:[{id:"s",text:"word"},{id:"other",text:"unrelated"}],zh:{s:"非常长的译文",other:"无关文本"},
    async compile(zh,layout){called.push({zh,layout});return {issues:[],pdfReady:true};},
    async gate(){},event(role,text){events.push({role,text});},check(){job.signal.throwIfAborted();}};
  const run=script=>{
    S.generate=async opts=>{
      assert.equal(opts.session,session);
      assert.deepEqual(opts.research.tools.map(t=>t.name),["repair_report","repair_read","repair_apply","repair_decide","translation_read","translation_draft"]);
      opts.onRemote("ses_demo");
      return script(opts.research.invoke,JSON.parse(opts.messages[1].content));
    };
    return S.repairWithTools(job,session,args);
  };
  return {run,args,report,events,called,job,session,abort};
}

const decide=async(invoke,result,adopt=result.improved)=>{
  if(!result.trial)return result;
  return invoke("repair_decide",{trial:result.trial,adopt,reason:"已核对诊断"});
};
const edit=async (invoke,edits)=>{
  await invoke("repair_report",{});
  for(const e of edits)await invoke("repair_read",{id:e.id});
  return decide(invoke,await invoke("repair_apply",{edits}));
};

test("inspect a diagnosed segment, submit a plain translation, recompile and return host results",async()=>{
  const {run,called,session,args,job}=fixture();
  job.hint="保留缩写";
  const report=await run(async(invoke,{hint})=>{
    assert.equal(hint,"保留缩写");
    assert.equal((await invoke("repair_report",{})).issues[0].id,"s");
    const segment=await invoke("repair_read",{id:"s"});
    assert.equal(segment.source,"word");
    assert.equal(segment.text,"非常长的译文");
    const reply=await invoke("repair_apply",{edits:[{id:"s",text:"精简译文"}]});
    assert.equal(reply.accepted,false);
    assert.equal(args.zh.s,"非常长的译文");
    assert.equal((await invoke("repair_report",{trial:reply.trial})).total,0);
    assert.equal((await decide(invoke,reply)).accepted,true);
    return "summary text is not evidence";
  });
  assert.equal(called.length,1);
  assert.equal(session.remoteId,"ses_demo");
  assert.equal(called[0].zh.s,"精简译文");
  assert.equal(args.zh.s,"精简译文");
  assert.deepEqual(report.issues,[]);
});

test("declared layout action compiles without modifying translations",async()=>{
  const {run,args,called}=fixture();
  await run(async invoke=>{
    const result=await edit(invoke,[{id:"t",action:"fit"}]);
    assert.equal(result.accepted,true);
  });
  assert.deepEqual(called,[{zh:args.zh,layout:{t:"fit"}}]);
});

test("read unflagged text and refuse invalid targets, arbitrary layout commands, partial batches and plain claims of success",async()=>{
  const {run,called,args}=fixture();
  args.zh.s="样例 15%";
  await assert.rejects(run(async invoke=>{
    assert.equal((await invoke("repair_read",{id:"s"})).text,"样例 15%");
    await invoke("repair_report",{});
    assert.equal((await invoke("repair_read",{id:"other"})).source,"unrelated");
    assert.ok((await invoke("repair_apply",{edits:[{id:"invalid",action:"fit"}]})).error);
    for(const row of [{id:"s",text:"\\input{15%}"},
      {id:"s",text:"调整 15%",foo:1},{id:"t",action:"expand"},{id:"t",action:"fit",text:"text"}])
      assert.ok((await edit(invoke,[row])).error);
    assert.ok((await edit(invoke,[{id:"s",text:"调整 15%"},{id:"t",action:"invalid"}])).error);
    return '{"accepted":true}';
  }),/未通过工具/);
  assert.equal(called.length,0);
});

test("a new citation regression restores last accepted candidate and stops",async()=>{
  const {args,run,report}=fixture();
  const calls=[];
  args.compile=async(zh,layout)=>{
    calls.push({zh,layout});
    return calls.length===1?{issues:[],pdfReady:true,unresolved:true}:report;
  };
  assert.equal(await run(async invoke=>{
    const outcome=await edit(invoke,[{id:"t",action:"fit"}]);
    assert.equal(outcome.report.unresolved,undefined);
    assert.equal(outcome.accepted,false);
    assert.equal(outcome.report.total,1);
  }),report);
  assert.deepEqual(calls,[{zh:args.zh,layout:{t:"fit"}}]);
});

test("failed second repair preserves first improvement without recompiling the adopted version",async()=>{
  const {run,args,report}=fixture();
  report.issues.push({id:"t",message:"overfull",kind:"layout"});
  const better={...report,pdfReady:true,issues:report.issues.slice(1)};
  const calls=[];
  args.compile=async(zh,layout)=>{
    calls.push({zh,layout});
    return calls.length===2?{error:"broken",issues:[]}:better;
  };
  const result=await run(async invoke=>{
    assert.ok((await edit(invoke,[{id:"s",text:"精简译文"}])).accepted);
    assert.equal((await edit(invoke,[{id:"t",action:"fit"}])).accepted,false);
  });
  assert.deepEqual(result,better);
  assert.equal(calls.length,2);
  assert.equal(args.zh.s,"精简译文");
});

test("abort suppresses late tool calls and rejects in-flight candidates",async()=>{
  const {run,args,abort}=fixture();
  args.compile=async()=>{abort.abort();return {issues:[],pdfReady:true};};
  await assert.rejects(run(async invoke=>{await edit(invoke,[{id:"s",text:"精简译文"}]);}));
  assert.equal(args.zh.s,"非常长的译文");
});

test("shared transport only dispatches tools allowed to the bound session",async()=>{
  const reading=[{name:"read"}],router=S.toolRouter([...reading,...S.repairTools]);
  const ac=new AbortController(),invoke=async name=>({name});
  router.bind("ses_reader",invoke,ac.signal,reading);
  router.bind("ses_repair",invoke,ac.signal,S.repairTools);
  const call=(sid,name)=>router.reply({id:1,method:"tools/call",params:{name,_meta:{"ai.opencode/sessionID":sid}}});
  assert.ok((await call("ses_repair","read")).error);
  assert.ok((await call("ses_reader","repair_apply")).error);
  assert.ok((await call("ses_reader","read")).result);
  assert.ok((await call("ses_repair","repair_report")).result);
  ac.abort();
});

test("compiler exception keeps the adopted version without a rollback compile",async()=>{
  const {run,args,report}=fixture();
  const calls=[];
  args.compile=async(zh,layout)=>{
    calls.push({zh,layout});
    if(calls.length===1)throw Error("failed process");
    return report;
  };
  await assert.rejects(run(invoke=>edit(invoke,[{id:"t",action:"fit"}])),/未采用/);
  assert.deepEqual(calls.map(c=>c.layout),[{t:"fit"}]);
});

test("a new error of the same type on another target is a regression",async()=>{
  const {run,args,report}=fixture();
  report.overfull=2;
  args.compile=async(zh,layout)=>layout.t?{pdfReady:true,issues:[{id:"elsewhere",message:"new problem"}],overfull:1}:report;
  assert.equal(await run(invoke=>edit(invoke,[{id:"t",action:"fit"}])),report);
});

test("a pause between tool calls requires fresh user input in the same OpenCode session",async()=>{
  const {run,job,session,args}=fixture();
  let round=0;
  args.gate=async()=>{
    if(job.pauseRequested){job.hint="保留名称";job.pauseRequested=false;}
  };
  await run(async(invoke,{hint})=>{
    if(!round++){
      job.pauseRequested=true;
      assert.ok((await invoke("repair_report",{})).error);
      return "paused";
    }
    assert.equal(hint,"保留名称");
    assert.equal(session.remoteId,"ses_demo");
    return edit(invoke,[{id:"t",action:"fit"}]);
  });
  assert.equal(round,2);
});

test("repair accepts a downgrade on the same target even with a new review warning",async()=>{
  const {run,args,report}=fixture();
  const issue={id:"t",kind:"table_overflow",severity:"error",overflowPt:12};
  report.issues=[issue];
  const fixed={pdfReady:true,issues:[{...issue,severity:"warning",overflowPt:6},{kind:"english",severity:"warning"}]};
  args.compile=async()=>fixed;
  assert.equal(await run(invoke=>edit(invoke,[{id:"t",action:"fit"}])),fixed);
});

test("removing a warning cannot hide a worse overflow; rollback preserves another attempt",async()=>{
  const {run,args,report}=fixture();
  const issue={id:"t",kind:"table_overflow",severity:"error",overflowPt:12};
  report.issues=[issue,{kind:"english",severity:"warning"}];
  report.layoutTargets[0].actions.push("narrow");
  args.compile=async(_,layout)=>layout.t==="fit"?{pdfReady:true,issues:[{...issue,overflowPt:108}]}:
    layout.t==="narrow"?{pdfReady:true,issues:[]}:report;
  const result=await run(async invoke=>{
    const first=await edit(invoke,[{id:"t",action:"fit"}]);
    assert.equal(first.accepted,false);
    assert.equal(first.report.issues[0].overflowPt,12);
    assert.ok((await edit(invoke,[{id:"t",action:"narrow"}])).accepted);
  });
  assert.deepEqual(result.issues,[]);
});
test("a user-requested semantic change can be adopted despite unchanged warning counts",async()=>{
  const {run,args,report}=fixture();
  args.compile=async()=>({...report,pdfReady:true});
  args.zh.s="很长的错误译文 15%";
  await run(async invoke=>{
    const trial=await invoke("repair_apply",{edits:[{id:"s",text:"一半"}]});
    assert.equal(trial.improved,false);
    assert.equal(trial.changes[0].numbersChanged,true);
    assert.equal(args.zh.s,"很长的错误译文 15%");
    assert.ok((await invoke("repair_decide",{trial:trial.trial+1,adopt:true,reason:"错版"})).error);
    assert.ok((await decide(invoke,trial,true)).accepted);
    assert.ok((await decide(invoke,trial,true)).error);
  });
  assert.equal(args.zh.s,"一半");
});
test("a model ending a turn with an improved but undecided trial never auto-publishes or retries",async()=>{
  const {run,args,called}=fixture();
  let turns=0;
  await assert.rejects(run(async invoke=>{
    turns++;
    await invoke("repair_apply",{edits:[{id:"s",text:"草稿"}]});
  }),/未确认/);
  assert.equal(args.zh.s,"非常长的译文");assert.equal(called.length,1);assert.equal(turns,1);
});
test("a user instruction sent while compiling arrives with the trial and can reverse an improved layout",async()=>{
  const env={};
  for(const name of ["agents","agent-turn","translation-agent","repair-policy","repair","guidance"])
    new Function("Scholar",fs.readFileSync("plugin/src/"+name+".js","utf8"))(env);
  const thread={messages:[]},session={messages:[]},abort=new AbortController();
  const job={thread,opts:{arxiv:"test"},config:{managed:{}},win:{AbortController},signal:abort.signal,update(){}};
  const report={issues:[{id:"t",kind:"overflow"}],layoutTargets:[{id:"t",actions:["fit"]}]};
  let adopted=false;
  env.generate=opts=>env.guidance.generate(opts,async({research})=>{
    await research.invoke("repair_report",{});
    const result=await research.invoke("repair_apply",{edits:[{id:"t",action:"fit"}]});
    assert.deepEqual(result.scholar_user_guidance,["先不要采用"]);
    assert.ok(result.improved);
    const decision=await research.invoke("repair_decide",{trial:result.trial,adopt:false,reason:"用户要求"});
    assert.equal(decision.accepted,false);
    assert.ok(!decision.scholar_user_guidance);
    return "保留原版";
  });
  assert.equal(await env.repairWithTools(job,session,{report,segments:[],zh:{},
    async compile(){
      const [{id}]=env.guidance.choices(thread);
      assert.deepEqual(env.guidance.choices(session),[]);
      env.guidance.enqueue(thread,id,"先不要采用");
      return {issues:[],pdfReady:true};
    },
    accept(){adopted=true;},async gate(){},event(){},check(){}
  }),report);
  assert.ok(!adopted && job.declined && job.reviewOnly);
  assert.equal(thread.messages[0].guide.state,"tool");
  assert.deepEqual(session.messages,[]);
});
test("reader repair_start pins the current edition and never launches duplicate work",()=>{
  const started=[],paper={key:"P"};
  const env={core:require("./core.cjs"),toolLabels:{},studyJob:()=>started.at(-1),startStudy:(ctx,kind,opts)=>{
    const job={ctx,kind,opts,running:true,id:"job"};
    started.push(job);return job;
  }};
  for(const name of ["agents","project","translation-agent"])
    new Function("Scholar","Zotero",fs.readFileSync("plugin/src/"+name+".js","utf8"))(env,{Items:{getByLibraryAndKey:()=>paper}});
  const session={messages:[]},scope={session,ctx:{parent:{key:"other"}}};
  const delegate=()=>env.agents.delegate("repair_start",scope,{instruction:"核对引用"});
  assert.ok(delegate().error);
  session.messages.push({study:{kind:"full",mode:"tex",parent:"P",edition:"prior",arxiv:"2401.16889v2"}});
  assert.equal(delegate().agent,"repair");
  assert.equal(delegate().job,"job");
  assert.equal(started.length,1);
  assert.equal(started[0].ctx.parent,paper);
  assert.equal(started[0].opts.baseEdition,"prior");
  assert.equal(started[0].opts.hint,"核对引用");
  assert.ok(started[0].opts.saved);
});
test("rejecting a project-only trial drops the branch before compiling the next candidate",async()=>{
  const {job,run,args}=fixture();
  job.trialProject="branch";
  const used=[];
  args.compile=async()=>{
    used.push(job.trialProject);
    return {pdfReady:true,issues:[]};
  };
  await run(async invoke=>{
    const trial=await invoke("repair_apply",{edits:[]});
    assert.ok((await invoke("bash",{command:"edit"})).error);
    await decide(invoke,trial,false);
    assert.equal(job.trialProject,undefined);
    await decide(invoke,await invoke("repair_apply",{edits:[{id:"s",text:"更短"}]}),true);
  });
  assert.deepEqual(used,["branch",undefined]);
});

test("a failed split remains available to repair, then disappears from pending work after adoption",async()=>{
  const {run,args,job,report}=fixture();
  job.unaligned=[{ids:["s","other"],text:"中文一。中文二。"}];
  args.zh.s=args.zh.other="";
  report.issues=["s","other"].map(id=>({id,kind:"inline_fallback",severity:"error"}));
  await run(async(invoke,request)=>{
    assert.deepEqual(request.untranslatedIds,["s","other"]);
    assert.deepEqual((await invoke("repair_report",{})).unaligned,[["s","other"]]);
    assert.equal((await invoke("repair_read",{id:"s"})).unaligned.text,"中文一。中文二。");
    assert.equal((await invoke("translation_read",{id:"other"})).unaligned.text,"中文一。中文二。");
    const trial=await invoke("repair_apply",{edits:[{id:"s",text:"中文一。"},{id:"other",text:"中文二。"}]});
    const adopted=await decide(invoke,trial,true);
    assert.deepEqual(adopted.report.unaligned,[]);
    assert.equal((await invoke("translation_read",{id:"other"})).unaligned,undefined);
    return "已采用";
  });
});
test("automatic reports lead with evidence and retain access to omitted warnings",async()=>{
  const {run,job,report}=fixture();
  job.message={study:{repairDecision:{requested:true}}};
  report.issues=Array.from({length:25},()=>({kind:"numeric_change"}));
  const rect=[.2,.3,.4,.6];
  report.issues.push({kind:"image_overlap",confirmed:true,page:4,rect});
  await run(async invoke=>{
    const focused=await invoke("repair_report",{});
    assert.equal(focused.omitted,25);
    assert.equal(focused.total,1);
    assert.deepEqual(focused.issues[0].rect,rect);
    assert.equal(focused.issues[0].page,4);
    assert.equal((await invoke("repair_report",{all:true})).nextOffset,20);
    assert.equal((await invoke("repair_report",{all:true,offset:20})).issues.length,6);
    return "第 4 页还需要核对，保留当前版本。";
  });
});
test("a discarded trial cannot be blindly repeated by permuting independent edits",async()=>{
  const {run,called}=fixture();
  await run(async invoke=>{
    const edits=[{id:"s",text:"初版"},{id:"t",action:"fit"}];
    await invoke("repair_report",{});
    for(const e of edits)await invoke("repair_read",{id:e.id});
    await decide(invoke,await invoke("repair_apply",{edits}),false);
    const duplicate=await invoke("repair_apply",{edits:[{action:"fit",id:"t"},{text:"初版",id:"s"}]});
    assert.match(duplicate.error,/未重复编译/);
    assert.equal(called.length,1);
    await edit(invoke,[{id:"s",text:"改进版"}]);
    assert.equal(called.length,2);
  });
});
test("local trial comparison prioritizes confirmed damage over raw warning counts",()=>{
  const defect={kind:"text_overlap",page:4,confirmed:true,severity:"warning"};
  const damage={issues:[defect]};
  const raw={issues:[{kind:"overflow",severity:"error"},{kind:"numeric_change",severity:"warning"}]};
  assert.equal(S.improvesLayout(damage,raw),true);
  assert.equal(S.improvesLayout(raw,damage),false);
  assert.equal(S.improvesLayout(damage,{issues:[{kind:"audit"}]}),false);
  assert.equal(S.improvesLayout(damage,{issues:[{...defect,page:5}]}),false);
});
