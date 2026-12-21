const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const core=require("./core.cjs");

test("a failed PDF copy never exposes checkpoint JSON and prior versions stay readable",async()=>{
  const disk=new Map(),id="1".repeat(18),next="2".repeat(18);
  const files=core.projectFiles({join:path.join,read:p=>disk.get(p),exists:p=>disk.has(p),
    write:(p,text)=>disk.set(p,text),copy:async()=>{throw Error("disk full");}});
  await files.save("/draft",id,{zh:{a:"甲"}},false);
  await assert.rejects(files.save("/draft",next,{zh:{a:"乙"}},true),/disk full/);
  assert.deepEqual(await files.read("/draft",id),{zh:{a:"甲"}});
  await assert.rejects(files.read("/draft",next),/缓存/);
  assert.throws(()=>files.pdf("/draft","../bad"),/编号/);
});

test("an offline estimate uses the exact source, main, provider model, instruction and block keys used at dispatch",async()=>{
  const arxiv="2401.16889v2",parent={libraryID:7,key:"PAPER123"};
  const config={fullURL:"local",fullModel:"test"};
  const win={AbortController,TextEncoder,crypto:crypto.webcrypto};
  const disk=new Map(),io={readUTF8:p=>disk.get(p),writeUTF8:(p,v)=>disk.set(p,v),
    exists:p=>disk.has(p),computeHexDigest:p=>disk.get(p)};
  const info={id:"1".repeat(18),library:7,parent:parent.key,mode:"tex",arxiv,edition:"2".repeat(18),
    inputHash:"hash",main:"root.tex",mainReason:"selected"};
  const S={core,config:()=>config,parseArxiv:v=>v,agents:{register(){},registerTools(){}},
    toolLabels:{},revisions:{preferred:async()=>undefined,tasks:()=>[{info}]}};
  const Zotero={Profile:{dir:"/profile"},Items:{getByLibraryAndKey:()=>parent}};
  for(const name of ["study","project","translator"])
    new Function("Scholar","Zotero","IOUtils","PathUtils",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S,Zotero,io,path);
  const dir=S.translationDirectory(parent,arxiv);
  const segments=[{id:"a",text:"hello"},{id:"b",text:"hello"}];
  disk.set(path.join(dir,"source.tar"),info.inputHash);
  disk.set(S.editions.file(dir,info.edition),JSON.stringify({segments}));
  const ctx={win,instruction:"wording"};
  const job={win,config,opts:{mode:"tex",instruction:ctx.instruction},signal:new AbortController().signal,update(){}};
  const estimate=()=>S.capacity.estimate(ctx,parent,arxiv);
  const cache=S.editions.cache(job,path.join(dir,"cache"),info.inputHash,info.main);
  const key=await cache.key(["a","hello"],"tex-block-1");
  assert.equal(key,crypto.createHash("sha256").update(JSON.stringify([
    "tex-block-1",["hash","root.tex"],"local","test",["a","hello"],"wording"])).digest("hex"));
  const initial=await estimate();
  const translated=await S.translateBlocks(job,segments,cache,async()=>"你好");
  assert.equal(initial.requests,job.translation.requests);
  assert.equal(translated.get("b"),"你好");
  assert.equal((await estimate()).cached,2);
  assert.equal((await estimate()).requests,0);
  ctx.instruction="different";
  assert.equal((await estimate()).requests,1);
  ctx.instruction="wording";config.fullModel="different";
  assert.equal((await estimate()).requests,1);
  disk.set(path.join(dir,"source.tar"),"changed");
  assert.equal((await estimate()).requests,null);
  S.revisions.preferred=async()=>({kind:"verified"});
  assert.equal((await estimate()).requests,0);
});

test("selecting a historical edition never borrows the live publication or creates a task",()=>{
  const {list,publication,version}=core.revisionHistory;
  const info=Object.freeze({id:"job",edition:"V2",publication:{edition:"V2",result:"two"},
    revisions:Object.freeze([{number:1,edition:"V1"},{number:2,edition:"V2"}])});
  assert.equal(publication(info,version(info,1)),null);
  assert.equal(publication(info,version(info,2)).result,"two");
  assert.deepEqual(list({id:"job",edition:"V2"}),[]);
  assert.throws(()=>version(info,3),/版本/);
});
