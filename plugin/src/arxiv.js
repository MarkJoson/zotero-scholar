// All arXiv traffic in one profile goes through this queue. Cache lookups never
// wait behind the network and continue to work while a provider is cooling down.
(function(S){
"use strict";
const join=(...args)=>PathUtils.join(...args);
const root=()=>join(Zotero.Profile.dir,"scholar-arxiv");
const mkdir=dir=>IOUtils.makeDirectory(dir,{permissions:0o700,createAncestors:true,ignoreExisting:true});
const base=id=>id.replace(/v\d+$/,"");
const versioned=id=>/v\d+$/.test(id);
const key=id=>S.parseArxiv(id).replace("/","_");
const records=new Map(),queries=new Map(),flights=new Map();
let tail=Promise.resolve(),policy=null;
const check=signal=>{if(signal?.aborted)throw Error("已取消");};
async function read(name){
  try{return JSON.parse(await IOUtils.readUTF8(join(root(),name+".json")));}catch{return null;}
}
async function save(name,data){
  try{
    await mkdir(root());
    const path=join(root(),name+".json");
    await IOUtils.writeUTF8(path,JSON.stringify(data),{tmpPath:path+".tmp"});
  }catch(e){Zotero.logError(e);}
}
function delay(ms,signal){
  check(signal);
  return new Promise((resolve,reject)=>{
    const cancel=()=>{clearTimeout(timer);reject(Error("已取消"));};
    const timer=setTimeout(()=>{signal.removeEventListener("abort",cancel);resolve();},ms);
    signal.addEventListener("abort",cancel,{once:true});
  });
}
// One caller can leave without cancelling downloads needed by other readers.
function shared(name,win,signal,run,notify){
  check(signal);
  let task=flights.get(name);
  if(!task || task.control.signal.aborted){
    const Controller=win.AbortController || AbortController;
    const previous=task?.result;
    task={control:new Controller(),users:0,listeners:new Set()};
    flights.set(name,task);
    // A cancelled writer still owns its .part file until cleanup finishes.
    task.result=Promise.resolve(previous).catch(()=>{}).then(()=>run(task.control.signal,(...args)=>{
      task.last=args;
      for(const update of task.listeners){
        try{update(...args);}catch(e){Zotero.logError(e);}
      }
    })).finally(()=>{
      if(flights.get(name)===task)flights.delete(name);
    });
  }
  task.users++;
  if(notify){
    task.listeners.add(notify);
    if(task.last)try{notify(...task.last);}catch(e){Zotero.logError(e);}
  }
  return new Promise((resolve,reject)=>{
    let done=false;
    function leave(){
      if(done)return;
      done=true;task.listeners.delete(notify);
      signal?.removeEventListener("abort",cancel);
      if(!--task.users && flights.get(name)===task)task.control.abort();
    }
    function cancel(){leave();reject(Error("已取消"));}
    signal?.addEventListener("abort",cancel,{once:true});
    task.result.then(value=>{leave();resolve(value);},e=>{leave();reject(e);});
  });
}
function blocked(){
  const until=new Date(policy.until).toLocaleString();
  return Error("arXiv 暂停联网（HTTP "+policy.status+"），"+until+" 后可手动重试。仍可使用本地缓存。");
}
async function request(win,url,signal,consume,phase,start){
  S.access?.check(url);
  const run=async()=>{
    check(signal);
    policy??=await read("requests") || {};
    if(policy.until>Date.now())throw blocked();
    const wait=Math.min(3100,policy.next-Date.now());
    if(wait>0){
      phase?.("等待 arXiv 请求间隔");
      await delay(wait,signal);
    }
    check(signal);
    S.access?.check(url);
    start?.();
    policy={next:Date.now()+3100};
    const timer=win.AbortSignal.timeout(url.includes("/api/query?")?20000:180000);
    const stop=win.AbortSignal.any([signal,timer]);
    try{
      const res=await win.fetch(url,{signal:stop,credentials:"omit",redirect:"error",referrerPolicy:"no-referrer"});
      if([403,429,503].includes(res.status)){
        const hint=res.headers?.get("retry-after")?.trim() || "";
        const resume=/^\d+$/.test(hint)?Date.now()+Number(hint)*1000:Date.parse(hint);
        const fallback=res.status===403?3600000:res.status===429?900000:60000;
        policy={status:res.status,until:Math.max(policy.next,resume || Date.now()+fallback)};
        await res.body?.cancel?.().catch(()=>{});
        throw blocked();
      }
      if(!res.ok)throw Error("arXiv 请求失败 · HTTP "+res.status);
      return await consume(res,stop);
    }finally{await save("requests",policy);}
  };
  const next=tail.then(run);
  tail=next.catch(()=>{});
  return next;
}
async function remember(record,latest=false){
  if(!versioned(record.id) || !record.title)return;
  const entry={time:Date.now(),record};
  for(const id of latest?[record.id,base(record.id)]:[record.id]){
    records.set(id,entry);
    await save("paper-"+key(id),entry);
  }
}
async function cached(id){
  const entry=records.get(id) || await read("paper-"+key(id));
  const row=entry?.record;
  if(!row?.title || !Array.isArray(row.authors) || !versioned(row.id))return;
  if(id!==row.id && (base(row.id)!==id || Date.now()-entry.time>86400000))return;
  if(S.parseArxiv(row.id)===row.id)return row;
}
async function record(win,id,signal,refresh=false,phase){
  id=S.parseArxiv(id);
  if(!refresh){
    const hit=await cached(id);
    if(hit)return hit;
  }
  return shared("record:"+id,win,signal,async stop=>{
    if(!refresh){
      const hit=await cached(id);
      if(hit)return hit;
    }
    phase?.("查询 arXiv");
    return request(win,"https://export.arxiv.org/api/query?id_list="+encodeURIComponent(id),stop,async res=>{
      const result=S.parseAtom(await res.text(),id);
      if(!versioned(result.id) || !result.title)throw Error("未获得有效的 arXiv 版本和题名。");
      await remember(result,!versioned(id));
      return result;
    },phase);
  });
}
async function search(win,query,signal){
  const hit=queries.get(query);
  if(hit && Date.now()-hit.time<1800000)return hit.rows;
  const url="https://export.arxiv.org/api/query?search_query="+encodeURIComponent(query)+"&max_results=8";
  return shared("search:"+query,win,signal,stop=>request(win,url,stop,async res=>{
    const raw=await res.text();
    if(/<!DOCTYPE/i.test(raw))throw Error("arXiv 响应无效");
    const xml=new DOMParser().parseFromString(raw,"application/xml");
    if(!xml.querySelector("feed"))throw Error("arXiv 未返回有效题录。");
    const rows=Array.from(xml.querySelectorAll("entry")).slice(0,8).map(S.atomEntry);
    for(const row of rows)await remember(row,true);
    if(queries.size>=64)queries.delete(queries.keys().next().value);
    queries.set(query,{time:Date.now(),rows});
    return rows;
  }));
}
async function resolve(job,id){
  if(versioned(id))return id;
  if(job.opts?.localOnly)throw Error("本地复编需要已确定的 arXiv 版本。");
  const hit=await cached(id);
  if(hit)return hit.id;
  // Pre-0.14.1 jobs have no metadata cache. Only pin a version when a
  // single local version of this item actually contains downloaded files.
  const dir=PathUtils.parent(S.translationDirectory(job.ctx.parent,id));
  const versions=[];
  if(await IOUtils.exists(dir)){
    const prefix=key(id);
    for(const folder of await IOUtils.getChildren(dir)){
      const name=PathUtils.filename(folder);
      if(name.startsWith(prefix) && /^v[1-9]\d*$/.test(name.slice(prefix.length)) &&
        (await IOUtils.exists(join(folder,"source.tar")) || await IOUtils.exists(join(folder,"original.pdf"))))
        versions.push(id+name.slice(prefix.length));
    }
  }
  if(versions.length===1)return versions[0];
  if(!versions.length){
    const files=join(root(),"files");
    if(await IOUtils.exists(files) && !link(files) && !link(root())){
      for(const path of await IOUtils.getChildren(files)){
        const prefix=key(id),name=PathUtils.filename(path);
        if(!name.startsWith(prefix) || !/^v[1-9]\d*$/.test(name.slice(prefix.length)))continue;
        const candidate=id+name.slice(prefix.length);
        if(await publicHit(candidate,"src") || await publicHit(candidate,"pdf"))versions.push(candidate);
      }
      if(versions.length===1)return versions[0];
    }
  }
  return (await record(job.win,id,job.signal,false,text=>job.update(text))).id;
}

// Only downloads from arXiv enter the profile-wide pool. Never promote
// a legacy item file, edited project, or attachment into another library.
const link=file=>Zotero.File.pathToFile(file).isSymlink();
const filenameFor=kind=>kind==="pdf"?"original.pdf":"source.tar";
const pool=id=>join(root(),"files",key(id));
async function publicFile(id,kind){
  for(const dir of [root(),join(root(),"files"),pool(id)])
    if(await IOUtils.exists(dir) && link(dir))throw Error("arXiv 缓存路径不支持链接。");
  return join(pool(id),filenameFor(kind));
}
async function publicHit(id,kind){
  const file=await publicFile(id,kind);
  if(!await valid(file,kind))return;
  const hash=file+".sha256";
  if(!await IOUtils.exists(hash) || link(hash))return;
  if(await IOUtils.computeHexDigest(file,"sha256")===await IOUtils.readUTF8(hash))return file;
}
async function purge(id){
  id=S.parseArxiv(id);
  if(!versioned(id))return;
  for(const kind of ["src","pdf"]){
    const file=await publicFile(id,kind);
    if(flights.has("file:"+file))continue;
    for(const path of [file,file+".sha256"])await IOUtils.remove(path,{ignoreAbsent:true});
  }
}
async function valid(file,kind){
  if(!await IOUtils.exists(file))return false;
  if(Zotero.File.pathToFile(file).isSymlink())return false;
  const bytes=await IOUtils.read(file,{maxBytes:256});
  const head=String.fromCharCode(...bytes);
  return kind==="pdf"?head.startsWith("%PDF-"):bytes.length>0 && !/<html|<!doctype|^%PDF/i.test(head);
}
async function find(parent,id,kind){
  const root=join(Zotero.Profile.dir,"scholar-translations");
  const filename=filenameFor(kind);
  const own=join(S.translationDirectory(parent,id),filename);
  const sharedFile=await publicHit(id,kind);
  if(sharedFile)return sharedFile;
  if(await valid(own,kind))return own;
  if(!await IOUtils.exists(root) || Zotero.File.pathToFile(root).isSymlink())return;
  for(const folder of await IOUtils.getChildren(root)){
    if(!PathUtils.filename(folder).startsWith(parent.libraryID+"-") || Zotero.File.pathToFile(folder).isSymlink())continue;
    const dir=join(folder,key(id));
    if(!await IOUtils.exists(dir) || Zotero.File.pathToFile(dir).isSymlink())continue;
    const file=join(dir,filename);
    if(await valid(file,kind))return file;
  }
}
async function download(res,signal,file,kind,phase){
  const step=kind==="pdf"?"下载原文 PDF":"下载 LaTeX 源码";
  if(!res.body)throw Error("arXiv 未返回文件。");
  const tmp=file+".part",reader=res.body.getReader();
  try{
    let size=0,last=0;
    const total=Number(res.headers?.get("content-length"));
    await IOUtils.write(tmp,new Uint8Array(0));
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.length;
      if(size>100*1024*1024)throw Error("文件超过 100 MB。");
      await IOUtils.write(tmp,value,{mode:"append"});
      if(Date.now()-last>=400){
        const known=total>=size;
        const mb=n=>(n/1048576).toFixed(1);
        phase(step+" · "+mb(size)+(known?" / "+mb(total):"")+" MB",known?size/total:undefined);
        last=Date.now();
      }
    }
    check(signal);
    if(!size || (total>0 && !res.headers?.get("content-encoding") && total!==size))
      throw Error("arXiv 下载不完整，未写入缓存。");
    if(!await valid(tmp,kind))throw Error("arXiv 没有返回有效的"+(kind==="pdf"?" PDF。":" LaTeX 源码。"));
    const digest=await IOUtils.computeHexDigest(tmp,"sha256");
    await IOUtils.move(tmp,file,{noOverwrite:false});
    await IOUtils.writeUTF8(file+".sha256",digest,{tmpPath:file+".sha256.tmp"});
    return file;
  }finally{await reader.cancel().catch(()=>{});await IOUtils.remove(tmp,{ignoreAbsent:true});}
}
async function file(job,id,kind){
  id=S.parseArxiv(id);
  if(!versioned(id))throw Error("请先确定 arXiv 版本。");
  const {win,signal,ctx:{parent}}=job;
  const dir=S.translationDirectory(parent,id);
  await mkdir(dir);
  const target=join(dir,filenameFor(kind));
  const remote=await publicFile(id,kind);
  const phase=(...args)=>{if(!signal?.aborted)job.update?.(...args);};
  let source=await find(parent,id,kind);
  let origin=source===remote?"共享缓存":source===target?"本条目缓存":"同库缓存";
  check(signal);
  if(!source && !job.opts?.localOnly){
    source=await shared("file:"+remote,win,signal,async(stop,emit)=>{
      const hit=await publicHit(id,kind);
      if(hit)return hit;
      await mkdir(pool(id));
      const url="https://arxiv.org/"+kind+"/"+id;
      return request(win,url,stop,(res,abort)=>download(res,abort,remote,kind,emit),emit,
        ()=>emit(kind==="pdf"?"下载原文 PDF":"下载 LaTeX 源码"));
    },phase);
    origin="联网获取";
  }
  check(signal);
  if(!source)throw Error("本地缺少"+(kind==="pdf"?"原文 PDF":"LaTeX 源码")+"，本次复编未联网。");
  if(source!==target){
    await shared("copy:"+target,win,signal,async()=>{
      const digest=await IOUtils.computeHexDigest(source,"sha256");
      if(await valid(target,kind) && await IOUtils.computeHexDigest(target,"sha256")===digest)return;
      const tmp=target+".part";
      try{
        await IOUtils.copy(source,tmp,{noOverwrite:false});
        if(await IOUtils.computeHexDigest(tmp,"sha256")!==digest)throw Error("缓存文件在复制期间改变，请重试。");
        await IOUtils.move(tmp,target,{noOverwrite:false});
      }finally{await IOUtils.remove(tmp,{ignoreAbsent:true});}
    });
  }
  check(signal);
  const receipt={id,kind,origin};
  if(job.message?.study)job.message.study.download=receipt;
  phase(id+" · "+origin);
  return target;
}
async function inspect(parent,id){
  const state=policy || await read("requests");
  const result=state?.until>Date.now()?{cooldownUntil:new Date(state.until).toISOString(),httpStatus:state.status}:{cooldownUntil:null};
  if(!id || !versioned(id))return result;
  const dir=S.translationDirectory(parent,id);
  return {...result,original:!!await find(parent,id,"pdf"),source:!!await find(parent,id,"src"),
    manuscript:await IOUtils.exists(join(dir,"zh.json")),report:await IOUtils.exists(join(dir,"quality.json"))};
}
S.arxiv={record,search,resolve,file,inspect,purge};
})(Scholar);
