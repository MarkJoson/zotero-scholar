"use strict";
const assert=require("node:assert/strict"), test=require("node:test");
const fs=require("node:fs"), path=require("node:path");
function fixture(core=require("./core.cjs")){
  const files=new Map(),attachments=[],opens=[],calls=[];
  let next=0;
  const state={disconnect:true,edit:false,model:"one"};
  const io={
    makeDirectory(){},exists:p=>files.has(p),
    readUTF8:p=>files.get(p),writeUTF8:(p,s)=>files.set(p,s),read:p=>Buffer.from(files.get(p)).subarray(0,5),
    copy:(old,p)=>files.set(p,files.get(old)),computeHexDigest:p=>files.get(p)
  };
  const parent={id:3,libraryID:1,key:"ABCD1234",getAttachments:()=>attachments.map(a=>a.id),
    getField:()=>"Research",isEditable:()=>true,isRegularItem:()=>true};
  const Zotero={Profile:{dir:"/fixture"},Utilities:{randomString:n=>String(++next).padStart(n,"0")},
    launchFile:p=>opens.push(files.get(p)),Reader:{open:id=>opens.push(id)},Libraries:{get:()=>({filesEditable:true})},
    Items:{get:ids=>attachments.filter(a=>ids.includes(a.id)),
      getByLibraryAndKey:(library,key)=>{
        assert.ok(!key.startsWith("local-"),"A local TeX digest is never a Zotero item key");
        return key===parent.key?parent:attachments.find(a=>a.key===key);
      }},
    Attachments:{importFromFile({file,title,parentItemID}){
      const id=attachments.length+10,location="/import/"+id;
      files.set(location,files.get(file));
      const a={id,key:"PDF00"+id,parentID:parentItemID,isPDFAttachment:()=>true,
        getField:()=>title,getFilePathAsync:()=>location,fileExists:()=>true};
      attachments.push(a);
      if(state.crash)throw Error("crash");
      return a;
    }}};
  const chrome={importESModule:()=>({Subprocess:{call({arguments:args,workdir}){
    const mode=args[4];
    calls.push(mode);
    if(mode==="compile")files.set(path.join(workdir,"chinese.pdf"),"%PDF-original");
    let data=JSON.stringify(mode==="workspace"?{ok:true}:mode==="prepare"?{segments:[{id:"a",text:"text"}]}:
      {pdfReady:true,pages:2,issues:[{kind:"blank_page",severity:"error",message:"检查排版"}]});
    return {stdout:{readString(){const v=data;data="";return v;}},stderr:{readString:()=>""},wait:()=>({exitCode:0})};
  }}})};
  const ctx={parent,key:"1:ABCD1234",title:"Research",win:{AbortController}};
  const opts={arxiv:"2310.09971v4",mode:"tex",repair:true};
  const S={core,refreshStudySessions(){},parseArxiv:x=>x,endpoint:x=>x,
    config:()=>({managed:{id:"provider",url:"local",model:state.model},fullURL:"local",fullModel:"test"}),
    arxiv:{resolve:(_,id)=>id,file(){
      const p=path.join(S.translationDirectory(parent,opts.arxiv),"source.tar");
      if(!files.has(p)){files.set(p,"source");calls.push("download");}
    }},
    translateBlocks(){calls.push("translate");return [["a","初稿"]];},
    discardFallbacks:async()=>{},
    repairWithTools:async(job,session,{accept,zh})=>{
      calls.push("repair:"+zh.a);
      if(state.disconnect)throw Error("disconnected");
      if(state.edit){
        files.set(path.join(S.translationDirectory(parent,opts.arxiv),"candidate.pdf"),"%PDF-edited");
        await accept({pdfReady:true,pages:1,issues:[]},{a:"修订"},{});
      }else job.reviewOnly=true;
    }};
  for(const mod of ["store","agents","events","agent-turn","project","translation-agent","translation-stages","repair-policy","translation","revisions","tasks","study","plans"])
    new Function("Scholar","Zotero","ChromeUtils","PathUtils","IOUtils",fs.readFileSync("plugin/src/"+mod+".js","utf8"))(S,Zotero,chrome,path,io);
  ctx.session=S.store.createLive(ctx.key,"opencode","default");
  return {S,ctx,opts,files,state,attachments,opens,calls};
}
test("resuming an interrupted child reuses its OpenCode context without another Scholar chat or translation",async()=>{
  const {S,ctx,opts,calls}=fixture(),seen=[];
  S.repairWithTools=async(job,child)=>{
    seen.push([child.round,child.remoteId]);
    if(seen.length===1){
      child.remoteId="ses_first";
      child.remoteKeys=["child"];
      job.trackRemote(child.remoteId,child.remoteKeys);
      throw Error("offline");
    }
    job.reviewOnly=true;
  };
  const job=S.startStudy(ctx,"full",opts),{thread,message}=job;
  thread.remoteId="ses_parent";
  await job.done;
  assert.equal(job.error,"offline");
  S.forgetStudy(message);
  message.study=JSON.parse(JSON.stringify(message.study));
  const next=S.retryStudy(ctx,thread,message,"repair",{resume:true});
  await next.done;
  assert.equal(next.error,undefined);
  assert.deepEqual(seen,[[1,undefined],[2,"ses_first"]]);
  assert.equal(next.repair.id,job.repair.id);
  assert.deepEqual(next.repair.remoteKeys,["child"]);
  assert.equal(thread.remoteId,"ses_parent");
  assert.deepEqual(message.study.remoteIds,["ses_first"]);
  assert.equal(S.store.allSessions().some(s=>s.title?.startsWith("排版修复")),false);
  assert.equal(calls.filter(c=>c==="translate").length,1);
});
test("offline draft remains readable, publish before resuming repair, compare, adopt and roll back",async()=>{
  const {S,ctx,opts,files,state,attachments,opens,calls}=fixture();
  const job=S.startStudy(ctx,"full",opts),{thread,message}=job;
  await job.done;
  assert.equal(job.error,"disconnected");
  const first=S.revisions.latest(message.study);
  assert.equal(first.number,1);
  await S.revisions.open(message.study,first);
  assert.deepEqual(opens,["%PDF-original"]);
  assert.equal(attachments.length,0);
  state.crash=true;
  await assert.rejects(S.revisions.publish(ctx,thread,message,first),/crash/);
  state.crash=false;
  S.forgetStudy(message);
  message.study=JSON.parse(JSON.stringify(message.study));
  const tool=(args)=>S.agents.delegate("revision",{ctx,session:thread},args);
  const result=await tool({action:"publish",number:1});
  assert.equal(result.blocked,true);
  assert.equal(message.study.stage,"repair");
  assert.equal(attachments.length,1);
  assert.equal(files.get("/import/10"),"%PDF-original");
  state.disconnect=false;state.edit=true;state.model="two";
  const repaired=S.retryStudy(ctx,thread,message,"repair",{resume:true});
  await repaired.done;
  assert.equal(repaired.error,undefined);
  assert.notEqual(repaired.repair.id,job.repair.id);
  assert.equal(message.study.status,"待采用");
  assert.equal(attachments.length,1);
  const comparison=await tool({action:"compare",from:1,number:2});
  assert.deepEqual(comparison.changed,[{kind:"译文",id:"a",before:"初稿",after:"修订"}]);
  await tool({action:"publish",number:2});
  assert.equal(files.get("/import/11"),"%PDF-edited");
  await tool({action:"adopt",number:1});
  assert.equal(attachments.length,2);
  assert.equal(message.study.result,attachments[0].key);
  assert.equal(message.study.edition,first.edition);
  await tool({action:"open",number:2});
  assert.equal(opens.at(-1),11);
  const events=S.plans.get(thread,message).events;
  assert.deepEqual(events.filter(e=>e.type.startsWith("revision.")).map(e=>e.type),
    ["revision.created","revision.published","revision.created","revision.published","revision.adopted"]);
  const reader={ctx:{...ctx,item:attachments[1]},session:ctx.session};
  const result2=await S.agents.delegate("revision",reader,{action:"list"});
  assert.equal(result2.reading,2);
  assert.equal(result2.versions[0].adopted,true);
  assert.equal(result2.versions[1].adopted,false);
  assert.equal(result2.job,job.id);
  assert.equal(calls.filter(c=>c==="translate").length,1);
  assert.equal(calls.filter(c=>c==="download").length,1);
});
test("a follow-up repairs in the same task, reuses the expert and never overwrites the original",async()=>{
  const {S,ctx,opts,state,calls,attachments}=fixture();
  state.disconnect=false;
  const job=S.startStudy(ctx,"full",opts);
  await job.done;
  assert.equal(job.error,undefined);
  const first=job.message.study.edition;
  state.edit=true;
  const again=S.recompile({...ctx,session:job.thread},job.message.study,"改第 4 页");
  await again.done;
  assert.equal(again.error,undefined);
  assert.equal(again.message,job.message);
  assert.equal(again.id,job.id);
  assert.equal(again.repair.id,job.repair.id);
  assert.equal(calls.filter(c=>c==="compile").length,1);
  assert.equal(again.message.study.revisions.length,2);
  assert.equal(again.message.study.revisions[0].edition,first);
  assert.equal(S.revisions.adopted(again.message.study).number,1);
  assert.equal(attachments.length,1);
  assert.equal(calls.filter(c=>c==="translate").length,1);
  assert.equal(calls.filter(c=>c==="workspace").length,1);
});
test("a resumed review without changes does not duplicate the manually published draft",async()=>{
  const {S,ctx,opts,state,attachments}=fixture();
  const job=S.startStudy(ctx,"full",opts),{thread,message}=job;
  await job.done;
  await S.revisions.publish(ctx,thread,message,S.revisions.latest(message.study));
  state.disconnect=false;
  const again=S.retryStudy(ctx,thread,message,"repair",{resume:true});
  await again.done;
  assert.equal(again.result,attachments[0]);
  assert.equal(attachments.length,1);
  assert.equal(again.error,undefined);
});
test("cancelled queued work never overtakes the active writer or delays another paper",async()=>{
  const {S,ctx}=fixture(),order=[],wait=new AbortController();
  let release;
  const running=S.withTranslationParent(ctx.parent,null,null,()=>new Promise(resolve=>{release=resolve;}));
  const second=S.withTranslationParent(ctx.parent,wait.signal,null,()=>order.push("cancelled"));
  const third=S.withTranslationParent(ctx.parent,null,null,()=>order.push("third"));
  wait.abort();await assert.rejects(second,/停止/);
  await S.withTranslationParent({...ctx.parent,key:"OTHER"},null,null,()=>order.push("other"));
  assert.deepEqual(order,["other"]);
  release();await Promise.all([running,third]);
  assert.deepEqual(order,["other","third"]);
});
test("manual delivery interrupted after importing is reconciled even on a skip-and-publish retry",async()=>{
  const {S,ctx,opts,state,attachments}=fixture();
  const job=S.startStudy(ctx,"full",opts),{thread,message}=job;
  await job.done;
  state.crash=true;
  await assert.rejects(S.revisions.publish(ctx,thread,message,S.revisions.latest(message.study)),/crash/);
  state.crash=false;
  S.forgetStudy(message);
  message.study=JSON.parse(JSON.stringify(message.study));
  const retry=S.retryStudy(ctx,thread,message,"repair",{skip:true,resume:true});
  await retry.done;
  assert.equal(retry.error,undefined);
  assert.equal(retry.result,attachments[0]);
  assert.equal(attachments.length,1);
});
test("a removed attachment can be restored from its own verified PDF without resurrecting or editing the old item",async()=>{
  const {S,ctx,opts,state,attachments,opens,files}=fixture();
  state.disconnect=false;
  const job=S.startStudy(ctx,"full",opts),{thread,message}=job;
  await job.done;
  const first=S.revisions.latest(message.study);
  attachments[0].deleted=true;
  await S.revisions.open(message.study,first);
  assert.equal(opens.at(-1),"%PDF-original");
  const tool=(args)=>S.agents.delegate("revision",{ctx,session:thread},args);
  const afterRemoval=await tool({action:"list"});
  assert.equal(afterRemoval.versions[0].removed,true);
  assert.equal(afterRemoval.versions[0].result,undefined);
  await assert.rejects(tool({action:"adopt",number:1}),/尚未入库/);
  const dir=S.translationDirectory(ctx.parent,opts.arxiv);
  const file=S.editions.file(dir,first.edition).replace(/json$/,"pdf");
  files.set(file,"%PDF-altered");
  await assert.rejects(tool({action:"publish",number:1}),/当前 PDF 不一致/);
  files.set(file,"%PDF-original");
  await tool({action:"publish",number:1});
  assert.equal(attachments.length,2);
  assert.equal(attachments[0].deleted,true);
  assert.equal(first.result,attachments[1].key);
  assert.equal(message.study.result,attachments[1].key);
  await S.revisions.open(message.study,first);
  assert.equal(opens.at(-1),attachments[1].id);
});
test("forked history stays readable but cannot edit, adopt or resume even through an explicit task link",async()=>{
  const {S,ctx,opts,state,attachments,calls}=fixture();
  state.disconnect=false;
  const job=S.startStudy(ctx,"full",opts),{thread,message}=job;
  await job.done;
  const copy=JSON.parse(JSON.stringify(message));
  copy.study.forkOwner=thread.id;
  const fork={id:"fork",messages:[copy,{toolEvents:[{translationSession:thread.id,job:job.id}]}]};
  const tool=action=>S.agents.delegate("revision",{ctx,session:fork},{action,number:1,job:job.id,instruction:"test"});
  assert.equal((await tool("list")).readOnly,true);
  await tool("open");
  for(const action of ["publish","adopt","revise"])await assert.rejects(tool(action),/分叉/);
  assert.throws(()=>S.recompile(ctx,copy.study,"change"),/分叉/);
  assert.throws(()=>S.recompile({...ctx,session:fork},message.study,"change"),/原会话/);
  assert.equal(attachments.length,1);
  assert.equal(calls.filter(c=>c==="workspace").length,0);
});
test("resuming a disconnected follow-up uses the new workspace even with the original edition PDF",async()=>{
  const {S,ctx,opts,state}=fixture();
  state.disconnect=false;
  const job=S.startStudy(ctx,"full",opts),{thread,message}=job;
  await job.done;
  const first=S.revisions.latest(message.study);
  state.disconnect=true;
  const again=S.recompile({...ctx,session:thread},message.study,"改图");
  await again.done;
  assert.equal(again.error,"disconnected");
  const branch=message.study.projectId;
  assert.ok(branch);
  assert.notEqual(branch,first.projectId);
  state.disconnect=false;state.edit=true;
  const next=S.retryStudy(ctx,thread,message,"repair",{resume:true});
  await next.done;
  assert.equal(next.error,undefined);
  assert.equal(S.revisions.latest(message.study).projectId,branch);
  assert.equal(S.revisions.adopted(message.study).projectId,first.projectId);
});
test("I04/I05 adoption, reader lookup and explicit repairs survive skips and restarts",async()=>{
  const {S,ctx,opts,state,calls,attachments}=fixture();
  state.disconnect=false;
  const job=S.startStudy(ctx,"full",{...opts});
  const {thread,message}=job;
  S.plans.edit(thread,message,1,{id:"repair",action:"skip"});
  await job.done;
  assert.equal(job.error,undefined);
  assert.equal(calls.filter(x=>x.startsWith("repair:")).length,0);
  assert.equal(message.study.repairDecision.executed,false);
  state.edit=true;
  S.forgetStudy(message);
  message.study=JSON.parse(JSON.stringify(message.study));
  const again=S.recompile({...ctx,session:thread},message.study,"只改第 4 页");
  await again.done;
  assert.equal(again.error,undefined);
  assert.equal(message.study.repairDecision.executed,true);
  assert.equal(message.study.repairDecision.manual,true);
  assert.equal(message.study.status,"待采用");
  assert.equal(calls.filter(x=>x.startsWith("repair:")).length,1);
  const plan=S.plans.get(thread,message);
  assert.deepEqual(plan.runs.map(r=>r.repairDecision.executed),[false,true]);
  assert.ok(!plan.phases.find(q=>q.id==="repair").override);
  const [first,second]=message.study.revisions;
  await S.revisions.publish(ctx,thread,message,second);
  const before=calls.length;
  const fresh=S.startStudy(ctx,"full",{...opts});
  await fresh.done;
  assert.equal(fresh.error,undefined);
  assert.equal(fresh.result,attachments[1]);
  assert.equal(fresh.message.study.edition,second.edition);
  assert.equal(fresh.message.study.revisions.length,2);
  assert.equal(attachments.length,2);
  assert.equal(calls.length,before);
  const explicit=await S.readTranslation(fresh.thread,ctx,{version:1});
  assert.equal(explicit.rows[0].text,"初稿");
  for(const [i,r] of [first,second].entries()){
    const reader={...ctx,item:attachments[i]};
    const result=await S.readTranslation(ctx.session,reader,{});
    assert.equal(result.rows[0].text,i?"修订":"初稿");
    assert.equal((await S.agents.delegate("revision",{ctx:reader,session:ctx.session},{action:"list"})).reading,i+1);
    S.studyEngine=async job=>({ok:true,project:job.opts.projectId});
    const reply=await S.projects.invoke({ctx:reader,session:ctx.session,signal:new AbortController().signal},"project",{action:"status"});
    assert.equal(reply.project,r.projectId);
  }
  await S.revisions.publish(ctx,thread,message,first);
  const restored=S.startStudy(ctx,"full",{...opts});
  await restored.done;
  assert.equal(restored.result,attachments[0]);
  assert.equal(attachments.length,2);
});
test("local TeX snapshots never resolve arXiv and resume only against their original digest",async()=>{
  const {S,ctx,calls,files}=fixture();
  const hash="b".repeat(64);
  const item={key:"local-"+hash};
  const source=path.join(S.translationDirectory(ctx.parent,null,item),"source.tar");
  files.set(source,hash);
  const job=S.startStudy({...ctx,item},"full",{mode:"tex",repair:false});
  await job.done;
  assert.equal(job.error,undefined);
  assert.equal(job.message.study.item,item.key);
  assert.equal(calls.includes("download"),false);
  assert.equal((await S.editions.load(job.message.study)).zh.a,"初稿");
  S.forgetStudy(job.message);
  files.set(source,"changed");
  const retry=S.retryStudy(ctx,job.thread,job.message,"compile");
  await retry.done;
  assert.match(retry.error,/本地工程副本/);
  assert.equal(calls.filter(c=>c==="compile").length,1);
});
test("TaskBook rebinds the local TeX project and preserves OCR intent across a store reload",async()=>{
  const core=require("./core.cjs");
  const {S,ctx,calls,files,attachments}=fixture(core);
  assert.ok(S.store.book instanceof core.TaskBook);
  const profile="/fixture/transactions.json";
  await S.store.init(profile);
  ctx.session=S.store.createLive(ctx.key,"opencode","default");
  const hash="c".repeat(64),item={key:"local-"+hash};
  files.set(path.join(S.translationDirectory(ctx.parent,null,item),"source.tar"),hash);
  const tex=S.startStudy({...ctx,item},"full",{mode:"tex",repair:false});
  await tex.done;
  assert.equal(tex.error,undefined);
  const source={id:42,parentID:ctx.parent.id,libraryID:1,key:"PUB00001",attachmentModificationTime:123,
    getFilePathAsync:async()=>"/fixture/publisher.pdf",isPDFAttachment:()=>true,getField:()=>"Publisher"};
  files.set("/fixture/publisher.pdf","original");
  attachments.push(source);
  const checked=[];
  S.pdfSource={extract(job){checked.push(job.opts.ocr);throw Error("OCR unavailable");}};
  const pdf=S.startStudy({...ctx,item:source},"full",{mode:"current",ocr:true});
  await pdf.done;
  assert.equal(pdf.error,"OCR unavailable");
  await S.store.flush();
  await S.store.init(profile);
  const reload=job=>{
    const session=S.store.allSessions().find(s=>s.id===job.thread.id);
    const message=session.messages.find(m=>m.study?.id===job.id);
    assert.notEqual(message,job.message);
    assert.equal(S.studyJob(message),null);
    return [session,message];
  };
  const [ts,tm]=reload(tex);
  const fresh=S.retryStudy({...ctx,item:source},ts,tm,"compile");
  await fresh.done;
  assert.equal(fresh.error,undefined);
  assert.equal(fresh.ctx.item.key,item.key);
  assert.equal(fresh.message.study.item,item.key);
  assert.equal(fresh.message.study.inputHash,hash);
  assert.equal(S.store.book.jobs.get(tm.study.id),fresh);
  assert.equal(calls.filter(c=>c==="translate").length,1);
  assert.ok(!calls.includes("download"));
  const [ps,pm]=reload(pdf);
  const retry=S.retryStudy(ctx,ps,pm,"source");
  await retry.done;
  assert.deepEqual(checked,[true,true]);
  assert.equal(retry.message.study.ocr,true);
  assert.equal(retry.ctx.item,source);
});
test("an unrelated namesake cannot suppress translation, and a renamed delivery verifies by key",async()=>{
  const {S,ctx,opts,state,attachments,files,calls}=fixture();
  const title="中文译文 · arXiv "+opts.arxiv+" · LaTeX · 源稿版";
  files.set("/unrelated","%PDF-unrelated");
  const unrelated={key:"NOTMINE1",id:100,parentID:ctx.parent.id,isPDFAttachment:()=>true,
    getField:()=>title,fileExists:()=>true,getFilePathAsync:()=>"/unrelated"};
  attachments.push(unrelated);
  const estimate=()=>S.editions.preflight(ctx,ctx.parent,opts.arxiv);
  assert.equal((await estimate()).requests,null);
  state.disconnect=false;
  const first=S.startStudy(ctx,"full",{...opts});
  await first.done;
  assert.equal(first.error,undefined);
  assert.equal(first.result,attachments[1]);
  assert.equal(first.message.study.publication.proof,"imported");
  assert.equal(files.get("/unrelated"),"%PDF-unrelated");
  assert.equal(calls.filter(c=>c==="translate").length,1);
  first.result.getField=()=>"renamed";
  assert.equal((await estimate()).requests,0);
  const again=S.startStudy(ctx,"full",{...opts});
  await again.done;
  assert.equal(again.result,first.result);
  assert.equal(again.message.study.edition,first.message.study.edition);
  assert.equal(calls.filter(c=>c==="translate").length,1);
});
test("a missing adopted delivery blocks both preflight and automatic fallback to a previous edition",async()=>{
  const {S,ctx,opts,state,attachments,files,calls}=fixture();
  state.disconnect=false;
  const job=S.startStudy(ctx,"full",{...opts});
  await job.done;
  state.edit=true;
  await S.recompile({...ctx,session:job.thread},job.message.study,"修订").done;
  const r=S.revisions.latest(job.message.study);
  await S.revisions.publish(ctx,job.thread,job.message,r);
  assert.equal(attachments.length,2);
  const file=await attachments[1].getFilePathAsync();
  const before=calls.length;
  for(const contents of [undefined,"%PDF-manual-edit"]){
    files.set(file,contents);
    const estimate=await S.editions.preflight(ctx,ctx.parent,opts.arxiv);
    assert.equal(estimate.requests,null);
    assert.match(estimate.basis,/同步/);
    const again=S.startStudy(ctx,"full",{...opts});
    await again.done;
    assert.match(again.error,/同步/);
    assert.equal(calls.length,before);
    assert.equal(r.result,attachments[1].key);
    await assert.rejects(S.revisions.publish(ctx,job.thread,job.message,r,null,true),/同步/);
  }
  await S.revisions.publish(ctx,job.thread,job.message,r);
  assert.equal(attachments.length,3);
  assert.equal(r.previousPublications[0].result,attachments[1].key);
  assert.equal(files.get(file),"%PDF-manual-edit");
});
test("a legacy delivery requires its private edition PDF to backfill a missing digest",async()=>{
  const {S,ctx,opts,state,files}=fixture();
  state.disconnect=false;
  const job=S.startStudy(ctx,"full",{...opts});
  await job.done;
  const info=job.message.study,r=S.revisions.latest(info);
  delete info.publication;
  delete r.publication;
  const file=S.editions.file(S.translationDirectory(ctx.parent,opts.arxiv),r.edition).replace(/json$/,"pdf");
  const original=files.get(file);
  files.delete(file);
  assert.equal((await S.editions.preflight(ctx,ctx.parent,opts.arxiv)).requests,null);
  files.set(file,original);
  assert.equal((await S.editions.preflight(ctx,ctx.parent,opts.arxiv)).requests,0);
  assert.equal(r.publication.proof,"legacy");
});
test("a chosen recovery candidate is linked without another import or a private PDF",async()=>{
  const {S,ctx,opts,state,attachments,files}=fixture();
  const job=S.startStudy(ctx,"full",opts);
  await job.done;
  const {thread,message}=job,r=S.revisions.latest(message.study);
  state.crash=true;
  const publish=choice=>S.revisions.publish(ctx,thread,message,r,null,false,choice);
  await assert.rejects(publish(),/crash/);
  state.crash=false;
  const first=attachments[0],second={...first,key:"OTHERPDF",id:11,getField:()=>"renamed"};
  attachments.push(second);
  await assert.rejects(publish(),/多个相同/);
  assert.deepEqual(r.publication.candidates,[first.key,second.key]);
  const file=S.editions.file(S.translationDirectory(ctx.parent,opts.arxiv),r.edition).replace(/json$/,"pdf");
  files.delete(file);
  await publish(second.key);
  assert.equal(r.publication.proof,"reconciled");
  assert.equal(r.result,second.key);
  assert.equal(attachments.length,2);
  assert.equal(message.study.stage,"repair");
});
test("the first committed key blocks duplicate translation and is adopted automatically after sync",async()=>{
  const {S,ctx,opts,state,attachments,calls,files}=fixture();
  state.disconnect=false;
  const set=files.set;
  let pending;
  files.set=function(file,contents){
    if(file==="/import/10"){pending=contents;return this;}
    return set.call(this,file,contents);
  };
  const run=async()=>{
    const job=S.startStudy(ctx,"full",{...opts});
    await job.done;
    return job;
  };
  const job=await run(),info=job.message.study;
  assert.match(job.error,/同步/);
  assert.equal(info.publication.result,attachments[0].key);
  assert.equal(S.revisions.adopted(info),undefined);
  const estimate=()=>S.editions.preflight(ctx,ctx.parent,opts.arxiv);
  assert.match((await estimate()).basis,/同步/);
  assert.match((await run()).error,/同步/);
  files.set=set;
  files.set("/import/10",pending);
  assert.equal((await estimate()).requests,0);
  const fresh=await run();
  assert.equal(fresh.error,undefined);
  assert.equal(fresh.result,attachments[0]);
  assert.equal(S.revisions.adopted(info).result,attachments[0].key);
  assert.equal(info.status,"已完成");
  assert.equal(info.error,undefined);
  assert.equal(attachments.length,1);
  assert.equal(calls.filter(c=>c==="translate").length,1);
});

