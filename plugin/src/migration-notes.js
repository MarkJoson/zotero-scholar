/* global Scholar, Zotero, DOMParser */
(function(S){
  "use strict";

  // Preview state belongs to this run. The copies themselves retain their
  // provenance across restarts via two native Zotero "Related" links.
  const previews=new WeakMap(), written=new WeakMap();
  const children=parent=>parent?Zotero.Items.get(parent.getNotes()).filter(n=>!n.deleted):[];
  const version=n=>JSON.stringify([n.parentID,n.getNote(),n.getTags(),n.getAttachments(),n.getRelations(),n.dateModified]);
  const parser=note=>new DOMParser().parseFromString("<!doctype html><body>"+note.getNote(),"text/html").body;
  const endpoint=pdf=>S.pdfLink(pdf,0).split("?")[0];
  const pair=(source,target)=>[source.id,source.parentID,target.id,target.parentID].join("/");
  function copied(note,source,target,candidates){
    const refers=(child,original,pdf)=>child.relatedItems.includes(original.key) && child.relatedItems.includes(pdf.key);
    return candidates.some(n=>n.id!==note.id && (refers(n,note,target) ||
      source.parentID!==target.parentID && refers(note,n,source)));
  }
  function duplicate(){
    throw Object.assign(new Error("目标条目已有这篇笔记。"),{code:"DUPLICATE"});
  }

  // Only change navigation metadata. In particular, the author's quotes,
  // bibliographic citations and Better Notes links remain as originally written.
  function references(body,source){
    const refs=[];
    const uri=Zotero.URI.getItemURI(source);
    const path=endpoint(source);
    for(const node of body.querySelectorAll("[data-annotation]")){
      const raw=node.getAttribute("data-annotation");
      let data;
      try{data=JSON.parse(raw.startsWith("{")?raw:decodeURIComponent(raw));}
      catch{refs.push({});continue;}
      if(data?.attachmentURI!==uri)continue;
      refs.push({key:data.annotationKey,redirect(target,mark,position){
        Object.assign(data,{attachmentURI:Zotero.URI.getItemURI(target),annotationKey:mark.key,
          color:mark.annotationColor,pageLabel:mark.annotationPageLabel,position});
        node.setAttribute("data-annotation",encodeURIComponent(JSON.stringify(data)));
      }});
    }
    for(const node of body.querySelectorAll("a[href]")){
      const href=node.getAttribute("href");
      if(href.split(/[?#]/)[0]!==path)continue;
      let key;
      try{key=new URL(href).searchParams.get("annotation");}catch{}
      refs.push({key,redirect(target,mark,position){
        node.setAttribute("href",S.pdfLink(target,position.pageIndex)+"&annotation="+mark.key);
      }});
    }
    return refs;
  }

  function redirectLinks(refs,target,links){
    let changed=0;
    for(const ref of refs){
      const mark=ref.key && links.get(ref.key);
      if(!mark || mark.deleted || mark.parentID!==target.id)continue;
      let pos;
      try{pos=JSON.parse(mark.annotationPosition);}catch{continue;}
      if(!Number.isSafeInteger(pos?.pageIndex) || pos.pageIndex<0)continue;
      ref.redirect(target,mark,pos);
      changed++;
    }
    return changed;
  }

  // An image key is local to its owning note. Copy each referenced file
  // exactly once, including when it appears multiple times in the document.
  async function copyImages(body,source,copy){
    const images=new Map();
    for(const img of body.querySelectorAll("img[data-attachment-key]")){
      const key=img.getAttribute("data-attachment-key");
      if(!images.has(key)){
        const attachment=Zotero.Items.getByLibraryAndKey(source.libraryID,key);
        if(!attachment || attachment.deleted || attachment.parentID!==source.id ||
            !attachment.isEmbeddedImageAttachment() || !await attachment.fileExists())
          throw new Error("笔记内嵌图片不可用，请先同步原笔记图片。");
        images.set(key,await Zotero.Attachments.copyEmbeddedImage({attachment,note:copy}));
      }
      img.setAttribute("data-attachment-key",images.get(key).key);
    }
    return images.size;
  }

  async function plan(source,target){
    const same=source.parentID===target.parentID;
    const existing=children(target.parentItem);
    return children(source.parentItem).map(note=>{
      const body=parser(note);
      const card={note,title:note.getNoteTitle() || "未命名笔记",
        original:body.textContent.replace(/\s+/g," ").trim().slice(0,240),checked:false};
      if(!target.parentItem)card.reason="独立 PDF 无父条目，无法挂载子笔记。";
      else if(copied(note,source,target,existing))card.reason="已有对应笔记，保留目标内容。";
      else if(same && !references(body,source).some(r=>r.key))card.reason="同一父条目，已共享此笔记。";
      else{
        previews.set(card,{note,pair:pair(source,target),version:version(note)});
        if(same)card.reason="已共享，可勾选另存一份指向新批注的副本。";

        return card;
      }
      card.duplicate=true;
      return card;
    });
  }

  async function apply(card,source,target,links=new Map()){
    if(card.duplicate)duplicate();
    const state=previews.get(card);
    let copy;
    await Zotero.DB.executeTransaction(async()=>{
      const note=state?.note,parent=target.parentItem;
      if(!note || state.pair!==pair(source,target) || source.deleted || source.parentItem?.deleted ||
         note.deleted || note.parentID!==source.parentID || note.libraryID!==target.libraryID ||
         state.version!==version(note))throw new Error("来源笔记已更改，请重新预览。");
      if(S.noteHost.editing(note))throw new Error("来源笔记正在编辑，请先保存并关闭编辑器。");
      if(target.deleted || !parent || parent.deleted || !parent.isEditable() ||
          Zotero.Libraries?.get(target.libraryID)?.editable===false)
        throw new Error("目标条目已移除或不可写。");
      if(copied(note,source,target,children(parent)))duplicate();

      const body=parser(note);
      const refs=references(body,source);
      const changed=redirectLinks(refs,target,links);
      const kept=refs.length-changed;
      card.warning=kept?kept+" 处引用未定位，已保留原链接。":"";
      if(source.parentID===target.parentID && !changed)
        throw new Error("笔记已共享，请先迁移其中引用的批注，再另存副本。");

      copy=new Zotero.Item("note");
      copy.libraryID=parent.libraryID;
      copy.parentID=parent.id;
      copy.setTags(note.getTags());
      copy.addRelatedItem(note);
      copy.addRelatedItem(target);
      copy.setNote(changed?body.innerHTML:note.getNote());
      await copy.save();
      if(await copyImages(body,note,copy)){
        copy.setNote(body.innerHTML);
        await copy.save();
      }
    });
    written.set(copy,version(copy));
    return copy;
  }

  async function undo(note){
    await Zotero.DB.executeTransaction(async()=>{
      if(!written.has(note) || note.deleted || !note.isEditable() || note.parentItem?.deleted ||
         written.get(note)!==version(note) ||
         S.noteHost.editing(note) || Zotero.Libraries?.get(note.libraryID)?.editable===false)
        throw new Error("笔记已改动、正在编辑或不可写，保留现有内容。");
      note.deleted=true;
      try{await note.save();}catch(error){note.deleted=false;throw error;}
    });
    written.delete(note);
  }

  function read(note){
    const body=parser(note);
    const keys=[];
    for(const node of body.querySelectorAll("[data-annotation]")){
      try{
        const raw=node.getAttribute("data-annotation");
        const data=JSON.parse(raw.startsWith("{")?raw:decodeURIComponent(raw));
        if(data.annotationKey)keys.push(data.annotationKey);
      }catch{}
    }
    return {text:body.textContent,annotationKeys:keys,tags:note.getTags().map(t=>t.tag)};
  }
  // Restored copies can still point at our annotations after the in-memory
  // handles for undoing those notes have gone away.
  function referenced(target){
    const keys=new Set();
    for(const note of children(target.parentItem)){
      if(!note.relatedItems.includes(target.key))continue;
      for(const ref of references(parser(note),target))if(ref.key)keys.add(ref.key);
    }
    return keys;
  }
  S.migrationNotes={plan,apply,undo,children,read,referenced};
})(Scholar);
