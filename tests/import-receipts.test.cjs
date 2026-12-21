const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const record={id:"2401.16889v2",title:"Example",authors:["A. Reader"]};

function fixture(){
  const items=new Map(),f={creates:0,downloads:0,imports:0};
  const pending=kind=>[...f.entries.values()].find(e=>e.intent.kind===kind && !e.receipt);
  class Item{
    fields={};folders=new Set();attachments=[];
    getAttachments(){return this.attachments;}
    setCreators(){}
    async loadPrimaryData(){assert.ok(this.key);this.loaded=true;}
    setField(k,v){assert.ok(this.loaded);this.fields[k]=v;}
    getField(k){return this.fields[k] || "";}
    isRegularItem(){return true;}
    isEditable(){return true;}
    inCollection(id){return this.folders.has(id);}
    addToCollection(id){this.folders.add(id);}
    async saveTx(){
      assert.equal(pending("arxiv-record")?.intent.payload.parent,this.key);
      if(!this.id){this.id=++f.creates;items.set(this.key,this);f.parent=this;}
    }
  }
  const Zotero={Item,Utilities:{cleanAuthor:name=>name},
    Search:class{addCondition(){}async search(){return [...items.values()].filter(i=>i instanceof Item);}},
    Items:{getAsync:async items=>items,get:ids=>ids.map(key=>items.get(key)),getByLibraryAndKey:(_,key)=>items.get(key)},
    Libraries:{userLibraryID:1},Collections:{get:()=>({libraryID:1})},
    Attachments:{async importFromFile({parentItemID,url}){
      assert.ok(pending("arxiv-original"));
      const key="PDF"+(++f.imports);
      const pdf={key,libraryID:1,parentID:parentItemID,isPDFAttachment:()=>true,getField:()=>url,hash:"good"};
      items.set(key,pdf);f.parent.attachments.push(key);
      if(f.lost)throw Error("lost result");
      return pdf;
    }}};
  f.boot=()=>{
    const S={core:require("./core.cjs"),agents:{register(){}},arxiv:{file:async()=>{f.downloads++;return "cached.pdf";}},
      attachmentDigest:async pdf=>pdf.hash};
    require("./host-intents.cjs")(S,Zotero,f);
    for(const name of ["library","revisions"])
      new Function("Scholar","Zotero","IOUtils",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S,Zotero,{computeHexDigest:async()=>"good"});
    f.run=(original=true,folder=22)=>S.importRecord(record,f.parent,original,folder);
    f.recover=S.recoverImports;
  };
  f.pending=pending;f.boot();
  return f;
}

test("arXiv metadata commits only after a native key and exact collection are reserved",async()=>{
  const f=fixture();
  f.fail="begin";
  await assert.rejects(f.run(),/disk full/);
  assert.equal(f.creates,0);
  f.fail="finish";
  await assert.rejects(f.run(),/disk full/);
  assert.equal(f.creates,1);
  assert.equal(f.downloads,0);
  assert.equal(f.pending("arxiv-record").intent.payload.membership,22);
  f.fail=null;f.boot();
  await f.recover();
  assert.ok(!f.pending("arxiv-record"));
  await f.run(false);await f.run(false,23);
  assert.equal(f.creates,1);
  assert.deepEqual([...f.parent.folders],[22,23]);
  assert.equal(f.downloads,0);
});
test("recover an imported original by content before retrying a failed import",async()=>{
  const f=fixture();f.lost=true;
  await assert.rejects(f.run(),/lost result/);
  assert.equal(f.imports,1);
  const id=f.pending("arxiv-original").intent.id;
  f.boot();await f.recover();
  assert.equal(f.entries.get(id).receipt.proof,"reconciled");
  await f.run();
  assert.equal(f.downloads,1);assert.equal(f.imports,1);
});
test("an unreadable new attachment cannot make a second original appear on retry",async()=>{
  const f=fixture();f.lost=true;
  await assert.rejects(f.run(),/lost result/);
  f.parent.attachments.push("offline");
  f.boot();await f.recover();
  assert.ok(f.pending("arxiv-original"));
  await assert.rejects(f.run(),/无法核对/);
  assert.equal(f.downloads,1);assert.equal(f.imports,1);
});
