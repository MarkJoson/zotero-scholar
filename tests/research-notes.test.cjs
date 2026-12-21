const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const code=["note-receipts","changes","research-notes"].map(name=>fs.readFileSync("plugin/src/"+name+".js","utf8")).join("\n");
// Minimal DOM for these fixtures. The Zotero host test exercises Gecko parsing.
const escape=text=>String(text).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
class Node{
  constructor(tag){this.localName=tag;this.attrs="";this.parts=[];}
  get children(){return this.parts.filter(n=>n instanceof Node);}
  get firstElementChild(){return this.children[0];}
  get textContent(){return this.parts.map(v=>v instanceof Node?v.textContent:v).join("");}
  set textContent(v){this.parts=[v];}
  get innerHTML(){return this.parts.map(n=>n instanceof Node?n.outerHTML:escape(n)).join("");}
  get outerHTML(){const t=this.localName;return "<"+t+this.attrs+">"+(t==="br"?"":this.innerHTML+"</"+t+">");}
  hasAttribute(name){return this.attrs.includes(" "+name+"=");}
  setAttribute(name,value){this.attrs+=' '+name+'="'+value+'"';}
  append(...nodes){for(const n of nodes){if(n instanceof Node)n.parent=this;this.parts.push(n);}}
  insertBefore(n,ref){n.parent=this;this.parts.splice(ref?this.parts.indexOf(ref):this.parts.length,0,n);}
  replaceWith(n){n.parent=this.parent;const {parts}=this.parent;parts.splice(parts.indexOf(this),1,n);}
  remove(){const {parts}=this.parent;parts.splice(parts.indexOf(this),1);}
}
class DOMParser{
  parseFromString(html){
    const body=new Node("body");let node=body;
    for(const m of html.replace(/^.*?<body>/,"").matchAll(/<(\/?)(\w+)([^>]*)>|([^<]+)/g)){
      if(m[4])node.append(m[4].replaceAll("&gt;",">").replaceAll("&lt;","<").replaceAll("&amp;","&"));
      else if(m[1])node=node.parent;
      else{
        const child=new Node(m[2]);child.attrs=m[3];
        node.append(child);if(m[2]!=="br")node=child;
      }
    }
    return {body,createElement:tag=>new Node(tag)};
  }
}
function fixture(){
  const ctx={libraryID:1,win:{ZoteroPane:{openNote(id){return "native "+id;}}}};
  let active,options;
  const raw='<div data-schema-version="9"><h2>实验</h2><p>推测 <em>保留</em></p><h2>实验</h2><p><a href="zotero://note/abc">原链接</a></p><h2>总结</h2><p>末段</p></div>';
  const note={libraryID:1,id:10,key:"NOTE0011",parentID:null,html:raw,isNote:()=>true,isEditable:()=>true,
    getNoteTitle:()=>"组会记录",getNote(){return this.html;},setNote(value){this.html=value;},async save(){this.count=(this.count||0)+1;}};
  const paper={libraryID:1,id:11,key:"PAPER001",isRegularItem:()=>true,getField:()=>"The first claim is documented."};
  const pdf={libraryID:1,id:12,key:"DOC00001",parentID:11,isPDFAttachment:()=>true,attachmentModificationTime:123};
  const lib={editable:true},data={},snap={id:"s1",rows:[]};
  const Zotero={Items:{getByLibraryAndKey:(id,key)=>[paper,note,pdf].find(n=>n.key===key && n.libraryID===id)},
    DB:{async executeTransaction(fn){await fn();}},Libraries:{userLibraryID:1,get:()=>lib},Notes:{_editorInstances:[]}};
  const S={lab:{data:()=>data,register:f=>active=f,open(ctx,id,args){options=args;}},
    evidence:{list:()=>[snap],noteRows:s=>s.rows},store:{touch(){}},
    pdfParagraphs:()=>[{pageIndex:2,text:"The first claim is documented."}],
    pdfLink:(item,p)=>"zotero://open-pdf/library/items/"+item.key+"?page="+(p+1)};
  new Function("Scholar","Zotero","DOMParser",code)(S,Zotero,DOMParser);
  const ref={libraryID:1,key:paper.key,attachmentKey:pdf.key,page:3,source:"pdf",quote:"The first claim",modified:123};
  function add(id,text){const row={id,title:"控制器 "+id,text,sources:[{...ref}]};snap.rows.push(row);return row;}
  const api=S.researchNotes;
  const args={note:note.key,snapshot:snap.id,section:2};
  const preview=overrides=>api.preview(ctx,{...args,...overrides});
  const apply=c=>api.apply(ctx,c),undo=c=>api.undo(ctx,c);
  return {note,ctx,lib,Zotero,pdf,S,api,add,preview,apply,undo,raw,get options(){return options;},
    invoke:action=>active.invoke(ctx,{}, {...args,action})};
}
test("duplicate sections require an explicit choice, keep markup and format only verified page links",async()=>{
  const f=fixture();
  f.add("A","<script>unsafe</script> & test");
  const sections=f.api.sections(f.ctx,f.note.key);
  assert.deepEqual(sections.map(r=>r.section),[1,2,3,0]);
  assert.notEqual(sections[0].context,sections[1].context);
  assert.throws(()=>f.preview({section:undefined}),/请选择/);
  const result=await f.invoke("preview");
  assert.equal(result.location.section,2);
  assert.equal(f.note.html,f.raw);
  await assert.rejects(f.apply(result.changes[0]),/失效/);
  const [card]=f.options.plan.changes;
  await f.apply(card);
  assert.match(f.note.html,/原链接<\/a><\/p><p><strong>控制器 A/);
  assert.match(f.note.html,/推测 <em>保留<\/em>/);
  assert.match(f.note.html,/zotero:\/\/open-pdf\/library\/items\/DOC00001\?page=3/);
  assert.match(f.note.html,/&lt;script&gt;/);
  assert.doesNotMatch(f.note.html,/<script>/);
  assert.equal(f.preview().changes.length,0);
  await f.undo(card);
  assert.equal(f.note.html,f.raw);
});
test("incremental replacement and insertion commute, unchanged rows do not duplicate, and undo restores the prior item",async()=>{
  const f=fixture();
  const a=f.add("A","result A"),b=f.add("B","result B");
  for(const c of f.preview().changes)await f.apply(c);
  assert.equal(f.preview().unchanged.length,2);
  b.text="revised B";
  f.add("C","supports A");
  const plan=f.preview();
  assert.deepEqual(plan.changes.map(c=>c.id),["B","C"]);
  assert.equal(plan.changes[0].before,"result B");
  for(const c of plan.changes)await f.apply(c);
  assert.equal(f.preview().changes.length,0);
  f.note.html=f.note.html.replace("末段","手写猜想");
  await f.undo(plan.changes[0]);
  assert.match(f.note.html,/result B/);
  assert.match(f.note.html,/手写猜想/);
  assert.match(f.note.html,/supports A/);
  assert.deepEqual(f.preview().changes.map(c=>c.id),["B"]);
});
test("simultaneous edits and undo never replace user edits, independent rows can still apply",async()=>{
  const f=fixture();
  const a=f.add("A","before A"),b=f.add("B","before B");
  for(const card of f.preview().changes)await f.apply(card);
  a.text="after A";b.text="after B";
  const [c1,c2]=f.preview().changes;
  f.note.html=f.note.html.replace("before A","my own notes");
  await assert.rejects(f.apply(c1),/已被修改/);
  await f.apply(c2);
  assert.match(f.note.html,/my own notes/);
  assert.equal(f.preview().changes[0].state,"conflict");
  f.note.html=f.note.html.replace("after B","<em>after B</em>");
  await assert.rejects(f.undo(c2),/已被修改/);
  assert.match(f.note.html,/<em>after B<\/em>/);
});
test("a moved target, changed heading, stale cursor or active Better Notes editor preserves the draft",async()=>{
  const f=fixture();
  f.add("A","draft");
  const [card]=f.preview().changes;
  f.note.html=f.note.html.replace("原链接","修改");
  await assert.rejects(f.apply(card),/插入位置/);
  f.note.html=f.raw.replace("实验","新标题");
  await assert.rejects(f.apply(card),/笔记标题/);
  f.note.html=f.raw;
  f.note.parentID=2;
  await assert.rejects(f.apply(card),/移动/);
  f.note.parentID=null;
  assert.equal(f.api.open(f.ctx,f.note.key),"native 10");
  f.Zotero.BetterNotes={hooks:{onOpenNote:id=>"BN "+id},api:{editor:{getEditorInstance:()=>({})}}};
  assert.equal(f.api.open(f.ctx,f.note.key),"BN 10");
  await assert.rejects(f.apply(card),/编辑器/);
  assert.equal(card.after,"draft");
  assert.equal(f.note.count,undefined);
});
test("stale PDF, invented pages, changed quote, wrong library and read-only targets cannot be written",async()=>{
  const f=fixture();
  const a=f.add("A","trial");
  const [card]=f.preview().changes;
  f.pdf.attachmentModificationTime++;
  await assert.rejects(f.apply(card),/来源/);
  f.pdf.attachmentModificationTime--;
  f.S.pdfParagraphs=()=>[{pageIndex:2,text:"a different result"}];
  await assert.rejects(f.apply(card),/未找到/);
  f.S.pdfParagraphs=()=>[{pageIndex:99,text:a.sources[0].quote}];
  await assert.rejects(f.apply(card),/未找到/);
  a.sources[0].source="abstract";
  const [draft]=f.preview().changes;
  f.lib.editable=false;
  assert.match(f.preview().warning,/只读/);
  await assert.rejects(f.apply(draft),/只读/);
  assert.ok(draft.links[0].href.includes("zotero://select/"));
  await assert.rejects(f.api.apply({libraryID:2},draft),/失效/);
  assert.equal(f.note.count,undefined);
});

