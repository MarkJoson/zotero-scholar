/* global Scholar, Zotero, ChromeUtils, DOMParser */
(function(S) {
  "use strict";
  const metadata=new WeakMap();
  const plain=s=>s.replace(/\s+/gu,"");
  const good=r=>Array.isArray(r) && r.length===4 && r.every(Number.isFinite) && r[2]>r[0] && r[3]>r[1];
  const round=n=>Math.round(n*100)/100;

  // Zotero 10 SDT textMap encodes positions in PDF coordinates. Spaces have
  // no glyph, ligatures may have zero-width continuations, bit 0 marks a
  // discretionary hyphen omitted from the logical text.
  function glyphs(run){
    const [flags,,x,y,right,top,...widths]=run;
    const vertical=flags&2;
    let pos=vertical?y:x;
    if(!widths.length)widths.push(vertical?top-y:right-x);
    if(flags&1)widths.pop();
    let last;
    return widths.map(entry=>{
      const [delta,size]=Array.isArray(entry)?entry:[0,entry];
      pos+=delta;
      const start=pos;
      pos+=size;
      if(size===0 && last)return last;
      last=vertical?[x,start,right,pos]:[start,y,pos,top];
      return last.map(round);
    });
  }

  function inline(node,emit) {
    if(typeof node.text==="string"){
      let runs;
      try{runs=JSON.parse(node.anchor?.textMap || "[]");}catch{runs=[];}
      const count=run=>Math.max(1,run.length-6)-(run[0]&1);
      if(!Array.isArray(runs) || runs.some(r=>!Array.isArray(r) || r.length<6)
          || runs.reduce((n,r)=>n+count(r),0)!==plain(node.text).length){
        emit(node.text,null);
        return;
      }
      let offset=0;
      for(const run of runs){
        let remaining=count(run);
        const start=offset;
        while(remaining && offset<node.text.length)if(!/\s/u.test(node.text[offset++]))remaining--;
        while(offset<node.text.length && /\s/u.test(node.text[offset]))offset++;
        emit(node.text.slice(start,offset),run);
      }
      if(offset<node.text.length)emit(node.text.slice(offset),null);
    }else for(const child of node.content || [])inline(child,emit);
  }

  function rowsFromBlocks(pdf,pages,blocks,selected){
    const rows=[],layout=new Map();
    function page(index){
      if(!layout.has(index))layout.set(index,{view:pages[index]?.viewRect,obstacles:[],count:0,offset:0});
      return layout.get(index);
    }
    function add(block){
      if(block.type==="list"){for(const child of block.content || [])add(child);return;}
      const boxes=block.anchor?.pageRects || [];
      for(const [index,...rect] of boxes)if(good(rect))page(index).obstacles.push(rect);
      const groups=new Map();
      let index=boxes[0]?.[0];
      inline(block,(text,run)=>{
        if(run)index=run[1];
        if(!pages[index] || (selected!==null && selected!==index))return;
        if(!groups.has(index))groups.set(index,{text:"",runs:[],exact:true});
        const group=groups.get(index);
        group.text+=text;
        if(run)group.runs.push(run);
        else if(text.trim())group.exact=false;
      });
      for(const [index,group] of groups){
        const text=group.text.trim();
        if(!text)continue;
        const info=page(index);
        const exact=group.exact && group.runs.length>0;
        const rects=exact ? group.runs.map(r=>r.slice(2,6)).filter(good) :
          boxes.filter(b=>b[0]===index).map(b=>b.slice(1)).filter(good);
        if(!rects.length)continue;
        if(!boxes.length)info.obstacles.push(...rects);
        const row={id:"p"+(index+1)+"."+(++info.count),type:block.type,pageIndex:index,precise:exact,
          pageLabel:pages[index].label || String(index+1),text,rects};
        metadata.set(row,{pdfID:pdf.id,info,runs:exact?group.runs:null,offset:info.offset});
        info.offset+=text.length+1;
        rows.push(row);
      }
    }
    blocks.forEach(add);
    return rows;
  }

  // Cached arXiv originals need not be Zotero attachments. Poppler can
  // extract these directly. Its page coordinates are not used for writing.
  async function cachedRows(pdf,index,lastIndex){
    const path=await pdf.getFilePathAsync();
    if(!path || !path.startsWith("/"))throw new Error("未找到 PDF 原文。");
    const {Subprocess}=ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
    const page=index===null?[]:["-f",String(index+1),"-l",String(lastIndex+1)];
    const proc=await Subprocess.call({command:"/usr/bin/pdftotext",
      arguments:["-bbox-layout","-enc","UTF-8",...page,path,"-"],stderr:"pipe"});
    async function read(stream,collect){
      let output="";
      while(true){
        const chunk=await stream.readString();
        if(!chunk)return output;
        if(collect)output+=chunk;
        if(output.length>48*1024*1024)throw new Error("文献过长，请分批处理。");
      }
    }
    const timer=setTimeout(()=>proc.kill().catch(()=>{}),90000);
    let xml;
    try{
      const [result,data]=await Promise.all([proc.wait(),read(proc.stdout,true),read(proc.stderr,false)]);
      if(result.exitCode)throw new Error("无法提取 PDF 文字，请检查文件或密码。");
      xml=data;
    }catch(error){await proc.kill().catch(()=>{});throw error;}
    finally{clearTimeout(timer);}
    const doc=new DOMParser().parseFromString(xml.replace(/^<!DOCTYPE[^>]*>/i,""),"application/xml");
    if(doc.querySelector("parsererror"))throw new Error("未能解析 PDF 文字。");
    const rows=[];
    Array.from(doc.querySelectorAll("page")).forEach((p,i)=>{
      const pageIndex=(index??0)+i,h=Number(p.getAttribute("height"));
      let n=0;
      for(const b of p.querySelectorAll("block")){
        const lines=Array.from(b.querySelectorAll("line"));
        const text=lines.map(l=>Array.from(l.querySelectorAll("word"),w=>w.textContent).join(" ")).join(" ").trim();
        if(!text)continue;
        const rects=lines.map(l=>{
          const v=k=>Number(l.getAttribute(k));
          return [v("xMin"),h-v("yMax"),v("xMax"),h-v("yMin")].map(round);
        }).filter(good);
        rows.push({id:"p"+(pageIndex+1)+"."+(++n),type:"paragraph",pageIndex,precise:false,
          pageLabel:String(pageIndex+1),text,rects});
      }
    });
    return rows;
  }

  // A range is evaluated against one SDT catalog. Preserve the physical
  // page and row IDs even when the first requested page is not page one.
  S.pdfParagraphs=async (_ctx,pdf,pageIndex=null,lastIndex=pageIndex,signal)=>{
    if(pageIndex!==null && (!Number.isSafeInteger(pageIndex) || pageIndex<0 ||
      !Number.isSafeInteger(lastIndex) || lastIndex<pageIndex))throw new Error("页码无效。");
    if(!pdf.id)return cachedRows(pdf,pageIndex,lastIndex);
    const reader=await Zotero.SDT?.getReader(pdf.id,{isPriority:true});
    if(!reader)throw new Error("无法读取结构化文字，请检查 PDF 是否已下载或加密。");
    const {pages}=await reader.getCatalog();
    if(pageIndex===null)return rowsFromBlocks(pdf,pages,await reader.getBlocks(0,reader.getTopLevelBlockCount()-1),null);
    if(lastIndex>=pages.length)throw Error("页码超出范围，请指定第 1 到 "+pages.length+" 页。");
    const rows=[];
    for(let index=pageIndex;index<=lastIndex;index++){
      if(signal?.aborted)throw Error("已停止");
      rows.push(...rowsFromBlocks(pdf,pages,await reader.getPageBlocks(index),index));
    }
    return rows;
  };

  function range(row,runs,text){
    if(!runs)throw new Error("无法确定该段的逐字坐标，请重新选择。");
    const match=row.text.indexOf(text);
    const needle=plain(text);
    if(!needle || match<0 || row.text.lastIndexOf(text)!==match)throw new Error("目标文字缺失或不唯一。");
    const start=plain(row.text.slice(0,match)).length;
    const end=start+needle.length,rects=[];
    let offset=0;
    for(const run of runs){
      const cells=glyphs(run);
      const chosen=cells.slice(Math.max(0,start-offset),Math.max(0,end-offset));
      if(chosen.length){
        if(chosen.some(c=>!good(c)))throw new Error("目标文字坐标无效。");
        const area=chosen.reduce(([l,b,r,t],[x,y,u,v])=>[Math.min(l,x),Math.min(b,y),Math.max(r,u),Math.max(t,v)]);
        const last=rects.at(-1);
        if(last && last[1]===area[1] && last[3]===area[3] && Math.abs(last[2]-area[0])<12)
          last[2]=Math.max(last[2],area[2]);
        else rects.push(area);
      }
      offset+=cells.length;
      if(offset>=end)break;
    }
    if(!rects.length || offset<end)throw new Error("目标段落无法定位。");
    return {rects,start};
  }

  const own=new WeakMap(),busy=new Map();
  const stamp=a=>JSON.stringify([a.parentID,a.annotationType,a.annotationPosition,a.annotationText,
    a.annotationColor,a.annotationComment,a.annotationSortIndex,a.annotationPageLabel,a.getTags(),a.dateModified]);
  const writable=pdf=>pdf?.isPDFAttachment() && !pdf.deleted && !pdf.parentItem?.deleted && pdf.isEditable();
  function duplicate(existing){
    throw Object.assign(new Error("目标 PDF 已有这条批注。"),{code:"DUPLICATE",existing});
  }
  // The planner reuses one index for a whole document. A write always reads
  // current positions again, including any notes added earlier in the batch.
  function markIndex(pdf) {
    const pages=new Map(),origins=new Map();
    for(const a of pdf.getAnnotations()){
      if(a.deleted)continue;
      let p;
      try{p=JSON.parse(a.annotationPosition);}catch{continue;}
      if(p?.scholarOrigin)origins.set(p.scholarOrigin,a);
      if(!Array.isArray(p?.rects))continue;
      if(!pages.has(p.pageIndex))pages.set(p.pageIndex,[]);
      pages.get(p.pageIndex).push({a,p});
    }
    return {pages,origins};
  }
  const tagNames=tags=>tags.map(t=>typeof t==="string"?t:t.tag || t.name).filter(Boolean).sort();
  function previewMark(pdf,row,options,index=markIndex(pdf)){
    const data=metadata.get(row);
    if(!writable(pdf) || !data || data.pdfID!==pdf.id || !good(data.info.view))
      throw new Error("目标 PDF 不可写或段落无效。");
    const {kind,comment="",text=row.text,tags=[]}=options;
    if(!["margin","migration"].includes(kind))throw new Error("未知的批注操作。");
    const margin=kind==="margin" || ["text","note"].includes(options.type);
    const color=options.color || (margin?"#ff6666":"#ffd400");
    if(kind==="margin" && !comment.trim())throw new Error("旁注内容为空。");
    const {pageIndex,pageLabel}=row;
    const {view,obstacles}=data.info;
    const marks=index.pages.get(pageIndex) || [];
    const pos={pageIndex};
    if(options.origin){
      const existing=index.origins.get(options.origin);
      if(existing)duplicate(existing);
      pos.scholarOrigin=options.origin;
    }
    // Two comments on the same words can carry different information.
    // Legacy marks lack origin IDs, so compare their content as well.
    const names=tagNames(tags);
    function sameMark(a){
      return !options.origin || ((a.annotationComment || "")===comment &&
        a.annotationColor===color && (margin || a.annotationType===options.type) &&
        JSON.stringify(tagNames(a.getTags()))===JSON.stringify(names));
    }
    let type,offset=data.offset;
    if(margin){
      const anchor=row.rects[0];
      pos.scholarAnchor=[anchor[0],anchor[3]];
      const found=marks.find(({a,p})=>p.scholarAnchor?.[0]===anchor[0] && p.scholarAnchor[1]===anchor[3] && sameMark(a));
      if(found)duplicate(found.a);
      const taken=marks.flatMap(({p})=>p.rects.filter(good));
      const box=options.type!=="note" && comment.trim() && marginRect(view,anchor,obstacles.concat(taken),comment);
      if(box){
        type="text";
        pos.rects=[box.rect];
        pos.fontSize=box.fontSize;
        pos.rotation=0;
      }else{
        type="note";
        pos.rects=[stickyRect(view,anchor,taken,obstacles)];
      }
    }else{
      type=options.type==="underline"?"underline":"highlight";
      const {rects,start}=range(row,data.runs,text);
      pos.rects=rects;
      offset+=start;
      const found=marks.find(({a,p})=>["highlight","underline"].includes(a.annotationType)
        && JSON.stringify(p.rects)===JSON.stringify(rects) && sameMark(a));
      if(found)duplicate(found.a);
    }
    const top=view[3]-row.rects[0][3];
    const pad=(n,k)=>String(Math.max(0,Math.floor(n))).padStart(k,"0").slice(-k);
    const sortIndex=[pad(pageIndex,5),pad(offset,6),pad(top,5)].join("|");
    return {type,text:margin?"":text,comment,color,pageLabel,sortIndex,position:pos,
      tags:names.map(name=>({name}))};
  }
  S.markIndex=markIndex;
  S.previewMark=previewMark;
  const cryptoWindow=()=>Zotero.getMainWindow?.() || (globalThis.crypto?.subtle && globalThis.TextEncoder && globalThis);
  const digest=value=>S.studyAPI.fingerprint(cryptoWindow(),JSON.stringify(value));
  const find=(library,key)=>Zotero.Items.getByLibraryAndKey(library,key);
  // Zotero trims and normalizes annotation strings before storing them.
  const normalized=s=>String(s || "").trim().normalize();
  const content=data=>digest([data.type,normalized(data.text),normalized(data.comment),data.color,normalized(data.pageLabel),
    data.sortIndex,data.position,tagNames(data.tags).map(normalized)]);
  const actual=a=>content({type:a.annotationType,text:a.annotationText,comment:a.annotationComment,
    color:a.annotationColor,pageLabel:a.annotationPageLabel,sortIndex:a.annotationSortIndex,
    position:JSON.parse(a.annotationPosition),tags:a.getTags()});
  function guard(job){
    if(job?.signal?.aborted || job?.message?.study?.forkOwner || job?.thread?.archived ||
        job?.thread?.messages && !job.thread.messages.includes(job.message))
      throw Error("任务已停止或不在原会话。");
  }
  const ownerOf=(job,kind)=>({sessionId:job?.thread?.id,taskId:job?.id,purpose:kind});
  // A row keeps its ID across retries and restarts. Only a committed undo
  // permits another creation for the same proposal.
  async function slot(job,pdf,row,options){
    const owner=ownerOf(job,options.kind),db=S.store.intents;
    const proposal=await digest([options.origin || row.id,options.type,options.text,options.comment,
      options.color,tagNames(options.tags || [])]);
    let id="mark/"+JSON.stringify([owner,job?.message?.study?.startedAt,pdf.libraryID,pdf.key,proposal]);
    let entry=await db.lookup(id);
    while(entry?.receipt && (await db.lookup(id+"/undo"))?.receipt){
      id+="/next";
      entry=await db.lookup(id);
    }
    return {id,owner,entry};
  }
  function conflict(){throw Error("批注已修改、删除或不可写，已保留现有内容。");}
  async function record(intent,item,receipt){
    const p=intent.payload,pdf=find(p.library,p.pdf);
    if(!pdf || pdf.deleted || pdf.parentID!==p.parent || !item || item.deleted ||
        item.key!==p.key || item.parentID!==pdf.id || item!==find(p.library,p.key))conflict();
    if(p.source){
      const source=find(p.library,p.source);
      const mark=find(p.library,p.original);
      if(!source || source.deleted || !mark || mark.deleted || mark.parentID!==source.id ||
          await digest(S.migrationMarks.stamp(mark))!==p.sourceDigest)conflict();
    }
    const before=stamp(item);
    if(await actual(item)!==p.expected)conflict();
    const version=await digest(before);
    if(before!==stamp(item))conflict();
    const saved=receipt || await S.store.intents.finish(intent.id,{key:p.key,version});
    if(saved.key!==p.key || saved.version!==version || before!==stamp(item))conflict();
    own.set(item,{intent,receipt:saved,before});
    return item;
  }
  S.recoverMarks=async()=>{
    const db=S.store.intents;
    if(!db)return;
    // Early startup can precede the first main window. The same check
    // runs again when the user restores a preview or retries a row.
    const pending=cryptoWindow()?await db.pending("mark"):[];
    for(const intent of pending){
      const {library,key}=intent.payload;
      try{
        const item=find(library,key);
        if(item)await record(intent,item);
      }catch(error){Zotero.logError?.(error);}
    }
    for(const {id,payload:{library,key,pdf}} of await db.pending("erase-mark")){
      try{
        if(find(library,pdf) && !find(library,key))await db.finish(id,{key,erased:true});
      }catch(error){Zotero.logError?.(error);}
    }
  };
  S.restoreMark=async(job,pdf,card)=>{
    if(!S.store?.intents || !card.existing || !job.id || job.message.study.forkOwner)return;
    const {entry}=await slot(job,pdf,card.p,card.options);
    if(!entry || entry.intent.payload.key!==card.existing.key)return;
    try{
      card.item=await record(entry.intent,card.existing,entry.receipt);
      delete card.existing;
      delete card.duplicate;
      delete card.reason;
    }catch(error){card.error=error.message;}
  };
  function serial(key,run){
    const previous=busy.get(key);
    const current=previous?previous.then(run,run):run();
    busy.set(key,current);
    return current.finally(()=>{if(busy.get(key)===current)busy.delete(key);});
  }
  S.writeMark=(pdf,row,options,job)=>serial([pdf.id,options.origin || row.id].join("/"),async()=>{
    guard(job);
    const db=S.store?.intents;
    if(!db){
      const data=previewMark(pdf,row,options);
      const item=await Zotero.Annotations.saveFromJSON(pdf,{key:Zotero.Utilities.generateObjectKey(),...data});
      own.set(item,{before:stamp(item)});
      return item;
    }
    const {id,owner,entry}=await slot(job,pdf,row,options);
    const library=pdf.libraryID;
    if(entry){
      const existing=find(library,entry.intent.payload.key);
      if(existing){
        if(entry.receipt)duplicate(await record(entry.intent,existing,entry.receipt));
        return record(entry.intent,existing);
      }
      if(entry.receipt)conflict();
    }
    const data=previewMark(pdf,row,options);
    const expected=await content(data);
    const payload={library,pdf:pdf.key,parent:pdf.parentID,expected,
      key:entry?.intent.payload.key || Zotero.Utilities.generateObjectKey()};
    if(options.source)Object.assign(payload,{source:options.source,original:options.original,
      sourceDigest:await digest(options.sourceStamp)});
    const inputDigest=await digest([library,pdf.key,pdf.parentID,expected,payload.sourceDigest]);
    if(find(library,payload.key))conflict();
    const {intent,receipt}=await db.begin({id,owner,kind:"mark",inputDigest,payload});
    if(receipt)conflict();
    // saveFromJSON updates an existing item by key. Recheck after the
    // journal commit, immediately before Zotero's native saveTx.
    guard(job);
    options.verify?.();
    if(find(library,payload.pdf)!==pdf || pdf.parentID!==payload.parent || find(library,intent.payload.key) ||
        JSON.stringify(previewMark(pdf,row,options))!==JSON.stringify(data))conflict();
    const item=await Zotero.Annotations.saveFromJSON(pdf,{key:intent.payload.key,...data});
    return record(intent,item);
  });

  function stickyRect(view,anchor,taken,obstacles){
    const [left,bottom,right,top]=view,boxes=[];
    for(const dy of [0,24,-24,48,-48,72,-72]){
      for(const dx of [24,48,72]){
        const x=Math.max(left,Math.min(right-22,anchor[0]-dx));
        const y=Math.max(bottom,Math.min(top-22,anchor[3]-22+dy));
        boxes.push([x,y,x+22,y+22]);
      }
    }
    const clear=(b,areas)=>!areas.some(o=>b[0]<o[2] && b[2]>o[0] && b[1]<o[3] && b[3]>o[1]);
    const free=boxes.filter(b=>clear(b,taken));
    return free.find(b=>clear(b,obstacles)) || free[0] || boxes[0];
  }
  S.eraseMark=(item,job)=>serial(item,async()=>{
    guard(job);
    const state=own.get(item);
    if(!state)conflict();
    const {intent,receipt,before}=state,db=S.store?.intents;
    if(intent){
      const saved=await db.lookup(intent.id);
      const owner=ownerOf(job,job?.kind || intent.owner.purpose);
      if(saved?.receipt?.version!==receipt.version || saved.receipt.key!==receipt.key ||
          JSON.stringify(saved.intent.owner)!==JSON.stringify(owner))conflict();
      const {library,key,pdf}=intent.payload;
      const id=intent.id+"/undo";
      const prior=find(library,key);
      if(prior){
        if(prior!==item || item.deleted || before!==stamp(item))conflict();
      }else if(!await db.lookup(id))conflict();
      const undo=await db.begin({id,kind:"erase-mark",owner:intent.owner,inputDigest:receipt.version,
        payload:{library,key,pdf,write:intent.id}});
      const current=find(library,key);
      if(!current && undo.state!=="started"){
        await db.finish(id,{key,erased:true});
        own.delete(item);
        return;
      }
      if(current!==item || undo.receipt)conflict();
    }
    guard(job);
    if(item.deleted || !item.isEditable() || !writable(item.parentItem) || before!==stamp(item))conflict();
    await item.eraseTx();
    if(intent)await db.finish(intent.id+"/undo",{key:receipt.key,erased:true});
    own.delete(item);
  });

  // Fit the summary in the page's outer gutters. Never draw over another
  // text block to force a fit. Use a native sticky note on cramped pages.
  function marginRect(view,anchor,obstacles,comment){
    const [l,b,r,t]=view;
    const widths=[96,82,70,58,46,38];
    const sides=anchor[0]-l<r-anchor[2]?[false,true]:[true,false];
    const hit=box=>obstacles.some(o=>box[0]<o[2]+2 && box[2]>o[0]-2 &&
      box[1]<o[3]+2 && box[3]>o[1]-2);
    for(const right of sides){
      for(const width of widths){
        const x=right?r-5-width:l+5;
        if(right?x<anchor[2]+3:x+width>anchor[0]-3)continue;
        const cols=Math.floor((width-6)/8);
        const lines=comment.split("\n").reduce((n,s)=>n+Math.max(1,Math.ceil([...s].length/cols)),0);
        const height=Math.ceil(lines*10.4+6);
        if(height>t-b-8)continue;
        for(const d of [0,6,-6,12,-12,18,-18,24,-24,30,-30]){
          const top=round(anchor[3]+d);
          const box=[x,top-height,x+width,top].map(round);
          if(top<=t-4 && box[1]>=b+4 && !hit(box))return {rect:box,fontSize:8};
        }
      }
    }
    return null;
  }
})(Scholar);
