(function(S){
"use strict";
// A cancelled waiter cannot let newer work overtake the live writer.
const active=new Map();
async function withParent(parent,signal,waiting,operation){
  const key=parent.libraryID+"-"+parent.key;
  const prior=active.get(key);
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const tail=prior?prior.then(()=>gate):gate;
  active.set(key,tail);
  tail.then(()=>{if(active.get(key)===tail)active.delete(key);});
  try{
    if(prior){
      waiting?.();
      let wake;
      const interrupted=new Promise(resolve=>{wake=resolve;});
      signal?.addEventListener("abort",wake,{once:true});
      if(signal?.aborted)wake();
      try{await Promise.race([prior,interrupted]);}
      finally{signal?.removeEventListener("abort",wake);}
    }
    if(signal?.aborted)throw Error("已停止");
    return await operation();
  }finally{release();}
}
S.withTranslationParent=withParent;
const path=(...parts)=>PathUtils.join(...parts);
const mkdir=dir=>IOUtils.makeDirectory(dir,{permissions:0o700,ignoreExisting:true,createAncestors:true});
const save=(file,value)=>IOUtils.writeUTF8(file,JSON.stringify(value),{tmpPath:file+".tmp"});
async function digest(win,data){
  const bytes=new win.TextEncoder().encode(JSON.stringify(data));
  const hash=await win.crypto.subtle.digest("SHA-256",bytes);
  return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,"0")).join("");
}
function cache(job,dir,source){
  return {
    key:(rows,version)=>digest(job.win,[version,source,job.config.fullURL,job.config.fullModel,rows,...(job.opts.instruction?[job.opts.instruction]:[])]),
    async read(key){
      if(job.opts.fresh)return null;
      try{return JSON.parse(await IOUtils.readUTF8(path(dir,key+".json")));}catch{return null;}
    },
    async drop(key){await IOUtils.remove(path(dir,key+".json"),{ignoreAbsent:true});},
    async write(key,result){await save(path(dir,key+".json"),result);}
  };
}
async function engine(job,dir,mode,request){
  const {Subprocess}=ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
  const reflow=mode==="pdf" || mode==="extract";
  const args=reflow?[S.publishSource,dir,mode,JSON.stringify(request || {})]:[S.latexSource,mode,dir];
  if(!reflow){
    const id=mode==="trial" && job.trialProject || job.opts?.projectId || job.id;
    if(job.opts?.main || id)args.push(job.opts?.main || "");
    if(id)args.push(id);
    if(request)args.push(JSON.stringify(request));
  }
  const info=job.message?.study;
  const events=job.processEvents || (info && S.events?.recorder({job,target:job.activeTurn || job.stream?.current || info,
    agent:"translator",refresh:!job.stream && job.refresh?()=>job.refresh():undefined}));
  let finish;
  function processLine(line){
    let e;
    try{e=JSON.parse(line);}catch{return;}
    if(e.event!=="process" || job.signal.aborted)return;
    if(request?.action==="bash" || request?.action==="environment"){
      if(e.phase==="output")job.onOutput?.(e);
      return;
    }
    if(e.phase==="start"){
      const cfg=job.config || {};
      finish=events?.tool(e.program,{command:e.command || [e.program,...e.args].join(" "),args:e.args},
        [cfg.apiKey,cfg.fullKey,cfg.translateKey,cfg.managed?.apiKey]);
    }else if(e.phase==="output"){
      finish?.stream?.(e);
    }else if(e.phase==="exit"){
      finish?.(e,e.exitCode===0?"completed":"error","退出码 "+e.exitCode);
      finish=null;
    }
  }
  const proc=await Subprocess.call({command:"/usr/bin/python3",arguments:["-I","-S","-c",...args],
    environment:{PATH:"/usr/bin:/bin",LANG:"C.UTF-8",HOME:dir},workdir:dir,stderr:"pipe"});
  const stop=()=>proc.kill().catch(()=>{});
  const timeout=setTimeout(stop,150000);
  job.signal.addEventListener("abort",stop);
  if(job.signal.aborted)stop();
  async function drain(pipe,receive){
    let out="",cursor=0;
    for(;;){
      const line=await pipe.readString();
      if(!line){
        if(cursor<out.length)receive?.(out.slice(cursor));
        return out;
      }
      out+=line;
      if(receive){
        for(let i;(i=out.indexOf("\n",cursor))>=0;cursor=i+1)receive(out.slice(cursor,i));
        out=out.slice(cursor);cursor=0;
      }
      if(out.length>16000000){stop();throw Error("排版输入过大。");}
    }
  }
  try{
    const [out,,result]=await Promise.all([drain(proc.stdout),drain(proc.stderr,processLine),proc.wait()]);
    let parsed;
    try{parsed=JSON.parse(out);}catch{throw Error("排版进程未返回结果，请检查 Python 3 和系统依赖。");}
    if(mode==="baseline" && info && parsed.main)info.sourceMain=parsed.main;
    if(mode==="baseline" && info && parsed.mainReason && parsed.alternatives?.includes(parsed.main)){
      job.opts.main=info.main=parsed.main;
      info.mainReason=parsed.mainReason;
      info.mainChoices=parsed.alternatives;
      S.events?.progress(info,parsed.mainReason+" · "+parsed.main,()=>job.refresh());
    }
    if(info && parsed.compiler && (mode!=="workspace" || request.action==="check" && !job.trialProject)){
      const {program,command,main,exitCode,stdout,stderr,logs}=parsed.compiler;
      if(parsed.error)info.diagnostic={error:parsed.error,compiler:{program,command,main,exitCode,logs,
        stdout:stdout?.slice(-2000),stderr:stderr?.slice(-3000)}};
      else if(mode!=="trial")delete info.diagnostic;
      S.store.touch();
    }
    if(mode==="workspace" || mode==="paper")return parsed;
    if((mode==="compile" || mode==="trial") && parsed.error && Array.isArray(parsed.issues) && result.exitCode===0)return parsed;
    if(parsed.error || result.exitCode!==0){
      const error=Error(parsed.error || "排版失败");
      error.issues=parsed.issues;
      error.report=parsed;
      throw error;
    }
    return parsed;
  }finally{
    clearTimeout(timeout);job.signal.removeEventListener("abort",stop);
    finish?.({},job.signal.aborted?"stopped":"error");
  }
}
S.studyEngine=engine;
async function verifyPDF(file){
  if(String.fromCharCode(...await IOUtils.read(file,{maxBytes:5}))!=="%PDF-")throw Error("未生成有效 PDF。");
}
S.attachmentDigest=async(attachment,cache)=>{
  try{
    const file=await attachment.getFilePathAsync();
    if(!file)return null;
    if(cache && IOUtils.stat){
      const {size,lastModified}=await IOUtils.stat(file);
      const key=JSON.stringify([attachment.libraryID,attachment.key,size,lastModified]);
      if(!cache.has(key))cache.set(key,IOUtils.computeHexDigest(file,"sha256"));
      return await cache.get(key);
    }
    return await IOUtils.computeHexDigest(file,"sha256");
  }catch{return null;}
};
S.findImported=async(parent,publication,sha256,choice)=>{
  if(!sha256 || sha256!==publication?.sha256)throw Error("发布摘要不一致。");
  const result=await S.revisions.resolveDelivery(parent,{edition:publication.edition},publication,{choice});
  if(result.kind==="unavailable")throw Error(result.reason);
  if(result.kind==="ambiguous"){
    publication.candidates=result.keys;
    S.store.touch();
    throw Error("有多个相同的中文附件，请在版本历史中核对入库结果："+result.keys.join("、"));
  }
  return result.pdf || null;
};
async function pdfCompile(work){
  const {job,dir,file,segments:rows,zh}=work;
  const info=job.message.study;
  await save(path(dir,"pages.json"),{title:job.ctx.title,paragraphs:rows.map(({id,text,pageIndex})=>
    ({id,text,pageIndex,translation:zh[id]}))});
  job.update("生成中文阅读版");
  const result=await engine(job,dir,"pdf",{source:await file.getFilePathAsync(),pages:info.pdfPages});
  if(info.pdfPages){
    info.pageMap=result.pageMap;
    result.originalPages=info.pdfPages.length;
    result.issues=info.pdfPages.filter(p=>p.missing).map(p=>({kind:"missing_source",id:"page-"+p.page,page:p.page,
      message:"原文缺少可识别正文，未翻译",severity:"error"}));
    if(result.failedPreviews?.length)job.warning=[job.warning,"原页缩略图生成失败 · "+result.failedPreviews.join("、")].filter(Boolean).join(" ");
    job.report=result;
  }
  work.report=job.report={...result,pdfReady:true};
  await S.editions.checkpoint(job,dir,work);
  job.caption="中文阅读版 · "+rows.length+" 段 · "+result.pages+" 页";
  return {summary:job.caption};
}
function repairSession(job){
  const parent=job.ctx.parent, key=parent.libraryID+":"+parent.key;
  const spec=job.config.managed;
  const info=job.message?.study;
  const provider=JSON.stringify([spec.id,spec.url,spec.model,spec.protocol]);
  const previous=info?.repairBinding;
  const reuse=previous && previous.owner===job.thread.id && previous.provider===provider &&
    S.store.liveProject(key).sessions.find(s=>s.id===previous.session && s.status!=="running" && !s.archived);
  const session=reuse || S.store.createLive(key,"opencode","default",false);
  if(info && job.thread)info.repairBinding={owner:job.thread.id,provider,session:session.id};
  session.title="排版修复 · "+(job.opts.arxiv || info?.title || "本地工程");
  session.endpoint="managed:"+spec.id+":"+S.endpoint(spec.url);
  session.status="running";
  job.repair=session;
  job.refresh();
  return session;
}
async function repairGate(job){
  if(!job.pauseRequested)return;
  await new Promise(resolve=>{
    const resume=()=>{
      job.signal.removeEventListener("abort",resume);
      job.pauseRequested=false;
      job.resume=null;
      resolve();
    };
    job.signal.addEventListener("abort",resume,{once:true});
    job.resume=resume;
    S.batches?.paused(job);
    if(job.signal.aborted)resume();
    job.update("修复已暂停，可补充指令");
  });
}
S.waitForRepair=repairGate;
async function inputs(dir,current,layout){
  await save(path(dir,"zh.json"),current);
  await save(path(dir,"layout.json"),layout);
}
async function compileDraft(work){
  const {job,dir,api,baseReport,zh,layout}=work;
  if(job.opts.newRevision && !job.opts.localOnly && baseReport?.pdfReady){
    const id=job.opts.baseEdition;
    const file=S.editions.file(dir,id).replace(/\.json$/,".pdf");
    if(await IOUtils.exists(file)){
      await IOUtils.copy(file,path(dir,"chinese.pdf"),{noOverwrite:false});
      api.check(job);
      job.message.study.edition=id;
      job.pipeline.save(id,true);
      work.report=job.report=baseReport;
      return {summary:"复用已编译的 PDF 和诊断",outputRef:id};
    }
  }
  job.update("编译中文版");
  await inputs(dir,zh,layout);
  const report=job.report=work.report=await engine(job,dir,"compile");
  api.check(job);
  // A local trial is a checkpoint, not a revision, until review finds
  // a concrete change relative to the adopted edition.
  await S.editions.checkpoint(job,dir,work,!job.opts.newRevision);
  return {summary:report.error || (report.pages?report.pages+" 页":"编译完成")};
}
async function reviewDraft(work){
  const {job,report,segments,blockCache}=work;
  if(!report)throw Error("缺少编译报告，请从编译阶段重试。");
  if(blockCache)await S.discardFallbacks(blockCache,segments,report).catch(()=>{
    job.warning="部分回退段落的缓存未清理，请查看核对报告。";
  });
  if(job.previousOmissions?.length){
    const remaining=S.untranslatedIds(report);
    job.recoveredText=remaining.length<job.previousOmissions.length && remaining.every(id=>job.previousOmissions.includes(id));
    if(job.recoveredText && report.pdfReady)S.revisions.record(job,report);
  }
  job.report=report;
  const summary=S.repairSummary(report) || (report.issues?.length || 0)+" 项提示";
  if(job.message.study.goal==="inspect"){
    job.message.study.inspection={edition:job.message.study.edition,summary};
    job.caption="已检查 · "+summary;
  }
  return {summary,outputRef:job.message.study.edition};
}
function delta(a,b){
  return [...new Set([...Object.keys(a),...Object.keys(b)])].filter(k=>a[k]!==b[k]);
}
async function repairDraft(work){
  const {job,dir,segments,zh,api,layout:initialLayout,report:first}=work;
  const info=job.message.study;
  if(!first)throw Error("缺少编译报告，请从编译阶段重试。");
  const {check}=api;
  const cfg=job.config.managed;
  let best,live;
  function finishProgress(){
    if(!live)return;
    live.finish();
    delete job.stream;
    live=null;
  }
  function progress(){
    finishProgress();
    live=job.stream=S.agents.stream(job,"repair",job.repair);
    S.refreshStudySessions?.();
    return ({steps,text,phase})=>{
      if(!live || job.signal.aborted)return;
      live.update({steps,text});
      if(phase==="执行工具中" && job.phase.includes("编译"))job.refresh();
      else job.update("OpenCode · "+phase);
      S.refreshStudySessions?.();
    };
  }
  function event(role,text){
    if(!job.repair)return;
    if(live && role==="assistant"){
      live.trace(text);
      job.refresh();
    }else job.repair.messages.push({role,text,local:true,agent:"repair"});
    S.store.touch();
    S.refreshStudySessions?.();
  }
  async function compile(current,layout,mode="trial",signal=job.signal){
    check(job);
    await inputs(dir,current,layout);
    const report=await engine(signal===job.signal?job:{...job,signal,refresh:()=>job.refresh()},dir,mode);
    check(job);
    return report;
  }
  async function accept(report,current,layout,signal=job.signal){
    if(signal.aborted)throw Error("已停止");
    check(job);
    if(!report.pdfReady)throw Error("本轮编译没有生成 PDF。");
    const changedText=delta(best?.current || zh,current);
    const changedLayout=delta(best?.layout || initialLayout,layout);
    if(best && !changedText.length && !changedLayout.length && !job.trialChanges?.length){
      delete job.trialProject;
      return false;
    }
    await IOUtils.copy(path(dir,"candidate.pdf"),path(dir,"chinese.pdf"),{noOverwrite:false});
    if(signal.aborted)throw Error("已停止");
    const previous=job.opts.projectId;
    if(job.trialProject)job.opts.projectId=job.trialProject;
    try{
      await S.editions.checkpoint(job,dir,{segments,zh:current,layout,report});
      receipt.changes={text:changedText,layout:changedLayout,project:job.trialProject,files:job.trialChanges};
    }
    catch(e){job.opts.projectId=previous;throw e;}
    delete job.trialProject;
    best={report,current:{...current},layout:{...layout}};
    job.report=report;
    return true;
  }
  if(first.pdfReady)best={report:first,current:{...zh},layout:{...initialLayout}};
  const issues=first.issues || [];
  check(job);
  const opts=job.opts;
  const skipped=info.decisions?.repair==="skip" || opts.skipRepair;
  const manual=!!job.hint?.trim();
  const decision=S.repairPlan(first,{manual,continueRepair:opts.restart==="repair" && !!opts.resumeStage,
    enabled:opts.repair!==false && !skipped && !opts.localOnly});
  const repair=decision.start;
  job.manualRepair=manual;
  const receipt={reason:skipped?"本轮已跳过修复":decision.reason,requested:repair,
    manual,executed:false,remaining:decision.targets.length,changes:info.acceptedChanges};
  if(job.message?.study)job.message.study.repairDecision=receipt;
  const balance=best?.report.issues?.find(i=>i.kind==="float_queue" && i.id);
  job.balanceAvailable=!!balance && issues.some(i=>i.kind==="vertical_overflow");
  const localTrial=opts.balance && job.balanceAvailable && !skipped;
  if(!best && (!repair || job.opts.localOnly))throw Error(first.error || "未生成 PDF。");
  if(repair || localTrial){
    check(job);
    try{
      if(repair && cfg && !cfg.missingKey){
        job.update("OpenCode · "+decision.reason);
        const session=repairSession(job);
        try{
          receipt.executed=true;
          await S.agents.invoke("repair","review",{job,session},{report:first,segments,zh,compile,gate:repairGate,
            event,check,accept,initialLayout,progress});
          finishProgress();
          session.status="idle";
          const outcome=job.declined?"已丢弃试排，保留上一版。":!receipt.changes?"本轮未修改译文。":"已保留复验后的版本。";
          const attention=S.repairSummary(best?.report || first);
          event("assistant",attention?outcome+"仍需核对 · "+attention:outcome);
        }catch(e){
          finishProgress();
          session.status=job.signal.aborted?"stopped":"error";
          event("assistant",job.signal.aborted?"已停止修复":e.message);
          check(job);
          job.repairError=e.message || String(e);
        }finally{delete job.trialProject;S.store.touch();S.refreshStudySessions?.();}
      }else if(repair){
        job.repairError=cfg?.missingKey?"OpenCode 接入点缺少密钥。":"请先配置 OpenCode 接入点和模型。";
      }
      check(job);
      if(localTrial){
        job.update("关闭双栏平衡并复核分页");
        const layout={...best.layout,[balance.id]:"disable"};
        try{
          const candidate=await compile(best.current,layout);
          if(S.improvesLayout(best.report,candidate)){
            await accept(candidate,best.current,layout);
            job.layoutNote="已在本机关闭双栏平衡并重新编译，改善了分页。";
            job.balanceAvailable=false;
            job.layoutChanged=true;
            event("assistant",job.layoutNote);
          }
        }catch{check(job);}
        if(!job.layoutNote)job.layoutNote="试排没有改善，保留原有版面。";
      }
    }finally{
      // A cancelled or rejected trial must never become the next saved edition.
      if(best){
        receipt.remaining=S.repairPlan(best.report).targets.length;
        await inputs(dir,best.current,best.layout);
        await save(path(dir,"quality.json"),best.report);
        job.report=best.report;
      }
    }
  }
  check(job);
  if(job.repairError){
    if(job.repair)S.editions.link(job);
    throw Error(job.repairError);
  }
  if(!best)throw Error(first.error || "未生成 PDF。");
  const {report,current}=best;
  if(job.repair)S.editions.link(job);
  const source=new Map(segments.map(s=>[s.id,s.text]));
  const samples=new Map();
  for(const issue of report.issues){
    if(!issue.id || !source.has(issue.id))continue;
    const pair={source:source.get(issue.id).slice(0,320),translation:current[issue.id]?.slice(0,320)};
    issue.pair=pair;
    if(!samples.has(issue.kind))samples.set(issue.kind,pair);
  }
  job.samples=Object.fromEntries(samples);
  job.report=report;
  receipt.outcome=S.core.translationPlan.outcome(info.goal,{
    changed:!!(receipt.changes || job.recoveredText),
    declined:!!job.declined,inspected:!!job.reviewOnly
  });
  job.caption="LaTeX 中文版"+(report.pages?" · "+report.pages+" 页":"");
  if(info.goal==="revise" && !skipped && receipt.outcome!=="changed"){
    const reason=receipt.outcome==="rejected"?"已丢弃试排":"本轮未修改";
    info.waitingReason="unchanged";
    job.caption=reason;
    throw Error(reason+"。原稿仍可阅读，可补充要求后继续修订。");
  }
  if(!repair && !localTrial)return {state:"skipped",summary:skipped?"按要求跳过":opts.localOnly?"仅本地复编":opts.repair===false?"未启用":"无需修复"};
  return {summary:receipt.outcome==="changed"?"已修订并复验":receipt.outcome==="rejected"?"已丢弃试排":"已复核"};
}
S.translationHandlers={compileDraft,reviewDraft,repairDraft};
function ensureFull(job){
  if(!job.config.fullURL || !job.config.fullModel)throw Error("请先在设置里选择全文翻译接入点和模型。");
}
async function sourceDraft(work){
  const {job,dir,api:{check}}=work;
  if(job.opts.mode!=="tex"){
    job.update("识别段落与原文页码");
    work.segments=S.pdfSource?await S.pdfSource.extract(job,work.file,dir):await S.pdfParagraphs(job.ctx,work.file);
    check(job);
    return {summary:work.segments.length+" 段"};
  }
  job.update("本地编译英文对照稿 · 核对参考文献与编号");
  const {opts,config,message:{study:info}}=job;
  const automatic=S.projects && opts.repair!==false && !opts.localOnly && config.managed && !config.managed.missingKey;
  let original,failure;
  try{original=await engine(job,dir,"baseline");}
  catch(error){
    check(job);
    if(!error.report?.compiler)throw error;
    original=job.report=error.report;
    failure=error;
  }
  check(job);
  if(original.mainChoices){
    info.mainChoices=original.mainChoices;
    info.waitingReason="main";
    job.phase="请选择 TeX 主文件";
    return {state:"choice",summary:job.phase};
  }
  if(failure && !automatic)throw failure;
  if(automatic && (failure || S.repairPlan(original,{source:true}).start)){
    const reason=failure?"原稿编译失败":original.unresolved?"原稿引用未解析":"原稿存在缺字";
    info.sourceRepairReason=reason;
    job.update(reason+" · 交给 OpenCode 诊断和修复");
    const diagnostic=failure || Object.assign(Error(reason),{report:original});
    original=await S.projects.recover(job,diagnostic);
    delete job.report;
  }
  check(job);
  const {main,citations,labels,unresolved,missingGlyphs,overfull,cached}=original;
  info.sourceReport={main,citations,labels,unresolved,missingGlyphs,overfull,cached:!!cached};
  const notes=[unresolved && "原稿仍有未解析的引用",missingGlyphs && "原稿仍有 "+missingGlyphs+" 处缺字"].filter(Boolean);
  if(notes.length)job.warning=[job.warning,...notes].filter(Boolean).join("。");
  return {summary:[cached?"复用已验证对照稿":"英文对照稿已生成",citations!=null && citations+" 条引文", ...notes].filter(Boolean).join(" · "),
    outputRef:info.projectId || job.id};
}
async function translateDraft(work){
  const {job,dir,cacheDir,api:{check,ask}}=work;
  let {segments}=work,blockCache,zh,layout={},baseReport;
  if(job.opts.mode!=="tex"){
    if(!segments){
      await sourceDraft(work);
      segments=work.segments;
    }
    ensureFull(job);
    const hash=job.inputHash || await IOUtils.computeHexDigest(await work.file.getFilePathAsync(),"sha256");
    zh=Object.fromEntries(await S.translateRows(job,segments,null,cache(job,cacheDir,hash),ask));
    segments=segments.map(({id,text,pageIndex,rects,type,precise})=>({id,text,pageIndex,rects,type,precise}));
  }else if(job.opts.saved){
    job.update("复用已有译文，不重新调用翻译服务");
    if(job.opts.baseEdition){
      const base=JSON.parse(await IOUtils.readUTF8(S.editions.file(dir,job.opts.baseEdition)));
      ({zh,layout,segments}=base);
      baseReport=base.report;
      job.unaligned=base.unaligned;
      job.previousOmissions=base.report?S.untranslatedIds(base.report):base.fallbacks;
    }else{
      ({segments}=await engine(job,dir,"saved"));
      zh=JSON.parse(await IOUtils.readUTF8(path(dir,"zh.json")));
      if(await IOUtils.exists(path(dir,"layout.json")))layout=JSON.parse(await IOUtils.readUTF8(path(dir,"layout.json")));
    }
  }else{
    ensureFull(job);
    ({segments}=await engine(job,dir,"prepare"));
    blockCache=cache(job,cacheDir,job.opts.main?[job.inputHash,job.opts.main]:job.inputHash);
    zh=Object.fromEntries(await S.translateBlocks(job,segments,blockCache,ask));
  }
  check(job);
  Object.assign(work,{segments,zh,layout,blockCache,baseReport});
  await S.editions.checkpoint(job,dir,work);
  return {summary:job.opts.saved?"已复用译稿":segments.length+" 处译文"};
}
S.translationDirectory=(parent,id,item)=>path(Zotero.Profile.dir,"scholar-translations",parent.libraryID+"-"+parent.key,
  id?S.parseArxiv(id).replace("/","_"):item.key);
