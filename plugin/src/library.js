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
      if (!parent) {
        parent = new Zotero.Item("preprint");
        parent.libraryID = Zotero.Libraries.userLibraryID;
        parent.setField("title", record.title);
        parent.setField("url", "https://arxiv.org/abs/" + record.id);
        parent.setField("date", record.date);
        parent.setField("abstractNote", record.summary);
        parent.setField("repository", "arXiv");
        parent.setCreators(record.authors.map(name => Zotero.Utilities.cleanAuthor(name, "author")));
      }
      const addToFolder = collectionID && (!existing || !parent.inCollection(collectionID));
      if (addToFolder) parent.addToCollection(collectionID);
      if (!existing || addToFolder) await parent.saveTx();
      if (addOriginal) {
        const url = "https://arxiv.org/pdf/" + record.id;
        if (!Zotero.Items.get(parent.getAttachments()).some(a => !a.deleted && a.isPDFAttachment() && a.getField("url") === url)) {
          try {
            const cached=await S.arxiv.file({win,signal,ctx:{parent},update:phase},record.id,"pdf");
            const file=await Zotero.Attachments.importFromFile({parentItemID:parent.id,url,
              title:"arXiv · "+record.id,contentType:"application/pdf",file:cached});
            if(file.getField("url")!==url){file.setField("url",url);await file.saveTx();}
          } catch(e) { throw new Error("题录已保存，原文添加失败。"+e.message); }
        }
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
