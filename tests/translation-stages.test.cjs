const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const path=require("node:path");
function fixture(){
  let seq=0;
  const files=new Map(),calls=[],attachments=[];
  const parent={key:"ABCDEFGH",id:1,libraryID:1,isRegularItem:()=>true,isEditable:()=>true,
    getField:()=>"Paper",getAttachments:()=>attachments};
  const state={model:"invalid",publish:true};
  const ctx={key:"1:ABCDEFGH",win:{AbortController},parent,title:"Paper"};
  const opts={arxiv:"2401.16889v2",mode:"tex",repair:true};
  const io={makeDirectory(){},computeHexDigest:()=>"digest",exists:key=>files.has(key),
    readUTF8:k=>files.get(k),writeUTF8:(k,v)=>files.set(k,v),read:k=>Buffer.from(files.get(k)).slice(0,5),
    copy(k,t){if(!files.has(k))throw Error("missing "+k);files.set(t,files.get(k));}};
  const Zotero={Profile:{dir:"fixture"},Utilities:{randomString:n=>String(++seq).padStart(n,"0")},
    Items:{get:a=>a,getByLibraryAndKey:()=>parent},Libraries:{get:()=>({filesEditable:true})},
    Attachments:{importFromFile({file,title}){
      calls.push("publish:"+files.get(file));
      if(!state.publish)throw Error("文库锁定");
      const pdf={key:"PDF"+seq,parentID:1,isPDFAttachment:()=>true,getField:()=>title,fileExists:()=>true};
      attachments.push(pdf);return pdf;
    }}};
  const chrome={importESModule:()=>({Subprocess:{async call({arguments:args,workdir:dir}){
    const [mode,,main]=args.slice(4);
    calls.push(mode);
    if(main)(state.mains ||= []).push([mode,main]);
    const report={issues:[{message:"越界",severity:"error"}],pdfReady:true,pages:2};
    let json=JSON.stringify(mode==="prepare"?{segments:[{id:"b-1",text:"Text"}]}:report);
    if(state.choices && !main)json=JSON.stringify({mainChoices:state.choices});
    if(mode==="compile")files.set(path.join(dir,"chinese.pdf"),"%PDF-base");
    return {stdout:{readString(){const out=json;json="";return out;}},stderr:{readString(){return "";}},wait:()=>({exitCode:0})};
  }}})};
  const S={
    config:()=>({managed:{url:"https://test",model:state.model},fullURL:"https://test",fullModel:state.full===false?"":"translate"}),
    endpoint:u=>u,parseArxiv:id=>id,refreshStudySessions(){},
    arxiv:{resolve:(_,id)=>id,file(job,id){
      const file=path.join(S.translationDirectory(parent,id),"source.tar");
      if(!files.has(file)){calls.push("source");files.set(file,"source");}
    }},
    discardFallbacks:async()=>{},translateBlocks(job){calls.push("translate");return new Map([["b-1","原译"]]);},
    repairWithTools:async(job,s,{accept,zh})=>{
      calls.push(job.config.managed.model+":"+zh["b-1"]);
      if(state.adopt){
        files.set(path.join(S.translationDirectory(parent,opts.arxiv),"candidate.pdf"),"%PDF-repaired");
        await accept({pdfReady:true,pages:1,issues:[]},{"b-1":"改译"},{});
      }
      if(state.model==="invalid")throw Error("模型不可用");
    }};
  for(const mod of ["store","agents","translation-agent","translation-stages","tasks","translation","study"])
    new Function("Scholar","Zotero","ChromeUtils","PathUtils","IOUtils",fs.readFileSync("plugin/src/"+mod+".js","utf8"))(S,Zotero,chrome,path,io);
  const session=ctx.session=S.store.createLive(ctx.key,"chat","medium");
  return {S,ctx,opts,state,calls,files,session,attachments};
}
test("multiple TeX roots wait without billing, resume on disk, keep the selected root for repair and allow switching",async()=>{
  const {S,ctx,opts,state,calls,attachments}=fixture();
  const [main,alt]=state.choices=["paper/main.tex","extra/main.tex"];
  state.model="correct";
  const initial=S.startStudy(ctx,"full",opts),msg=initial.message,session=initial.thread;
  await initial.done;
  assert.deepEqual(calls,["source","baseline"]);
  assert.equal(msg.study.status,"待选择");
  assert.equal(msg.study.failed,false);
  assert.equal(S.studyActive(session.id),false);
  assert.deepEqual(msg.study.stages.map(r=>r.state),["choice","pending","pending","pending","pending"]);
  S.forgetStudy(msg);
  msg.study=JSON.parse(JSON.stringify(msg.study));
  assert.throws(()=>S.retryStudy(ctx,session,msg,"source"),/主文件/);
  assert.throws(()=>S.retryStudy(ctx,session,msg,"source",{main:"../paper/main.tex"}),/主文件/);
  calls.length=0;
  await S.retryStudy(ctx,session,msg,"source",{main}).done;
  assert.equal(msg.study.id,initial.id);
  assert.equal(msg.study.status,"已完成");
  assert.equal(msg.study.main,main);
  assert.equal((await S.editions.load(msg.study)).main,main);
  assert.deepEqual(calls,["baseline","prepare","translate","compile","correct:原译","publish:%PDF-base"]);
  S.forgetStudy(msg);
  await S.retryStudy(ctx,session,msg,"compile").done;
  assert.deepEqual(state.mains,["baseline","prepare","compile","compile"].map(m=>[m,main]));
  const local=S.recompile({...ctx,session},msg.study,"",true);
  await local.done;
  assert.equal(local.opts.main,main);
  assert.equal(local.error,undefined);
  await S.retryStudy(ctx,session,msg,"source",{main:alt}).done;
  assert.equal(msg.study.main,alt);
  assert.ok(attachments.at(-1).getField("title").includes(alt));
  assert.deepEqual(state.mains.slice(-3),["baseline","prepare","compile"].map(m=>[m,alt]));
});
test("retrying an old ambiguous source failure opens the picker on the existing task",async()=>{
  const {S,ctx,opts,state,calls,session}=fixture();
  state.choices=["main.tex","supplement.tex"];
  const message={role:"assistant",study:{...opts,id:"legacy",kind:"full",title:"Paper",library:1,parent:ctx.parent.key,
    stage:"source",failed:true,error:"没有唯一可识别的 TeX 主文件。",stages:[{key:"source",state:"waiting"}]}};
  session.messages.push(message);
  await S.retryStudy(ctx,session,message,"source").done;
  assert.deepEqual(session.messages,[message]);
  assert.equal(message.study.id,"legacy");
  assert.equal(message.study.error,undefined);
  assert.equal(message.study.status,"待选择");
  assert.deepEqual(message.study.mainChoices,state.choices);
  assert.deepEqual(calls,["source","baseline"]);
});
test("failed repair suspends publication, survives lost live job and resumes with new model and immutable PDF",async()=>{
  const {S,ctx,opts,state,calls,files,attachments}=fixture();
  const first=S.startStudy(ctx,"full",opts),session=first.thread;
  await first.done;
  assert.equal(first.error,"模型不可用");
  const msg=first.message;
  assert.equal(msg.study.stages.at(-2).state,"waiting");
  assert.equal(attachments.length,0);
  S.forgetStudy(msg);
  msg.study=JSON.parse(JSON.stringify(msg.study));
  state.model="fixed";state.publish=false;state.full=false;
  calls.length=0;
  const again=S.retryStudy(ctx,session,msg,"repair",{resume:true});
  await again.done;
  assert.equal(again.error,"文库锁定");
  assert.deepEqual(calls,["fixed:原译","publish:%PDF-base"]);
  state.publish=true;
  for(const key of files.keys())if(key.endsWith("chinese.pdf"))files.set(key,"%PDF-unrelated");
  calls.length=0;
  await S.retryStudy(ctx,session,msg,"publish").done;
  assert.deepEqual(calls,["publish:%PDF-base"]);
  assert.equal(attachments.length,1);
  assert.equal(msg.study.status,"已完成");
  const user={role:"user",text:"keep"},other={role:"assistant",parentTask:"other",agent:"repair"};
  session.messages.push(user,other,{role:"assistant",agent:"repair",parentTask:first.id,text:"stale"});
  calls.length=0;
  const redo=S.retryStudy(ctx,session,msg,"compile");
  assert.deepEqual(msg.study.stages.map(s=>s.state),["done","done","running","invalid","invalid"]);
  assert.equal(msg.study.result,undefined);
  assert.deepEqual(session.messages,[msg,user,other]);
  await redo.done;
  assert.deepEqual(calls,["compile","fixed:原译","publish:%PDF-base"]);
  assert.equal(attachments.length,2);
});
test("continue keeps an explicitly adopted trial, stage retry rewinds it and skip never calls a model",async()=>{
  for(const resume of [true,false]){
    const {S,ctx,opts,state,calls}=fixture();
    state.adopt=true;
    const first=S.startStudy(ctx,"full",opts),session=first.thread;
    await first.done;
    state.adopt=false;state.model="fixed";calls.length=0;
    await S.retryStudy(ctx,session,first.message,"repair",{resume}).done;
    assert.deepEqual(calls,resume?["fixed:改译","publish:%PDF-repaired"]:["fixed:原译","publish:%PDF-base"]);
  }
  const {S,ctx,opts,calls}=fixture();
  const first=S.startStudy(ctx,"full",opts),session=first.thread;await first.done;calls.length=0;
  await S.retryStudy(ctx,session,first.message,"repair",{resume:true,skip:true}).done;
  assert.deepEqual(calls,["publish:%PDF-base"]);
  assert.equal(first.message.study.stages.at(-2).state,"skipped");
});
test("restart at translation drops the prior edition and leaves unsuccessful downstream stages invalid",async()=>{
  const {S,ctx,opts,state,calls}=fixture();
  state.model="correct";
  const initial=S.startStudy(ctx,"full",opts),session=initial.thread;
  await initial.done;
  const receipt=initial.message;
  const old=receipt.study.edition;
  assert.ok(old && receipt.study.result);
  calls.length=0;state.full=false;
  const restart=S.retryStudy(ctx,session,receipt,"translate");
  assert.equal(restart.opts.fresh,true);
  await restart.done;
  assert.equal(receipt.study.stage,"translate");
  assert.equal(receipt.study.edition,undefined);
  assert.equal(receipt.study.result,undefined);
  assert.deepEqual(receipt.study.stages.map(r=>r.state),["done","waiting","invalid","invalid","invalid"]);
  assert.throws(()=>S.retryStudy(ctx,session,receipt,"repair"),/不可重试/);
  await assert.rejects(S.editions.load(receipt.study),/还没有可用译稿/);
  assert.deepEqual(calls,[]);
  state.full=true;
  const again=S.retryStudy(ctx,session,receipt);
  assert.equal(again.opts.fresh,false);
  await again.done;
  assert.notEqual(old,receipt.study.edition);
  assert.deepEqual(calls,["prepare","translate","compile","correct:原译","publish:%PDF-base"]);
});
test("pre-stage failure receipts reuse their exact edition instead of billing for a new translation",async()=>{
  const {S,ctx,opts,state,calls}=fixture();
  const first=S.startStudy(ctx,"full",opts),session=first.thread;
  await first.done;
  const message=first.message;
  delete message.study.stages;delete message.study.stage;
  S.forgetStudy(message);
  state.full=false;state.model="correct";calls.length=0;
  await S.retryStudy(ctx,session,message,"repair",{resume:true}).done;
  assert.deepEqual(calls,["baseline","compile","correct:原译","publish:%PDF-base"]);
  assert.equal(message.study.status,"已完成");
});
test("a delayed tool launch never steals focus or copies the caller's messages, draft or provider session",async()=>{
  const {S,ctx,session:caller,state,opts}=fixture();
  Object.assign(caller,{remoteId:"old",endpoint:"old",draft:"draft"});
  caller.messages.push({role:"user",text:"请翻译"});
  const other=S.store.createLive(ctx.key,"opencode","high");
  state.choices=["article.tex","supplement.tex"];
  const task=S.startStudy(ctx,"full",opts);
  await task.done;
  const project=S.store.liveProject(ctx.key);
  assert.equal(project.active,other.id);
  assert.equal(project.sessions.length,3);
  assert.equal(task.thread.backend,caller.backend);
  assert.equal(task.thread.effort,caller.effort);
  assert.equal(task.thread.remoteId,null);
  assert.ok(!task.thread.endpoint && !task.thread.draft);
  assert.deepEqual(task.thread.messages,[task.message]);
  assert.equal(caller.draft,"draft");
  assert.equal(caller.messages.length,1);
  assert.equal(other.messages.length,0);
});
test("two slash translations keep separate requests and reports even with identical titles",async()=>{
  const {S,ctx,session:origin,state}=fixture();
  state.choices=["article.tex","supplement.tex"];
  S.arxivID=()=>"2401.16889v2";
  const project=S.store.liveProject(ctx.key);
  async function translate(session){
    await S.agents.route(ctx,session,"/翻译");
    const current=project.sessions.find(s=>s.id===project.active);
    assert.notEqual(current,session);
    assert.equal(current.messages[0].text,"/翻译");
    const job=S.studyJob(current.messages[1]);
    await job.done;
    assert.equal(job.message.study.status,"待选择");
    return current;
  }
  const a=await translate(origin),b=await translate(a);
  assert.equal(project.sessions.length,3);
  assert.equal(origin.messages.length,0);
  assert.equal(a.messages.length,2);
  assert.equal(b.messages.length,2);
  assert.notEqual(a.title,b.title);
  assert.notEqual(a.messages[1].study.id,b.messages[1].study.id);
});
