const test=require("node:test"),assert=require("node:assert/strict");
const vm=require("node:vm"),fs=require("node:fs");

async function setup(){
  let id=1;
  const pdf=key=>({id:id++,key,marks:[],isEditable:()=>true,isPDFAttachment:()=>true,
    getAnnotations(){return this.marks.filter(a=>!a.deleted);}});
  const src=pdf("A"),dst=pdf("B");
  const text="另一版论文中的引文",n=text.length;
  function block(x,page){
    return {type:"paragraph",content:[{text,anchor:{textMap:JSON.stringify([
      [0,page,x,500,x+n*10,510,...Array(n).fill(10)]
    ])}}]};
  }
  const S={},Zotero={Utilities:{generateObjectKey:()=>"NEW"+id++},
    SDT:{getReader:async()=>({
      getCatalog:async()=>({pages:[{viewRect:[0,0,600,800]},{viewRect:[0,0,120,800]}]}),
      getTopLevelBlockCount:()=>2,getBlocks:async()=>[block(120,0),block(12,1)]
    })},
    Annotations:{saveFromJSON:async(parent,data)=>{
      const a={key:data.key,parentID:parent.id,parentItem:parent,isEditable:()=>true,
        annotationComment:data.comment,annotationText:data.text,annotationColor:data.color,
        annotationPosition:JSON.stringify(data.position),annotationType:data.type,
        annotationPageLabel:data.pageLabel,getTags:()=>data.tags.map(t=>({tag:t.name})),
        eraseTx:async()=>{a.deleted=true;}};
      parent.marks.push(a);
      return a;
    }}};
  for(const name of ["anchors","migration-marks"])
    vm.runInNewContext(fs.readFileSync("plugin/src/"+name+".js","utf8"),{Scholar:S,Zotero});
  async function add(type,comment="研究假设"){
    return Zotero.Annotations.saveFromJSON(src,{key:"OLD"+id++,type,comment,color:"#ff5b5b",
      tags:[{name:"重点"}],text:["highlight","underline"].includes(type)?"a quote":"",
      position:{pageIndex:8,rects:[[0,0,1,1]]},pageLabel:"ix"});
  }
  const [wide,narrow]=await S.pdfParagraphs({},dst);
  const match=(source,p=wide)=>({source,p,text:"引文",method:"语义匹配",checked:true});
  return {M:S.migrationMarks,src,dst,wide,narrow,match,S,add};
}

test("highlight + underline preserve different comments on the same quote and use B's glyphs",async()=>{
  const {M,src,dst,match,S,add}=await setup();
  const h=await add("highlight"),u=await add("underline","核对模型");
  const cards=M.plan(src,dst,[match(h),match(u)]);
  assert.equal(dst.getAnnotations().length,0);
  const copy=await M.apply(cards[0],src,dst);
  const second=await M.apply(cards[1],src,dst);
  const pos=JSON.parse(copy.annotationPosition);
  assert.equal(pos.pageIndex,0);
  assert.deepEqual(pos.rects,[[190,500,210,510]]);
  assert.equal(copy.annotationPageLabel,"1");
  assert.equal(copy.annotationText,"引文");
  assert.equal(copy.annotationType,h.annotationType);
  assert.equal(copy.annotationColor,h.annotationColor);
  assert.equal(copy.annotationComment,h.annotationComment);
  assert.equal(copy.getTags()[0].tag,"重点");
  assert.equal(second.annotationType,u.annotationType);
  assert.equal(second.annotationComment,u.annotationComment);
  await S.eraseMark(copy);
  assert.deepEqual(dst.getAnnotations(),[second]);
  assert.deepEqual(src.getAnnotations(),[h,u]);
});

test("sticky notes and text annotations follow the new paragraph and avoid stacking",async()=>{
  const {M,src,dst,narrow,match,add}=await setup();
  const cards=M.plan(src,dst,[match(await add("text")),match(await add("note","问题一")),
    match(await add("note","问题二")),match(await add("text","狭窄页边"),narrow)]);
  assert.match(cards[3].warning,/便签/);
  const items=[];
  for(const c of cards)items.push(await M.apply(c,src,dst));
  assert.deepEqual(items.map(a=>a.annotationType),["text","note","note","note"]);
  const positions=items.map(a=>JSON.parse(a.annotationPosition));
  assert.deepEqual(positions[0].scholarAnchor,[120,510]);
  assert.deepEqual(positions[3].scholarAnchor,[12,510]);
  assert.notDeepEqual(positions[1].rects,positions[2].rects);
  assert.equal(items[3].annotationComment,"狭窄页边");
});

test("changes during alignment, preview or before undo never overwrite edits",async()=>{
  const {M,src,dst,match,S,add}=await setup();
  const a=await add("highlight"),before=M.snapshot([a]);
  a.annotationComment="编辑";
  assert.equal(M.plan(src,dst,[match(a)],before)[0].checked,false);
  const [card]=M.plan(src,dst,[match(a)]);
  a.annotationColor="#000000";
  await assert.rejects(M.apply(card,src,dst),/修改/);
  a.annotationColor="#ff5b5b";a.dateModified="2026-12-19";
  const copy=await M.apply(card,src,dst);
  copy.annotationComment="手工修订";
  await assert.rejects(S.eraseMark(copy),/保留/);
  assert.deepEqual(dst.getAnnotations(),[copy]);
  const [existing]=M.plan(src,dst,[{source:a,p:null}]);
  assert.equal(existing.duplicate,true);
  assert.equal(existing.checked,false);
  assert.equal(existing.existing,copy);
  await assert.rejects(M.apply(card,src,dst),e=>e.code==="DUPLICATE" && e.existing===copy);
  const [back]=M.plan(dst,src,[{source:copy}]);
  assert.equal(back.existing,a);
  copy.deleted=true;
  assert.throws(()=>M.verify(existing,src,dst),/目标批注已删除/);
});

test("legacy copies map by content and geometry while unsupported or ambiguous ranges stay unresolved",async()=>{
  const {M,src,dst,wide,match,add,S}=await setup();
  const a=await add("highlight");
  const old=await S.writeMark(dst,wide,{kind:"migration",type:"highlight",text:"引文",
    color:a.annotationColor,comment:a.annotationComment,tags:a.getTags()});
  const [repeat,missing,foreign,unsupported]=M.plan(src,dst,[match(a),{...match(a),text:"没有此引文"},
    match(a,{...wide}),match(await add("ink"))]);
  assert.equal(repeat.existing,old);
  for(const row of [missing,foreign,unsupported]){
    assert.equal(row.checked,false);
    assert.equal(row.p,null);
    assert.ok(row.reason);
  }
});