test("I05 a skipped first run, inspection, rejected trial and empty trial cannot satisfy a revision request",async()=>{
  for(const result of ["inspect","reject","empty"]){
    const {S,ctx,opts,state,attachments,calls,files}=fixture();
    state.disconnect=false;
    const initial=S.startStudy(ctx,"full",opts),{thread,message}=initial;
    S.plans.edit(thread,message,1,{id:"repair",action:"skip"});
    await initial.done;
    const first=S.revisions.adopted(message.study);
    S.repairWithTools=async(job,session,{accept,zh})=>{
      if(result==="empty"){
        files.set(path.join(S.translationDirectory(ctx.parent,opts.arxiv),"candidate.pdf"),"%PDF-original");
        assert.equal(await accept({pdfReady:true,issues:[]},{...zh},{}),false);
      }
      job.reviewOnly=result!=="empty";
      job.declined=result==="reject";
    };
    const revision=S.recompile({...ctx,session:thread},message.study,"只改第 4 页");
    await revision.done;
    assert.equal(message.study.goal,"revise");
    assert.equal(message.study.waitingReason,"unchanged");
    assert.equal(message.study.status,"等待处理");
    assert.equal(message.study.stage,"repair");
    assert.equal(message.study.repairDecision.executed,true);
    assert.equal(message.study.repairDecision.outcome,result==="inspect"?"inspected":result==="reject"?"rejected":"unchanged");
    assert.equal(message.study.revisions.length,1);
    assert.equal(S.revisions.adopted(message.study).edition,first.edition);
    assert.equal(attachments.length,1);
    assert.equal(calls.filter(c=>c==="translate").length,1);
    const run=S.plans.get(thread,message).runs.at(-1);
    assert.equal(run.goal,"revise");
    assert.equal(run.base,first.edition);
    assert.equal(run.instruction,"只改第 4 页");
    assert.equal(run.attempts.at(-1).state,"waiting");
    const end=S.retryStudy(ctx,thread,message,"repair",{resume:true,skip:true});
    await end.done;
    assert.equal(end.error,undefined);
    assert.equal(message.study.result,first.result);
    assert.equal(attachments.length,1);
    assert.equal(run.attempts.at(-1).state,"waiting");
  }
});

