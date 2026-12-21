const test=require("node:test"), assert=require("node:assert/strict");
const vm=require("node:vm"), fs=require("node:fs");
const S={},Zotero={SDT:{},Utilities:{generateObjectKey:()=>"1234ABCD"},Annotations:{}};
const marks=[];
const pdf={id:7,isPDFAttachment:()=>true,isEditable:()=>true,getAnnotations:()=>marks};
Zotero.Annotations.saveFromJSON=async (parent,data)=>{
  const item={...data,parentID:parent.id,parentItem:parent,annotationType:data.type,annotationComment:data.comment,
    annotationText:data.text,annotationPosition:JSON.stringify(data.position),
    isEditable:()=>true,eraseTx:async()=>{item.deleted=true;},getTags:()=>data.tags};
  marks.push(item);
  return item;
};
vm.runInNewContext(fs.readFileSync("plugin/src/anchors.js","utf8"),{Scholar:S,Zotero});
const json=v=>JSON.parse(JSON.stringify(v));
test.beforeEach(()=>{marks.length=0;});

const pg=(label="i")=>({viewRect:[0,0,600,800],label});
const P=(text,...runs)=>({type:"paragraph",content:[{text,anchor:{textMap:JSON.stringify(runs)}}]});
function stubReader(pages,byPage){
  const all=Object.values(byPage).flat();
  Zotero.SDT.getReader=async()=>({
    getCatalog:async()=>({pages}),
    getPageBlocks:async p=>byPage[p] || [],
    getTopLevelBlockCount:()=>all.length,
    getBlocks:async (from,to)=>all.slice(from,to+1)
  });
}

test("Zotero SDT generates stable page-scoped IDs in both whole-document and single-page mode",async()=>{
  stubReader([pg(),pg("1"),pg("2")],{
    0:[P("a b",[0,0,10,90,25,100,5,[5,5]])],
    1:[P("c d",[0,1,20,50,70,60,10,[30,10]]),P("e f",[0,1,20,20,70,30,10,[30,10]])]
  });
  const all=await S.pdfParagraphs({},pdf);
  assert.deepEqual(json(all.map(p=>[p.id,p.text,p.pageLabel])),[["p1.1","a b","i"],["p2.1","c d","1"],["p2.2","e f","1"]]);
  assert.deepEqual(await S.pdfParagraphs({},pdf,1),all.slice(1));
  assert.equal((await S.pdfParagraphs({},pdf,2)).length,0);
  await assert.rejects(S.pdfParagraphs({},pdf,-1),/页码/);
});

test("mask the discretionary hyphen but retain real line breaks in highlight geometry",async()=>{
  stubReader([pg()],{0:[P("ab cd",[1,0,10,90,25,100,5,5,5],[0,0,10,70,20,80,5,5])]});
  const [row]=await S.pdfParagraphs({},pdf);
  const item=await S.writeMark(pdf,row,{kind:"migration",text:"b c",type:"underline",tags:["证据"],comment:"译本"});
  assert.equal(item.type,"underline");
  assert.deepEqual(json(item.position.rects),[[15,90,20,100],[10,70,15,80]]);
  assert.deepEqual(json(item.tags),[{name:"证据"}]);
  await assert.rejects(S.writeMark(pdf,row,{kind:"migration",text:"b c"}),{code:"DUPLICATE"});
  await S.eraseMark(item);
  assert.equal(item.deleted,true);
  await assert.rejects(S.eraseMark(item),/保留/);
});

test("Chinese substrings use only their actual glyph rectangles, reject ambiguous and missing quotes",async()=>{
  stubReader([pg()],{0:[P("中文字段中文",[0,0,10,90,75,100,10,10,[5,10],10,10,10])]});
  const [row]=await S.pdfParagraphs({},pdf);
  for(const text of ["中文","原文"])await assert.rejects(S.writeMark(pdf,row,{kind:"migration",text}),/缺失或不唯一/);
  const item=await S.writeMark(pdf,row,{kind:"migration",text:"字段"});
  assert.deepEqual(json(item.position.rects),[[35,90,55,100]]);
  item.annotationComment="手改";
  await assert.rejects(S.eraseMark(item),/已修改/);
  assert.ok(!item.deleted);
});

test("put text in an outer margin without covering the paragraph, fall back to a sticky on cramped pages",async()=>{
  stubReader([pg(),pg("2")],{0:[P("甲乙",[0,0,80,600,260,621,90,90])],1:[P("丙丁",[0,1,15,300,584,311,280,289])]});
  const [room,narrow]=await S.pdfParagraphs({},pdf);
  const options={kind:"margin",comment:"一眼看清这段在说什么"};
  const first=await S.writeMark(pdf,room,options);
  assert.equal(first.type,"text");
  const [x,,right]=first.position.rects[0];
  assert.ok(x>=0 && right<=600 && (right<80 || x>260));
  await assert.rejects(S.writeMark(pdf,room,{...options,comment:"重复概括"}),{code:"DUPLICATE"});
  assert.equal((await S.writeMark(pdf,narrow,options)).type,"note");
  await assert.rejects(S.writeMark({...pdf,id:9},room,options),/段落无效/);
  await assert.rejects(S.writeMark(pdf,{...room},options),/段落无效/);
  await assert.rejects(S.eraseMark({...first}),/保留/);
});

test("cross-page text keeps its proper page, preformatted boxes cannot claim character precision",async()=>{
  const block=P("first next",[0,0,110,90,135,100,5,5,5,5,5],[0,1,10,730,30,740,5,5,5,5]);
  const code={type:"preformatted",content:[{text:"test()"}],anchor:{pageRects:[[1,20,120,70,130]]}};
  stubReader([pg(),pg("1")],{0:[block],1:[code]});
  const [first,next,plain]=await S.pdfParagraphs({},pdf);
  assert.equal(first.text,"first");
  assert.equal(next.text,"next");
  assert.equal(next.id,"p2.1");
  assert.equal(plain.precise,false);
  await assert.rejects(S.writeMark(pdf,plain,{kind:"migration",text:"test"}),/逐字坐标/);
});

test("closed physical page range keeps row IDs, omits neighboring pages and validates before extracting",async()=>{
  const pages=[pg("i"),pg("ii"),pg("1"),pg("2")];
  const shared=P("a b",[0,0,10,90,15,100,5],[0,1,10,90,15,100,5]);
  const blocks=[shared,P("c",[0,2,10,90,15,100,5]),P("d",[0,3,10,90,15,100,5])];
  const requested=[];
  let catalogs=0;
  Zotero.SDT.getReader=async()=>({
    getCatalog:async()=>{catalogs++;return {pages};},
    getPageBlocks:async p=>{requested.push(p);return [blocks[p-1]];}
  });
  const rows=await S.pdfParagraphs({},pdf,1,2);
  assert.deepEqual(requested,[1,2]);
  assert.equal(catalogs,1);
  assert.deepEqual(json(rows.map(r=>[r.id,r.pageLabel,r.text])),[["p2.1","ii","b"],["p3.1","1","c"]]);
  const note=await S.writeMark(pdf,rows[1],{kind:"margin",comment:"第三页"});
  assert.equal(note.position.pageIndex,2);
  await assert.rejects(S.pdfParagraphs({},pdf,2,1),/页码/);
  await assert.rejects(S.pdfParagraphs({},pdf,1,4),/1 到 4/);
  await assert.rejects(S.pdfParagraphs({},pdf,1,2,{aborted:true}),/已停止/);
  assert.deepEqual(requested,[1,2]);
});
