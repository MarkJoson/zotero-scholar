const test=require("node:test"), assert=require("node:assert/strict");
const vm=require("node:vm"), fs=require("node:fs");

// Simulate the element/attribute surface used here. Real editor HTML parsing
// and the Zotero item API are exercised by the host smoke test.
class DOMParser{
  parseFromString(html){
    let content=html.split("<body>")[1];
    const body={get innerHTML(){return content;},textContent:content.replace(/<[^>]+>/g,""),
      querySelectorAll(selector){
        const attr={"[data-annotation]":"data-annotation","a[href]":"href",
          "img[data-attachment-key]":"data-attachment-key"}[selector];
        assert.ok(attr);
        return Array.from(content.matchAll(new RegExp(attr+'="([^"]*)"',"g")),([original,value])=>({
          getAttribute(name){assert.equal(name,attr);return value.replaceAll("&amp;","&");},
          setAttribute(name,next){
            assert.equal(name,attr);content=content.replace(original,attr+'="'+next.replaceAll("&","&amp;")+'"');
          }
        }));
      }};
    return {body};
  }
}

function setup(shared=false){
  let seq=1;
  const items=[],images=[],editors=[];
  const parent=()=>({id:seq++,libraryID:1,isEditable:()=>true,
    getNotes(){return items.filter(n=>n.parentID===this.id && !n.deleted).map(n=>n.id);}});
  const pdf=p=>({id:seq++,parentItem:p,parentID:p.id,libraryID:1,key:"PDF"+seq});
  const src=pdf(parent()),dst=pdf(shared?src.parentItem:parent());
  class Item{
    constructor(type){assert.equal(type,"note");this.relatedItems=[];this.tags=[];}
    async loadPrimaryData(){assert.ok(this.key);}
    isNote(){return true;}
    getNote(){return this.html;}
    setNote(html){this.html=html;}
    getNoteTitle(){return "测试";}
    getTags(){return this.tags;}
    setTags(tags){this.tags=structuredClone(tags);}
    addRelatedItem(n){this.relatedItems.push(n.key);}
    getRelations(){return {links:this.relatedItems};}
    getAttachments(){return images.filter(i=>i.parentID===this.id).map(i=>i.key);}
    isEditable(){return true;}
    async save(){
      if(!this.id){this.id=seq++;this.key ||= "NOTE"+seq;items.push(this);}
    }
  }
  const Zotero={Item,Items:{get:ids=>items.filter(i=>ids.includes(i.id)),
    getByLibraryAndKey:(_,key)=>[src,dst,...items,...images].find(i=>i.key===key)},
    URI:{getItemURI:item=>"http://zotero.org/users/1/items/"+item.key},
    DB:{executeTransaction:async fn=>{
      const before=items.length;
      try{await fn();}catch(e){items.length=before;throw e;}
    }},
    Attachments:{copyEmbeddedImage:async({attachment,note})=>{
      const image={...attachment,parentID:note.id,key:"IMAGE"+(++seq)};
      images.push(image);return image;
    }},Notes:{_editorInstances:editors}};
  async function note(html){
    const n=new Item("note");n.libraryID=1;n.parentID=src.parentID;n.setNote(html);
    n.setTags([{tag:"理论",type:0}]);await n.save();return n;
  }
  const S={pdfLink:(p,i)=>"zotero://open-pdf/library/items/"+p.key+"?page="+(i+1)};
  for(const name of ["note-receipts","changes","migration-notes"])vm.runInNewContext(fs.readFileSync("plugin/src/"+name+".js","utf8"),{Scholar:S,Zotero,DOMParser,URL});
  const links=new Map([["OLD",{key:"NEW",parentID:dst.id,annotationPosition:'{"pageIndex":8,"rects":[[1,2,4,5]]}',
    annotationColor:"#ff00ff",annotationPageLabel:"ix"}]]);
  const plan=(from=src,to=dst)=>S.migrationNotes.plan(from,to);
  const apply=c=>S.migrationNotes.apply(c,src,dst,links);
  const embedded=p=>encodeURIComponent(JSON.stringify({attachmentURI:Zotero.URI.getItemURI(p),annotationKey:"OLD",
    position:{pageIndex:3},citationItem:{locator:"iv"}}));
  return {S,src,dst,note,images,editors,links,embedded,plan,apply,referenced:S.migrationNotes.referenced,undo:S.migrationNotes.undo,link:S.pdfLink,Zotero};
}

