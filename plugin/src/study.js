// Bilingual reading jobs. Only the host retains the mapping from returned IDs
// to actual Zotero items and page geometry. Never accept model coordinates.
(function(S){
"use strict";
function* groupRows(rows, limit = 3500, max = 12) {
  const cap = Math.max(1, Math.floor(max));
  let batch = [];
  let size = 2;
  for (const row of rows) {
    const s = JSON.stringify(row);
    const len = s === undefined ? 0 : s.length;
    if (batch.length === 0) {
      batch.push(row);
      size = 2 + len;
    } else if (batch.length >= cap || size + 1 + len > limit) {
      yield batch;
      batch = [row];
      size = 2 + len;
    } else {
      batch.push(row);
      size += 1 + len;
    }
  }
  if (batch.length) yield batch;
}

function parseRows(raw){
  let rows;
  try{rows=JSON.parse(raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i,"$1"));}
  catch{}
  if(!Array.isArray(rows))throw Error("模型未返回 JSON 列表，请重试或更换模型。");
  return rows;
}
function decodeRows(raw,expected,{allowEmpty=false}={}){
  const rows=parseRows(raw), index=new Map();
  const ids=new Set(expected.map(r=>r.id));
  if(ids.size!==expected.length || expected.some(r=>!r.id || typeof r.id!=="string"))throw Error("待处理的段落编号无效。");
  for(const row of rows){
    if(typeof row?.id!=="string" || index.has(row.id) || typeof row.text!=="string" ||
        (!allowEmpty && !row.text.trim()) || row.text.length>32000 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(row.text))
      throw Error("模型返回了重复编号或无效段落。");
    index.set(row.id,row.text.trim());
  }
  if(rows.length!==expected.length || expected.some(r=>!index.has(r.id)))
    throw Error("返回的段落编号不完整，已停止本批。");
  return expected.map(({id})=>({id,text:index.get(id)}));
}
Object.assign(S,{groupRows,decodeRows});

const compact=s=>s.replace(/[\s\u00ad]/gu,"").normalize("NFKC");
function selectedParagraph(blocks,selection){
  const text=compact(selection?.text || "");
  const matches=blocks.filter(b=>b.pageIndex===selection.pageIndex && compact(b.text).includes(text));
  const exact=matches.filter(b=>compact(b.text)===text);
  if(text && exact.length===1)return exact;
  if(!text || matches.length!==1)throw Error("无法唯一定位选段。请在同一段内多选几个字，或改用当前页。");
  return matches;
}
S.selectedParagraph=selectedParagraph;
function ensure(ok,message){if(!ok)throw Error(message);}
function check(job){ensure(!job.signal.aborted,"已停止");}
async function ask(job,system,data,role,session,signal=job.signal,turn,blockIds,translation){
  const {win,config}=job;
  if(signal.aborted)throw Error("已停止");
  check(job);
  const agent=role==="opencode", full=role==="full";
  if(agent?config.managed?.missingKey:config[role+"MissingKey"]){
    job.missingKey=true;
    throw Error("未读取到此接入点的 API Key，请检查登录管理器或补填密钥。");
  }
  const cfg=full?{id:config.fullEndpointId,baseURL:config.fullURL,model:config.fullModel,apiKey:config.fullKey}:config;
  if(agent)ensure(config.managed && !config.managed.missingKey,"请在设置中配置 OpenCode 接入点、模型和密钥。");
  else ensure(cfg.baseURL && cfg.model,"请在设置中配置"+(full?"全文翻译":"对话")+"接入点和模型。");
  const stage=job.phase;
  const result=await S.agentRuntime.run({win,config:cfg,session:session || {backend:agent?"opencode":"chat",title:job.label,effort:"default"},
    events:S.events?.recorder({job,target:turn || job.message?.study,agent:full?"translator":job.kind,
      refresh:!turn && job.refresh?()=>job.refresh():undefined,
      batch:full && !turn,goal:turn?data.instruction:job.opts?.instruction || job.label}),
    usageOwner:job.thread,usageScope:S.usage?.attribution(job.message?.study,job.repair && full),usageKind:full?"full":"chat",
    onContextInput:job.onContextInput,blockIds,latexBlock:full && typeof data==="string",
    checkpoint:translation?.checkpoint,translationScope:translation?.scope,retryOf:translation?.retryOf,
    messages:[{role:"system",content:system},{role:"user",content:typeof data==="string"?data:JSON.stringify(data)}],
    signal,onDelta(){},
    onPhase(phase){
      if(!full && !signal.aborted && job.phase!==stage+" · "+phase)job.update(stage+" · "+phase,job.fraction);
    },
    onRemote(id,keys){
      job.remoteId=id;
      job.trackRemote?.(id,keys);
      if(session)Object.assign(session,{remoteId:id,remoteKeys:keys});
    }});
  check(job);
  return result;
}
// Recheck each source and result pair independently: matching array length
// and IDs cannot catch text transferred across a protected reference.
S.suspectTranslation=(source,text)=>{
  const months="January February March April May June July August September October November December".split(" ");
  const date=new RegExp("\\b("+months.join("|")+") (?=\\d{1,2},? \\d{4}\\b)","g");
  const digits=s=>(s.normalize("NFKC").replace(/−/g,"-")
    .replace(date,(_,name)=>(months.indexOf(name)+1)+" ")
    .match(/(?:(?<![a-z0-9])[+±-][ \t]*)?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?(?:[ \t]*%)?/gi)||[])
    .map(n=>n.toLowerCase().replace(/\s/g,"")).sort().join("|");
  return digits(source)!==digits(text) ||
    (source.length>80 && text.length<0.14*source.length) ||
    (source.length<35 && text.length>Math.max(30,1.3*source.length)) ||
    ((source.match(/[a-zA-Z]{2,}/g)||[]).length>=8 && !/[一-龥]/.test(text));
};
async function identify(job,pdf){
  const stamp=await pdf.attachmentModificationTime;
  ensure(stamp,"PDF 未下载或文件不可用。");
  const library=pdf.libraryID,key=pdf.key,parent=pdf.parentID;
  job.validators.push(async()=>{
    const file=Zotero.Items.getByLibraryAndKey(library,key);
    ensure(file && !file.deleted && !file.parentItem?.deleted && file.id===pdf.id && file.parentID===parent &&
      stamp===await file.attachmentModificationTime,"PDF 已删除、移动或发生变化，请重新生成。");
  });
  return {library,key,parent,stamp};
}
S.changeMarks=async(job,undo)=>{
  if(job.running || job.saving || !job.cards || S.plans?.extra(job.message))return;
  const selected=job.cards.filter(c=>undo?c.item:c.checked && !c.item && !c.duplicate && (c.p || c.note));
  job.saving=true;job.error="";job.receipt="";
  const progress=job.writeProgress={started:Date.now(),action:undo?"撤销":"写入",done:0,total:selected.length};
  job.refresh();
  try{
    ensure(selected.length,undo?"暂无可撤销的批注。":"请勾选需要写入的条目。");
    if(!undo && S.plans){
      job.win=Zotero.getMainWindow();
      await S.plans.boundary(job,"publish");
      check(job);
    }
    if(S.store?.intents)await S.store.flush();
    // The preview can sit open while a manual or Agent step runs.
    for(const verify of undo?job.validators.slice(-1):job.validators)await verify();
    check(job);
    if(!undo)S.batches?.validate(job.thread,job.message);
    const change=S.agents.task(job.kind)?.change;
    if(change)await change(job,selected,undo,check);
    else for(const c of selected){
      check(job);
      if(undo){
        await S.eraseMark(c.item,job);
        c.item=null;
      }else{
        try{c.item=await S.writeMark(job.target,c.p,c.options,job);}
        catch(e){if(e.code!=="DUPLICATE")throw e;c.duplicate=true;}
        c.checked=false;
      }
      progress.done++;
    }
    const skipped=selected.filter(c=>c.duplicate).length;
    job.receipt="已"+progress.action+" "+(progress.done-skipped)+" 条"+(skipped?" · 跳过 "+skipped+" 条重复批注":"");
  }catch(e){job.error=e.message;}
  finally{
    if(job.message?.study)Object.assign(job.message.study,{written:job.cards.filter(c=>c.item).length,writeReceipt:job.receipt});
    if(!undo && !job.error && S.plans && job.message?.study?.written){
      job.writeCommitted=true;
      delete job.message.study.extraError;
      S.plans.sync(job.thread,job.message,job);
      try{await S.plans.boundary(job,"end");}
      catch(e){job.message.study.extraError=e.message;}
      delete job.writeCommitted;
    }
    job.saving=false;job.writeProgress=null;job.refresh();
    if(S.plans)job.win=null;
  }
};
S.askStudy=ask;
async function fingerprint(win,value){
  const bytes=await win.crypto.subtle.digest("SHA-256",new win.TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,"0")).join("");
}
S.studyAPI={ask,check,identify,ensure,fingerprint};
})(Scholar);
