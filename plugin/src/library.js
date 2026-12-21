(function (S) {
  "use strict";
  S.selectedCollection = win => {
    const collections=win.ZoteroPane?.getSelectedCollections?.();
    return collections?.length===1?collections[0]:null;
  };
  const escape = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/\r?\n/g, "<br>");
  S.resolveSource = (ctx, src) => {
    const item = Zotero.Items.get(src.attachmentID);
    if (!item || item.deleted || item.libraryID !== ctx.item.libraryID ||
        item.key !== src.attachmentKey || (item.parentID || item.id) !== ctx.parent.id)
      throw new Error("原附件已删除或移动。仍可在会话中查看摘录。");
    return item;
  };
  S.resolveCitation=async(ctx,ref)=>{
    const pdf=Zotero.Items.get(ref.attachmentID);
    if(!pdf || pdf.deleted || pdf.parentItem?.deleted || pdf.key!==ref.attachmentKey ||
        pdf.libraryID!==(ctx.libraryID || ctx.parent.libraryID) ||
        (pdf.parentID || pdf.id)!==ref.parentID || !Number.isSafeInteger(ref.pageIndex) ||
        ref.pageIndex<0 || !ref.modified || await pdf.attachmentModificationTime!==ref.modified)
      throw new Error("引用的 PDF 已变更，请重新查阅。");
    return pdf;
  };
  S.pdfLink=(item,pageIndex)=>{
    const base=item.libraryID===Zotero.Libraries.userLibraryID ? "library" :
      "groups/"+Zotero.Libraries.get(item.libraryID).groupID;
    return "zotero://open-pdf/"+base+"/items/"+item.key+"?page="+(pageIndex+1);
  };
  function link(item,pageIndex,label){
    return '<a href="'+S.pdfLink(item,pageIndex)+'">'+
      escape(label)+' · 第 '+(pageIndex+1)+' 页</a>';
  }
  S.noteHTML = async (ctx, message) => {
    let html = "<h2>Scholar · 阅读笔记</h2><p>";
    for(const part of message.text.split(/(\[[A-Z0-9]{8}:\d+\])/)){
      const ref=message.citations && Object.hasOwn(message.citations,part) && message.citations[part];
      if(!ref){html+=escape(part);continue;}
      const item=await S.resolveCitation(ctx,ref);
      html+=link(item,ref.pageIndex,ref.title);
    }
    html+="</p>";
    const src = message.source;
    if (src) {
      const item = S.resolveSource(ctx, src);
      html+="<blockquote>"+escape(src.text)+"</blockquote><p>"+link(item,src.pageIndex,ctx.title)+"</p>";
    }
    return html;
  };
  S.parseArxiv = input => {
    const id = input.trim().replace(/^arxiv:\s*/i, "")
      .replace(/^https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\//i, "")
      .replace(/[?#].*$/, "").replace(/\.pdf$/i, "");
    if (!/^(?:\d{4}\.\d{4,5}|[a-zA-Z][\w.-]*\/\d{7})(?:v[1-9]\d*)?$/.test(id)) throw new Error("请输入 arXiv ID 或 arxiv.org 论文链接。");
    return id;
  };
  const baseID = id => id.replace(/v\d+$/, "");
  S.parseAtom = (xml, requested) => {
    if (/<!DOCTYPE/i.test(xml)) throw new Error("无效的题录");
    const entry = new DOMParser().parseFromString(xml, "application/xml").querySelector("entry");
    if (!entry) throw new Error("未找到此版本，请核对 arXiv ID。");
    const row=S.atomEntry(entry);
    if (requested !== row.id && requested !== baseID(row.id)) throw new Error("返回的论文或版本与请求不符。");
    return row;
  };
  S.atomEntry=entry=>{
    const field = name => entry.querySelector(name)?.textContent.trim().replace(/\s+/g," ") || "";
    const id = S.parseArxiv(field("id"));
    return { id, title: field("title"), date: field("published").slice(0,10), summary: field("summary"),
      authors: Array.from(entry.querySelectorAll("author > name"), n => n.textContent.trim()) };
  };
  async function match(id) {
    const search = new Zotero.Search();
    search.libraryID = Zotero.Libraries.userLibraryID;
    search.addCondition("joinMode", "any");
    search.addCondition("url","contains","arxiv.org/abs/" + baseID(id));
    search.addCondition("url","contains","arxiv.org/pdf/" + baseID(id));
    search.addCondition("DOI","is","10.48550/arXiv." + baseID(id));
    const items = await Zotero.Items.getAsync(await search.search());
    const hits = items.filter(i => {
      if (!i.isRegularItem() || i.deleted) return false;
      if (i.getField("DOI").toLowerCase() === "10.48550/arxiv." + baseID(id).toLowerCase()) return true;
      try { return baseID(S.parseArxiv(i.getField("url"))) === baseID(id); }
      catch { return false; }
    });
    if (hits.length > 1) throw new Error("已有多个相同 arXiv ID 的条目，请先在文库中核对重复项。");
    return hits[0];
  }
  S.importDestinations=(libraryID=Zotero.Libraries.userLibraryID)=>{
    const root=Zotero.Libraries.get(libraryID).name;
    const options=[{id:0,path:root}];
    const paths=new Map();
    for(const c of Zotero.Collections.getByLibrary(libraryID,true)){
      if(c.deleted)continue;
      const path=(paths.get(c.parentID) || root)+" / "+c.name;
      paths.set(c.id,path);
      options.push({id:c.id,path,name:c.name});
    }
    return options;
  };
  // Assigning a key makes a new Zotero item lazy, even for a reserved key.
  // Load it before setting fields, and never write through a key collision.
  S.reservedItem=async(type,libraryID,key)=>{
    const item=new Zotero.Item(type);
    item.libraryID=libraryID;
    item.key=key;
    await item.loadPrimaryData();
    if(item.id)throw Error("预留的条目编号已存在，请重新核对。");
    return item;
  };
  const byKey=(library,key)=>Zotero.Items.getByLibraryAndKey(library,key);
  async function recordIntent(kind,id,payload){
    const inputDigest=await S.studyAPI.fingerprint(Zotero.getMainWindow(),JSON.stringify(payload));
    const {intent}=await S.store.intents.begin({id,kind,owner:{purpose:"arxiv"},inputDigest,payload});
    return intent;
  }
  async function acknowledge(intent,parent){
    const p=intent.payload;
    if(!parent || parent.deleted || parent.key!==p.parent || parent.libraryID!==p.library ||
       p.created && parent.getField("url")!=="https://arxiv.org/abs/"+p.arxiv ||
       p.membership && !parent.inCollection(p.membership))return;
    await S.store.intents.finish(intent.id,{key:p.parent,created:p.created,added:p.membership});
  }
  async function reconcileOriginal(intent,parent,retrying){
    const p=intent.payload;
    if(!parent || parent.deleted)return;
    const result=await S.revisions.resolveDelivery(parent,{edition:p.edition},p);
    if(result.kind==="verified"){
      await S.store.intents.finish(intent.id,{key:result.pdf.key,sha256:p.sha256,proof:"reconciled"});
      return result.pdf;
    }
    if(retrying && result.kind!=="absent")
      throw Error(result.kind==="ambiguous"?"新增附件中有多个相同的原文，请核对后重试。":"原文附件暂时无法核对，请同步后重试。");
  }
  S.recoverImports=async()=>{
    const db=S.store.intents;
    if(!db)return;
    for(const kind of ["arxiv-record","arxiv-original"]){
      for(const intent of await db.pending(kind)){
        const {library,parent}=intent.payload;
        try{
          const item=byKey(library,parent);
          if(kind==="arxiv-record")await acknowledge(intent,item);
          else await reconcileOriginal(intent,item,false);
        }catch(error){Zotero.logError?.(error);}
      }
    }
  };
  async function original(parent,arxiv,win,phase,signal){
    const url="https://arxiv.org/pdf/"+arxiv;
    const db=S.store.intents,library=parent.libraryID,edition="original/"+arxiv;
    let id="arxiv-original/"+library+"/"+parent.key+"/"+arxiv;
    let entry=await db.lookup(id);
    while(entry?.receipt){
      const pdf=byKey(library,entry.receipt.key);
      if(pdf && !pdf.deleted && pdf.parentID===parent.id && pdf.isPDFAttachment()){
        if(await S.attachmentDigest(pdf)===entry.receipt.sha256)return;
        throw Error("原文附件已变化或暂时无法读取，请核对后再添加。");
      }
      id+="/next";
      entry=await db.lookup(id);
    }
    if(entry && await reconcileOriginal(entry.intent,parent,true))return;
    if(S.revisions.inventory(parent).some(a=>a.isPDFAttachment() && a.getField("url")===url))return;
    const file=await S.arxiv.file({win,signal,ctx:{parent},update:phase},arxiv,"pdf");
    const sha256=await IOUtils.computeHexDigest(file,"sha256");
    if(entry && entry.intent.payload.sha256!==sha256)throw Error("本地原文已变更，请核对缓存。");
    const intent=entry?.intent || await recordIntent("arxiv-original",id,{
      parent:parent.key,library,edition,sha256,known:S.revisions.inventory(parent).map(a=>a.key)});
    if(signal?.aborted || parent.deleted)throw Error("已停止");
    const pdf=await Zotero.Attachments.importFromFile({parentItemID:parent.id,url,
      title:"arXiv · "+arxiv,contentType:"application/pdf",file});
    if(pdf.getField("url")!==url){pdf.setField("url",url);await pdf.saveTx();}
    if(pdf.parentID!==parent.id || await S.attachmentDigest(pdf)!==sha256)
      throw Error("已添加的原文附件暂时无法核对，请同步后再试。");
    await db.finish(intent.id,{key:pdf.key,sha256,proof:"imported"});
  }
  const pending = new Set();
  S.importRecord = async (record, existing, addOriginal, collectionID = null, win = Zotero.getMainWindow(), phase = ()=>{}, signal) => {
    const key = baseID(record.id);
    if (pending.has(key)) throw new Error("这篇论文正在导入。");
    pending.add(key);
    try {
      let parent = await match(record.id);
      if(signal?.aborted)throw Error("已停止");
      if (existing?.id !== parent?.id || (parent && (!parent.isEditable() || parent.deleted)))
        throw new Error("目标条目有变动或只读，请重新查找。");
      if (collectionID) {
        const collection = Zotero.Collections.get(collectionID);
        if (!collection || collection.deleted || collection.libraryID !== Zotero.Libraries.userLibraryID)
          throw new Error("所选分类已不可用，请重新选择保存位置。");
      }
      const db=S.store.intents;
      const addToFolder=collectionID && (!existing || !parent.inCollection(collectionID));
      let intent;
      if(!parent || addToFolder){
        const library=Zotero.Libraries.userLibraryID;
        const membership=addToFolder?collectionID:null;
        const prior=(await db.pending("arxiv-record")).find(({payload:p})=>
          p.arxiv===record.id && p.library===library && p.membership===membership &&
          (parent?p.parent===parent.key:p.created && !byKey(library,p.parent)));
        intent=prior || await recordIntent("arxiv-record","arxiv-record/"+Zotero.Utilities.randomString(18),{
          library,parent:parent?.key || Zotero.Utilities.generateObjectKey(),arxiv:record.id,created:!existing,membership});
      }
      if (!parent) {
        parent=await S.reservedItem("preprint",Zotero.Libraries.userLibraryID,intent.payload.parent);
        parent.setField("title", record.title);
        parent.setField("url", "https://arxiv.org/abs/" + record.id);
        parent.setField("date", record.date);
        parent.setField("abstractNote", record.summary);
        parent.setField("repository", "arXiv");
        parent.setCreators(record.authors.map(name => Zotero.Utilities.cleanAuthor(name, "author")));
      }
      if (addToFolder) parent.addToCollection(collectionID);
      if(intent){
        await parent.saveTx();
        await acknowledge(intent,parent);
      }
      if(addOriginal){
        try{await original(parent,record.id,win,phase,signal);}
        catch(e){throw Error("题录已保存，原文添加失败。"+e.message);}
      }
      return parent;
    } finally { pending.delete(key); }
  };
  S.resolveArxivRecord=async(win,input,signal,refresh=false,phase=()=>{})=>{
    const id=S.parseArxiv(input);
    phase("查询 arXiv · 检查本地缓存");
    const existing=await match(id);
    if(signal?.aborted)throw Error("已停止");
    const known=existing && S.arxivID(existing);
    if(!refresh && known && /v\d+$/.test(known) && (known===id || baseID(known)===id)){
      const record={id:known,title:existing.getField("title"),authors:existing.getCreators().map(c=>
        [c.firstName,c.lastName].filter(Boolean).join(" "))};
      return {record,existing};
    }
    const record=await S.arxiv.record(win,id,signal,refresh,phase);
    return {record,existing};
  };
})(Scholar);
