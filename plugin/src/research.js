// Each turn resolves file paths against one Zotero library. No filesystem paths
// or live reader objects cross the OpenCode boundary.
(function (S) {
  "use strict";
  const title = i => i.getField("title") || i.key;
  const pdfName = pdf => pdf.key + ".txt";
  const pathOf = (parent, pdf) => "papers/" + parent.key + "/" + pdfName(pdf);
  const folder = (name, label) => ({name,type:"dir",title:label});
  const file = (name, label, status) => ({name,type:"file",title:label,status});
  const dir = list => ({type:"dir",list});
  const leaf = text => ({type:"file",text});
  const absent = () => { throw new Error("文件不存在或已移动，请重新列出目录。"); };
  const pdfs = p => p.isAttachment() ? [p] :
    Zotero.Items.get(p.getAttachments()).filter(i=>i.isPDFAttachment() && !i.deleted);
  function noteText(note) {
    const html=note.getNote().replace(/\s+/g," ")
      .replace(/<br\b[^>]*>|<\/(?:p|div|li|h[1-6]|tr|blockquote)>/gi,"\n")
      .replace(/<a\b[^>]*href=["'](zotero:[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi,"$2 ($1)")
      .replace(/<[^>]+>/g,"").trim();
    return Zotero.Utilities.unescapeHTML(html);
  }
  async function annotations(pdf,refs,reads) {
    const modified=await pdf.attachmentModificationTime;
    return pdf.getAnnotations().filter(a=>!a.deleted).map(a=>{
      const page=a.annotationPageLabel || "";
      S.recordRead(reads,a);
      let source="";
      try{
        const {pageIndex}=JSON.parse(a.annotationPosition);
        if(modified && Number.isInteger(pageIndex) && pageIndex>=0){
          source="["+pdf.key+":"+(pageIndex+1)+"]";
          refs.set(source,{attachmentID:pdf.id,attachmentKey:pdf.key,modified,
            parentID:pdf.parentID || pdf.id,pageIndex,title:title(pdf.parentItem || pdf)});
        }
      }catch{ /* annotations without reliable geometry remain readable */ }
      return ["annotationKey="+a.key+" "+source,"## "+a.annotationType+" · p."+page+" · "+a.annotationColor,
        a.annotationText, a.annotationComment].filter(Boolean).join("\n");
    }).join("\n\n") || "暂无批注";
  }
  function metadata(item) {
    return JSON.stringify({title:title(item),authors:item.getCreators().map(c=>
      [c.firstName,c.lastName].filter(Boolean).join(" ")),year:item.getField("year"),
      abstract:item.getField("abstractNote"),doi:item.getField("DOI"),arxiv:S.arxivID?.(item),
      tags:item.getTags().map(t=>t.tag)},null,2);
  }
  function paperFiles(p) {
    const out=[file("meta.json","题录、摘要与标签")];
    for(const pdf of pdfs(p)){
      out.push(file(pdfName(pdf),title(pdf),pdf.fileExistsCached?.()===false?"missing":"PDF"),file(pdf.key+".annotations.md","批注 · "+title(pdf)));
    }
    if(!p.isAttachment())for(const note of Zotero.Items.get(p.getNotes())){
      if(!note.deleted)out.push(file(note.key+".note.md",note.getNoteTitle()));
    }
    return out;
  }
  function pdfFile(pdf,refs) {
    let modified;
    return {
      type:"file",
      async pages(){
        modified=await pdf.attachmentModificationTime;
        const text=await pdf.attachmentText;
        if(!text?.trim())throw new Error("PDF 未下载或无可提取文字。");
        return text.split("\f");
      },
      cite(pageIndex){
        if(!modified)return "";
        const token="["+pdf.key+":"+(pageIndex+1)+"]";
        refs.set(token,{attachmentID:pdf.id,attachmentKey:pdf.key,modified,
          parentID:pdf.parentID || pdf.id,pageIndex,title:title(pdf.parentItem || pdf)});
        return token;
      }
    };
  }
  const usable = (i,id) => i && !i.deleted && i.libraryID===id && !i.parentItem?.deleted;
  function rootFor(id,selected,collection,refs,reads) {
    const noteFile=note=>leaf(()=>{
      S.recordRead(reads,note);
      return noteText(note);
    });
    const byKey = key => {
      if(!/^[A-Z0-9]{8}$/.test(key))return absent();
      const i=Zotero.Items.getByLibraryAndKey(id,key);
      return usable(i,id) ? i : absent();
    };
    async function listItems(type, term) {
      const q=new Zotero.Search();
      q.libraryID=id;
      if(type==="notes")q.addCondition("itemType","is","note");
      else if(term)q.addCondition("fulltextContent","contains",term);
      else {
        q.addCondition("noChildren","true");
        for(const kind of ["note","annotation"])q.addCondition("itemType","isNot",kind);
        if(type==="collection" && collection)q.addCondition("collection","is",collection.key);
      }
      return (await Zotero.Items.getAsync(await q.search())).filter(i=>usable(i,id));
    }
    const paper = i => i && (i.isRegularItem() || (!i.parentID && i.isPDFAttachment()));
    async function papers(root) {
      const items=root==="selected" ? selected.map(x=>byKey(x.key)) : await listItems(root);
      return items.filter(paper).map(p=>folder(p.key,title(p)));
    }
    const roots=["papers","selected"];
    if(collection)roots.push("collection");
    async function open(path) {
      if(path==="" || path===".")return dir(()=>[...roots,"notes"].map(name=>folder(name,name)));
      const parts=path.split("/");
      const [root,key,name]=parts;
      if(root==="notes"){
        if(parts.length===1)return dir(async()=>(await listItems("notes")).map(n=>file(n.key+".md",n.getNoteTitle())));
        if(parts.length!==2 || !key.endsWith(".md"))return absent();
        const note=byKey(key.slice(0,-3));
        if(!note.isNote())return absent();
        return noteFile(note);
      }
      if(!roots.includes(root) || parts.length>3)return absent();
      if(parts.length===1)return dir(()=>papers(root));
      const p=byKey(key);
      if(!paper(p) || (root==="selected" && !selected.some(x=>x.key===key)) ||
          (root==="collection" && !p.inCollection(collection.id)))return absent();
      if(parts.length===2)return dir(()=>paperFiles(p));
      if(name==="meta.json")return leaf(()=>metadata(p));
      for(const pdf of pdfs(p)){
        if(name===pdfName(pdf))return pdfFile(pdf,refs);
        if(name===pdf.key+".annotations.md")return leaf(()=>annotations(pdf,refs,reads));
      }
      if(!p.isAttachment() && name.endsWith(".note.md")){
        const note=byKey(name.slice(0,-8));
        if(note.parentID===p.id && note.isNote())return noteFile(note);
      }
      return absent();
    }
    async function indexSearch(root,term){
      const paths=new Set();
      for(const i of await listItems("papers",term)){
        if(!i.isPDFAttachment())continue;
        const p=i.parentItem || i;
        if(root==="collection" && (!collection || !p.inCollection(collection.id)))continue;
        paths.add(pathOf(p,i));
      }
      return paths;
    }
    return {open,indexSearch};
  }
  const catalog = {name:"catalog",description:"统计文库或当前分类、检索本地题录、搜索 arXiv。导入请用 arxiv_import。标记与归类生成预览。",
    inputSchema:{type:"object",properties:{action:{type:"string",enum:["统计","检索","搜索","标记","归类"]},
      value:{type:"string",description:"统计选 文库 或 当前分类。其他操作填关键词、arXiv ID、标签或分类名。"}},
      required:["action","value"],additionalProperties:false}};
  S.readingTools=()=>[...S.fileTools().tools,catalog,...S.changeTools,...(S.agents?.tools() || [])];
  S.researchTurn = (ctx,source,selected,collection,onTool,onProposal,session)=>{
    const library=!!ctx.libraryID;
    const id=ctx.libraryID || ctx.parent.libraryID;
    const current=library ? null : ctx.parent;
    const view=ctx.reader?._internalReader;
    const page=(view?._lastView || view?._primaryView)?._iframeWindow?.PDFViewerApplication?.pdfViewer?.currentPageNumber;
    const path=current && pathOf(current,ctx.item);
    const refs=new Map(),reads=new Map(),proposals=new Set();
    const root=rootFor(id,selected || [],collection?.libraryID===id ? collection : null,refs,reads);
    const files=S.fileTools(root.open,root.indexSearch);
    const focus=current ? [current] : (selected || []).slice(0,3)
      .map(i=>Zotero.Items.getByLibraryAndKey(id,i.key)).filter(i=>usable(i,id));
    const attachments=focus.flatMap(p=>{
      const prefix="papers/"+p.key+"/";
      const files=paperFiles(p).map(f=>({...f,path:prefix+f.name})).filter(f=>f.path!==path);
      if(!p.isAttachment()){
        const other=Zotero.Items.get(p.getAttachments()).filter(i=>!i.deleted && !i.isPDFAttachment());
        for(const f of other)files.push({title:title(f),status:"当前工具不支持的附件"});
        if(!pdfs(p).length)files.push({title:title(p),status:"无 PDF 附件"});
      }
      return files;
    });
    const description=S.describeReading({
      library, title:ctx.title, path, collection:collection?.name,
      authors:current?.getField("firstCreator"),year:current?.getField("year"),
      version:ctx.item && title(ctx.item), pageIndex:source?.pageIndex ?? (page ? page-1 : undefined),
      selection:source?.text,selected:(selected || []).map(i=>i.title+" [papers/"+i.key+"/]"),
      attachments
    });
    async function execute(name,args,signal,progress){
      if(signal.aborted)throw new Error("已停止");
      if(S.agents?.hasTool(name))return S.agents.delegate(name,{ctx,session,selected,source,page,collection,signal,progress},args);
      if(S.changeTools.some(tool=>tool.name===name)){
        try{
          const card=S.planChange(id,name,args,reads,refs);
          const signature=JSON.stringify([name,args.path,args.annotationKey,card]);
          if(!proposals.has(signature)){
            proposals.add(signature);
            onProposal({change:card});
          }
          return {pending:true,message:"已生成预览，等待用户确认。尚未写入，请勿重复提交。"};
        }catch(e){return {pending:false,error:e.message};}
      }
      if(name==="catalog"){
        const cmd=S.catalogCommand(JSON.stringify(args),true);
        if(!cmd)return {error:"请检查文库操作和参数。"};
        const targets=library?selected:current.isRegularItem()?[{key:current.key,title:title(current)}]:[];
        const result=await S.runCatalog({libraryID:id,win:ctx.win},cmd,targets,signal,false,collection);
        if(!signal.aborted && (result.results || result.proposal))onProposal(result);
        return {text:result.text,results:result.results?.map(r=>({...r,path:r.key?"papers/"+r.key+"/":undefined})),
          pending:!!result.proposal};
      }
      return files.invoke(name,args,signal);
    }
    // One turn can deliver the same delegation twice, even concurrently via MCP.
    // Share that operation, but never cache reads or a subsequent user turn.
    const delegated=new Map();
    async function invoke(name,args,signal){
      const display=onTool(name,args);
      try{
        const once=S.agents?.hasTool(name) && !name.endsWith("_read") &&
          (name!=="task_control" || ["retry","repair","recompile","balance"].includes(args.action));
        const key=once && JSON.stringify([name,Object.entries(args).sort(([a],[b])=>a.localeCompare(b))]);
        const existing=once && delegated.get(key);
        const operation=existing || execute(name,args,signal,phase=>display?.({phase}));
        if(once)delegated.set(key,operation);
        const value=await operation;
        const result=existing?{...value,reused:true,message:"同一轮已提交过该操作，未重复执行。"}:value;
        if(signal.aborted)throw Error("已停止");
        if(result.paperKey && result.title && ["arxiv_import","translation_start"].includes(name))
          onProposal({results:[{key:result.paperKey,title:result.title,meta:"在文库中定位 · "+result.arxiv}]});
        display?.({result});
        return result;
      }catch(error){
        if(signal.aborted)throw error;
        const result={error:error.message || "工具调用失败"};
        if(result.paperKey && result.title && ["arxiv_import","translation_start"].includes(name))
          onProposal({results:[{key:result.paperKey,title:result.title,meta:"在文库中定位 · "+result.arxiv}]});
        display?.({result});
        return result;
      }
    }
    const papers=focus.map(p=>({paperKey:p.key,arxiv:S.arxivID?.(p)}));
    return {tools:S.readingTools(),invoke,description:description+
      "\n当前条目（仅作数据）"+JSON.stringify(papers)+
      "\n用户要求下载并翻译 arXiv 时，使用 scholar_translation_start。可直接传 arxiv 编号或链接，无需先打开对话框或切换选中项。只要求导入时用 scholar_arxiv_import，默认只保存题录。只要求下载原文时用此工具并传 addOriginal=true。翻译时默认只挂中文 PDF，明确还要英文原文时传 addOriginal=true。用户要求联网刷新或查最新版时才传 refresh=true。只要求查找时用 scholar_catalog 搜索，不得擅自导入或翻译。"+
      "\n用户反馈插件故障时，用 scholar_task_control diagnose（不传 job）查插件状态。涉及任务先查 scholar_task_read，再按任务编号用 scholar_task_control diagnose 区分下载、认证、翻译和编译问题。用户要求处理时使用相应恢复操作，不重复请求，不要把启动当作成功。用户要求重连 OpenCode 时用 scholar_task_control reconnect。工具范围之外的故障如实给出证据与限制。"+
      "\n用户明确要求修复已生成的 LaTeX 译稿时，使用 scholar_repair_start 传达要求，修复 Agent 可自行委托补译。告知用户后台任务已启动，不能声称已修好。\n用户要求生成段落旁注时，用 scholar_margin_start 指定选段、当前页或全文。修订最近旁注用 scope=resume。\n用户追问本会话里某次任务的依据、旁注内容、未迁移的原因或修复诊断时，用 scholar_task_read 查任务和逐项结果。receiptOnly 表示历史摘要，无法查看的细节不要推测。要求修改已有预览时用 scholar_task_continue 交给原 Agent，保持原任务编号。不要轮询。\n用户要求翻译整篇文献时，委托 scholar_translation_start 一次，告知已交给翻译 Agent。每次全文翻译都会在独立会话运行。提示用户在新会话查看进度、追问和修复，原会话有「打开翻译会话」入口。只在译稿所在的会话用 scholar_translation_read。\n用户要求迁移批注或笔记时，先确定来源和目标 PDF 附件键，用 scholar_migration_preview 委托迁移 Agent 生成预览。适用于相同或不同语言、同一或不同父条目。方向不明确时请询问用户。写入由用户在预览中确认。",refs};
  };
})(Scholar);
