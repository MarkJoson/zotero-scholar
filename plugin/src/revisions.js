// A revision is an immutable edition and PDF, with mutable adoption and delivery
// references. The workflow cursor may point at a newer, unaccepted trial.
(function(S){
"use strict";
const writers=new WeakSet();
const ensure=(value,error)=>{if(!value)throw Error(error);};
function list(info){
  if(info.revisions?.length)return info.revisions;
  if(!info.edition || !(info.result || info.stages?.some(s=>s.edition===info.edition && s.pdf)))return [];
  // Older tasks may have an attachment but no edition PDF. Do not infer
  // older revisions from other messages or from the shared chinese.pdf.
  return [{number:1,edition:info.edition,main:info.main,projectId:info.projectId || info.id,
    result:info.result,adopted:!!info.result,publication:info.publication,summary:info.summary,
    untranslated:info.untranslated,legacy:true}];
}
function latest(info){return list(info).at(-1);}
function adopted(info){return list(info).find(r=>r.adopted);}
function carry(prior,info){
  info.revisions=list(prior).map(r=>({...r}));
  if(prior.reusedFrom){
    info.reusedFrom=prior.reusedFrom;
    for(const r of info.revisions)r.reused=true;
  }
}
function reuse(info,other,key){
  const r=list(other).find(v=>v.adopted && (v.result || publication(other,v)?.result)===key);
  if(!r)return;
  carry(other,info);
  // An adopted copy never gains the original task's deletion rights.
  for(const copy of info.revisions){
    copy.reused=true;
    if(copy.edition===r.edition)Object.assign(copy,{result:key,publication:publication(other,r)});
  }
  Object.assign(info,{edition:r.edition,main:r.main,projectId:r.projectId || other.id,publication:publication(other,r),
    reusedFrom:other.reusedFrom || other.id,inputHash:other.inputHash,mainReason:other.mainReason,pdfPages:other.pdfPages,pageMap:r.pageMap || other.pageMap});
  return r;
}
// Retain message references because a retry replaces message.study in place.
let sources;
const indexed=new WeakMap();
const group=parent=>JSON.stringify([parent.libraryID,parent.key]);
function forget(message){
  const bucket=indexed.get(message);
  if(bucket)bucket.delete(message);
  indexed.delete(message);
}
function track(thread,message){
  if(!sources)return;
  forget(message);
  const info=message.study;
  if(info?.kind!=="full" || info.forkOwner)return;
  const id=group({libraryID:info.library,key:info.parent});
  if(!sources.has(id))sources.set(id,new Map());
  const bySource=sources.get(id),source=info.arxiv || info.item;
  if(!bySource.has(source))bySource.set(source,new Map());
  const bucket=bySource.get(source);
  bucket.set(message,thread);
  indexed.set(message,bucket);
}
function reindex(){
  sources=new Map();
  const rows=S.store.taskEntries?.();
  if(rows)for(const {session,message} of rows)track(session,message);
  else for(const thread of S.store.allSessions())for(const message of thread.messages)track(thread,message);
}
function* tasks(parent,source){
  if(!sources)reindex();
  const buckets=sources.get(group(parent));
  if(!buckets)return;
  for(const bucket of source?[buckets.get(source)]:buckets.values()){
    for(const [message,thread] of bucket || []){
      const info=message.study;
      if(info?.kind==="full" && !info.forkOwner && info.library===parent.libraryID && info.parent===parent.key &&
         thread.messages.includes(message))yield {thread,message,info};
    }
  }
}
// A reuse receipt may outlive the original but must not supersede adoption there.
function candidates(parent,match,source){
  const rows=[];
  for(const entry of tasks(parent,source)){
    for(const revision of list(entry.info)){
      if(match(entry.info,revision))rows.push({...entry,revision});
    }
  }
  const copied=({revision:r,info:t})=>Number(!!(t.reusedFrom || r.reused));
  const time=({revision:r,info:t})=>r.adoptedAt || r.startedAt || t.startedAt || 0;
  return rows.sort((a,b)=>copied(a)-copied(b) || time(b)-time(a));
}
function reader(ctx,job){
  if(!ctx?.parent?.key || !ctx.item?.key || !S.store?.allSessions)return;
  const matches=candidates(ctx.parent,(t,r)=>r.result===ctx.item.key && (!job || t.id===job) && attachment(t,r));
  if(!matches.length)return;
  if(matches.some(m=>m.revision.edition!==matches[0].revision.edition))
    throw Error("此附件关联了不同译稿，请指定任务编号 job。");
  const hit=matches[0],r=hit.revision;
  return {...hit,pdf:attachment(hit.info,r),reading:{...hit.info,edition:r.edition,main:r.main,projectId:r.projectId || hit.info.id,result:r.result}};
}
function publication(info,r){
  return r.publication || (info.publication?.edition===r.edition?info.publication:null);
}
const unavailable=reason=>({kind:"unavailable",reason:reason+"。请同步附件或打开本地版本。"});
function target(parent,pdf){
  return pdf && !pdf.deleted && pdf.isPDFAttachment?.() && pdf.parentID===parent.id &&
    (pdf.libraryID===undefined || pdf.libraryID===parent.libraryID);
}
function inventory(parent){
  const ids=parent.getAttachments(),items=Zotero.Items.get(ids);
  if(!Array.isArray(ids) || !Array.isArray(items) || ids.length!==items.length || items.some(t=>!t?.key))
    throw Error("无法完整读取附件清单，请同步后重试。");
  return items.filter(t=>!t.deleted);
}
// Only a pending write with an intact pre-import inventory may search by content.
async function resolveDelivery(parent,r,p,{info,cache,choice}={}){
  const key=r.result || p?.result;
  if(!key && !p)return {kind:"absent"};
  if(!parent || parent.deleted || !r.edition || p && (p.library!==parent.libraryID || p.parent!==parent.key ||
      p.edition && p.edition!==r.edition || p.result && p.result!==key))
    return unavailable("发布记录与目标版本不符");
  const source=p?.source || info?.item;
  if(key){
    const pdf=Zotero.Items.getByLibraryAndKey(parent.libraryID,key);
    if(!target(parent,pdf) || pdf.key!==key || key===source || p?.known?.includes(key))return unavailable("已发布的中文附件已移除或不可用");
    let hash=p?.sha256;
    if(!hash && info){
      try{hash=await IOUtils.computeHexDigest(await pdfPath(info,r),"sha256");}catch{}
    }
    if(!hash)return unavailable("缺少此版的发布摘要");
    const actual=await S.attachmentDigest(pdf,cache);
    if(!actual)return unavailable("已发布的中文附件暂时无法读取");
    if(actual!==hash)return unavailable("中文附件内容已变化");
    if(!p?.sha256){
      r.publication={library:parent.libraryID,parent:parent.key,edition:r.edition,result:key,sha256:hash,proof:"legacy"};
      if(info.edition===r.edition)info.publication=r.publication;
      S.store.touch();
    }
    return {kind:"verified",pdf,proof:p?.proof || "legacy"};
  }
  if(!p.sha256 || !Array.isArray(p.known) || p.known.some(k=>typeof k!=="string" || !k))
    return unavailable("发布前清单或摘要缺失");
  const known=new Set(p.known),matches=[];
  try{
    for(const pdf of inventory(parent)){
      if(known.has(pdf.key) || pdf.key===source || !pdf.isPDFAttachment())continue;
      if(!target(parent,pdf))return unavailable("附件归属不明");
      const hash=await S.attachmentDigest(pdf);
      if(!hash)return unavailable("新增附件暂时无法读取");
      if(hash===p.sha256)matches.push(pdf);
    }
  }catch{return unavailable("无法完整读取附件清单");}
  if(choice && !matches.some(pdf=>pdf.key===choice))return unavailable("所选候选附件已变化");
  if(matches.length>1 && !choice)return {kind:"ambiguous",keys:matches.map(pdf=>pdf.key)};
  if(!matches.length)return {kind:"absent"};
  return {kind:"verified",pdf:choice?matches.find(pdf=>pdf.key===choice):matches[0],proof:"reconciled"};
}
// The host committed the key, but the first readback or local projection
// may have been interrupted before this edition was marked adopted.
function awaitingDelivery(t,r){
  return !r.reused && !t.result && t.stage==="publish" && t.edition===r.edition &&
    t.status!=="已停止" && !!publication(t,r)?.result;
}
async function preferred(parent,{arxiv,mode,item,inputHash,main,ocr,cache}){
  if(arxiv?!/v[0-9]+$/.test(arxiv):!item || !inputHash)return;
  const [hit]=candidates(parent,(t,r)=>(r.adopted || awaitingDelivery(t,r)) && t.mode===mode && !!t.ocr===!!ocr &&
    (arxiv?t.arxiv===arxiv:!t.arxiv && t.item===item && t.inputHash===inputHash) &&
    (main?r.main===main:!r.main || !!t.mainReason),arxiv || item);
  if(!hit)return;
  const {info,revision:r}=hit;
  const p=publication(info,r);
  if(!r.result && !p?.result)return unavailable("已采用版本的发布记录待核对");
  const result=await resolveDelivery(parent,r,p,{info,cache});
  return {...hit,...result,pending:awaitingDelivery(info,r)};
}
function emit(session,message,type,r){
  if(!S.plans?.event || !session)return;
  S.plans.event(S.plans.init(session,message),type,{
    number:r.number,base:r.base,edition:r.edition,result:r.result,pages:r.pages});
}
function record(job,report){
  const info=job.message.study;
  const revisions=info.revisions ||= [];
  if(revisions.some(r=>r.edition===info.edition))return;
  const previous=revisions.at(-1);
  const source=revisions.find(r=>r.edition===info.baseEdition);
  const base=previous?.startedAt===info.startedAt?previous:source || adopted(info) || previous;
  revisions.push({number:revisions.length+1,edition:info.edition,base:base?.number,main:info.main,
    startedAt:info.startedAt,pageMap:info.pageMap,projectId:info.projectId||info.id,pages:report?.pages,issues:report?.issues?.length,
    attention:S.repairSummary(report),untranslated:S.untranslatedIds(report).length,summary:S.tasks.digest(report)});
  emit(job.thread,job.message,"revision.created",revisions.at(-1));
}
function published(job,pdf){
  const info=job.message.study;
  track(job.thread,job.message);
  const r=info.revisions?.find(v=>v.edition===info.edition);
  if(!r)return;
  for(const other of info.revisions)other.adopted=other===r;
  Object.assign(r,{result:pdf.key,publication:info.publication,adoptedAt:Date.now()});
  delete info.reusedFrom;
  emit(job.thread,job.message,"revision.published",r);
}
function item(info,key){return key && Zotero.Items.getByLibraryAndKey(info.library,key);}
function parentOf(info){
  const parent=item(info,info.parent);
  ensure(parent && !parent.deleted && parent.isRegularItem(),"文献已移除。");
  return parent;
}
function attachment(info,r){
  const pdf=item(info,r.result);
  if(!pdf || pdf.deleted || !pdf.isPDFAttachment?.())return;
  const parent=item(info,info.parent);
  if(parent && !parent.deleted && pdf.parentID===parent.id)return pdf;
}
async function pdfPath(info,r){
  const parent=parentOf(info);
  ensure(info.arxiv || /^[A-Z0-9]{8}$/.test(info.item) || /^local-[a-f0-9]{64}$/.test(info.item),"找不到来源附件。");
  const dir=S.translationDirectory(parent,info.arxiv,{key:info.item});
  const path=S.editions.file(dir,r.edition).replace(/\.json$/,".pdf");
  ensure(await IOUtils.exists(path),"此版 PDF 缓存已清理，请从编译阶段恢复。");
  ensure(String.fromCharCode(...await IOUtils.read(path,{maxBytes:5}))==="%PDF-","该版本 PDF 已损坏。");
  return path;
}
async function open(info,r){
  const pdf=attachment(info,r);
  if(pdf)return Zotero.Reader.open(pdf.id);
  return Zotero.launchFile(await pdfPath(info,r));
}
async function restoreAdopted(job){
  const info=job.message.study,r=adopted(info);
  if(!r)return false;
  const p=publication(info,r);
  ensure(r.result || p?.result,"请先核对已采用版本的附件。");
  const {pdf,reason}=await resolveDelivery(parentOf(info),r,p,{info});
  ensure(pdf,reason || "请先核对已采用版本的附件。");
  job.result=pdf;
  job.caption="保留 V"+r.number+" · 中文 PDF";
  job.reused={summary:r.summary,untranslated:r.untranslated};
  Object.assign(info,{edition:r.edition,main:r.main,projectId:r.projectId,publication:publication(info,r)});
  return true;
}
const read=(info,r)=>S.editions.load({...info,edition:r.edition});
async function compare(info,a,b){
  const [before,after]=await Promise.all([read(info,a),read(info,b)]);
  const changed=[];
  const field=(name,kind)=>{
    const left=before[name] || {},right=after[name] || {};
    for(const id of new Set([...Object.keys(left),...Object.keys(right)])){
      if(JSON.stringify(left[id])!==JSON.stringify(right[id]))changed.push({kind,id,before:left[id],after:right[id]});
    }
  };
  field("zh","译文");
  field("layout","版式");
  const fallback=new Set(before.fallbacks || []),next=new Set(after.fallbacks || []);
  for(const id of new Set([...fallback,...next]))if(fallback.has(id)!==next.has(id)){
    changed.push({kind:"排版采用",id,before:fallback.has(id)?"原文":"译文",after:next.has(id)?"原文":"译文"});
  }
  return {before:a.number,after:b.number,summary:[a.summary,b.summary],changed};
}
function note(session,info,r,text){
  session.messages.push({role:"assistant",local:true,agent:"translator",parentTask:info.id,text,
    revisionRef:{id:info.id,edition:r.edition,number:r.number}});
}
function refresh(){
  S.store.touch();
  S.refreshStudySessions?.();
}
async function publish(ctx,session,message,revision,signal,adoptOnly=false,choice){
  const info=message.study;
  ensure(session.messages.includes(message) && !session.archived && !info.forkOwner,"任务已不在原会话。");
  ensure(!writers.has(message) && !S.studyBusy(message),"请等待当前轮次结束后再采用。");
  if(!info.revisions?.length)info.revisions=list(info);
  const r=info.revisions.find(v=>v.edition===revision.edition);
  ensure(r,"版本已变化，请重新选择。");
  const parent=parentOf(info);
  const valid=()=>{
    ensure(message.study===info && session.messages.includes(message) && !signal?.aborted && !session.archived,
      "任务已变化或停止。");
    ensure(!parent.deleted && parent.isEditable() && Zotero.Libraries.get(info.library)?.filesEditable,"文库已不可写。");
  };
  writers.add(message);
  try{
    let current;
    const pdf=await S.withTranslationParent(parent,signal,null,async()=>{
      valid();
      const prior=publication(info,r);
      if(r.result || prior?.result){
        const check=await resolveDelivery(parent,r,prior,{info});
        if(check.pdf){
          current=check.pdf;
          r.result=current.key;
          r.publication=publication(info,r);
          return current;
        }
        ensure(!adoptOnly,attachment(info,r)?check.reason:"此版本尚未入库，请先采用并入库。");
        ensure(prior?.sha256 && (!prior.result || !r.result || prior.result===r.result),check.reason);
      }
      ensure(!adoptOnly,"此版本尚未入库，请先采用并入库。");
      if(choice)ensure(prior?.candidates?.includes(choice) && !prior.result && !r.result,"候选附件已变化，请重新核对。");
      const output=choice?null:await pdfPath(info,r);
      const title=prior?.title || "中文译文 · "+(info.arxiv || info.title)+(r.main?" · "+r.main:"")+" · V"+r.number+" · "+r.edition.slice(-6);
      return S.publishEdition({parent,output,title,edition:r.edition,owner:r,prior,ensure,valid,
        session,message,choice,replace:!!(r.result || prior?.result)});
    });
    valid();
    r.result=pdf.key;
    track(session,message);
    for(const other of info.revisions)other.adopted=other===r;
    r.adoptedAt=Date.now();
    delete info.reusedFrom;
    // Publishing a readable draft must not abandon the pending repair or
    // switch the stage's resume checkpoint to an unrelated revision.
    const blocked=info.stage!=="publish" && (info.failed || info.repairError || info.status==="已中断");
    if(!blocked){
      Object.assign(info,{result:pdf.key,edition:r.edition,projectId:r.projectId,main:r.main,
        publication:r.publication,baseEdition:r.edition,summary:r.summary,untranslated:r.untranslated,
        status:r.untranslated?r.untranslated+(info.pdfPages?" 页未译":" 段未译"):"已完成",caption:"已采用 V"+r.number,
        failed:false,error:undefined,repairError:undefined});
      const stage=info.stages?.find(s=>s.key==="publish");
      if(stage)Object.assign(stage,{state:"done",summary:info.caption});
    }
    emit(session,message,current?"revision.adopted":"revision.published",r);
    note(session,info,r,(current?"已切换至":"已入库")+"中文版 V"+r.number+(blocked?"，原任务仍可继续。":"。"));
    return {version:r.number,result:pdf.key,blocked:!!blocked};
  }finally{
    writers.delete(message);
    if(info.status==="已完成" || info.status?.includes("未译"))S.forgetStudy(message);
    S.plans?.sync(session,message);
    refresh();
    await S.store.flush();
    S.batches?.adopted(ctx,session,message);
  }
}
S.revisions={tasks,reindex,track,forget,inventory,resolveDelivery,attachment,list,latest,adopted,carry,record,reuse,reader,preferred,published,restoreAdopted,compare,open,publish,publishing:m=>writers.has(m)};
function version(info,number){
  const r=list(info).find(v=>v.number===number);
  ensure(r,"请选择有效的译稿版本。");
  return r;
}
async function invoke(scope,{job,action,number,from,offset=0,instruction}){
  const {ctx,signal}=scope;
  const match=m=>m.study?.kind==="full" && (!job || m.study.id===job);
  const link=job && !scope.session.messages.some(match) && S.projects?.linked(scope).find(l=>match(l.message));
  let session=link?.thread || scope.session;
  let message=session.messages.findLast(match);
  // Sessions started in the library can be found again from an exact PDF
  // attachment in the reader. Never pick the nearest title or selection.
  if(!message || !job && !message.study.forkOwner){
    const hit=reader(ctx,job);
    if(hit){session=hit.thread;message=hit.message;}
  }
  ensure(message,"请在译稿所在会话选择任务。");
  const info=message.study;
  const readOnly=!!info.forkOwner || scope.session.messages.some(m=>m.editionRef?.forkOwner && m.editionRef.id===info.id);
  if(action==="list")return {job:info.id,readOnly,reading:ctx.item?.key && list(info).find(r=>r.result===ctx.item.key)?.number,versions:list(info).map(r=>
    ({number:r.number,base:r.base,pages:r.pages,result:attachment(info,r)?.key,removed:!!r.result && !attachment(info,r),adopted:r.adopted,summary:r.summary}))};
  ensure(!readOnly || action==="open" || action==="compare","分叉只保留历史引用，请回到原会话修订或入库。");
  const r=version(info,number);
  if(action==="revise"){
    ensure(!S.studyBusy(message) && !session.archived && info.mode==="tex" && instruction?.trim(),"请指定可修订的 TeX 版本和要求。");
    const task=S.recompile({...ctx,session},info,instruction.trim(),false,false,r);
    return {job:task.id,from:r.number,background:true};
  }
  if(action==="open"){await open(info,r);return {opened:number};}
  if(action==="compare"){
    ensure(Number.isSafeInteger(offset) && offset>=0,"请使用有效的偏移。");
    const data=await compare(info,version(info,from),r);
    return {...data,total:data.changed.length,changed:data.changed.slice(offset,offset+8),
      nextOffset:offset+8<data.changed.length?offset+8:null};
  }
  ensure(action==="adopt" || action==="publish","未知版本操作。");
  return publish(ctx,session,message,r,signal,action==="adopt");
}
const ordinal={type:"integer",minimum:1};
S.agents.register({id:"revisions",label:"译稿版本",actions:{revision:invoke},tools:[{name:"revision",
  description:"用 list 从当前翻译任务或正在阅读的中文附件查版本号、已采用版本及入库附件。reading 为当前阅读的版本。compare 用 from 和 number 对比版本，可用 nextOffset 翻页。open 打开 number 指定的 PDF。revise 用 instruction 从指定版本开始修订，不重新翻译全文。仅在用户要求时用 publish 将版本入库或 adopt 切换已入库版本。保留旧附件，修复中断时可先入库再继续。",
  inputSchema:{type:"object",required:["action"],additionalProperties:false,properties:{job:{type:"string"},
    action:{type:"string",enum:["list","compare","open","adopt","publish","revise"]},instruction:{type:"string"},number:ordinal,from:ordinal,
    offset:{type:"integer",minimum:0}}}}]});
S.toolLabels ||= {};
S.toolLabels.revision="译稿版本";
S.revisionUI=(container,ctx,session,message)=>{
  const info=message.study,versions=list(info);
  if(!versions.length)return;
  const el=(tag,text="")=>S.el(container.ownerDocument,tag,text);
  const box=el("details");
  box.open=info.status==="待采用";
  box.className="zs-revisions";
  const live=adopted(info);
  box.append(el("summary","版本历史 · "+versions.length+" 版"+(live?" · 已采用 V"+live.number:"")));
  const line=(holder,title,fn)=>{
    const b=el("button",title);
    b.type="button";
    b.onclick=async()=>{
      const error=el("small");
      b.disabled=true;
      b.textContent="处理中…";
      try{await fn();}
      catch(e){error.className="zs-work-error";error.textContent=e.message;holder.append(error);}
      finally{b.disabled=false;b.textContent=title;}
    };
    holder.append(b);
  };
  for(const r of [...versions].reverse()){
    const row=el("div"),buttons=el("div"),detail=el("div");
    const stored=attachment(info,r);
    row.className="zs-revision";
    row.append(el("small",["V"+r.number,r.pages && r.pages+" 页",r.adopted && "已采用",
      stored?"已入库":r.result?"附件已移除":"本地",r.issues && r.issues+" 项提示"].filter(Boolean).join(" · ")));
    buttons.style.cssText="display:flex;gap:4px;flex-wrap:wrap";
    line(buttons,"打开",()=>open(info,r));
    if(stored && S.pdfSource?.original(info)){
      line(buttons,"双标签对照",()=>S.pdfSource.compare(ctx,{...info,pageMap:r.pageMap},stored,detail));
    }
    const previous=live && live!==r?live:versions.find(v=>v.number===r.base);
    if(previous){
      line(buttons,"对比 V"+previous.number,async()=>{
        if(detail.childElementCount){detail.replaceChildren();return;}
        const data=await compare(info,previous,r);
        detail.append(el("div","V"+previous.number+" → V"+r.number+" · "+data.changed.length+" 项差异"),
          el("small",data.summary.join("\n→ ")));
        for(const change of data.changed){
          const before=el("div","− "+(change.before??"")),after=el("div","+ "+(change.after??""));
          before.className="zs-work-before";after.className="zs-work-after";
          detail.append(el("strong",change.kind+" · "+change.id),before,after);
        }
      });
    }
    if(!info.forkOwner && !session.archived && !S.studyBusy(message)){
      for(const key of publication(info,r)?.candidates || []){
        line(buttons,"打开 "+key,()=>{
          const pdf=attachment(info,{result:key});
          ensure(pdf,"候选附件已移除。");
          return Zotero.Reader.open(pdf.id);
        });
        line(buttons,"确认 "+key,()=>publish(ctx,session,message,r,null,false,key));
      }
    }
    if(!info.forkOwner && !session.archived && !S.studyBusy(message)){
      const keep=r.adopted && info.status==="待采用";
      if(!publication(info,r)?.candidates?.length){
        if(stored && !r.adopted)line(buttons,"切换至此版",()=>publish(ctx,session,message,r,null,true));
        if(keep)line(buttons,"保留此版",()=>publish(ctx,session,message,r,null,!!stored));
        else if(r.result)line(buttons,"核对并重新入库",()=>publish(ctx,session,message,r));
        else line(buttons,info.failed?"先入库":"采用并入库",()=>publish(ctx,session,message,r));
      }
    }
    if(!info.forkOwner && !S.studyBusy(message) && info.mode==="tex" && !session.archived){
      line(buttons,"从此版修订",()=>{
        const form=el("div"),field=el("input");
        field.placeholder="修订 V"+r.number+" 的要求";
        field.className="zs-choice-input";
        form.append(field);
        line(form,"开始修订",()=>{
          ensure(message.study===info && session.messages.includes(message),"任务已变化。");
          ensure(field.value.trim(),"请输入修订要求。");
          return S.recompile({...ctx,session},info,field.value.trim(),false,false,r);
        });
        detail.replaceChildren(form);field.focus();
      });
    }
    if(!info.forkOwner && !session.archived && live && live!==r && stored && attachment(info,live) && r.result!==live.result){
      line(buttons,"迁移至 V"+live.number,()=>{
        const source=attachment(info,r),target=attachment(info,live);
        ensure(source && target,"所选附件已移除。");
        ctx.study.configure("migration",{migration:{source,target,choices:[source,target]}});
      });
    }
    row.append(buttons,detail);
    box.append(row);
  }
  container.append(box);
};
})(Scholar);
