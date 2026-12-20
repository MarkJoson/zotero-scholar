const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const src=fs.readFileSync(path.join(__dirname,"..","plugin","src","catalog.js"),"utf8");
function setup(cols=[]){
  let id=0; const items=new Map(),collections=new Map(cols.map(c=>[c.id,c]));
  const Zotero={DB:{executeTransaction:async fn=>fn()},Collections:{get:i=>collections.get(i)},
    Items:{getByLibraryAndKey:(l,k)=>items.get(l+"/"+k),get:i=>[...items.values()].find(x=>x.id===i)}};
  const item=(o={})=>{const x={id:++id,libraryID:o.libraryID||1,key:o.key,title:o.title||o.key,version:1,dateModified:1,deleted:!!o.deleted,editable:o.editable!==false,tags:new Set(o.tags||[]),cols:new Set(o.cols||[]),saves:0,
    getField:f=>f==="title"?x.title:"",getTags(){return [...x.tags].map(tag=>({tag}))},getCollections(){return [...x.cols]},
    hasTag:t=>x.tags.has(t),inCollection:c=>x.cols.has(c),isEditable:()=>x.editable,isRegularItem:()=>true,
    addTag(t){x.tags.add(t)},removeTag(t){return x.tags.delete(t)},addToCollection(c){x.cols.add(c)},removeFromCollection(c){return x.cols.delete(c)},
    save(){x.saves++;x.version++;x.dateModified++;return Promise.resolve()}};
    items.set((o.libraryID||1)+"/"+x.key,x);return x;};
  const S={validCatalogValue:v=>typeof v==="string"&&v.trim()!==""};
  new Function("Scholar","Zotero",src)(S,Zotero);return {S,item};
}
test("mixed tag apply skips readonly/changed/deleted and preserves existing",async()=>{
  const {S,item}=setup();
  const old=item({key:"old",tags:["x"]}),ro=item({key:"ro",editable:false}),gone=item({key:"gone",deleted:true}),ch=item({key:"ch",title:"now"});
  const rows=[["old","old"],["ro","ro"],["gone","gone"],["ch","before"],["new","new"]].map(([key,title])=>({key,title}));
  item({key:"new"});
  const res=await S.applyCatalog(1,{kind:"tag",targets:rows,value:"x"});
  assert.deepEqual(res.updated,["new"]); assert.equal(old.saves,0); assert.deepEqual([...old.tags],["x"]);
  assert.equal(ro.saves+gone.saves+ch.saves,0);
  assert.equal(res.undo.libraryID,1); assert.equal(res.undo.kind,"tag"); assert.equal(res.undo.value,"x");
  assert.deepEqual(res.undo.rows.map(r=>r.key),["new"]); assert.equal(res.undo.rows[0].title,"new"); assert.ok("stamp" in res.undo.rows[0]);
  for(const k of ["ro","gone","ch"])assert.ok(res.skipped.some(s=>s.key===k&&s.title&&typeof s.reason==="string"));
});
test("undo selects only chosen keys, skips conflicts and wrong library",async()=>{
  const {S,item}=setup(),a=item({key:"a"}),b=item({key:"b"}),c=item({key:"c"});
  const res=await S.applyCatalog(1,{kind:"tag",targets:["a","b","c"].map(key=>({key,title:key})),value:"t"}),u=res.undo;
  try{const r=await S.undoCatalog(2,u,["a"]);assert.deepEqual(r.updated,[])}catch(e){assert.ok(e)}
  assert.ok(a.tags.has("t")&&a.saves===1);
  b.removeTag("t");b.addTag("t");b.save();
  const back=await S.undoCatalog(1,u,["a","b"]);
  assert.deepEqual(back.updated,["a"]);assert.ok(!a.tags.has("t")&&b.tags.has("t")&&c.tags.has("t"));
  assert.ok(back.skipped.some(s=>s.key==="b"&&s.title));assert.equal(typeof back.text,"string");
});
test("folder apply and undo conflicts preserve preexisting memberships",async()=>{
  const {S,item}=setup([{id:9,name:"项目",libraryID:1,deleted:false}]);
  const m=item({key:"m",cols:[9]}),n=item({key:"n"}),q=item({key:"q"});
  const res=await S.applyCatalog(1,{kind:"folder",folder:9,value:"项目",targets:["m","n","q"].map(key=>({key,title:key}))});
  assert.deepEqual(res.updated,["n","q"]);assert.equal(m.saves,0);assert.deepEqual([...m.cols],[9]);
  assert.equal(res.undo.kind,"folder");assert.equal(res.undo.folder,9);assert.equal(res.undo.value,"项目");assert.deepEqual(res.undo.rows.map(r=>r.key),["n","q"]);
  q.removeFromCollection(9);q.addToCollection(9);q.save();
  const back=await S.undoCatalog(1,res.undo,["n","q"]);
  assert.deepEqual(back.updated,["n"]);assert.ok(!n.cols.has(9)&&q.cols.has(9)&&m.cols.has(9));assert.ok(back.skipped.some(s=>s.key==="q"));
});
