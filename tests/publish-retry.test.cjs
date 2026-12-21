"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const nodePath=require("node:path");
const vm=require("node:vm");
const crypto=require("node:crypto");

const pluginSource=fs.readFileSync(nodePath.join(__dirname,"..","plugin","src","translation.js"),"utf8");
const revisionsSource=fs.readFileSync(nodePath.join(__dirname,"..","plugin","src","revisions.js"),"utf8");
const sha256=data=>crypto.createHash("sha256").update(data).digest("hex");

function createHarness(){
  const files=new Map();
  const dirs=new Set();
  const attachments=[];
  const state={importCalls:[],flushCount:0,flushes:[],randomCalls:0,beforeImport:null,afterImportCreate:null};
  const profile="/profile";
  const sourcePdf=Buffer.from("%PDF-1.7\noriginal");
  const translatedPdf=Buffer.from("%PDF-1.7\ntranslated");
  const sourcePath=nodePath.join(profile,"source.pdf");
  const translatedPath=nodePath.join(profile,"scholar-translations","1-PARENT01","SRC00001","edition.pdf");
  files.set(sourcePath,sourcePdf);
  files.set(translatedPath,translatedPdf);
  let dirty=false;
  let nextId=0;

  const parent={
    id:1,key:"PARENT01",libraryID:1,deleted:false,title:"Original Paper",
    isRegularItem:()=>true,isEditable:()=>true,
    getField(name){return name==="title"?this.title:"";},
    getAttachments(){return attachments.map(a=>a.id);}
  };
  const item={key:"SRC00001",getFilePathAsync:async()=>sourcePath};
  const info={id:"task",item:item.key,library:1,parent:"PARENT01",edition:"edition-1"};

  function makeAttachment(key,title,file){
    return {
      id:key,key,parentID:1,deleted:false,title,
      getField(name){return name==="title"?this.title:"";},
      isPDFAttachment(){return true;},
      async fileExists(){return files.has(file);},
      async getFilePathAsync(){return file;}
    };
  }

  function addAttachment(key,title,content){
    const file=nodePath.join(profile,"attachments",key+".pdf");
    files.set(file,Buffer.from(content || translatedPdf));
    const attachment=makeAttachment(key,title,file);
    attachments.push(attachment);
    return attachment;
  }

  const IOUtils={
    async makeDirectory(dir){dirs.add(dir);},
    async exists(file){return files.has(file) || dirs.has(file);},
    async read(file,opts={}){
      if(!files.has(file))throw Error("missing "+file);
      const data=files.get(file);
      return opts.maxBytes?data.subarray(0,opts.maxBytes):data;
    },
    async computeHexDigest(file){
      if(!files.has(file))throw Error("missing "+file);
      return sha256(files.get(file));
    },
    async writeUTF8(file,text){files.set(file,Buffer.from(String(text)));},
    async readUTF8(file){
      if(!files.has(file))throw Error("missing "+file);
      return files.get(file).toString("utf8");
    },
    async copy(from,to){
      if(!files.has(from))throw Error("missing "+from);
      files.set(to,Buffer.from(files.get(from)));
    },
    async remove(file){files.delete(file);}
  };

  const Zotero={
    Profile:{dir:profile},
    Items:{
      getByLibraryAndKey(lib,key){return lib===1 && attachments.find(a=>a.key===key);},
      get(ids){
        const list=Array.isArray(ids)?ids:[ids];
        return list.map(id=>attachments.find(a=>a.id===id)).filter(Boolean);
      }
    },
    Libraries:{get(id){return id===1?{filesEditable:true}:null;}},
    Utilities:{
      randomString(n){
        const labels=["AAAAAA","BBBBBB","CCCCCC"];
        const value=labels[state.randomCalls++] || "Z".repeat(n);
        return value.slice(0,n);
      }
    },
    Attachments:{
      async importFromFile(request){
        state.importCalls.push(request);
        if(state.beforeImport)await state.beforeImport(request);
        const attachment=makeAttachment("NEW"+(++nextId),request.title,request.file);
        attachments.push(attachment);
        if(state.afterImportCreate)await state.afterImportCreate(attachment,request);
        return attachment;
      }
    }
  };

  const store={
    touch(){dirty=true;},
    async flush(){
      if(!dirty)return;
      dirty=false;
      state.flushCount++;
      state.flushes.push(info.publication?JSON.parse(JSON.stringify(info.publication)):null);
    },
    allSessions(){return [];}
  };

  const S={
    store,agents:{register(){}},core:require("./core.cjs"),editions:{restore:async()=>({pdf:translatedPath})},
    parseArxiv:id=>id,
    translationDirectory:(p,id,it)=>id?nodePath.join(profile,"scholar-translations",p.libraryID+"-"+p.key,String(id).replace("/","_")):nodePath.join(profile,"scholar-translations",p.libraryID+"-"+p.key,it.key)
  };

  async function run({start="publish",opts={},copyPublication=false}={}){
    if(copyPublication && info.publication)info.publication=JSON.parse(JSON.stringify(info.publication));
    const pipeline=S.core.translationPlan.create({mode:"pdf",restart:start});
    info.stages=pipeline.initial.stages;
    new Function("Scholar",fs.readFileSync("plugin/src/translation-stages.js","utf8"))(S);
    const job={id:"task",thread:{id:"owner"},ctx:{parent,item},opts:{...opts},message:{study:info},pipeline,refresh(){},
      validators:[],caption:"",result:null,update(){},signal:new AbortController().signal};
    const api={
      ensure(ok,message){if(!ok)throw Error(message);},
      check(){},
      async identify(){}
    };
    vm.runInNewContext(pluginSource+revisionsSource,{
      Scholar:S,
      PathUtils:{join:(...parts)=>nodePath.join(...parts)},
      IOUtils,Zotero,ChromeUtils:{},console,setTimeout,clearTimeout
    });
    await S.translatePaper(job,api);
    return job;
  }

  const inputHash=sha256(sourcePdf);
  const baseTitle=`中文译文 · PDF SRC00001 · ${inputHash.slice(0,10)} · 纯文字重排`;
  return {state,info,attachments,files,sourcePdf,translatedPdf,baseTitle,addAttachment,run,S,parent};
}

