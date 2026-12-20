(function(S){
  "use strict";
  const KEY=/^[A-Z0-9]{8}$/;
  function normalize(raw) {
    if (!Array.isArray(raw)) return [];
    var seen = Object.create(null), out = [];
    raw.forEach(function (x) {
      var key = x && typeof x.key === "string" ? x.key : "";
      if (!KEY.test(key) || seen[key]) return;
      seen[key] = true;
      out.push({ key: key, title: typeof x.title === "string" ? x.title : "", noPDF: x.noPDF === true });
    });
    return out;
  }
  function refresh(ctx,entries){
    const libraryID=ctx.libraryID;
    if(!Number.isInteger(libraryID) || libraryID<=0)throw Error("请选择有效文库。");
    return entries.map(({key})=>{
      const item=Zotero.Items.getByLibraryAndKey(libraryID,key);
      if(!item || item.deleted)throw Error("文献 "+key+" 已移除，请从资料列表移除。");
      if(item.libraryID!==libraryID)throw Error("文献 "+key+" 属于其他文库。");
      if(!item.isRegularItem())throw Error("请选择文献父条目。");
      const noPDF=!Zotero.Items.get(item.getAttachments()).some(a=>!a.deleted && a.isPDFAttachment());
      return {key,title:item.getField("title") || key,noPDF};
    });
  }
  function update(ctx,session,entries){
    if(session.archived || session.status==="running")throw Error("请在空闲会话里更改资料。");
    const normalized=normalize(entries);
    if(normalized.length>50)throw Error("一次最多固定 50 篇文献。");
    // Removing one stale entry must still work if a second was also deleted.
    const retained=normalized.every(row=>session.papers?.some(p=>p.key===row.key));
    session.papers=retained && normalized.length && normalized.length<session.papers.length
      ?normalized:refresh(ctx,normalized);
    return session.papers;
  }
  S.papers={update,normalize,resolve:(ctx,session)=>refresh(ctx,normalize(session.papers))};
})(Scholar);