test("R3 emits seven real attempt receipts, a report-only replay does not compile, republish or run repair",async()=>{
  const {S,ctx,opts,state,calls,attachments}=fixture();
  state.disconnect=false;
  const first=S.startStudy(ctx,"full",opts),{thread,message}=first;
  await first.done;
  const p=S.plans.get(thread,message);
  const phases=["acquire","source","translate","compile","review","repair","publish"];
  const run=p.runs.at(-1);
  assert.deepEqual(run.attempts.map(a=>a.phaseId),phases);
  for(const [i,row] of run.attempts.entries()){
    assert.equal(row.attemptId,run.id+"/"+phases[i]);
    assert.equal(row.state,"done");
    assert.equal(row.runId,run.id);
  }
  assert.equal(run.attempts[3].inputRef,run.attempts[2].outputRef);
  assert.equal(run.attempts[4].inputRef,run.attempts[3].outputRef);
  assert.equal(run.attempts[6].outputRef,attachments[0].key);
  calls.length=0;
  const replay=S.retryStudy(ctx,thread,message,"review");
  await replay.done;
  assert.equal(replay.error,undefined);
  assert.equal(message.study.goal,"inspect");
  assert.equal(message.study.inspection.edition,run.attempts[3].outputRef);
  assert.deepEqual(calls,[]);
  assert.equal(attachments.length,1);
  assert.equal(message.study.revisions.length,1);
  assert.equal(message.study.result,attachments[0].key);
  assert.equal(message.study.status,"已完成");
  assert.deepEqual(p.runs.at(-1).attempts.map(a=>[a.phaseId,a.state]),[["review","done"],["repair","skipped"],["publish","skipped"]]);
});