test("publish flushes a write-ahead receipt before importing",async()=>{
  const h=createHarness();
  let receipt=null;
  let flushes=0;
  h.state.beforeImport=()=>{
    receipt=JSON.parse(JSON.stringify(h.info.publication));
    flushes=h.state.flushCount;
  };
  const job=await h.run({start:"publish"});
  assert.equal(h.state.importCalls.length,1);
  assert.ok(receipt);
  assert.equal(receipt.title,h.baseTitle);
  assert.equal(receipt.sha256,sha256(h.translatedPdf));
  assert.equal(receipt.parent,"PARENT01");
  assert.equal(receipt.library,1);
  assert.equal(receipt.edition,"edition-1");
  assert.ok(flushes>=1);
  assert.equal(job.result.key,"NEW1");
  assert.equal(h.info.publication.result,"NEW1");
});

test("publish retry reuses an imported revision after manual title change",async()=>{
  const h=createHarness();
  const old=h.addAttachment("OLD1",h.baseTitle,h.translatedPdf);
  h.state.afterImportCreate=()=>{throw Error("interrupted after import");};
  await assert.rejects(h.run({start:"publish",opts:{restart:"publish"}}),/interrupted after import/);
  assert.equal(h.state.importCalls.length,1);
  assert.equal(h.attachments.length,2);
  const imported=h.attachments.find(a=>a.key==="NEW1");
  assert.ok(imported.title);
  assert.equal(h.info.publication.title,imported.title);
  assert.equal(h.info.publication.sha256,sha256(h.translatedPdf));
  imported.title="手动改名的译文";
  const job=await h.run({start:"publish",opts:{restart:"publish"},copyPublication:true});
  assert.equal(h.state.importCalls.length,1);
  assert.equal(job.result.key,"NEW1");
  assert.equal(h.attachments.length,2);
  assert.equal(old.title,h.baseTitle);
  assert.equal(h.info.publication.result,"NEW1");
});

test("publish retry returns an exact-title attachment with matching hash",async()=>{
  const h=createHarness();
  h.addAttachment("NEW1",h.baseTitle,h.translatedPdf);
  h.info.publication={title:h.baseTitle,sha256:sha256(h.translatedPdf),library:1,parent:"PARENT01",
    edition:"edition-1",known:[]};
  const job=await h.run({start:"publish"});
  assert.equal(h.state.importCalls.length,0);
  assert.equal(job.result.key,"NEW1");
});

test("publish retry ignores an older attachment with the same hash",async()=>{
  const h=createHarness();
  const old=h.addAttachment("OLD1",h.baseTitle,h.translatedPdf);
  const title=h.baseTitle;
  h.info.publication={title,sha256:sha256(h.translatedPdf),library:1,parent:"PARENT01",
    edition:"edition-1",known:["OLD1"]};
  const job=await h.run({start:"publish",opts:{restart:"publish"}});
  assert.equal(h.state.importCalls.length,1);
  assert.equal(h.state.importCalls[0].title,title);
  assert.equal(h.attachments.length,2);
  assert.equal(job.result.key,"NEW1");
  assert.equal(old.title,h.baseTitle);
});

