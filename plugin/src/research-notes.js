// A research row owns exactly one generated paragraph in a chosen Zotero
// section. Never merge a user's edits by replacing the whole saved note.
(function(S){
"use strict";
const lib=ctx=>ctx.libraryID || ctx.parent.libraryID;
const journal=()=>S.lab.data("notes").entries ||= {};
const cards=new WeakMap();
const ensure=(ok,error)=>{if(!ok)throw Error(error);};
const tidy=s=>String(s || "").replace(/\s+/gu," ").trim();
const conflict="这一段已被修改、移动或复制，已保留现有内容。请核对新预览。";
function item(ctx,key){
  const value=Zotero.Items.getByLibraryAndKey(lib(ctx),key);
  ensure(value && value.key===key && value.libraryID===lib(ctx) && !value.deleted && !value.parentItem?.deleted,
    "当前文库找不到该条目，可能已被移除。");
  return value;
}
function target(ctx,key){
  const note=item(ctx,key);
  ensure(note.isNote(),"请选择 Zotero 笔记。");
  return note;
}
async function list(ctx){
  const q=new Zotero.Search();
  q.libraryID=lib(ctx);
  q.addCondition("itemType","is","note");
  const notes=await Zotero.Items.getAsync(await q.search());
  return notes.filter(n=>n && n.libraryID===lib(ctx) && n.isNote() && !n.deleted && !n.parentItem?.deleted)
    .map(n=>({key:n.key,title:n.getNoteTitle() || n.key}));
}
const heading=node=>/^h[1-6]$/i.test(node.localName);
function parse(html){
  const doc=new DOMParser().parseFromString("<!doctype html><body>"+html,"text/html");
  const body=doc.body;
  const root=body.children.length===1 && body.firstElementChild.hasAttribute("data-schema-version")?body.firstElementChild:body;
  const kids=Array.from(root.children);
  const headings=kids.filter(heading);
  const outline=JSON.stringify(headings.map(h=>[h.localName,h.outerHTML]));
  const sections=headings.map((h,i)=>{
    const next=kids[kids.indexOf(h)+1];
    return {section:i+1,title:tidy(h.textContent),context:next?tidy(next.textContent).slice(0,65):""};
  });
  sections.push({section:0,title:"笔记末尾",context:""});
  return {doc,body,root,kids,headings,outline,sections};
}
function sections(ctx,note){return parse(target(ctx,note).getNote()).sections;}
function region(tree,section){
  const {kids,headings}=tree;
  const label=tree.sections.find(r=>r.section===section);
  ensure(label,"请选择笔记的目标标题，或明确选择文末。");
  if(!section)return {label,start:0,end:kids.length};
  const h=headings[section-1],start=kids.indexOf(h)+1;
  const end=kids.findIndex((n,i)=>i>=start && heading(n) && n.localName<=h.localName);
  return {label,start,end:end<0?kids.length:end};
}
const linkBase=libraryID=>libraryID===Zotero.Libraries.userLibraryID?"library":"groups/"+Zotero.Libraries.get(libraryID).groupID;
function render(doc,row){
  const p=doc.createElement("p"),title=doc.createElement("strong");
  title.textContent=row.title;
  p.append(title);
  for(const line of row.text.split("\n"))p.append(doc.createElement("br"),line);
  const links=new Map();
  for(const src of row.sources){
    const label=src.source==="abstract"?"题录摘要":"第 "+src.page+" 页";
    const href=src.source==="abstract"?"zotero://select/"+linkBase(src.libraryID)+"/items/"+src.key:
      S.pdfLink({libraryID:src.libraryID,key:src.attachmentKey},src.page-1);
    links.set(href,label);
  }
  p.append(doc.createElement("br"));
  for(const [href,label] of links){
    const a=doc.createElement("a");
    a.setAttribute("href",href);
    a.textContent=label;
    p.append(" ",a);
  }
  return {paragraph:p,links:Array.from(links,([href,label])=>({href,label}))};
}
async function verify(ctx,row){
  const checked=new Map();
  for(const ref of row.sources){
    ensure(ref.libraryID===lib(ctx),"来源不属于当前文库。");
    const paper=item(ctx,ref.key);
    ensure(paper.isRegularItem(),"原文献已变化。");
    if(ref.source==="abstract"){
      ensure(tidy(paper.getField("abstractNote")).includes(ref.quote),"原摘要已变化，请更新证据。");
      continue;
    }
    const pdf=item(ctx,ref.attachmentKey);
    ensure(ref.source==="pdf" && pdf.isPDFAttachment() && pdf.parentID===paper.id && ref.modified &&
      await pdf.attachmentModificationTime===ref.modified && Number.isSafeInteger(ref.page) && ref.page>0,"PDF 来源已更换或移动，请更新证据。");
    const key=pdf.key+"/"+ref.page;
    if(!checked.has(key))checked.set(key,await S.pdfParagraphs(ctx,pdf,ref.page-1));
    ensure(checked.get(key).some(p=>p.pageIndex===ref.page-1 && tidy(p.text).includes(ref.quote)) &&
      await pdf.attachmentModificationTime===ref.modified,"原页未找到摘录，请更新证据。");
  }
}
function availability(note){
  if(!Zotero.Libraries.get(note.libraryID)?.editable || !note.isEditable())return "只读笔记，可复制草稿和来源。";
  if(S.noteHost.editing(note))
    return "编辑器仍在打开，请先保存并关闭目标笔记。";
  return "";
}
// Compare exact serialized nodes. A text match alone would miss a new link,
// manual emphasis, or a changed annotation embedded in the paragraph.
function matches(tree,html){
  return tree.kids.filter(k=>k.outerHTML===html);
}
function unique(tree,bounds,html){
  const found=matches(tree,html);
  const index=tree.kids.indexOf(found[0]);
  ensure(found.length===1 && index>=bounds.start && index<bounds.end,conflict);
  return found[0];
}
function anchor(tree,bounds,ignore){
  const outline=tree.headings[bounds.label.section-1];
  const neighbors=tree.kids.slice(bounds.start,bounds.end).map(k=>
    ignore.has(k.outerHTML)?ignore.get(k.outerHTML):k.outerHTML).filter(Boolean);
  return JSON.stringify([outline?.outerHTML,neighbors.at(-1),tree.kids[bounds.end]?.outerHTML]);
}
function preview(ctx,{snapshot,note,section}){
  const snap=S.evidence.list(ctx).find(entry=>entry.id===snapshot);
  ensure(snap,"找不到当前文库的证据表。");
  const n=target(ctx,note);
  const tree=parse(n.getNote()),bounds=region(tree,section);
  const changes=[],unchanged=[];
  const batch=new Map();
  for(const row of S.evidence.noteRows(snap)){
    const {paragraph,links}=render(tree.doc,row);
    const after=paragraph.outerHTML;
    const slot=[lib(ctx),note,row.id].join("/");
    const prior=journal()[slot];
    const before=prior?.html;
    const card={id:row.id,title:row.title,section,before:prior?.text || "",after:row.text,
      links,beforeLinks:prior?.links || [],state:"pending",snapshot};
    try{
      if(prior){
        ensure(prior.section===section && prior.outline===tree.outline,"这条证据已写入其他位置，或目标标题已变动。请核对原笔记。");
        unique(tree,bounds,before);
        if(before===after && prior.version===JSON.stringify(row.sources)){
          unchanged.push(row.id);
          continue;
        }
      }
      if(before!==after)ensure(!matches(tree,after).length,"已有同内容的段落，请核对后处理。");
      cards.set(card,{library:lib(ctx),note,parent:n.parentID,section,outline:tree.outline,
        anchor:anchor(tree,bounds,batch),row,slot,prior,after,batch,snapshot,links});
    }catch(e){card.state="conflict";card.error=e.message;}
    changes.push(card);
  }
  return {snapshot,note,title:n.getNoteTitle(),location:bounds.label,changes,unchanged,warning:availability(n)};
}
// Keep the expected paragraph and its inverse, never the rest of the note.
// Several accepted edits may have touched other sections before a restart.
async function recover(intent){
  const p=intent.payload,n=S.noteWrites.find(p.library,p.key);
  if(!n || n.deleted || n.parentItem?.deleted || n.parentID!==p.parent || !n.isNote())return;
  const current=journal()[p.slot] || null;
  if(![p.before,p.after].some(slot=>JSON.stringify(slot)===JSON.stringify(current)))return;
  const html=n.getNote(),tree=parse(html);
  if(tree.outline!==p.outline)return;
  if(p.after)unique(tree,region(tree,p.section),p.after.html);
  if(p.before && p.before.html!==p.after?.html && matches(tree,p.before.html).length)return;
  const digest=await S.noteWrites.digest(html);
  if(n.getNote()!==html)return;
  if(p.after)journal()[p.slot]=p.after;
  else delete journal()[p.slot];
  await S.noteWrites.finish(intent,{key:p.key,digest});
}
async function decide(ctx,card,undo){
  const entry=cards.get(card);
  ensure(entry && entry.library===lib(ctx) && card.state===(undo?"applied":"pending"),"预览已失效，请重新生成。");
  const {row,prior,slot,batch,section,after}=entry;
  const expected=undo?entry.written:prior;
  const previous=card.state;
  card.state="saving";
  try{
    if(!undo)await verify(ctx,row);
    const next=undo?prior:{section,outline:entry.outline,snapshot:entry.snapshot,
      text:row.text,html:after,links:entry.links,version:JSON.stringify(row.sources)};
    let intent;
    if(S.store.intents){
      entry.id ||= "section/"+S.noteWrites.next();
      intent=await begin(entry.id+(undo?"/undo":""),{},
        {library:entry.library,key:entry.note,parent:entry.parent,slot,section,outline:entry.outline,
          before:expected || null,after:next || null});
    }
    await Zotero.DB.executeTransaction(async()=>{
      const n=target(ctx,entry.note);
      const warning=availability(n);
      ensure(!warning,warning);
      ensure(n.parentID===entry.parent && journal()[slot]===expected,conflict);
      const tree=parse(n.getNote());
      ensure(tree.outline===entry.outline,"笔记标题或顺序已变更，请重新选择位置。");
      const bounds=region(tree,section);
      if(undo){
        const current=unique(tree,bounds,after);
        if(prior){
          const old=parse(prior.html).kids[0];
          ensure(old?.localName==="p" && old.outerHTML===prior.html,conflict);
          current.replaceWith(old);
        }else current.remove();
      }else{
        const next=render(tree.doc,row).paragraph;
        ensure(next.outerHTML===after,"来源已变化，请重新预览。");
        if(prior?.html!==after)ensure(!matches(tree,after).length,conflict);
        if(prior)unique(tree,bounds,prior.html).replaceWith(next);
        else{
          ensure(anchor(tree,bounds,batch)===entry.anchor,"插入位置有新修改，请重新预览。");
          tree.root.insertBefore(next,tree.kids[bounds.end] || null);
        }
      }
      const before=n.getNote(),nextHTML=tree.body.innerHTML;
      n.setNote(nextHTML);
      try{await n.save();}
      catch(error){
        if(n.getNote()===nextHTML)n.setNote(before);
        throw error;
      }
    });
    if(undo){
      if(prior)journal()[slot]=prior;
      else delete journal()[slot];
      batch.delete(after);
    }else{
      batch.set(after,prior?.html);
      entry.written=journal()[slot]=next;
    }
    card.state=undo?"undone":"applied";
    if(intent){
      try{
        const digest=await S.noteWrites.digest(target(ctx,entry.note).getNote());
        await S.noteWrites.finish(intent,{key:entry.note,digest});
      }catch{
        S.store.touch();
        card.error="已保存，回执写入失败，将在下次启动时核对。";
      }
    }else S.store.touch();
  }catch(error){
    card.state=previous;
    throw error;
  }
}
const apply=(ctx,card)=>decide(ctx,card,false);
const undo=(ctx,card)=>decide(ctx,card,true);
function open(ctx,key){
  const note=target(ctx,key);
  return S.noteHost.open(ctx,note);
}
async function invoke(ctx,session,args,workspace={}){
  const {action,note,snapshot,section}=args;
  if(action==="list")return {notes:await list(ctx)};
  if(action==="sections")return {sections:sections(ctx,note)};
  if(action==="open"){await open(ctx,note);return {opened:true};}
  if(action==="preview"){
    const plan=preview(ctx,{snapshot,note,section});
    if(workspace.signal?.aborted)throw Error("已停止。");
    S.lab.open(ctx,"notes",{snapshot,note,section,plan});
    return JSON.parse(JSON.stringify(plan));
  }
  throw Error("请选择笔记操作。");
}
function mount({ctx,root,el,button,options={}}){
  const evidence=el("select"),notes=el("select"),locations=el("select"),result=el("div"),status=el("small");
  let dead=false;
  const select=(node,label)=>{
    node.setAttribute("aria-label",label);
    node.style.width="100%";
    option(node,label,"");
  };
  function option(node,label,value){
    const item=el("option","",label);
    item.value=value;node.append(item);
  }
  const copy=card=>Zotero.Utilities.Internal.copyTextToClipboard([card.title,card.after,...card.links.map(l=>l.label+" "+l.href)].join("\n"));
  function display(plan){
    result.replaceChildren();
    const location=plan.location;
    result.append(el("strong","",plan.title+" · "+(location.section?"第 "+location.section+" 个标题 · ":"")+location.title));
    if(plan.warning)result.append(el("p","",plan.warning));
    if(!plan.changes.length)result.append(el("p","",plan.unchanged.length?"已有内容无需更新。":"本表暂无可核实的证据。"));
    for(const card of plan.changes){
      const row=el("div","zs-lab-card");
      row.style.whiteSpace="pre-wrap";
      row.append(el("strong","",(card.before?"更新":"新增")+" · "+card.title));
      if(card.before){
        const details=el("details");
        details.append(el("summary","","之前的内容"),el("div","",card.before),el("small","",card.beforeLinks.map(l=>l.label).join(" · ")));
        row.append(details);
      }
      row.append(el("div","",card.after),el("small","",card.links.map(l=>l.label).join(" · ")));
      const controls=el("div","zs-lab-row"),message=el("small","",card.error || "");
      const action=button("采用本条",async()=>{
        action.disabled=true;
        message.textContent="正在核对目标…";
        try{
          if(card.state==="pending")await apply(ctx,card);
          else await undo(ctx,card);
          action.textContent="撤销本条";
          action.hidden=card.state==="undone";
          message.textContent=card.state==="applied"?"已保存":"已撤销";
        }catch(e){message.textContent=e.message;}
        finally{action.disabled=false;}
      });
      action.hidden=card.state==="conflict";
      controls.append(action,button("复制含来源",()=>copy(card)));
      row.append(controls,message);
      result.append(row);
    }
  }
  select(evidence,"选择证据表");
  for(const snap of S.evidence.list(ctx))option(evidence,snap.question+" · "+new Date(snap.created).toLocaleString(),snap.id);
  evidence.value=options.snapshot || "";
  select(notes,"选择目标笔记");
  function positions(){
    locations.replaceChildren();select(locations,"选择写入位置");
    if(notes.value)for(const s of sections(ctx,notes.value))option(locations,
      s.section?s.section+" · "+s.title+"　"+s.context:s.title,String(s.section));
    result.replaceChildren();
  }
  notes.onchange=positions;
  evidence.onchange=locations.onchange=()=>result.replaceChildren();
  positions();
  status.textContent="正在读取笔记…";
  list(ctx).then(items=>{
    if(dead)return;
    for(const note of items)option(notes,note.title+" · "+note.key,note.key);
    notes.value=options.note || "";
    positions();
    status.textContent=Zotero.BetterNotes?.hooks?.onOpenNote?"可在 Better Notes 中编辑与组织。":"Better Notes 未启用，使用 Zotero 原生笔记。";
    if(options.plan){
      locations.value=String(options.section);
      display(options.plan);
    }
  }).catch(e=>{status.textContent=e.message;});
  const prepare=button("预览差异",()=>{
    ensure(locations.value!=="","请选择目标位置。");
    display(preview(ctx,{snapshot:evidence.value,note:notes.value,section:Number(locations.value)}));
  });
  root.append(evidence,notes,locations,prepare,button("打开笔记",()=>open(ctx,notes.value)),status,result);
  return {destroy(){dead=true;}};
}
const begin=S.noteWrites.register("section",{recover});
S.researchNotes={list,sections,preview,apply,undo,open};
const str={type:"string"};
S.lab.register({id:"notes",title:"研究笔记",icon:"note",mount,invoke,tools:[{
  name:"research_notes",description:"把 evidence 证据表逐篇写入研究笔记。list 列笔记，sections 传 note 键查看标题序号与上下文。preview 传 snapshot、note 和 section，生成差异供用户逐条采用，不自动写入。重复标题需用户明确位置，0 为明确选择笔记末尾。open 用 Better Notes 或原生编辑器打开。",
  inputSchema:{type:"object",properties:{action:{type:"string",enum:["list","sections","preview","open"]},
    snapshot:str,note:str,section:{type:"integer",minimum:0}},additionalProperties:false,required:["action"]}
}]});
})(Scholar);
