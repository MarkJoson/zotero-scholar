const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const id="2401.16889v2",paper="2401.16889";
function fixture(){
  const files=new Map(),calls=[];
  let now=1000000000000;
  class Clock extends Date{static now(){return now;}}
  const children=p=>Array.from(new Set([...files.keys()].filter(f=>f.startsWith(p+"/"))
    .map(f=>p+"/"+f.slice(p.length+1).split("/")[0])));
  const io={
    computeHexDigest:p=>require("node:crypto").createHash("sha256").update(files.get(p)).digest("hex"),
    exists:p=>files.has(p) || children(p).length>0,makeDirectory(){},getChildren:children,
    writeUTF8:(p,s)=>files.set(p,s),readUTF8:p=>files.get(p),
    read:(p,{maxBytes})=>files.get(p).slice(0,maxBytes),
    copy:(a,b)=>files.set(b,files.get(a)),move(a,b){files.set(b,files.get(a));files.delete(a);},
    write:(p,bytes,opt)=>files.set(p,Buffer.concat([opt?files.get(p):Buffer.alloc(0),bytes])),
    remove:p=>files.delete(p)
  };
  const Zotero={Profile:{dir:"cache"},File:{pathToFile:()=>({isSymlink:()=>false})},
    Items:{get:()=>[]},Libraries:{get:()=>({filesEditable:true})},logError:e=>{throw e;}};
  const win={AbortController,AbortSignal,fetch:async(url,opts)=>{
    calls.push({url,time:now,signal:opts.signal});
    return win.respond(url,opts);
  },respond:url=>new Response(url.includes("/pdf/")?"%PDF-test":url.includes("/src/")?"source-data":id)};
  function load(){
    const S={core:require("./core.cjs"),toolLabels:{},agents:{register(){},registerTools(){}}};
    for(const mod of ["library","arxiv","project"])
      new Function("Scholar","Zotero","IOUtils","PathUtils","Date","setTimeout",
        fs.readFileSync("plugin/src/"+mod+".js","utf8"))(S,Zotero,io,
        {join:path.join,parent:path.dirname,filename:path.basename},Clock,
        (fn,n)=>{now+=n;return setTimeout(fn,0);});
    S.parseAtom=s=>({id:s,title:"A paper",authors:["Author"]});
    return S;
  }
  function job(key="ITEMA000"){
    const parent={libraryID:1,key,isRegularItem:()=>true,isEditable:()=>true,getAttachments:()=>[],getField:()=>"A paper"};
    return {ctx:{parent},win,update(){},signal:new AbortController().signal,opts:{arxiv:id,mode:"tex"},
      config:{fullURL:"test",fullModel:"model"}};
  }
  return {load,files,win,calls,job,advance:n=>now+=n};
}
test("lookup, download and resuming across items and restarts reuse the same edition",async()=>{
  const {load,files,win,calls,job}=fixture();
  const a=load().arxiv;
  await Promise.all(Array.from({length:10},()=>a.record(win,paper)));
  assert.equal(calls.length,1);
  assert.equal((await a.record(win,id)).id,id);
  const b=load().arxiv;
  assert.equal(await b.resolve(job(),paper),id);
  const first=job(),other=job("ITEMB000");
  await Promise.all([a.file(first,id,"pdf"),a.file(other,id,"pdf"),a.file(first,id,"src"),a.file(other,id,"src")]);
  assert.equal(calls.length,3);
  for(let i=1;i<calls.length;i++)assert.ok(calls[i].time-calls[i-1].time>=3100);
  win.respond=()=>assert.fail("cache miss");
  for(const kind of ["pdf","src"]){
    const saved=await b.file(job("ITEMC000"),id,kind);
    assert.equal(files.get(saved).toString(),kind==="pdf"?"%PDF-test":"source-data");
  }
  assert.equal(calls.length,3);
});
test("pre-upgrade cache is usable without metadata, including after migration to a new item",async()=>{
  const {load,files,win,calls,job}=fixture();
  const S=load(),old=job(),fresh=job("NEW00001");
  const dir=S.translationDirectory(old.ctx.parent,id);
  files.set(dir+"/source.tar",Buffer.from("archive"));
  files.set(dir+"/original.pdf",Buffer.from("%PDF-original"));
  win.respond=()=>assert.fail("unexpected network");
  assert.equal(await S.arxiv.resolve(old,paper),id);
  for(const kind of ["src","pdf"])await S.arxiv.file(fresh,id,kind);
  assert.equal(calls.length,0);
});
test("pin version independently of alias expiry, never substitute v1 for v2",async()=>{
  const {load,win,calls,job,advance}=fixture();
  const a=load().arxiv,v1=paper+"v1";
  win.respond=()=>new Response(v1);
  await a.record(win,v1);
  win.respond=()=>new Response(id);
  assert.equal((await a.record(win,paper)).id,id);
  advance(86400001);
  assert.equal((await a.record(win,id)).id,id);
  assert.equal(calls.length,2);
  win.respond=()=>new Response(paper+"v3");
  assert.equal((await a.record(win,paper)).id,paper+"v3");
  await a.file(job(),v1,"src");
  await a.file(job(),id,"src");
  assert.ok(calls.at(-1).url.endsWith(id));
});
for(const status of [403,429,503])test("HTTP "+status+" suppresses queued calls and survives restart, cached reads stay available",async()=>{
  const {load,win,calls,job,advance}=fixture();
  const a=load().arxiv;
  await a.file(job(),id,"pdf");
  win.respond=()=>new Response("",{status,headers:{"Retry-After":"120"}});
  const results=await Promise.allSettled([a.file(job(),id,"src"),a.record(win,paper)]);
  for(const r of results)assert.match(r.reason.message,/暂停联网/);
  const b=load().arxiv;
  await b.file(job(),id,"pdf");
  advance(119000);
  await assert.rejects(b.record(win,paper),/暂停联网/);
  assert.equal(calls.length,2);
  advance(1001);
  win.respond=()=>new Response(id);
  assert.equal((await b.record(win,paper)).id,id);
  assert.equal(calls.length,3);
});
test("aborting one waiter does not abort a shared lookup",async()=>{
  const {load,win,calls}=fixture();
  let release;
  win.respond=()=>new Promise(r=>release=r);
  const a=load().arxiv,ctrl=new AbortController();
  const one=a.record(win,id,ctrl.signal),two=a.record(win,id);
  await new Promise(r=>setImmediate(r));
  ctrl.abort();
  await assert.rejects(one,/已取消/);
  assert.equal(calls[0].signal.aborted,false);
  release(new Response(id));
  assert.equal((await two).id,id);
  assert.equal(calls.length,1);
});
test("reject partial bodies and HTML without publishing files",async()=>{
  const {load,win,job,files}=fixture();
  const a=load().arxiv;
  win.respond=()=>new Response("%PDF-truncated",{headers:{"Content-Length":"80"}});
  await assert.rejects(a.file(job(),id,"pdf"),/不完整/);
  win.respond=()=>new Response("<html>blocked</html>");
  await assert.rejects(a.file(job(),id,"src"),/有效/);
  assert.ok(![...files.keys()].some(f=>f.includes("scholar-translations")));
});
test("diagnosis and local recompilation never fetch missing sources or metadata",async()=>{
  const {load,calls,job}=fixture(),a=load().arxiv,j=job();
  j.opts.localOnly=true;
  assert.equal((await a.inspect(j.ctx.parent,id)).source,false);
  await assert.rejects(a.file(j,id,"src"),/未联网/);
  await assert.rejects(a.resolve(j,paper),/版本/);
  assert.equal(calls.length,0);
});
test("a single public download serves concurrent libraries, survives loss of item caches and stays versioned",async()=>{
  const {load,files,job,calls,win}=fixture(),S=load(),a=job(),b=job("OTHER123");
  b.ctx.parent.libraryID=7;
  const updates=[[],[]];
  [a,b].forEach((j,i)=>j.update=t=>updates[i].push(t));
  const [one,two]=await Promise.all([a,b].map(j=>S.arxiv.file(j,id,"src")));
  assert.notEqual(one,two);
  assert.equal(files.get(two).toString(),"source-data");
  assert.equal(calls.length,1);
  assert.ok(updates.every(list=>list.some(t=>t.includes("下载 LaTeX"))));
  files.delete(one);files.delete(two);
  const next=load().arxiv;
  win.respond=()=>assert.fail("must stay offline");
  assert.equal(await next.resolve(b,paper),id);
  b.opts.localOnly=true;
  assert.equal(files.get(await next.file(b,id,"src")).toString(),"source-data");
  await assert.rejects(next.file(b,paper+"v1","src"),/未联网/);
  assert.equal(calls.length,1);
});
test("corrupt shared bytes are never served, private legacy work stays inside its library",async()=>{
  const {load,files,job,calls}=fixture(),S=load(),a=job(),b=job("OTHER123");
  b.ctx.parent.libraryID=7;
  const local=await S.arxiv.file(a,id,"src");
  const pool="cache/scholar-arxiv/files/"+id+"/source.tar";
  files.set(pool,Buffer.from("truncated"));
  files.set(local,Buffer.from("local-edits"));
  b.opts.localOnly=true;
  await assert.rejects(S.arxiv.file(b,id,"src"),/未联网/);
  b.opts.localOnly=false;
  const other=await S.arxiv.file(b,id,"src");
  assert.equal(calls.length,2);
  assert.equal(files.get(other).toString(),"source-data");
  await S.arxiv.purge(id);
  assert.ok(!files.has(pool) && !files.has(pool+".sha256"));
  assert.equal(files.get(local).toString(),"local-edits");
  assert.equal(files.get(other).toString(),"source-data");
});
test("one cancelled window cannot interrupt a different library's download or its progress",async()=>{
  const {load,job,win,calls}=fixture(),a=load().arxiv,ctrl=new AbortController();
  const x=job(),y=job("OTHER123"),seen=[];
  x.signal=ctrl.signal;y.ctx.parent.libraryID=7;y.update=t=>seen.push(t);
  let resolve;
  win.respond=()=>new Promise(done=>resolve=done);
  const first=a.file(x,id,"src"),second=a.file(y,id,"src");
  await new Promise(r=>setImmediate(r));
  ctrl.abort();
  await assert.rejects(first,/已取消/);
  assert.equal(calls[0].signal.aborted,false);
  resolve(new Response("a valid source"));
  await second;
  assert.equal(calls.length,1);
  assert.ok(seen.some(t=>t.includes("MB")));
});