test("R3 manual prerequisites block compilation and a dependent tool runs once per requested attempt",async()=>{
  const {S,ctx,opts,state,calls}=fixture();
  state.disconnect=false;
  let confirm;
  const ready=new Promise(resolve=>{confirm=resolve;});
  S.templates={active:()=>false,async perform(run,phase){
    assert.equal(phase.id,"lookup");
    calls.push("lookup");
    return "found";
  }};
  const first=S.startStudy({...ctx,planOverlay:{phases:[
    {id:"lookup",title:"读取附件",executor:"tool",tool:"read",anchor:"compile",dependsOn:["translate"]},
    {id:"confirm",title:"确认编译",executor:"user",anchor:"compile",dependsOn:["lookup"]}
  ]}},"full",opts),{thread,message}=first;
  const p=S.plans.get(thread,message);
  const original=first.update;
  first.update=function(...args){
    if(p.phases.find(q=>q.id==="confirm").state==="waiting")confirm();
    return original.apply(this,args);
  };
  await Promise.race([ready,first.done.then(()=>assert.fail(first.error || "compiled before confirmation"))]);
  assert.equal(calls.filter(c=>c==="lookup").length,1);
  assert.equal(calls.includes("compile"),false);
  S.plans.edit(thread,message,p.version,{id:"confirm",action:"complete",reason:"OK"});
  await first.done;
  assert.equal(first.error,undefined);
  assert.equal(calls.filter(c=>c==="lookup").length,1);
  await S.retryStudy(ctx,thread,message,"compile").done;
  assert.equal(calls.filter(c=>c==="lookup").length,1);
});
