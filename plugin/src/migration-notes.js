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

  // A copied image has a different Zotero key. Compare content, including
  // the redirected annotation metadata, without storing the image or HTML.
  async function content(body,note){
    const hashes=new Map();
    for(const image of body.querySelectorAll("img[data-attachment-key]")){
      const key=image.getAttribute("data-attachment-key");
      if(!hashes.has(key)){
        const file=S.noteWrites.find(note.libraryID,key);
        const hash=file && !file.deleted && file.parentID===note.id &&
          file.isEmbeddedImageAttachment() && await S.attachmentDigest(file);
        if(!hash)throw Error("无法核对笔记图片，请先同步。");
        hashes.set(key,hash);
      }
      image.setAttribute("data-attachment-key",hashes.get(key));
    }
    return S.noteWrites.digest([body.innerHTML,note.getTags()]);
  }
  async function slot(job,source,target,note){
    const owner={taskId:job.id,sessionId:job.thread?.id,purpose:"copy"};
    let id="copy/"+JSON.stringify([owner,job.message?.study?.startedAt,source.libraryID,source.key,target.key,note.key]);
    const db=S.store.intents;
    let entry=await db.lookup(id);
    while(entry?.receipt && (await db.lookup(id+"/undo"))?.receipt){
      id+="/next";
      entry=await db.lookup(id);
    }
    return {id,entry,owner};
  }
  async function recover(intent,receipt){
    const p=intent.payload;
    const byKey=k=>S.noteWrites.find(p.library,k);
    const note=byKey(p.note),source=byKey(p.source),target=byKey(p.target),copy=byKey(p.key);
    if(!copy || copy.parentID!==p.parent || !copy.isNote() || p.known.includes(copy.key))return;
    if(p.undo){
      if(copy.deleted)await S.noteWrites.finish(intent,{key:p.key,erased:true});
      return;
    }
    if(copy.deleted || copy.parentItem?.deleted || !source || !target || !note ||
       note.deleted || source.deleted || target.deleted || note.parentID!==source.parentID ||
       target.parentID!==p.parent || !copy.relatedItems.includes(p.note) || !copy.relatedItems.includes(p.target))return;
    const before=version(copy);
    if(await S.noteWrites.digest(version(note))!==p.sourceDigest ||
       await content(parser(copy),copy)!==p.expected)return;
    const digest=await S.noteWrites.digest(before);
    if(before!==version(copy) || receipt && (receipt.digest!==digest || receipt.key!==p.key))return;
    if(!receipt)await S.noteWrites.finish(intent,{key:p.key,digest});
    written.set(copy,{before,intent});
    return copy;
  }
  async function restore(job,card){
    if(!S.store?.intents || !job.id || job.message?.study?.forkOwner)return;
    const {entry}=await slot(job,job.ctx.item,job.target,card.note);
    if(!entry)return;
    const copy=await recover(entry.intent,entry.receipt);
    if(copy){
      card.item=copy;
      delete card.duplicate;
      delete card.reason;
    }
  }
  async function apply(card,source,target,links=new Map(),job){
    if(card.duplicate)duplicate();
    const state=previews.get(card);
    let copy,intent;
    if(S.store?.intents && job?.id && state){
      const {id,entry,owner}=await slot(job,source,target,state.note);
      if(entry){
        const saved=await recover(entry.intent,entry.receipt);
        if(saved)return saved;
        if(entry.receipt || S.noteWrites.find(target.libraryID,entry.intent.payload.key))
          throw Error("迁移副本已有变动，请核对目标笔记。");
      }
      const body=parser(state.note);
      redirectLinks(references(body,source),target,links);
      const expected=await content(body,state.note);
      intent=await begin(id,owner,entry?.intent.payload || {
        library:target.libraryID,parent:target.parentID,source:source.key,target:target.key,note:state.note.key,
        sourceDigest:await S.noteWrites.digest(state.version),expected,key:S.noteWrites.key(),
        known:children(target.parentItem).map(n=>n.key)});
      if(expected!==intent.payload.expected)throw Error("引用或图片已变化，请重新预览。");
    }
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

      copy=intent?await S.reservedItem("note",parent.libraryID,intent.payload.key):new Zotero.Item("note");
      if(!intent)copy.libraryID=parent.libraryID;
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
    const before=version(copy);
    written.set(copy,{before,intent});
    if(intent){
      try{await S.noteWrites.finish(intent,{key:copy.key,digest:await S.noteWrites.digest(before)});}
      catch{card.warning="笔记已迁移，回执写入失败，将在下次启动时核对。";}
    }
    return copy;
  }

  async function undo(note,job){
    const saved=written.get(note);
    let undo;
    if(saved?.intent){
      const {id,owner,payload}=saved.intent;
      if(owner.taskId!==job?.id || owner.sessionId!==job?.thread?.id || job.message?.study?.forkOwner)
        throw Error("仅原迁移任务可以撤销这篇笔记。");
      undo=await begin(id+"/undo",owner,{...payload,undo:true});
    }
    await Zotero.DB.executeTransaction(async()=>{
      if(!written.has(note) || note.deleted || !note.isEditable() || note.parentItem?.deleted ||
         saved.before!==version(note) ||
         S.noteHost.editing(note) || Zotero.Libraries?.get(note.libraryID)?.editable===false)
        throw new Error("笔记已改动、正在编辑或不可写，保留现有内容。");
      note.deleted=true;
      try{await note.save();}catch(error){note.deleted=false;throw error;}
    });
    written.delete(note);
    if(undo){
      try{await S.noteWrites.finish(undo,{key:note.key,erased:true});}
      catch(error){Zotero.logError?.(error);}
    }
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
  const begin=S.noteWrites.register("copy",{recover});
  S.migrationNotes={plan,apply,undo,children,read,referenced,restore};
})(Scholar);
