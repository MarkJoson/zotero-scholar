// Host boundary for tasks that operate on PDF attachments. Neither resolution
// nor opening a reference navigates a reader, downloads a file or calls a model.
(function(S){
"use strict";
const byKey=(library,key)=>Zotero.Items.getByLibraryAndKey(library,key);
const title=paper=>paper.getField("title") || paper.key;
const pdf=item=>item && !item.deleted && item.isPDFAttachment?.();
const owner=item=>item.parentItem || (item.parentID?Zotero.Items.get(item.parentID):item);
const find=id=>S.store.taskEntry(id)?.message.study;
function open(ref){
  const {libraryID,parentKey,attachmentKey}=ref;
  const item=attachmentKey && byKey(libraryID,attachmentKey);
  const parent=pdf(item) && (parentKey?byKey(libraryID,parentKey):owner(item));
  if(!pdf(item) || item.libraryID!==libraryID || !parent || parent.deleted || parent.libraryID!==libraryID ||
      (item.parentID || item.id)!==parent.id)throw Error("目标 PDF 已移动或删除，请重新选择。");
  return {item,parent,title:title(parent)};
}

function accepted(info){
  if(!info || !info.result || info.failed || info.waitingReason==="adoption")return;
  const revision=S.revisions.adopted(info);
  if(info.revisions?.length && (!revision || revision.result!==info.result))return;
  const pdf=S.revisions.attachment(info,revision || info);
  if(pdf){
    const ref=translation(info,revision || {number:1,edition:info.edition,adopted:true,result:pdf.key});
    return {pdf,version:JSON.stringify([pdf.key,ref.edition]),ref:{...ref,followAdopted:true}};
  }
}

function translation(info,revision){
  return {libraryID:info.library,parentKey:info.parent,attachmentKey:revision.result,title:info.title || info.parent,
    taskId:info.id,version:revision.number,edition:revision.edition,adopted:!!revision.adopted,label:"中文稿 V"+revision.number};
}

function describe(parent,item,original){
  const ref={libraryID:parent.libraryID,parentKey:parent.key,attachmentKey:item.key,title:title(parent),
    label:original?"原稿":item.getField("title") || item.key};
  if(original)ref.original=true;
  return ref;
}

function versions(info){
  const rows=S.revisions.list(info);
  if(rows.length || !info.result)return rows;
  // Older tasks may only have a delivery key, with no edition file.
  return [{number:1,adopted:true,result:info.result}];
}

function current(ref){
  const info=find(ref.taskId);
  if(info?.kind!=="full" || info.library!==ref.libraryID || info.parent!==ref.parentKey)return;
  const revision=versions(info).find(r=>r.adopted);
  const item=revision && S.revisions.attachment(info,revision);
  if(item)return translation(info,revision);
}
function isCurrent(ref){
  if(!ref?.followAdopted)return true;
  const adopted=current(ref);
  return adopted?.attachmentKey===ref.attachmentKey && adopted.edition===ref.edition;
}

function resolve(ctx,session,request={},snapshot){
  const reading=snapshot || S.core.captureReadingScope({
    libraryID:ctx.libraryID || ctx.parent.libraryID,parentKey:ctx.parent?.key,attachmentKey:ctx.item?.key,
    selected:ctx.libraryID?(session.papers?.length?session.papers:S.targets(ctx)):[],
    source:ctx.selection,page:S.readingPage(ctx)
  });
  const matches=t=>t?.kind==="full" && (!request.paperKey || t.parent===request.paperKey);
  const own=session.messages.map(m=>m.study).filter(matches);
  const links=own.length?[]:S.projects.linked({ctx,session},{includeMissing:true});
  const linked=links.map(entry=>entry.message?.study).filter(matches);
  const lookup=S.core.documentLookup(request,reading,own.map(t=>t.id),linked.map(t=>t.id),links.some(l=>l.missing));
  if(lookup.kind!=="lookup")return lookup;
  const {libraryID,papers,attachmentKey,jobs}=lookup;
  const infos=new Map(),keys=new Set(papers);
  for(const id of jobs){
    // A fork is a frozen delivery receipt. Do not replace it with its
    // source task, whose adopted edition may have changed since the fork.
    const info=own.find(t=>t.id===id) || linked.find(t=>t.id===id) || S.store.taskEntry(id,ctx.key)?.message.study;
    if(info?.kind!=="full" || info.library!==libraryID)continue;
    infos.set(id,info);
    keys.add(info.parent);
  }
  if(attachmentKey){
    const item=byKey(libraryID,attachmentKey);
    if(pdf(item))keys.add(owner(item).key);
  }

  const files=[],translations=[];
  for(const key of keys){
    const parent=byKey(libraryID,key);
    if(!parent || parent.deleted || parent.libraryID!==libraryID)continue;
    const items=pdf(parent)?[parent]:parent.isRegularItem()?
      Zotero.Items.get(parent.getAttachments()).filter(item=>pdf(item) && item.parentID===parent.id):[];
    // The revision index also covers detached tasks and papers in other
    // conversations. This gives the picker labels even in a plain library chat.
    for(const {info} of S.revisions.tasks(parent))if(!infos.has(info.id))infos.set(info.id,info);
    const known=new Set(),sources=new Set();
    for(const info of infos.values()){
      if(info.parent!==key)continue;
      const rows=versions(info),originals=[];
      for(const r of rows){
        const item=items.find(f=>f.key===r.result);
        if(!item)continue;
        files.push({...translation(info,r),title:title(parent)});
        known.add(item.key);
      }
      for(const item of items){
        const source=info.arxiv?item.getField("url")==="https://arxiv.org/pdf/"+info.arxiv:info.item===item.key;
        if(source){
          sources.add(item.key);
          originals.push(item.key);
        }
      }
      translations.push({id:info.id,parentKey:key,originals,frozen:!!info.forkOwner,failed:info.failed || info.state==="stopped",
        published:rows.find(r=>r.adopted)?.result,versions:rows.map(r=>({number:r.number,published:r.result}))});
    }
    for(const item of items)if(!known.has(item.key))
      files.push(describe(parent,item,sources.has(item.key)));
  }
  return S.core.resolveDocument(lookup,files,translations);
}
S.documents={resolve,open,accepted,current,isCurrent};
})(Scholar);