test("renaming an older copy to the receipt title cannot steal the recovered revision",async()=>{
  const h=createHarness();
  h.addAttachment("OLD1",h.baseTitle,h.translatedPdf);
  h.addAttachment("NEW1","改名后的本次译文",h.translatedPdf);
  h.info.publication={title:h.baseTitle,sha256:sha256(h.translatedPdf),library:1,parent:"PARENT01",
    edition:"edition-1",known:["OLD1"]};
  const job=await h.run({start:"publish"});
  assert.equal(h.state.importCalls.length,0);
  assert.equal(job.result.key,"NEW1");
});
test("equal digest candidates are ambiguous regardless of title or order, and selection rechecks bytes",async()=>{
  for(const reverse of [true,false]){
    const h=createHarness();
    h.addAttachment("NEW1",h.baseTitle);
    const second=h.addAttachment("NEW2","renamed");
    if(reverse)h.attachments.reverse();
    h.info.publication={title:h.baseTitle,sha256:sha256(h.translatedPdf),library:1,parent:"PARENT01",
      edition:h.info.edition,known:[]};
    await assert.rejects(h.run(),/多个相同/);
    const p=h.info.publication;
    assert.deepEqual(Array.from(p.candidates).sort(),["NEW1","NEW2"]);
    assert.equal(p.result,undefined);
    assert.equal(await h.S.findImported(h.parent,p,p.sha256,"NEW2"),second);
    h.files.set(await second.getFilePathAsync(),h.sourcePdf);
    await assert.rejects(h.S.findImported(h.parent,p,p.sha256,"NEW2"),/已变化/);
    assert.equal(h.state.importCalls.length,0);
  }
});
test("unreadable candidates, incomplete inventories and missing result keys cannot trigger a new import",async()=>{
  for(const mode of ["missing","unreadable","inventory","key"]){
    const h=createHarness();
    h.addAttachment("NEW1",h.baseTitle);
    h.info.publication={title:h.baseTitle,sha256:sha256(h.translatedPdf),library:1,parent:"PARENT01",
      edition:h.info.edition,known:[]};
    if(mode==="missing")delete h.info.publication.known;
    if(mode==="unreadable")h.files.delete(await h.addAttachment("NEW2","other").getFilePathAsync());
    if(mode==="inventory")h.parent.getAttachments=()=>["NEW1","MISSING"];
    if(mode==="key")h.info.publication.result="MISSING";
    await assert.rejects(h.run(),/同步/);
    assert.equal(h.state.importCalls.length,0);
  }
});
test("a failed intent prevents import, a failed finish only reconciles, and a committed key is authoritative",async()=>{
  const h=createHarness(),entries=new Map();
  const {Intents}=require("./core.cjs");
  let fail="begin";
  h.S.store.intents=new Intents({lookup:async id=>entries.get(id)},async({entry})=>{
    if(fail===(entry.receipt?"finish":"begin"))throw Error("disk");
    entries.set(entry.intent.id,structuredClone(entry));
  });
  await assert.rejects(h.run(),/disk/);
  assert.equal(h.state.importCalls.length,0);
  fail="finish";
  await assert.rejects(h.run(),/disk/);
  assert.equal(h.state.importCalls.length,1);
  assert.equal(h.info.publication.result,undefined);
  fail=null;
  await h.run({copyPublication:true});
  assert.equal(h.info.publication.proof,"reconciled");
  assert.equal(h.info.publication.result,"NEW1");
  assert.equal(entries.size,1);
  h.addAttachment("NEW2",h.baseTitle);
  await h.run({copyPublication:true});
  assert.equal(h.info.publication.result,"NEW1");
  assert.equal(h.state.importCalls.length,1);
});
test("an unreadable direct import keeps its key and cannot be replaced by a matching copy",async()=>{
  const h=createHarness();
  h.state.afterImportCreate=pdf=>{pdf.getFilePathAsync=async()=>null;};
  await assert.rejects(h.run(),/同步/);
  assert.equal(h.info.publication.result,"NEW1");
  h.addAttachment("NEW2",h.baseTitle);
  await assert.rejects(h.run({copyPublication:true}),/同步/);
  assert.equal(h.state.importCalls.length,1);
  assert.equal(h.info.publication.result,"NEW1");
});
