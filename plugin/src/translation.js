(function(S){
"use strict";
const active=new Set();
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
async function engine(job,dir,mode){
  const {Subprocess}=ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
  const args=mode==="pdf"?[S.publishSource,dir]:[S.latexSource,mode,dir];
  if(mode!=="pdf" && job.opts?.main)args.push(job.opts.main);
  const proc=await Subprocess.call({command:"/usr/bin/python3",arguments:["-I","-S","-c",...args],
    environment:{PATH:"/usr/bin:/bin",LANG:"C.UTF-8",HOME:dir},workdir:dir,stderr:"pipe"});
  const stop=()=>proc.kill().catch(()=>{});
  const timeout=setTimeout(stop,150000);
  job.signal.addEventListener("abort",stop);
  if(job.signal.aborted)stop();
  async function drain(pipe){
    let out="";
    for(;;){
      const line=await pipe.readString();
      if(!line)return out;
      out+=line;
      if(out.length>16000000){stop();throw Error("排版输入过大。");}
    }
  }
  try{
    const [out,,result]=await Promise.all([drain(proc.stdout),drain(proc.stderr),proc.wait()]);
    let parsed;
    try{parsed=JSON.parse(out);}catch{throw Error("排版进程未返回结果，请检查 Python 3 和系统依赖。");}
    if((mode==="compile" || mode==="trial") && parsed.error && Array.isArray(parsed.issues) && result.exitCode===0)return parsed;
    if(parsed.error || result.exitCode!==0){
      const error=Error(parsed.error || "排版失败");
      error.issues=parsed.issues;
      throw error;
    }
    return parsed;
  }finally{clearTimeout(timeout);job.signal.removeEventListener("abort",stop);}
}
S.studyEngine=engine;
async function verifyPDF(file){
  if(String.fromCharCode(...await IOUtils.read(file,{maxBytes:5}))!=="%PDF-")throw Error("未生成有效 PDF。");
}
const lookup=(parent,title)=>Zotero.Items.get(parent.getAttachments()).find(a=>!a.deleted &&
  a.isPDFAttachment() && a.getField("title")===title);
async function reflow(job,dir,file,cacheDir,api){
  const {check,ask}=api;
  const flow=job.flow;
  let rows,output;
  if(flow.start==="compile"){
    const data=await flow.load(dir);
    rows=data.segments;output=new Map(Object.entries(data.zh));
  }else{
    job.update("识别段落与原文页码");
    rows=await S.pdfParagraphs(job.ctx,file);
    check(job);
    const hash=job.inputHash || await IOUtils.computeHexDigest(await file.getFilePathAsync(),"sha256");
    flow.begin("translate",rows.length+" 段");
    ensureFull(job);
    output=await S.translateRows(job,rows,null,cache(job,cacheDir,hash),ask);
    check(job);
    rows=rows.map(({id,text,pageIndex})=>({id,text,pageIndex}));
    await flow.save(dir,rows,Object.fromEntries(output));
    flow.begin("compile",rows.length+" 段");
  }
  await save(path(dir,"pages.json"),{title:job.ctx.title,paragraphs:rows.map(({id,text,pageIndex})=>
    ({id,text,pageIndex,translation:output.get(id)}))});
  job.update("生成中文阅读版");
  const result=await engine(job,dir,"pdf");
  await flow.save(dir,rows,Object.fromEntries(output),{},result,true);
  job.caption="中文阅读版 · "+rows.length+" 段 · "+result.pages+" 页";
}
function repairSession(job){
  const parent=job.ctx.parent, key=parent.libraryID+":"+parent.key;
  const project=S.store.liveProject(key);
  const active=project.active;
  const {id}=S.store.create(key,"opencode","default");
  project.active=active;
  const session=project.sessions.find(s=>s.id===id);
  const spec=job.config.managed;
  session.title="排版修复 · "+job.opts.arxiv;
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
    if(job.signal.aborted)resume();
    job.update("修复已暂停，可补充指令");
  });
}
async function compileTranslated(job,dir,segments,zh,api,initialLayout={},blockCache=null,restored){
  const flow=job.flow;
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
  async function inputs(current,layout){
    await save(path(dir,"zh.json"),current);
    await save(path(dir,"layout.json"),layout);
  }
  async function compile(current,layout,mode="trial"){
    check(job);
    await inputs(current,layout);
    const report=await engine(job,dir,mode);
    check(job);
    return report;
  }
  async function accept(report,current,layout){
    check(job);
    if(!report.pdfReady)throw Error("本轮编译没有生成 PDF。");
    await IOUtils.copy(path(dir,"candidate.pdf"),path(dir,"chinese.pdf"),{noOverwrite:false});
    await flow?.save(dir,segments,current,layout,report,true);
    best={report,current:{...current},layout:{...layout}};
    job.report=report;
  }
  if(!restored)job.update("编译并核对引文、图表与页面");
  const first=restored || await compile(zh,initialLayout,"compile");
  job.report=first;
  if(blockCache)await S.discardFallbacks(blockCache,segments,first).catch(()=>{
    job.warning="部分回退段落的缓存未清理，请查看核对报告。";
  });
  if(first.pdfReady)best={report:first,current:{...zh},layout:{...initialLayout}};
  const issues=first.issues || [];
  const needsRepair=first.error || issues.some(i=>i.severity==="error") || job.hint || restored;
  const repair=!!needsRepair && job.opts.repair!==false && !job.opts.skipRepair;
  if(!best && (!repair || job.opts.localOnly))throw Error(first.error || "未生成 PDF。");
  if(flow && !restored){
    await flow.save(dir,segments,zh,initialLayout,first,!!best);
    flow.begin("repair",first.error || (first.pages?first.pages+" 页 · ":"")+issues.length+" 项提示");
  }
  if(!repair)flow?.skip(job.opts.skipRepair?"按要求跳过":needsRepair?"未启用":"无需修复");
  if(repair){
    try{
      if(!job.opts.localOnly && cfg && !cfg.missingKey){
        const session=repairSession(job);
        try{
          await S.agents.invoke("repair","review",{job,session},{report:first,segments,zh,compile,gate:repairGate,
            event,check,accept,initialLayout,progress});
          finishProgress();
          session.status="idle";
          event("assistant",job.declined?"已按本轮决定丢弃试排，保留上一版。":job.reviewOnly?"本轮仅查阅，未修改译文。":"已保留复验后的版本，剩余 "+best.report.issues.length+" 项核对提示。");
        }catch(e){
          finishProgress();
          session.status=job.signal.aborted?"stopped":"error";
          event("assistant",job.signal.aborted?"已停止修复":e.message);
          check(job);
          job.repairError=e.message || String(e);
        }finally{S.store.touch();S.refreshStudySessions?.();}
      }else if(!job.opts.localOnly){
        job.repairError=cfg?.missingKey?"OpenCode 接入点缺少密钥。":"请先配置 OpenCode 接入点和模型。";
      }
      check(job);
      const balance=best?.report.issues.find(i=>i.kind==="float_queue" && i.id);
      job.balanceAvailable=!!balance && best.report.issues.some(i=>i.kind==="vertical_overflow");
      if(job.opts.balance && job.balanceAvailable){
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
        await inputs(best.current,best.layout);
        await save(path(dir,"quality.json"),best.report);
        job.report=best.report;
      }
    }
  }
  check(job);
  if(job.repairError){
    if(flow && job.repair)S.editions.link(job);
    throw Error(job.repairError);
  }
  if(!best)throw Error(first.error || "未生成 PDF。");
  const {report,current}=best;
  if(!flow)await S.editions.save(job,dir,segments,current,best.layout);
  else if(job.repair)S.editions.link(job);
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
  return report;
}
S.compileTranslated=compileTranslated;
function ensureFull(job){
  if(!job.config.fullURL || !job.config.fullModel)throw Error("请先在设置里选择全文翻译接入点和模型。");
}
async function typeset(job,dir,cacheDir,api){
  const {ask,check}=api,flow=job.flow;
  let segments,blockCache,zh,layout={},restored;
  if(flow.start==="compile" || flow.start==="repair"){
    const data=await flow.load(dir);
    ({segments,zh,layout}=data);
    if(flow.start==="repair"){
      restored=data.report;
      if(!restored)throw Error("缺少编译报告，请从编译阶段重试。");
      // A different task may have reused the working directory.
      if(data.pdf)await IOUtils.copy(data.pdf,path(dir,"chinese.pdf"),{noOverwrite:false});
    }
  }else{
    if(flow.start==="source"){
      job.update("本地编译英文对照稿 · 核对参考文献与编号");
      const original=await engine(job,dir,"baseline");
      check(job);
      if(original.mainChoices){
        flow.chooseMain(original.mainChoices);
        return;
      }
      if(original.unresolved)job.warning="原稿已有未解析的引用，建议核对参考文献。";
      flow.begin("translate",job.opts.arxiv);
    }
    if(job.opts.saved){
      job.update("复用已有译文，不重新调用翻译服务");
      if(job.opts.baseEdition){
        ({zh,layout,segments}=JSON.parse(await IOUtils.readUTF8(S.editions.file(dir,job.opts.baseEdition))));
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
    await flow.save(dir,segments,zh,layout);
    flow.begin("compile",job.opts.saved?"已复用译稿":segments.length+" 处译文");
  }
  check(job);
  const report=await compileTranslated(job,dir,segments,zh,api,layout,blockCache,restored);
  job.caption="LaTeX 中文版"+(report.pages?" · "+report.pages+" 页":"");
}
S.translationDirectory=(parent,id,item)=>path(Zotero.Profile.dir,"scholar-translations",parent.libraryID+"-"+parent.key,
  id?S.parseArxiv(id).replace("/","_"):item.key);
S.translatePaper=async(job,api)=>{
  const {check,identify,ensure}=api;
  const {ctx,opts,flow}=job;
  const {parent,item}=ctx;
  const key=parent.libraryID+"-"+parent.key;
  let id=opts.arxiv && S.parseArxiv(opts.arxiv);
  ensure(parent.isRegularItem(),"请先为 PDF 建立文献父条目。");
  ensure(!active.has(key),"这篇文献有翻译任务正在运行。");
  const originalTitle=parent.getField("title");
  const valid=()=>ensure(!parent.deleted && parent.isEditable() && parent.getField("title")===originalTitle &&
    Zotero.Libraries.get(parent.libraryID)?.filesEditable,"文献已改变或文库不可写。");
  valid();
  active.add(key);
  try{
    if(id){
      job.update("检查 arXiv 本地版本");
      id=opts.arxiv=await S.arxiv.resolve(job,id);
      check(job);
    }
    const dir=S.translationDirectory(parent,id,item);
    const cacheDir=path(dir,"cache");
    if(flow.start==="source" && opts.saved && !opts.baseEdition && !await IOUtils.exists(path(dir,"zh.json")))
      throw Error("还没有可复编的译文。请先完成全文翻译，或在原任务点「重试」。");
    await mkdir(cacheDir);
    if(!id){
      await identify(job,item);
      job.inputHash=await IOUtils.computeHexDigest(await item.getFilePathAsync(),"sha256");
    }
    function bindInput(){
      const info=job.message.study;
      ensure(!info.inputHash || info.inputHash===job.inputHash,"原稿已变化，请从准备原稿重新开始。");
      info.inputHash=job.inputHash;
    }
    if(!id)bindInput();
    const label=id?"arXiv "+id:"PDF "+item.key+" · "+job.inputHash.slice(0,10);
    const kind=opts.mode==="tex"?"LaTeX · 源稿版":"纯文字重排";
    let title="中文译文 · "+label+" · "+kind;
    if(opts.main)title+=" · "+opts.main;
    const previous=lookup(parent,title);
    if(previous && (opts.restart || opts.saved && opts.repair)){
      title+=" · 修订 "+Zotero.Utilities.randomString(6);
    }else if(previous && await previous.fileExists()){
      const receipt=S.store.allSessions().flatMap(s=>s.messages).find(m=>m.study?.edition &&
        m.study.library===parent.libraryID && m.study.parent===parent.key && m.study.result===previous.key);
      if(receipt)job.message.study.edition=receipt.study.edition;
      job.caption="已复用同一来源的中文附件";job.result=previous;return;
    }
    else if(previous)throw Error("同名译文附件缺失，请先同步或移除失效附件。");
    let output=path(dir,"chinese.pdf");
    if(flow.start==="publish"){
      const data=await flow.load(dir);
      ensure(data.pdf,"缺少已编译的 PDF，请从编译阶段重试。");
      output=data.pdf;
      if(opts.mode==="tex")job.report=data.report;
      job.caption=job.message.study.caption || flow.row("compile").summary;
    }else if(opts.mode==="tex"){
      ensure(id,"请提供带版本的 arXiv ID。");
      if(flow.start==="source"){
        job.update("检查同版 LaTeX 源码");
        await S.arxiv.file(job,id,"src");
      }
      ensure(await IOUtils.exists(path(dir,"source.tar")),"源码缓存已清理，请从准备原稿重试。");
      job.inputHash=await IOUtils.computeHexDigest(path(dir,"source.tar"),"sha256");
      bindInput();
      check(job);
      await typeset(job,dir,cacheDir,api);
      if(flow.row("source").state==="choice")return;
      if(previous && opts.saved && !opts.restart && !job.layoutChanged && (job.reviewOnly || job.repair?.status!=="idle")){
        job.result=previous;job.caption="保留原有中文 PDF";return;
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
      await reflow(job,dir,file,cacheDir,api);
    }
    if(flow.start!=="publish"){
      const step=flow.row(flow.key);
      flow.begin("publish",step.summary || (job.repair?"已复核":job.caption),step.state==="skipped");
    }
    await verifyPDF(output);
    for(const verify of job.validators)await verify();
    valid();
    check(job);
    ensure(!lookup(parent,title),"文库已有同名译文，请核对附件。");
    job.committing=true;
    job.update("正在保存中文 PDF",1);
    job.result=await Zotero.Attachments.importFromFile({file:output,parentItemID:parent.id,title,contentType:"application/pdf"});
    ensure(job.result?.isPDFAttachment() && job.result.parentID===parent.id,"请在父条目下核对译文附件。");
  }finally{active.delete(key);}
};
})(Scholar);
