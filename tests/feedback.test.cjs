const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");

test("arXiv download signals a pending request, measured bytes and unknown size without fake percentages",async()=>{
  const S={core:require("./core.cjs"),parseArxiv:id=>id,toolLabels:{},agents:{register(){},registerTools(){}},store:{allSessions:()=>[]}};
  const Zotero={Profile:{dir:"fixture"},Items:{get:()=>[]},Libraries:{get:()=>({filesEditable:true})}};
  Zotero.File={pathToFile:()=>({isSymlink:()=>false})};
  const io={copy(){},computeHexDigest:()=>"hash",makeDirectory(){},exists:file=>file.endsWith(".part"),write(){},move(){},remove(){},writeUTF8(){},
    read:()=>Buffer.from("%PDF-")};
  const path={join:(...p)=>p.join("/")};
  for(const file of ["arxiv","project","translation-stages","translation","revisions"])
    new Function("Scholar","Zotero","IOUtils","PathUtils","setTimeout",fs.readFileSync("plugin/src/"+file+".js","utf8"))(S,Zotero,io,path,fn=>setTimeout(fn,0));
  const parent={libraryID:1,key:"paper",isRegularItem:()=>true,isEditable:()=>true,
    getAttachments:()=>[],getField:()=>"Test"};
  const events=[],downloads=[];
  const pipeline=S.core.translationPlan.create({mode:"tex"});
  const job={message:{study:pipeline.initial},pipeline,refresh(){},ctx:{parent},opts:{arxiv:"2401.16889v2",mode:"tex"},config:{fullURL:"test",fullModel:"model"},
    update:(...args)=>events.push(args),win:{AbortController,AbortSignal,async fetch(url){
      downloads.push(url);
      const pdf=url.includes("/pdf/");
      assert.equal(events.at(-1)[0],pdf?"下载原文 PDF":"下载 LaTeX 源码");
      let read=0;
      return {ok:true,headers:{get:name=>name==="content-length" && pdf?"2097152":null},body:{getReader:()=>({
        async read(){
          if(read>=(pdf?2:1)){
            if(pdf)return {done:true};
            throw Error("network interrupted");
          }
          read++;
          return {value:new Uint8Array(1048576)};
        },
        async cancel(){}
      })}};
    }}};
  await assert.rejects(S.translatePaper(job,{ensure:assert.ok,check(){}}),/network interrupted/);
  assert.deepEqual(downloads,["https://arxiv.org/src/2401.16889v2"]);
  await S.arxiv.file(job,job.opts.arxiv,"pdf");
  assert.ok(events.some(([text,f])=>text.includes("1.0 / 2.0 MB") && f===0.5));
  assert.ok(events.some(([text,f])=>text==="下载 LaTeX 源码 · 1.0 MB" && f===undefined));
  assert.ok(!job.committing);
});