// Preflight must not resolve remote versions or fetch anything. Use the
// same cache identity as the engine and do not assume an unversioned match.
S.translationEstimate=async(ctx,parent,arxiv)=>{
  const id=S.parseArxiv(arxiv);
  const unknown=basis=>({requests:null,cached:null,basis});
  if(!id || !/v[0-9]+$/.test(id))return unknown("待确认 arXiv 版本，未请求网络");
  const match=await S.revisions.preferred(parent,{arxiv:id,mode:"tex",cache:ctx.deliveryDigests});
  if(match?.kind==="verified")return {requests:0,cached:null,basis:"复用同版本中文附件"};
  if(match)return unknown(match.reason);
  const previous=Array.from(S.revisions.tasks(parent,id),entry=>entry.info)
    .filter(t=>t && t.mode==="tex" && t.library===parent.libraryID && t.parent===parent.key &&
      t.arxiv===id && t.edition && t.inputHash && !t.forkOwner)
    .sort((a,b)=>b.startedAt-a.startedAt)[0];
  if(!previous)return unknown("没有同版译段清单，取得源码后才可计算");
  const dir=S.translationDirectory(parent,id);
  const file=path(dir,"source.tar");
  if(!await IOUtils.exists(file) || await IOUtils.computeHexDigest(file,"sha256")!==previous.inputHash)
    return unknown("未找到同一份源码");
  const {segments}=await S.editions.load(previous);
  const source=previous.main?[previous.inputHash,previous.main]:previous.inputHash;
  const job={win:ctx.win,config:S.config(),opts:{}};
  return {segments,cache:cache(job,path(dir,"cache"),source)};
};
S.translatePaper=async(job,api)=>{
  const {check,identify,ensure}=api;
  const {ctx,opts,pipeline}=job;
  const {parent,item}=ctx;
  let id=opts.arxiv && S.parseArxiv(opts.arxiv);
  ensure(parent.isRegularItem(),"请先为 PDF 建立文献父条目。");
  const originalTitle=parent.getField("title");
  const valid=()=>ensure(!parent.deleted && parent.isEditable() && parent.getField("title")===originalTitle &&
    Zotero.Libraries.get(parent.libraryID)?.filesEditable,"文献已改变或文库不可写。");
  valid();
  return withParent(parent,job.signal,()=>job.update("正在等待同一论文的写入完成"),async()=>{
    valid();
    check(job);
    const info=job.message.study,work={job,api},start=pipeline.start;
    const tex=opts.mode==="tex",local=!id && tex;
    let dir,output,title;
    async function acquire(){
      if(id){
        job.update("检查 arXiv 本地版本");
        id=opts.arxiv=await S.arxiv.resolve(job,id);
        check(job);
      }

      if(local)ensure(/^local-[a-f0-9]{64}$/.test(item?.key),"请重新选择本地 TeX 工程。");
      dir=S.translationDirectory(parent,id,item);
      work.dir=dir;
      output=path(dir,"chinese.pdf");
      const cacheDir=work.cacheDir=path(dir,"cache");
      if((start==="source" || start==="acquire") && opts.saved && !opts.baseEdition && !await IOUtils.exists(path(dir,"zh.json")))
        throw Error("还没有可复编的译文。请先完成全文翻译，或在原任务点「重试」。");
      await mkdir(cacheDir);
      if(!id && !local){
        await identify(job,item);
        job.inputHash=await IOUtils.computeHexDigest(await item.getFilePathAsync(),"sha256");
      }
      function bindInput(){
        const info=job.message.study;
        ensure(!info.inputHash || info.inputHash===job.inputHash,"原稿已变化，请从准备原稿重新开始。");
        info.inputHash=job.inputHash;
      }
      if(local){
        job.inputHash=item.key.slice(6);
        ensure(await IOUtils.exists(path(dir,"source.tar")) && await IOUtils.computeHexDigest(path(dir,"source.tar"),"sha256")===job.inputHash,
          "本地工程副本缺失或已改变，请重新选择原工程。");
      }
      if(!id)bindInput();
      if(id)info.arxiv=id;
      S.revisions.track(job.thread,job.message);
      const label=id?"arXiv "+id:local?"本地 TeX "+job.inputHash.slice(0,12):"PDF "+item.key+" · "+job.inputHash.slice(0,10);
      const kind=opts.mode==="tex"?"LaTeX · 源稿版":opts.ocr?"文字重排 · OCR":"纯文字重排";
      title="中文译文 · "+label+" · "+kind;
      if(opts.main && !info.mainReason)title+=" · "+opts.main;
      if((start==="source" || start==="acquire") && !opts.restart && !opts.saved){
        const preferred=await S.revisions.preferred(parent,{
          arxiv:id,mode:opts.mode,item:item?.key,inputHash:job.inputHash,main:opts.main,ocr:opts.ocr});
        if(preferred){
          ensure(preferred.kind==="verified",preferred.reason);
          const {info:source,pdf,thread,message,revision}=preferred;
          if(preferred.pending){
            ensure(message.study===source && thread.messages.includes(message) && !S.studyBusy(message) &&
              S.restorePublication(thread,message,revision.publication || source.publication,pdf),"原发布任务已变化，请核对入库版本。");
          }
          if(source.result===pdf.key)job.samples=source.samples;
          const r=S.revisions.reuse(info,source,pdf.key);
          job.reused={untranslated:r.untranslated ?? source.untranslated,summary:r.summary || source.summary};
          job.caption="已复用同一来源的中文附件";job.result=pdf;return {summary:job.caption,outputRef:pdf.key};
        }
      }
      if(["publish","review","repair","compile"].includes(start)){
        const data=await S.editions.restore(job,dir);
        Object.assign(work,{segments:data.segments,zh:data.zh,layout:data.layout || {},report:data.report});
        job.unaligned=data.unaligned;
        job.report=data.report;
        if(start==="publish"){
          ensure(data.pdf,"缺少已编译的 PDF，请从编译阶段重试。");
          output=data.pdf;
          job.caption=info.caption || pipeline.row("compile").summary;
          return;
        }
        if(start==="review" || start==="repair"){
          if(data.pdf)await IOUtils.copy(data.pdf,path(dir,"chinese.pdf"),{noOverwrite:false});
          job.caption=info.caption;
          if(!tex || info.goal==="inspect")return;
        }
      }
      if(tex){
        ensure(id || local,"请提供带版本的 arXiv ID 或选择本地工程。");
        if(!local && ((start==="source" || start==="acquire") || !await IOUtils.exists(path(dir,"source.tar")))){
          job.update("检查同版 LaTeX 源码");
          const recovery=start!=="source" && start!=="acquire";
          await S.arxiv.file(recovery?{...job,opts:{...opts,localOnly:true},update:(...a)=>job.update(...a)}:job,id,"src");
        }
        ensure(await IOUtils.exists(path(dir,"source.tar")),"源码缓存已清理，请从准备原稿重试。");
        job.inputHash=await IOUtils.computeHexDigest(path(dir,"source.tar"),"sha256");
        bindInput();
        if(opts.fromProject && !opts.projectId){
          const branch=opts.fromProject===job.id || opts.newRevision?Zotero.Utilities.randomString(18):job.id;
          await S.projects.fork(job,dir,opts.fromProject,branch);
          job.message.study.projectId=opts.projectId=branch;
        }
      }else{
        let file=item;
        if(id){
          const url="https://arxiv.org/pdf/"+id;
          file=Zotero.Items.get(parent.getAttachments()).find(a=>!a.deleted && a.isPDFAttachment() && a.getField("url")===url);
          if(file && await file.fileExists())await identify(job,file);
          else{
            job.update("获取 "+id+" 原文 · 仅缓存到本机");
            const local=await S.arxiv.file(job,id,"pdf");
            file={getFilePathAsync:async()=>local};
          }
        }
        check(job);
        work.file=file;
        if(!job.inputHash)job.inputHash=await IOUtils.computeHexDigest(await file.getFilePathAsync(),"sha256");
        bindInput();
      }
      return {summary:label,outputRef:job.inputHash};
    }
    async function publish(){
      if(job.reused)return {summary:job.caption,outputRef:job.result.key};
      if(info.goal==="inspect" || (opts.saved && !opts.restart && !job.layoutChanged && !job.recoveredText &&
          !info.repairDecision?.changes && S.revisions.adopted(info))){
        const caption=job.caption;
        if(await S.revisions.restoreAdopted(job)){
          if(info.goal==="inspect")job.caption=caption;
          return {state:"skipped",summary:job.caption,outputRef:job.result.key};
        }
        if(info.goal==="inspect")return {state:"skipped",summary:"仅检查"};
      }
      for(const verify of job.validators)await verify();
      const revision=info.revisions?.find(v=>v.edition===info.edition);
      if(revision && !revision.result){
        if(!opts.skipRepair && start!=="publish" && info.revisions.some(r=>r.result)){
          info.waitingReason="adoption";
          job.caption+=" · V"+revision.number+" 待采用";
          return {state:"choice",summary:"试排已生成，请比较后选择采用或保留原稿。"};
        }
      }
      const intent=revision?.publication || (start==="publish"?info.publication:null);
      if(revision?.result){
        const delivery=await S.revisions.resolveDelivery(parent,revision,intent,{info});
        ensure(delivery.pdf,delivery.reason);
        info.publication=revision.publication || intent;
        job.result=delivery.pdf;
      }else job.result=await S.publishEdition({parent,output,title:intent?.title || title,edition:info.edition,
        session:job.thread,message:job.message,owner:info,prior:intent,ensure,
        valid(){valid();check(job);},
        commit(){job.committing=true;job.update("正在保存中文 PDF",1);}});
      check(job);
      S.revisions.published(job,job.result);
      return {summary:job.caption,outputRef:job.result.key};
    }
    const perform=handler=>()=>job.reused?{state:"skipped",summary:"已复用同版附件"}:handler(work);
    await S.translationStages.execute(job,{
      acquire,source:perform(sourceDraft),translate:perform(translateDraft),
      compile:perform(tex?compileDraft:pdfCompile),review:perform(reviewDraft),
      repair:perform(()=>info.goal==="inspect"?{state:"skipped",summary:"仅检查"}:repairDraft(work)),publish
    });
  });
};
// Both automatic delivery and "publish now" retain the first inventory and
// request identity. The inventory is evidence, never part of the input digest.
S.publicationIntent=(session,info,p)=>({
  id:p.operation,kind:"publish",owner:{sessionId:session.id,taskId:info.id},
  inputDigest:JSON.stringify([p.library,p.parent,p.edition,p.sha256]),
  payload:{...p}
});
S.restorePublication=(session,message,p,pdf,row=S.batches?.publicationRow?.(session,message.study))=>{
  const info=message.study;
  if(row?.state==="cancelled" || info.status==="已停止" || p.result!==pdf.key || p.edition!==info.edition)return false;
  Object.assign(info,{publication:p,result:pdf.key,failed:false,error:undefined,
    status:info.untranslated?info.untranslated+(info.pdfPages?" 页未译":" 段未译"):"已完成",caption:"已找回入库附件"});
  const publish=info.stages?.find(s=>s.key==="publish");
  if(publish)Object.assign(publish,{state:"done",summary:info.caption});
  S.revisions.published({message,thread:session},pdf);
  S.forgetStudy?.(message);
  S.plans?.sync(session,message);
  if(row){delete row.error;row.state="done";}
  S.store.touch();
  return true;
};
S.finishPublication=async(p,pdf,proof)=>{
  const receipt={result:pdf.key,proof:proof || (p.result && p.proof) || "reconciled",sha256:p.sha256};
  if(p.operation && S.store.intents){
    const saved=await S.store.intents.finish(p.operation,receipt,{snapshot:true});
    if(saved.result!==pdf.key || saved.sha256!==p.sha256)throw Error("入库回执已变化，请核对译稿版本。");
    Object.assign(p,saved);
  }else Object.assign(p,receipt);
  delete p.candidates;
  S.store.touch();
  await S.store.flush();
};
S.publishEdition=async({parent,output,title,edition,owner,prior,ensure,valid,commit,session,message,choice,replace})=>{
  if(!choice)await verifyPDF(output);
  valid();
  const sha256=choice?prior.sha256:await IOUtils.computeHexDigest(output,"sha256");
  if(prior){
    ensure(prior.parent===parent.key && prior.library===parent.libraryID && (!prior.edition || prior.edition===edition),"发布目标与当前版本不匹配。");
    ensure(prior.sha256===sha256,"发布记录与当前 PDF 不一致，请从编译阶段重试。");
  }
  const info=message.study;
  const previous=replace?prior.result || owner.result:prior?.previous;
  let p=prior && !replace?{...prior,edition}:{title,sha256,library:parent.libraryID,parent:parent.key,edition,
    known:S.revisions.inventory(parent).map(a=>a.key),previous};
  p.source ||= info.item;
  let retry=!!prior && !replace,done=false;
  if(S.store.intents){
    p.operation ||= ["publish",session.id,info.id,edition,previous || "first"].join("/");
    const entry=await S.store.intents.begin(S.publicationIntent(session,info,p));
    p={...entry.intent.payload,...entry.receipt};
    retry=retry || entry.state!=="started";
    done=entry.state==="done";
  }
  if(replace){
    (owner.previousPublications ||= []).push(prior);
    delete owner.result;
  }
  owner.publication=p;
  if(owner===info){
    const r=info.revisions?.find(v=>v.edition===edition);
    if(r)r.publication=p;
  }
  S.store.touch();
  await S.store.flush();
  valid();
  if(retry){
    const pdf=await S.findImported(parent,p,sha256,choice);
    if(pdf){
      if(!done)await S.finishPublication(p,pdf);
      return pdf;
    }
    ensure(!done && !choice,"入库结果待核对。");
  }
  ensure(!choice && output,"请先核对入库结果。");
  valid();
  commit?.();
  const pdf=await Zotero.Attachments.importFromFile({file:output,parentItemID:parent.id,title:p.title,contentType:"application/pdf"});
  ensure(pdf?.key && pdf.isPDFAttachment() && pdf.parentID===parent.id && !pdf.deleted &&
    (pdf.libraryID===undefined || pdf.libraryID===parent.libraryID) && pdf.key!==p.source &&
    !p.known.includes(pdf.key),"请在父条目下核对译文附件。");
  // Pin the returned key even when syncing prevents an immediate readback.
  await S.finishPublication(p,pdf,"imported");
  ensure(await S.attachmentDigest(pdf)===sha256,"入库附件暂时无法核对，请同步后重试。");
  return pdf;
};
})(Scholar);
