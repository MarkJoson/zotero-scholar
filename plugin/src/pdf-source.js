// Source identity and page coordinates remain tied to the input file. Only the
// explicit file picker can stage local TeX. Never put its path in the task log.
(function(S){
"use strict";
async function localTex(win,parent){
  const {FilePicker}=ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs");
  const picker=new FilePicker();
  picker.init(win,"选择本地 TeX 工程或独立主文件",picker.modeOpen);
  picker.appendFilter("TeX","*.tex; *.tar; *.tar.gz; *.tgz; *.zip");
  if(await picker.show()!==picker.returnOK)return;
  const file=picker.file;
  const stat=await IOUtils.stat(file);
  if(stat.type!=="regular" || !/\.(?:tex|tar|tar\.gz|tgz|zip)$/i.test(file) || stat.size>64*1024*1024)
    throw Error("请选取 64 MiB 以内的 TeX 文件或工程压缩包。");
  const hash=await IOUtils.computeHexDigest(file,"sha256");
  const item={key:"local-"+hash};
  const dir=S.translationDirectory(parent,null,item),target=PathUtils.join(dir,"source.tar");
  await IOUtils.makeDirectory(dir,{permissions:0o700,ignoreExisting:true,createAncestors:true});
  if(!await IOUtils.exists(target))await IOUtils.copy(file,target,{noOverwrite:true});
  if(await IOUtils.computeHexDigest(target,"sha256")!==hash)throw Error("所选文件复制期间发生变化，请重新选择。");
  return {item,name:PathUtils.filename(file)};
}
function bounds(row){
  const rects=row.rects || [];
  if(!rects.length)return;
  return {left:Math.min(...rects.map(r=>r[0])),right:Math.max(...rects.map(r=>r[2])),top:Math.max(...rects.map(r=>r[3]))};
}
function orderPage(rows,view){
  if(!view || rows.length<2)return {rows,order:"原始顺序"};
  const mid=(view[0]+view[2])/2;
  const mapped=rows.map(row=>({row,...bounds(row)}));
  if(mapped.some(r=>!Number.isFinite(r.top)))return {rows,order:"原始顺序"};
  const left=r=>r.right<=mid,right=r=>r.left>=mid;
  // Only force columns when substantial text occupies both halves. Full-width
  // titles and captions separate independent bands of two-column prose.
  const wide=r=>r.right-r.left>(view[2]-view[0])*.18;
  if(!mapped.some(r=>left(r)&&wide(r)) || !mapped.some(r=>right(r)&&wide(r)))
    return {rows,order:"原始顺序"};
  const out=[],band=[];
  function flush(){
    out.push(...band.filter(left),...band.filter(right));band.length=0;
  }
  for(const row of mapped.sort((a,b)=>b.top-a.top || a.left-b.left)){
    if(left(row)||right(row))band.push(row);
    else{flush();out.push(row);}
  }
  flush();
  return {rows:out.map(r=>r.row),order:"双栏 · 先左后右"};
}
async function extract(job,file,dir){
  const info=job.message.study;
  const source=await file.getFilePathAsync();
  let rows,pages;
  try{
    const reader=file.id && await Zotero.SDT?.getReader(file.id,{isPriority:true});
    if(reader)pages=(await reader.getCatalog()).pages;
    rows=await S.pdfParagraphs(job.ctx,file);
  }
  catch(e){
    if(!file.id)throw e;
    rows=await S.pdfParagraphs(job.ctx,{getFilePathAsync:async()=>source});
    job.warning="结构化提取失败，改用 Poppler。";
  }
  if(!pages)pages=(await S.studyEngine(job,dir,"extract",{source})).pages;
  const groups=Array.from(pages,()=>[]);
  for(const row of rows)groups[row.pageIndex]?.push(row);
  const result=[],report=info.pdfPages=[];
  for(const [i,group] of groups.entries()){
    if(job.signal.aborted)throw Error("已停止");
    const view=pages[i].viewRect;
    let {rows:ordered,order}=orderPage(group,view);
    const sparse=ordered.map(r=>r.text).join("").replace(/\s/gu,"").length<12;
    let ocr;
    if(sparse && job.opts.ocr){
      job.update("本机 OCR · 第 "+(i+1)+" 页");
      const page=await S.studyEngine(job,dir,"extract",{source,page:i+1});
      ocr=page.reason || "未识别";
      if(page.text){
        ordered=[{id:"ocr"+(i+1),pageIndex:i,text:page.text,type:"ocr",precise:false}];
        order="OCR · 请核对";
      }
    }
    const visual=ordered.some(r=>/figure|table|caption/i.test(r.type) ||
      /^(?:fig(?:ure)?\.?|table|图|表)\s*[0-9IVX]+/i.test(r.text));
    const missing=!ordered.length || sparse && !ordered.some(r=>r.type==="ocr") &&
      !ordered.some(r=>/\p{L}{3}/u.test(r.text) && !/^\s*(page|p\.?|第)\s*\d+\s*页?\s*$/iu.test(r.text));
    report.push({page:i+1,order,count:ordered.length,visual,ocr,missing,sparse});
    if(!missing)result.push(...ordered);
  }
  const missing=report.filter(r=>r.missing);
  if(missing.length)job.warning=[job.warning,"原文第 "+missing.map(r=>r.page).join("、")+" 页缺少可识别正文，未翻译。"].filter(Boolean).join(" ");
  if(!result.length)throw Error(job.warning+" "+(report.find(r=>r.ocr)?.ocr || "扫描件可勾选本机 OCR 后重试。"));
  return result;
}
function original(info){
  if(info.mode==="tex" && !info.arxiv)return;
  const parent=Zotero.Items.getByLibraryAndKey(info.library,info.parent);
  if(!parent || parent.deleted)return;
  const pdf=info.arxiv?Zotero.Items.get(parent.getAttachments()).find(a=>a.getField("url")==="https://arxiv.org/pdf/"+info.arxiv):
    info.item && Zotero.Items.getByLibraryAndKey(info.library,info.item);
  if(pdf && !pdf.deleted && pdf.parentID===parent.id && pdf.isPDFAttachment?.())return pdf;
}
function viewer(reader){
  const internal=reader?._internalReader;
  return (internal?._lastView || internal?._primaryView)?._iframeWindow?.PDFViewerApplication;
}
async function compare(ctx,info,pdf,container){
  const src=original(info);
  if(!src || src.id===pdf.id)throw Error("没有匹配的同版原文附件，请先添加原文。");
  if(!info.arxiv && info.inputHash!==await IOUtils.computeHexDigest(await src.getFilePathAsync(),"sha256"))
    throw Error("原文已更改，无法按此版本对照。");
  const a=await Zotero.Reader.open(src.id);
  const b=await Zotero.Reader.open(pdf.id);
  const el=(tag,text)=>S.el(container.ownerDocument,tag,text);
  container.replaceChildren(el("small","已打开两个原生阅读标签，分别保存批注和阅读位置。"));
  const map=info.pageMap;
  if(!map?.length)return;
  const toggle=el("button","开启近似同步 · 原文翻页带动译文");
  toggle.type="button";
  let stop;
  toggle.onclick=()=>{
    if(stop){stop();return;}
    const bus=viewer(a)?.eventBus;
    if(!bus?.on || !bus.off || !b?.navigate){
      toggle.textContent="当前阅读器不支持同步，请手动翻页";return;
    }
    const follow=({pageNumber})=>{
      if(!toggle.isConnected || !viewer(b)){stop();return;}
      const pageIndex=map[pageNumber-1];
      if(Number.isInteger(pageIndex))Promise.resolve(b.navigate({pageIndex})).catch(()=>stop?.());
    };
    const observer=new ctx.win.MutationObserver(()=>{if(!toggle.isConnected)stop?.();});
    stop=()=>{
      observer.disconnect();bus.off("pagechanging",follow);
      toggle.textContent="开启近似同步 · 原文翻页带动译文";stop=null;
    };
    observer.observe(container.ownerDocument,{childList:true,subtree:true});
    bus.on("pagechanging",follow);
    toggle.textContent="关闭近似同步";
  };
  container.append(toggle);
}
S.pdfSource={localTex,orderPage,extract,original,compare};
})(Scholar);