test("V10 failed writes can retry and a native editor in a map blocks changes",async()=>{
  const f=fixture();
  f.add("A","result");
  const [card]=f.preview().changes;
  const editors=f.Zotero.Notes._editorInstances=new Map([[1,{_item:f.note}]]);
  await assert.rejects(f.apply(card),/编辑器/);
  editors.clear();
  const save=f.note.save;
  f.note.save=async()=>{throw Error("disk");};
  await assert.rejects(f.apply(card),/disk/);
  assert.equal(f.note.html,f.raw);
  f.note.save=save;
  await f.apply(card);
  assert.equal(f.note.count,1);
});

test("research section recovery commits the applied row with its receipt and never rewrites the user's note",async()=>{
  const f=fixture();
  const entry=require("./host-intents.cjs")(f.S,f.Zotero);
  f.add("claim","from a paper");
  const [card]=f.preview().changes;
  entry.fail="finish";
  await f.apply(card);
  assert.ok(card.error);
  const original=f.note.getNote(),count=f.note.count;
  f.S.lab.data("notes").entries={};
  const calls=[];
  entry.fail=null;entry.committed=(_,snapshot)=>calls.push(snapshot);
  await f.S.recoverNotes();
  assert.deepEqual(calls,[true]);
  assert.deepEqual(f.preview().unchanged,["claim"]);
  assert.equal(f.note.getNote(),original);
  assert.equal(f.note.count,count);
});
