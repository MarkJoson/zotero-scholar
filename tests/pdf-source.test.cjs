"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
function fixture(){
  const S={},files=new Map();
  const source={id:1,key:"PDF00001",getFilePathAsync:async()=>"/file.pdf",isPDFAttachment:()=>true,parentID:3};
  const parent={id:3,key:"PARENT01"};
  const pages=Array.from({length:3},()=>({viewRect:[0,0,600,800]}));
  const Zotero={SDT:{getReader:async()=>({getCatalog:async()=>({pages})})},
    Items:{getByLibraryAndKey:(_,key)=>key===source.key?source:parent}};
  const io={stat:async()=>({type:"regular",size:42}),exists:p=>files.has(p),copy:(a,b)=>files.set(b,a),
    makeDirectory(){},computeHexDigest:async()=>"a".repeat(64)};
  const chrome={importESModule:()=>({FilePicker:class{file="/private/demo.zip";init(){}appendFilter(){}show(){return 1;}returnOK=1;}})};
  new Function("Scholar","Zotero","ChromeUtils","IOUtils","PathUtils",fs.readFileSync("plugin/src/pdf-source.js","utf8"))
    (S,Zotero,chrome,io,{...path,filename:path.basename});
  return {S,source,parent,files,Zotero};
}
const line=(text,x,y,w=200)=>({text,pageIndex:0,rects:[[x,y-10,x+w,y]]});
test("two-column reading order respects full-width bands, weak OCR remains missing",async()=>{
  const {S,source}=fixture();
  S.pdfParagraphs=async()=>[line("Right block",330,550),line("Left block",40,500),line("Heading",30,700,525),
    line("Figure 2.",30,400,525),line("Column two",330,290),line("Column one",30,215)];
  const job={opts:{ocr:true},message:{study:{}},signal:{},update(){}};
  const attempts=[];
  S.studyEngine=async(_,dir,mode,{page})=>{
    attempts.push(page);
    return page===2?{reason:"识别",text:"The second page text."}:{reason:"OCR 置信度低"};
  };
  const rows=await S.pdfSource.extract(job,source,"dir");
  assert.deepEqual(rows.map(r=>r.text),["Heading","Left block","Right block","Figure 2.","Column one","Column two","The second page text."]);
  assert.deepEqual(attempts,[2,3]);
  assert.equal(job.message.study.pdfPages[0].visual,true);
  assert.equal(job.message.study.pdfPages[2].missing,true);
  assert.match(job.warning,/第 3 页/);
  job.opts.ocr=false;
  await S.pdfSource.extract(job,source,"dir");
  assert.equal(attempts.length,2);
});
test("local zip picker stages a digest directory and records no absolute source path",async()=>{
  const {S,files,parent}=fixture();
  S.translationDirectory=(_,arxiv,item)=>"/work/"+item.key;
  const result=await S.pdfSource.localTex({},parent);
  assert.deepEqual(result,{name:"demo.zip",item:{key:"local-"+"a".repeat(64)}});
  assert.equal(files.get("/work/"+result.item.key+"/source.tar"),"/private/demo.zip");
});
test("native dual tabs keep positions, approximate page following is opt-in and reversible",async()=>{
  const {S,source,parent,Zotero}=fixture(),calls=[],children=[];
  const info={item:source.key,parent:parent.key,inputHash:"a".repeat(64),pageMap:[0,3]};
  let callback;
  const bus={on:(event,fn)=>{callback=fn;},off:(event,fn)=>{assert.equal(callback,fn);callback=null;}};
  const reader=()=>({_internalReader:{_primaryView:{_iframeWindow:{PDFViewerApplication:{eventBus:bus}}}},
    navigate:({pageIndex})=>calls.push(pageIndex)});
  Zotero.Reader={open:async id=>{calls.push(id);return reader();}};
  const container={replaceChildren(){},append:n=>children.push(n)};
  S.el=()=>({isConnected:true});
  const ctx={win:{MutationObserver:class{observe(){}disconnect(){}}}};
  await S.pdfSource.compare(ctx,info,{id:2},container);
  assert.deepEqual(calls,[1,2]);assert.equal(callback,undefined);
  children[0].onclick();
  callback({pageNumber:2});
  assert.deepEqual(calls,[1,2,3]);
  children[0].onclick();
  assert.equal(callback,null);
});
