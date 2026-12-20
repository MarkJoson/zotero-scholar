const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const src=fs.readFileSync(path.join(__dirname,"..","plugin","src","catalog.js"),"utf8");
function setup(items){
  let id=0; const map=new Map();
  let rollbacks=0; const Zotero={DB:{executeTransaction:async fn=>{try{await fn()}catch(e){rollbacks++;throw e;}}},Collections:{get:()=>null},
    Items:{getByLibraryAndKey:(l,k)=>map.get(l+"/"+k)}};
  for(const o of items){
    const x={id:++id,libraryID:1,key:o.key,title:o.key,version:1,dateModified:1,deleted:false,editable:true,
      tags:new Set(o.tags||[]),cols:new Set(),fail:false,
      getField:f=>f==="title"?x.title:"",getTags:()=>[...x.tags].map(tag=>({tag})),getCollections:()=>[...x.cols],
      hasTag:t=>x.tags.has(t),inCollection:c=>x.cols.has(c),isEditable:()=>x.editable,isRegularItem:()=>true,
      addTag:t=>x.tags.add(t),removeTag:t=>x.tags.delete(t),addToCollection:c=>x.cols.add(c),
      removeFromCollection:c=>x.cols.delete(c),save(){if(x.fail)throw new Error("boom");x.version++;x.dateModified++;}};
    map.set("1/"+x.key,x);
  }
  const S={validCatalogValue:v=>typeof v==="string"&&v.trim()!==""};
  new Function("Scholar","Zotero",src)(S,Zotero); return {S,items:map,rollbacks:()=>rollbacks};
}
test("undo rolls back failed removal and skips stale approvals",async()=>{
  const {S,items,rollbacks}=setup([{key:"a",tags:["keep"]},{key:"b"},{key:"c",tags:["keep"]}]);
  const applied=await S.applyCatalog(1,{kind:"tag",value:"v",targets:[
    {key:"a",title:"a"},{key:"b",title:"b"},{key:"c",title:"c"}]});
  assert.deepEqual(applied.updated,["a","b","c"]);
  items.get("1/a").fail=true;
  items.get("1/c").tags.add("later");
  const res=await S.undoCatalog(1,applied.undo,["a","b","c"]);
  assert.equal(rollbacks(),1);
  assert.deepEqual(res.updated,["b"]);
  assert.equal(items.get("1/a").tags.has("v"),true);
  assert.equal(items.get("1/a").tags.has("keep"),true);
  assert.equal(items.get("1/b").tags.has("v"),false);
  assert.equal(items.get("1/c").tags.has("v"),true);
  assert.equal(items.get("1/c").tags.has("keep"),true);
  assert.deepEqual(res.skipped.map(s=>[s.key,s.reason]),[["a","保存失败"],["c","条目已改变"]]);
});