test("跨条目保留文字、标签、Better Notes 链接，重定位批注并保留无法推断的旧页码",async()=>{
  const {src,dst,note,embedded,plan,apply,link}=setup();
  const raw='<div data-schema-version="9"><h1>假设</h1><p><b>“原文”</b><span data-annotation="'+embedded(src)+
    '">原始引语</span><a href="'+link(src,3)+'&amp;annotation=OLD">标记</a><a href="'+link(src,2)+
    '">页码</a><a href="zotero://note/u/OTHER/">参见</a></p></div>';
  const original=await note(raw),[c]=await plan();
  assert.ok(!c.checked);assert.ok(c.original.includes("原始引语"));
  const copy=await apply(c);
  assert.equal(original.getNote(),raw);assert.equal(copy.parentID,dst.parentID);
  assert.deepEqual(copy.getTags(),original.getTags());
  const html=copy.getNote();
  assert.ok(html.includes('<h1>假设</h1><p><b>“原文”</b>') && html.includes("原始引语"));
  const data=JSON.parse(decodeURIComponent(html.match(/data-annotation="([^"]+)"/)[1]));
  assert.equal(data.annotationKey,"NEW");assert.equal(data.position.pageIndex,8);
  assert.equal(data.attachmentURI.split("/").at(-1),dst.key);assert.equal(data.pageLabel,"ix");
  assert.equal(data.citationItem.locator,"iv");
  assert.ok(html.includes(link(dst,8)+"&amp;annotation=NEW"));assert.ok(html.includes(link(src,2)));
  assert.ok(html.includes("zotero://note/u/OTHER/"));assert.match(c.warning,/1 处/);
  assert.ok((await plan())[0].duplicate);
  assert.ok((await plan(dst,src))[0].duplicate);
  await assert.rejects(apply(c),{code:"DUPLICATE"});
});

test("同一父条目共享普通笔记，只允许选择另存含可重定向标记的笔记",async()=>{
  const {src,note,embedded,plan,apply,links}=setup(true);
  await note("<p>笔记</p>");await note('<span data-annotation="'+embedded(src)+'">引用</span>');
  const [plain,linked]=await plan();
  assert.ok(plain.duplicate && !plain.checked);assert.match(plain.reason,/共享/);
  assert.ok(!linked.checked && !linked.duplicate);
  await assert.rejects(apply(plain),{code:"DUPLICATE"});
  links.get("OLD").deleted=true;
  await assert.rejects(apply(linked),/请先迁移/);
  links.get("OLD").deleted=false;
  const copy=await apply(linked);
  assert.ok(copy.getNote().includes("NEW"));
});

test("其他 PDF 的同名批注不改，错目标、损坏的元数据和未匹配引用均保留",async()=>{
  const {src,dst,note,embedded,links,plan,apply}=setup();
  links.get("OLD").parentID=src.id;
  const text=[embedded(src),embedded(dst),"%"].map(d=>'<span data-annotation="'+d+'">摘录</span>').join("");
  await note(text);const [c]=await plan();
  assert.equal((await apply(c)).getNote(),text);
  assert.match(c.warning,/2 处/);
});

test("预览后来源变更或目标移动不写入，撤销不影响用户后续编辑",async()=>{
  const {dst,note,plan,apply,undo,editors}=setup();
  const n=await note("原文");const [c]=await plan();
  await assert.rejects(apply({...c}),/重新预览/);
  n.setNote("改动");await assert.rejects(apply(c),/重新预览/);
  n.setNote("原文");dst.parentID++;await assert.rejects(apply(c),/重新预览/);
  dst.parentID--;const copy=await apply(c);
  editors.push({itemID:copy.id});await assert.rejects(undo(copy),/正在编辑/);editors.pop();
  copy.setNote("手写");await assert.rejects(undo(copy),/保留/);assert.ok(!copy.deleted);
  copy.setNote("原文");await undo(copy);assert.ok(copy.deleted && !n.deleted);
  await assert.rejects(undo(copy),/保留/);
  assert.ok(!(await plan())[0].duplicate);
});

test("内嵌图片每份复制一次，图片失效则事务回滚",async()=>{
  const {note,plan,apply,images,dst}=setup();
  const n=await note('<img data-attachment-key="OLD">'.repeat(2));
  images.push({key:"OLD",parentID:n.id,isEmbeddedImageAttachment:()=>true,fileExists:async()=>false});
  const [c]=await plan();
  await assert.rejects(apply(c),/内嵌图片/);assert.equal(dst.parentItem.getNotes().length,0);
  images[0].fileExists=async()=>true;
  const copy=await apply(c);
  assert.equal(images.length,2);assert.equal(copy.getNote(),('<img data-attachment-key="'+images[1].key+'">').repeat(2));
});

test("V10 Better Notes drafts block stale copies and rollback while editors are active",async()=>{
  const f=setup();
  const source=await f.note("original"),[card]=await f.plan();
  let editing=source;
  f.Zotero.BetterNotes={api:{editor:{getEditorInstance:id=>id===editing?.id?{}:null}}};
  await assert.rejects(f.apply(card),/正在编辑/);
  assert.deepEqual(f.dst.parentItem.getNotes(),[]);
  editing=null;
  const copy=await f.apply(card);
  editing=copy;
  await assert.rejects(f.undo(copy),/正在编辑/);
  assert.ok(!copy.deleted);
  editing=null;
  await f.undo(copy);
  assert.ok(copy.deleted);
});

test("撤销批注只保护仍有迁移笔记引用的目标键，识别嵌入引文和阅读器链接",async()=>{
  const {src,dst,note,embedded,plan,apply,link,referenced,undo}=setup();
  await note('<span data-annotation="'+embedded(src)+'">引用</span><a href="'+link(dst,2)+
    '&amp;annotation=OTHER">同一目标</a><a href="'+link(src,2)+'&amp;annotation=SOURCE">源文件</a>');
  const [card]=await plan(),copy=await apply(card);
  assert.deepEqual([...referenced(dst)],["NEW","OTHER"]);
  await undo(copy);
  assert.equal(referenced(dst).size,0);
});

test("migration recovers the reserved copy and remapped links, then verifies the saved version before undo",async()=>{
  const {S,Zotero,src,dst,note,plan,links,embedded}=setup();
  const state=require("./host-intents.cjs")(S,Zotero);
  const job={id:"task",thread:{id:"session"},message:{study:{startedAt:4}},ctx:{item:src},target:dst};
  const orig=await note('<span data-annotation="'+embedded(src)+'">quote</span>');
  const [card]=await plan();
  state.fail="finish";
  const copy=await S.migrationNotes.apply(card,src,dst,links,job);
  const [entry]=state.entries.values();
  assert.equal(entry.intent.payload.key,copy.key);
  assert.ok(!entry.receipt);
  assert.ok(copy.getNote().includes("NEW"));
  state.fail=null;
  vm.runInNewContext(fs.readFileSync("plugin/src/migration-notes.js","utf8"),{Scholar:S,Zotero,DOMParser,URL});
  await S.recoverNotes();
  const [restored]=await S.migrationNotes.plan(src,dst);
  assert.ok(restored.duplicate);
  await S.migrationNotes.restore(job,restored);
  assert.equal(restored.item,copy);
  const previous=copy.getNote();
  copy.setNote("manual");
  await assert.rejects(S.migrationNotes.undo(copy,job),/已改动/);
  assert.ok(!copy.deleted);
  copy.setNote(previous);
  await S.migrationNotes.undo(copy,job);
  assert.ok(copy.deleted && !orig.deleted);
  assert.equal((await S.store.intents.pending("note")).length,0);
});
