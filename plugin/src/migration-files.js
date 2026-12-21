// A migration is always bound to two attachment identities in one library.
// Parent items, selection order and titles are lookup hints, never write targets.
(function(S){
"use strict";
const library=ctx=>ctx.libraryID || ctx.parent.libraryID;
const valid=(id,p)=>p && p.libraryID===id && !p.deleted && !p.parentItem?.deleted;
const title=p=>p?.getField("title") || "";
const keyOf=s=>typeof s==="string" && /^(?:(?:papers|selected|collection)\/[a-z0-9]{8}\/)?([a-z0-9]{8})(?:\.txt)?$/i.exec(s)?.[1].toUpperCase();
function pdfs(id,items){
  const result=new Map();
  for(const item of items){
    if(!valid(id,item))continue;
    const files=item.isRegularItem()?Zotero.Items.get(item.getAttachments()):[item];
    for(const pdf of files)if(valid(id,pdf) && pdf.isPDFAttachment())result.set(pdf.key,pdf);
  }
  return [...result.values()];
}
function selection(ctx){
  const id=library(ctx),list=ctx.win.ZoteroPane.getSelectedItems();
  const selected=pdfs(id,list);
  const choices=pdfs(id,[ctx.item,ctx.parent,...selected,...selected.map(p=>p.parentItem)]);
  return {selected,choices};
}
function describe(pdf){
  return [...new Set([title(pdf.parentItem),title(pdf),pdf.attachmentFilename,pdf.key].filter(Boolean))].join(" · ");
}
function label(pdf){return (title(pdf) || pdf.attachmentFilename || "PDF")+" ["+pdf.key+"]";}
const norm=s=>(s || "").normalize("NFKC").replace(/\s+/gu,"").toLowerCase();
async function search(id,query,choices=[]){
  const key=keyOf(query);
  if(key){
    const found=pdfs(id,[Zotero.Items.getByLibraryAndKey(id,key)]);
    if(found.length)return found;
  }
  if(!query)return choices;
  const q=new Zotero.Search();
  q.libraryID=id;
  q.addCondition("title","contains",query);
  const hits=await q.search();
  const matches=pdfs(id,[...choices,...await Zotero.Items.getAsync(hits)]);
  const values=p=>[title(p),title(p.parentItem),p.attachmentFilename].filter(Boolean).map(norm);
  const term=norm(query);
  const exact=matches.filter(p=>values(p).includes(term));
  return exact.length?exact:matches.filter(p=>values(p).some(t=>t.includes(term)));
}
function parse(input){
  // Keep the complete request for the agent, stripping instructions only from the lookup.
  const text=input.trim().split(/[，。；\n](?![^《》]*》)/u)[0].replace(/[。！!]+$/u,"");
  const pair=text.match(/^(.*?)\s*(?:->|→|=>)\s*(.+)$/u)
    || text.match(/^(?:请|帮我|请帮我)?\s*(?:把|将|从)?\s*(.+?)\s*(?:的)?(?:批注|笔记|高亮|旁注|注释)[、，,\s和及与等批注笔记高亮旁下划线]*(?:迁移|转移|复制|同步)(?:到|至|给)\s*(.+)$/u)
    || text.match(/^(.+?)\s*(?:迁移到|到|至)\s*(.+)$/u)
    || text.match(/^(\S+)\s+(\S+)$/u);
  const clean=s=>s.trim().replace(/(?:这篇)?(?:文章|文献|论文)\s*$/u,"").trim().replace(/^[《“「"](.+)[》”」"]$/u,"$1");
  return pair?[clean(pair[1]),clean(pair[2])]:["",clean(text)];
}
async function resolve(ctx,input){
  const [from,to]=parse(input),{selected,choices}=selection(ctx);
  async function lookup(ref,defaultPDF){
    if(!ref || /^(当前|当前PDF|这篇|这份)$/i.test(ref))return defaultPDF?[defaultPDF]:[];
    if(/^(A|B|第一篇|第二篇|第一份|第二份)$/i.test(ref)){
      const list=selected.length===2?selected:choices;
      if(list.length===2)return [list[/^(A|第一篇|第一份)$/i.test(ref)?0:1]];
      return [];
    }
    return search(library(ctx),ref,choices);
  }
  const a=await lookup(from,ctx.item || selected[0]);
  const b=await lookup(to,selected[1]);
  const source=a.length===1?a[0]:null,target=b.length===1?b[0]:null;
  return {source,target,choices:pdfs(library(ctx),[...a,...b,...choices]),from,to,
    ready:!!(input && source && target && source.id!==target.id)};
}
function pair(ctx,a,b){
  const libraryID=library(ctx);
  const bind=(name,value)=>{
    const attachmentKey=keyOf(value);
    const parentKey=/^(?:papers|selected|collection)\/([a-z0-9]{8})\//i.exec(value)?.[1].toUpperCase();
    try{return S.documents.open({libraryID,attachmentKey,parentKey}).item;}
    catch{throw Error(name+" PDF 不存在、已移动或不在当前文库，请重新选择。");}
  };
  const source=bind("来源",a),target=bind("目标",b);
  if(source.id===target.id)throw Error("请选择同一文库中两份不同的 PDF 附件。");
  return {source,target};
}
S.migrationFiles={library,selection,describe,label,search,parse,resolve,pair};
})(Scholar);
