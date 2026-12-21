(function(S){
  "use strict";
  function validateEdit(a) {
    const allowed = ['action', 'path', 'heading', 'before', 'text'];
    if (!a || typeof a !== 'object' || Array.isArray(a)) throw new Error('参数必须是对象');
    for (const k of Object.keys(a)) {
      if (!allowed.includes(k)) throw new Error('存在不支持的字段');
    }
    const { action, path, heading, before, text } = a;
    if (!['create', 'insert', 'replace'].includes(action)) {
      throw new Error('action 必须是 create、insert 或 replace');
    }
    if (typeof path !== 'string' || !path) throw new Error('path 必须是非空字符串');

    if (action === 'create') {
      if (!(path === 'notes/' || /^papers\/[A-Z0-9]{8}\/?$/.test(path))) {
        throw new Error('create 的 path 必须是 notes/ 或 papers/KEY');
      }
      if (heading !== undefined) throw new Error('仅 insert 允许 heading');
      if (before !== undefined) throw new Error('create 不允许 before');
    } else {
      const n = path.match(/^notes\/([A-Z0-9]{8})\.md$/);
      const p = path.match(/^papers\/([A-Z0-9]{8})\/([A-Z0-9]{8})\.note\.md$/);
      if (!n && !p) throw new Error('path 格式无效');
      if (heading !== undefined) {
        if (action !== 'insert') throw new Error('仅 insert 允许 heading');
        if (typeof heading !== 'string' || !heading.trim()) {
          throw new Error('heading 必须是非空字符串');
        }
      }
      if (action === 'replace') {
        if (typeof before !== 'string' || !before.trim()) {
          throw new Error('replace 需要非空的 before');
        }
      } else if (before !== undefined) {
        throw new Error('仅 replace 接受 before');
      }
    }

    if (
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > 8000 ||
      text.includes('\0')
    ) {
      throw new Error('text 必须是非空白字符串，长度 1-8000，且不含空字符');
    }

    return {
      action,
      path,
      text,
      ...(heading !== undefined ? { heading } : {}),
      ...(before !== undefined ? { before } : {})
    };
  }

  function insertAtHeading(root, heading, fragment) {
    const want = norm(heading || "");
    if (!want) {
      root.appendChild(fragment);
      return;
    }
    const isH = el => /^H[1-6]$/.test(el.tagName);
    const kids = Array.from(root.children);
    const hits = kids.filter(el => isH(el) && norm(el.textContent) === want);
    if (!hits.length) throw new Error(`未找到标题：“${want}”`);
    if (hits.length > 1) throw new Error(`标题“${want}”不唯一，匹配到 ${hits.length} 个`);
    const h = hits[0];
    const level = Number(h.tagName[1]);
    const ref = kids.slice(kids.indexOf(h) + 1)
      .find(el => isH(el) && Number(el.tagName[1]) <= level);
    root.insertBefore(fragment, ref || null);
  }

  S.validateEdit=validateEdit;
  const str={type:"string"};
  S.changeTools=[
    {name:"propose_note",description:"Prepare one reviewable note change. create at papers/KEY/ or notes/. For insert or replace first read the note file in this turn. Insert after a unique section (heading without #), or append when omitted. Replace exactly one whole plain paragraph (before). text accepts # headings, - lists and verified PDF markers. Never report a proposal as saved.",
      inputSchema:{type:"object",properties:{action:{type:"string",enum:["create","insert","replace"]},
        path:str,heading:str,before:str,text:str},required:["action","path","text"],additionalProperties:false}},
    {name:"propose_comment",description:"Propose a new comment on one existing PDF annotation. First read its .annotations.md in this turn. Use its annotationKey. Only the comment changes.",
      inputSchema:{type:"object",properties:{annotationKey:str,text:str},required:["annotationKey","text"],additionalProperties:false}}
  ];

  // Only live cards can authorize a write. Serialized history and forks contain
  // display data, never an executable snapshot or the rest of a private note.
  const live=new WeakMap();
  const norm=s=>s.replace(/\s+/g," ").trim();
  const actionLabels={create:"新建笔记",insert:"插入笔记",replace:"改写段落",comment:"修改批注评论"};
  const requireState=(ok,msg)=>{if(!ok)throw new Error(msg);};
  function lookup(libraryID,key) {
    const item=Zotero.Items.getByLibraryAndKey(libraryID,key);
    requireState(item && item.key===key && item.libraryID===libraryID && !item.deleted && !item.parentItem?.deleted,
      "目标已移除或不在当前文库。");
    return item;
  }
  const snapshot=item=>item.isAnnotation() ?
    JSON.stringify([item.annotationComment,item.annotationText,item.annotationPosition]) : item.getNote();
  function contentHTML(html,edit,refs) {
    // Parse the existing note in an inert document. Generated content is always
    // text, apart from the structural elements and verified page links below.
    const doc=new DOMParser().parseFromString("<!doctype html><body>"+html,"text/html");
    const body=doc.body;
    const root=body.children.length===1 && body.firstElementChild.hasAttribute("data-schema-version")
      ? body.firstElementChild : body;
    const fragment=doc.createDocumentFragment();
    let list=null;
    for(const line of edit.text.split(/\r?\n/)){
      if(!line.trim()){list=null;continue;}
      const heading=line.match(/^(#{1,4})\s+/);
      const bullet=/^[-*]\s+/.test(line);
      const block=doc.createElement(heading?"h"+heading[1].length:bullet?"li":"p");
      if(bullet){
        if(!list){list=doc.createElement("ul");fragment.append(list);}
        list.append(block);
      }else{list=null;fragment.append(block);}
      for(const part of line.replace(/^(?:#{1,4}|[-*])\s+/,"").split(/(\[[A-Z0-9]{8}:\d+\])/)){
        if(!/^\[[A-Z0-9]{8}:\d+\]$/.test(part)){block.append(part);continue;}
        const ref=refs.get(part);
        requireState(ref,"引用页码未经核对，请先读取 PDF 或批注。");
        const pdf=lookup(ref.libraryID,ref.attachmentKey);
        const anchor=doc.createElement("a");
        anchor.setAttribute("href",S.pdfLink(pdf,ref.pageIndex));
        anchor.textContent=ref.title+" · 第 "+(ref.pageIndex+1)+" 页";
        block.append(anchor);
      }
    }
    if(edit.action==="replace"){
      const hits=Array.from(root.children).filter(el=>el.localName==="p" && norm(el.textContent)===norm(edit.before));
      requireState(hits.length===1 && !hits[0].childElementCount && !hits[0].attributes.length,
        "请指定唯一的纯文本段落。含链接、公式、格式的段落可在所在章节另行插入。");
      hits[0].replaceWith(fragment);
    }else insertAtHeading(root,edit.heading,fragment);
    return body.innerHTML;
  }

  const titleOfPDF=pdf=>(pdf.parentItem || pdf).getField("title") || pdf.key;
  S.planChange=(libraryID,name,args,reads,refs)=>{
    const comment=name==="propose_comment";
    let edit,target,parent,base,after,location;
    const sources=new Map();
    if(comment){
      requireState(/^[A-Z0-9]{8}$/.test(args.annotationKey) && typeof args.text==="string" &&
        args.text.trim() && args.text.length<=8000 && !args.text.includes("\0"),"批注编号或评论内容无效。");
      target=lookup(libraryID,args.annotationKey);
      requireState(target.isAnnotation(),"请指定 PDF 批注。");
      parent=target.parentItem;
      const page=target.annotationPageLabel;
      location="第 "+page+" 页 · "+(target.annotationText || "批注").slice(0,90);
      edit={action:"comment",text:args.text,before:target.annotationComment || ""};
      after=edit.text;
    }else{
      edit=validateEdit(args);
      const parts=edit.path.split("/");
      if(parts[0]==="papers"){
        parent=lookup(libraryID,parts[1]);
        requireState(parent.isRegularItem(),"需要一个文献父条目。");
      }
      if(edit.action!=="create"){
        target=lookup(libraryID,parts.at(-1).split(".")[0]);
        requireState(target.isNote() && (!parent || target.parentID===parent.id),"笔记与目标文献不一致。");
        parent=target.parentItem;
      }
      location=edit.action==="insert" ? (edit.heading?"章节 · "+edit.heading:"笔记末尾") :
        edit.action==="replace"?"替换原段落":parent?"子笔记":"独立笔记";
      for(const [token,ref] of refs)if(edit.text.includes(token))sources.set(token,{...ref,libraryID});
    }
    if(target){
      base=snapshot(target);
      requireState(reads.get(target.key)===base,"请先用 read 重新读取目标文件，再按当前内容提出修改。");
    }
    if(!comment)after=contentHTML(base || "",edit,sources);
    requireState(after && after!==(comment?edit.before:base),"内容没有变化。");
    const title=comment ? titleOfPDF(parent) :
      target?.getNoteTitle() || parent?.getField("title") || "当前文库";
    const card={action:edit.action,label:actionLabels[edit.action],title,location,
      before:edit.before || "",text:edit.text,status:"pending",
      sources:[...sources].map(([token,r])=>({token,label:r.title+" · 第 "+(r.pageIndex+1)+" 页"}))};
    live.set(card,{libraryID,key:target?.key,parentID:parent?.id || null,base,after,sources,comment,
      create:!target,originalTitle:title});
    return card;
  };
  // A saved reply is a normal, reversible child-note edit. Use the reader
  // serializer here to retain the selection and the verified PDF links.
  S.prepareReplyNote=async(ctx,message)=>{
    const {parent,item}=ctx;
    requireState(item.parentID && item.parentID===parent.id,"请先为独立 PDF 建立父条目。");
    const title=parent.getField("title");
    const sources=new Map(Object.entries(message.citations || {}).map(([key,ref])=>[key,{...ref,libraryID:parent.libraryID}]));
    const card={action:"create",label:"保存为子笔记",title,location:message.source?"附选段 · 第 "+(message.source.pageIndex+1)+" 页":"保留原文链接",
      text:message.text,status:"pending",reply:true,sources:[...sources].map(([token,r])=>({token,label:r.title+" · 第 "+(r.pageIndex+1)+" 页"}))};
    live.set(card,{libraryID:parent.libraryID,parentID:parent.id,create:true,originalTitle:title,sources,
      after:await S.noteHTML(ctx,message),checkSource:()=>{if(message.source)S.resolveSource(ctx,message.source);}});
    return card;
  };
  S.recordRead=(reads,item)=>reads.set(item.key,snapshot(item));
  // Legacy create receipts are read only. New receipts are restored below.
  function ownerOf(card){
    return S.store?.allSessions?.().find(s=>s.messages.some(m=>m.changes?.includes(card)));
  }
  function recover(card){
    if(card?.status!=="applied" || !card.receipt || card.receipt.startsWith("edit/") || !S.store?.research)return;
    const receipt=S.store.research("noteReceipts")[card.receipt];
    if(!receipt?.owner || receipt.key!==card.key || ownerOf(card)?.id!==receipt.owner)return;
    live.set(card,{...receipt,create:true});
  }
  S.changeAvailable=card=>{
    if(!live.has(card))recover(card);
    return live.has(card);
  };
  function editing(note){
    const editor=Zotero.BetterNotes?.api?.editor?.getEditorInstance?.(note.id);
    const instances=Zotero.Notes?._editorInstances;
    const native=instances?.values?Array.from(instances.values()):[];
    return !!editor || native.some(e=>(e?.itemID===note.id || e?._item?.id===note.id) && !e._readOnly);
  }
  function openNote(ctx,item){
    if(Zotero.BetterNotes?.hooks?.onOpenNote)return Zotero.BetterNotes.hooks.onOpenNote(item.id,"tab",{forceTakeover:true});
    return (ctx.win || Zotero.getMainWindow()).ZoteroPane.openNote(item.id);
  }
  S.noteHost={editing,open:openNote};


  function writable(item){
    requireState(item.isEditable() && !item.deleted && !item.parentItem?.deleted,"目标已不可写。");
    if(!item.isNote())return;
    requireState(!editing(item),"请先关闭这篇笔记的编辑器，再重试。草稿已保留。");
  }
  const version=item=>JSON.stringify([snapshot(item),item.getTags(),item.getCollections(),item.getRelations(),item.dateModified]);
  // Save only the replaced span for undo, not an unrelated private note.
  function inverse(before,after){
    let start=0,end=0;
    while(start<before.length && before[start]===after[start])start++;
    while(end<Math.min(before.length,after.length)-start && before.at(-1-end)===after.at(-1-end))end++;
    return {start,end,text:before.slice(start,before.length-end)};
  }
  function original(value,patch){
    return value.slice(0,patch.start)+patch.text+value.slice(value.length-patch.end);
  }
  async function prepare(card,state,undo){
    const w=S.noteWrites;
    if(!S.store?.intents)return;
    const owner=ownerOf(card);
    if(!card.receipt){
      card.receipt="edit/"+w.next();
      if(owner){S.store.touch();await S.store.flush();}
    }
    const id=card.receipt+(undo?"/undo":"");
    const current=await S.store.intents.lookup(id);
    if(current)return current.intent;
    const {libraryID,parentID,create,comment,base,after}=state;
    const key=state.key || w.key();
    const parent=create && parentID && Zotero.Items.get(parentID);
    const before=undo?state.digest:!create?await w.digest(base):null;
    const expected=undo?(create?null:base):comment?JSON.stringify([after,...JSON.parse(base).slice(1)]):after;
    return w.begin(id,"change",{sessionId:owner?.id},{libraryID,parentID,key,create,comment:!!comment,undo,
      before,expected:undo && state.patch?state.before:await w.digest(expected),receipt:card.receipt,
      known:create && parent && !undo?parent.getNotes().map(id=>Zotero.Items.get(id).key):undefined,
      patch:!create && !undo?inverse(base,expected):undefined});
  }
  function findCard(intent){
    const owner=S.store.allSessions().find(s=>s.id===intent.owner.sessionId);
    return owner?.messages.flatMap(m=>m.changes || []).find(c=>c.receipt===intent.payload.receipt);
  }
  function attach(card,payload,receipt){
    card.key=payload.key;
    card.status=payload.undo?"undone":"applied";
    card.error="";
    if(payload.undo){live.delete(card);return;}
    live.set(card,{...payload,digest:receipt.digest});
  }
  S.restoreNoteChanges=async()=>{
    for(const session of S.store.allSessions())for(const m of session.messages)for(const card of m.changes || []){
      if(!card.receipt?.startsWith("edit/") || live.has(card) || card.status==="undone")continue;
      const entry=await S.store.intents.lookup(card.receipt);
      if(entry?.intent.owner.sessionId!==session.id)continue;
      if(entry?.receipt && !(await S.store.intents.lookup(card.receipt+"/undo"))?.receipt)
        attach(card,entry.intent.payload,entry.receipt);
      else if(card.status==="saving"){
        card.status="interrupted";
        card.error="上次写入未确认，请重新读取笔记后核对。";
      }
    }
  };
  async function reconcile(intent,card){
    const p=intent.payload;
    const item=S.noteWrites.find(p.libraryID,p.key);
    if(!item || item.key!==p.key || item.libraryID!==p.libraryID || (item.parentID || null)!==p.parentID ||
       p.known?.includes(item.key) || item.parentItem?.deleted || !(p.comment?item.isAnnotation():item.isNote()))return;
    const removed=p.undo && p.create;
    if(!!item.deleted!==removed)return;
    const before=version(item);
    if(!removed && await S.noteWrites.digest(snapshot(item))!==p.expected)return;
    const digest=await S.studyAPI.fingerprint(Zotero.getMainWindow() || globalThis,before);
    if(before!==version(item))return;
    const receipt={key:item.key,digest};
    if(card)attach(card,p,receipt);
    await S.noteWrites.finish(intent,receipt);
    return true;
  }
  S.recoverNoteChange=intent=>reconcile(intent,findCard(intent));
  async function commit(state,undo,ctx,intent){
    const {libraryID,parentID,create,comment}=state;
    if(!undo)for(const ref of state.sources.values())await S.resolveCitation({libraryID},ref);
    let item;
    await Zotero.DB.executeTransaction(async()=>{
      requireState(Zotero.Libraries.get(libraryID)?.editable,"当前文库只读。");
      if(create && !undo){
        state.checkSource?.();
        if(parentID){
          const parent=Zotero.Items.get(parentID);
          requireState(parent?.libraryID===libraryID && parent.isRegularItem() &&
            parent.getField("title")===state.originalTitle,"父条目已变更。");
          writable(parent);
          for(const id of parent.getNotes()){
            const existing=Zotero.Items.get(id);
            requireState(!existing || existing.deleted || existing.getNote()!==state.after,
              "目标文献已有相同内容的子笔记，请先核对。");
          }
        }
        item=new Zotero.Item("note");
        item.libraryID=libraryID;
        if(intent)item.key=intent.payload.key;
        if(parentID)item.parentID=parentID;
      }else{
        item=lookup(libraryID,state.key);
        requireState((item.parentID || null)===parentID && (comment?item.isAnnotation():item.isNote()),"目标已移动。");
        writable(item);
        if(undo && state.digest){
          const before=version(item);
          requireState(await S.studyAPI.fingerprint(ctx.win,before)===state.digest && version(item)===before,
            "目标已有新修改，已保留手动编辑。");
          writable(item);
        }else requireState(undo ? version(item)===state.written : snapshot(item)===state.base,
          "目标已有新修改，已保留手动编辑。请让 Agent 重新读取。");
      }
      if(undo && state.patch){
        state.base=original(snapshot(item),state.patch);
        requireState(await S.noteWrites.digest(state.base)===state.before,"原始内容无法核对，已保留当前内容。");
      }
      if(undo && create)item.deleted=true;
      else if(comment)item.annotationComment=undo?JSON.parse(state.base)[0] || "":state.after;
      else item.setNote(undo?state.base:state.after);
      await item.save();
      if(!undo)state.written=version(item);
    });
    state.key=item.key;
    return item;
  }
  S.decideChange=async(ctx,card,action,refresh)=>{
    if(!S.changeAvailable(card))return;
    const state=live.get(card);
    if(!state || state.libraryID!==(ctx.libraryID || ctx.parent.libraryID))return;
    if(action==="dismiss" && card.status==="pending"){
      card.status="dismissed";live.delete(card);refresh();return;
    }
    if(action==="open" && card.status==="applied"){
      const item=lookup(state.libraryID,state.key);
      if(state.comment){
        const position=JSON.parse(item.annotationPosition);
        return Zotero.Reader.open(item.parentID,{pageIndex:position.pageIndex,annotationID:item.key});
      }
      return openNote(ctx,item);
    }
    const undo=action==="undo";
    if(!(undo && card.status==="applied" || action==="apply" && card.status==="pending"))return;
    const previous=card.status;
    let committed=false;
    card.status="saving";card.error="";refresh();
    try{
      const intent=await prepare(card,state,undo);
      if(intent && await reconcile(intent,card))return;
      const item=await commit(state,undo,ctx,intent);
      committed=true;
      card.key=item.key;
      card.status=undo?"undone":"applied";
      if(undo){
        live.delete(card);
        if(card.receipt && !card.receipt.startsWith("edit/"))delete S.store.research("noteReceipts")[card.receipt];
      }
      if(intent){
        if(!undo)state.digest=await S.studyAPI.fingerprint(ctx.win || Zotero.getMainWindow(),state.written);
        await S.noteWrites.finish(intent,{key:item.key,digest:undo?null:state.digest});
      }
      if(!undo && card.reply && card.autoOpen){
        try{await S.decideChange(ctx,card,"open",refresh);}
        catch{card.error="已保存，未能打开编辑器。可在下方重新打开。";}
      }
    }catch(error){
      if(!committed)card.status=previous;
      card.error=committed?"已保存，回执写入失败，将在下次启动时核对。":error.message || "保存失败，请核对笔记。";
    }finally{refresh();}
  };
})(Scholar);
