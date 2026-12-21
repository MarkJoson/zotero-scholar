const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const path=require("node:path");
async function adoptLatest(S,ctx,session,message){
  assert.equal(message.study.status,"待采用");
  const version=S.revisions.latest(message.study);
  await S.revisions.publish(ctx,session,message,version);
  assert.equal(message.study.result,version.result);
}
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
    Items:{get:a=>a,getByLibraryAndKey:(_,key)=>attachments.find(a=>a.key===key) || parent},Libraries:{get:()=>({filesEditable:true})},
    Attachments:{importFromFile({file,title}){
      calls.push("publish:"+files.get(file));
      if(!state.publish)throw Error("文库锁定");
      const pdf={key:"PDF"+seq,parentID:1,isPDFAttachment:()=>true,getField:()=>title,getFilePathAsync:()=>file,fileExists:()=>true};
      attachments.push(pdf);return pdf;
    }}};
  const chrome={importESModule:()=>({Subprocess:{async call({arguments:args,workdir:dir}){
    const [mode,,main,id,raw]=args.slice(4);
    calls.push(mode);
    if(main)(state.mains ||= []).push([mode,main]);
    const report={issues:[{kind:"page_overflow",confirmed:true,message:"越界",severity:"error"}],pdfReady:true,pages:2};
    let json=JSON.stringify(mode==="prepare"?{segments:[{id:"b-1",text:"Text"}]}:report);
    if(mode==="workspace" && JSON.parse(raw).action==="fork"){
      state.fork={from:JSON.parse(raw).from,id};
      json=JSON.stringify({ok:true});
    }
    let process=[];
    if(state.worker){
      const data=await state.worker({mode,main,id,args:raw && JSON.parse(raw)});
      if(data){
        json=JSON.stringify(data);
        if(data.compiler){
          const event={event:"process",...data.compiler};
          const frames=["start","exit"].map(phase=>JSON.stringify({...event,phase})).join("\n");
          process=[frames.slice(0,15),frames.slice(15)];
        }
      }
    }
    if(state.choices && !main)json=JSON.stringify({mainChoices:state.choices});
    if(mode==="compile")files.set(path.join(dir,"chinese.pdf"),"%PDF-base");
    return {stdout:{readString(){const out=json;json="";return out;}},stderr:{readString(){return process.shift() || "";}},wait:()=>({exitCode:0})};
  }}})};
  const S={core:require("./core.cjs"),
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
  for(const mod of ["store","events","agents","agent-turn","project","translation-agent","translation-stages","repair-policy","tasks","translation","revisions","study"])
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
  assert.deepEqual(msg.study.stages.map(r=>r.state),["done","choice","pending","pending","pending","pending","pending"]);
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
  assert.equal(local.id,initial.id);
  assert.equal(local.message,msg);
  assert.equal(state.fork.from,initial.id);
  assert.notEqual(state.fork.id,initial.id);
  assert.equal(S.revisions.list(msg.study).length>=2,true);
  await S.retryStudy(ctx,session,msg,"source",{main:alt}).done;
  assert.equal(msg.study.main,alt);
  await adoptLatest(S,ctx,session,msg);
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
  assert.deepEqual(msg.study.stages.map(s=>s.state),["done","done","done","pending","invalid","invalid","invalid"]);
  assert.equal(msg.study.result,undefined);
  assert.deepEqual(session.messages.slice(0,3),[msg,user,other]);
  assert.equal(session.messages.at(-1).text,"stale");
  await redo.done;
  assert.equal(attachments.length,1);
  await adoptLatest(S,ctx,session,msg);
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
  assert.deepEqual(receipt.study.stages.map(r=>r.state),["done","done","waiting","invalid","invalid","invalid","invalid"]);
  assert.throws(()=>S.retryStudy(ctx,session,receipt,"repair"),/不可重试/);
  await assert.rejects(S.editions.load(receipt.study),/还没有可用译稿/);
  assert.deepEqual(calls,[]);
  state.full=true;
  const again=S.retryStudy(ctx,session,receipt);
  assert.equal(again.opts.fresh,false);
  await again.done;
  assert.notEqual(old,receipt.study.edition);
  await adoptLatest(S,ctx,session,receipt);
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
test("staging a translation does not leave an empty session after a failed commit or steal focus",async()=>{
  const {S,ctx,session,opts,calls}=fixture();
  const project=S.store.liveProject(ctx.key);
  S.plans={get(){}};
  const operation={};
  const first=S.startStudy({...ctx,operation},"full",opts);
  assert.deepEqual(project.sessions,[session]);
  operation.apply();
  assert.equal(project.active,first.owner);
  operation.rollback();
  assert.deepEqual(project.sessions,[session]);
  assert.equal(project.active,session.id);
  const retry={};
  const second=S.startStudy({...ctx,operation:retry},"full",opts);
  const other=S.store.createLive(ctx.key,"opencode","high");
  retry.apply();
  assert.equal(project.active,other.id);
  assert.deepEqual(project.sessions,[second.thread,other,session]);
  assert.deepEqual(calls,[]);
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

const failedBuild={error:"unexpected failure",ok:false,compiler:{program:"compiler",args:["--test"],exitCode:7,stderr:"bad option",logs:["logs/build.stderr"]}};
test("a failed source build reaches OpenCode before translation, real process frames survive arbitrary chunks",async()=>{
  const {S,ctx,opts,state,calls}=fixture();
  let job;
  state.worker=({mode,id,args})=>{
    assert.equal(id,job.id);
    if(mode==="baseline")return failedBuild;
    if(mode==="workspace"){
      if(args.action==="bash")return {exitCode:0,changes:[{path:"src/main.tex"}]};
      assert.equal(args.action,"check");
      return {ok:true,compiler:{...failedBuild.compiler,exitCode:0,stderr:""}};
    }
  };
  S.generate=async({research,messages})=>{
    const request=JSON.parse(messages[1].content);
    assert.equal(request.diagnostic.compiler.stderr,"bad option");
    assert.equal(request.job,job.id);
    assert.ok(request.goal);
    assert.equal(calls.includes("translate"),false);
    assert.deepEqual(research.tools.map(t=>t.name),["project","bash"]);
    await research.invoke("bash",{command:"fix"});
    return "已改动";
  };
  job=S.startStudy(ctx,"full",opts);
  await job.done;
  assert.deepEqual(calls.slice(0,6),["source","baseline","workspace","workspace","prepare","translate"]);
  assert.deepEqual(job.message.study.timeline.map(e=>e.status),["error","completed"]);
  assert.equal(job.message.study.diagnostic,undefined);
  assert.equal(job.message.study.activity[0].text,"已改动");
});
test("an unsupported model claim cannot advance the job or spend translation tokens",async()=>{
  const {S,ctx,opts,state,calls}=fixture();
  state.worker=()=>failedBuild;
  S.generate=async()=>"我修好了。";
  const job=S.startStudy(ctx,"full",opts);
  await job.done;
  assert.deepEqual(calls,["source","baseline"]);
  assert.equal(job.message.study.stage,"source");
  assert.equal(job.message.study.diagnostic.compiler.exitCode,7);
  assert.equal(job.message.study.stages.find(s=>s.key==="source").state,"waiting");
  assert.match(job.error,/unexpected failure/);
});
test("a reader follows an explicit task link after restart and cannot supply worker paths",async()=>{
  const {S,ctx,opts,state,session}=fixture();
  state.worker=()=>failedBuild;
  const job=S.startStudy(ctx,"full",{...opts,repair:false});
  await job.done;
  S.forgetStudy(job.message);
  const target=job.thread.id,signal=new AbortController().signal;
  const scope={ctx,session,signal};
  const args={job:job.id,action:"read",path:"logs/build.stderr",projectId:"unrelated"};
  await assert.rejects(S.agents.delegate("project",scope,args),/工程/);
  session.messages.push({toolEvents:[{translationSession:target}]});
  state.worker=({id,args:request})=>{
    assert.equal(id,job.id);
    assert.deepEqual(request,{action:"read",path:"logs/build.stderr"});
    return {text:"bad option"};
  };
  job.thread.messages.push({study:{...job.message.study,id:"different"}});
  await assert.rejects(S.agents.delegate("project",scope,{...args,job:"different"}),/工程/);
  const response=await S.agents.delegate("project",scope,args);
  assert.equal(response.text,"bad option");
  await assert.rejects(S.agents.delegate("project",scope,{...args,job:"../../../"}),/工程/);
});

test("a source retry keeps prior evidence and consumes the instruction at the right stage",async()=>{
  const {S,ctx,opts,state,calls}=fixture();
  state.worker=()=>failedBuild;
  const job=S.startStudy(ctx,"full",{...opts,repair:false});
  await job.done;
  S.forgetStudy(job.message);
  job.message.study=JSON.parse(JSON.stringify(job.message.study));
  const hint="核对本地模板";
  S.generate=async({messages,research})=>{
    assert.equal(JSON.parse(messages[1].content).hint,hint);
    await research.invoke("project",{action:"check"});
    return "已验证";
  };
  state.worker=({mode})=>{
    if(mode==="baseline")return failedBuild;
    if(mode==="workspace")return {ok:true,compiler:{...failedBuild.compiler,exitCode:0}};
    if(mode==="compile")return {pdfReady:true,pages:2,issues:[]};
  };
  const retry=S.retryStudy(ctx,job.thread,job.message,"source",{resume:true,hint,repair:true});
  await retry.done;
  const [previous]=job.message.study.previousRuns;
  assert.equal(previous.timeline[0].result.stderr,"bad option");
  assert.equal(previous.diagnostic.compiler.exitCode,7);
  assert.equal(retry.error,undefined);
  assert.equal(retry.hint,undefined);
  assert.equal(calls.filter(c=>c==="translate").length,1);
  assert.equal(calls.some(c=>c.startsWith("invalid:")),false);
});

test("a trial branches lazily and cannot change the adopted project's identity before acceptance",async()=>{
  const {S,ctx,opts,state}=fixture();
  const job=S.startStudy(ctx,"full",{...opts,repair:false});
  await job.done;
  const parent=job.message.study.projectId;
  let revision;
  state.worker=({mode,id,args})=>{
    assert.equal(mode,"workspace");
    if(args.action==="fork")return {ok:true};
    if(args.action==="bash")revision=id;
    return {ok:true};
  };
  const scope={job,trial:true,signal:job.signal};
  await S.projects.invoke(scope,"bash",{command:"inspect"});
  await S.projects.invoke(scope,"project",{action:"check"});
  assert.deepEqual(state.fork,{from:parent,id:revision});
  assert.notEqual(revision,parent);
  assert.equal(job.trialProject,revision);
  assert.equal(job.message.study.projectId,parent);
});
test("source agent edits via project without shell, and automatically verifies before translation",async()=>{
  const {S,ctx,opts,state,calls}=fixture();
  state.worker=({mode,args})=>{
    if(mode==="baseline")return failedBuild;
    if(mode==="workspace"){
      if(args.action==="edit"){
        assert.deepEqual(args,{action:"edit",path:"main.tex",oldText:"before",newText:"after"});
        return {draft:true,changes:[{path:"src/main.tex"}]};
      }
      assert.equal(args.action,"check");
      return {ok:true};
    }
  };
  S.generate=async({research})=>{
    const result=await research.invoke("project",{action:"edit",path:"main.tex",oldText:"before",newText:"after",from:"bad"});
    assert.ok(result.draft);
    return "已修改";
  };
  const job=S.startStudy(ctx,"full",opts);
  await job.done;
  assert.deepEqual(calls.slice(0,6),["source","baseline","workspace","workspace","prepare","translate"]);
});
test("project edits fork for a PDF trial, reads stay on original until first write",async()=>{
  const {S,ctx,opts,state}=fixture();
  const job=S.startStudy(ctx,"full",{...opts,repair:false});
  await job.done;
  const ids=[];
  state.worker=({mode,id,args})=>{
    if(mode==="workspace")ids.push([args.action,id]);
    return {ok:true};
  };
  const scope={job,trial:true,signal:job.signal};
  await S.projects.invoke(scope,"project",{action:"status"});
  assert.equal(job.trialProject,undefined);
  await S.projects.invoke(scope,"project",{action:"write",path:"helper.tex",content:"hi"});
  await S.projects.invoke(scope,"project",{action:"edit",path:"helper.tex",oldText:"hi",newText:"hey"});
  assert.equal(ids[0][1],job.message.study.projectId);
  assert.deepEqual(ids.slice(1),["fork","write","edit"].map(k=>[k,job.trialProject]));
  assert.notEqual(job.trialProject,job.message.study.projectId);
});
test("a declared root appears before repair and stays pinned across retry, including manual override",async()=>{
  const {S,ctx,opts,state}=fixture(),main="article/main.tex",alt="other.tex";
  state.model="correct";
  state.worker=({mode,main:entry})=>{
    if(mode==="baseline" && !entry)return {...failedBuild,main,mainReason:"00README.json 指定",alternatives:[main,alt]};
    if(mode==="workspace")return {ok:true};
  };
  S.generate=async({messages,research})=>{
    assert.equal(JSON.parse(messages[1].content).main,main);
    await research.invoke("project",{action:"check"});
    return "ok";
  };
  const job=S.startStudy(ctx,"full",opts);
  await job.done;
  assert.equal(job.error,undefined);
  assert.equal(job.message.study.main,main);
  assert.deepEqual(job.message.study.mainChoices,[main,alt]);
  assert.deepEqual(state.mains.map(r=>r[1]),[main,main,main]);
  const changed=S.retryStudy(ctx,job.thread,job.message,"source",{main:alt});
  await changed.done;
  assert.equal(changed.message.study.mainReason,undefined);
  assert.equal(changed.message.study.main,alt);
});
for(const ok of [true,false])test("a provider disconnect after editing uses the local check, success="+ok,async()=>{
  const {S,ctx,opts,state,calls}=fixture();
  state.model="correct";
  state.worker=({mode,args})=>{
    if(mode==="baseline")return failedBuild;
    if(mode==="workspace")return args.action==="edit"?{changes:[{path:"src/main.tex"}]}:ok?{ok:true}:failedBuild;
  };
  S.generate=async({research})=>{
    await research.invoke("project",{action:"edit",path:"main.tex",oldText:"x",newText:"y"});
    throw Error("upstream disconnected");
  };
  const job=S.startStudy(ctx,"full",opts);
  await job.done;
  assert.equal(calls.includes("translate"),ok);
  assert.equal(calls.filter(x=>x==="workspace").length,2);
  assert.match(job.warning || job.error,/upstream disconnected/);
});
test("pause before a source tool does not write and next turn carries the same session and new instructions",async()=>{
  const {S,ctx,opts,state,calls}=fixture();
  let round=0,job;
  state.model="correct";
  state.worker=({mode,args})=>{
    if(mode==="baseline")return failedBuild;
    if(mode==="workspace"){assert.equal(args.action,"check");return {ok:true};}
  };
  S.generate=async({research,messages,onRemote,session})=>{
    if(!round++){
      onRemote("ses_current");
      S.tasks.control(job,"pause");
      assert.equal((await research.invoke("project",{action:"write"})).paused,true);
      setImmediate(()=>S.tasks.control(job,"resume","保留所有作者姓名"));
      return "暂停";
    }
    assert.equal(session.remoteId,"ses_current");
    assert.equal(JSON.parse(messages[1].content).hint,"保留所有作者姓名");
    await research.invoke("project",{action:"check"});
    return "已核对";
  };
  job=S.startStudy(ctx,"full",opts);
  await job.done;
  assert.equal(job.error,undefined);
  assert.equal(round,2);
  assert.equal(calls.filter(r=>r==="workspace").length,1);
  assert.equal(job.sourceRepair,undefined);
});
test("a successful build with unresolved references is shown to the enabled repair agent before translating",async()=>{
  const {S,ctx,opts,state,calls}=fixture();
  state.model="correct";
  state.worker=({mode})=>{
    if(mode==="baseline")return {ok:true,unresolved:true,citations:0};
    if(mode==="workspace")return {ok:true,unresolved:false,citations:3};
  };
  S.generate=async({research,messages})=>{
    assert.equal(JSON.parse(messages[1].content).findings.unresolved,true);
    assert.ok(!calls.includes("translate"));
    await research.invoke("project",{action:"check"});
  };
  const job=S.startStudy(ctx,"full",opts);
  await job.done;
  assert.equal(job.error,undefined);
  assert.equal(job.message.study.sourceReport.citations,3);
  assert.equal(job.message.study.sourceReport.unresolved,false);
});
test("source resume after lost live job binds only its own original repair session",async()=>{
  const {S,ctx,opts,state}=fixture();
  state.worker=({mode})=>mode==="baseline"?failedBuild:mode==="workspace"?{ok:true}:null;
  state.model="correct";
  S.generate=async({onRemote})=>{onRemote("ses_work");return "paused";};
  const job=S.startStudy(ctx,"full",opts);
  await job.done;
  assert.ok(job.error);
  S.forgetStudy(job.message);
  job.message.study=JSON.parse(JSON.stringify(job.message.study));
  S.generate=async({session,research})=>{
    assert.equal(session.remoteId,"ses_work");
    await research.invoke("project",{action:"check"});
  };
  const resumed=S.retryStudy(ctx,job.thread,job.message,"source",{resume:true});
  await resumed.done;
  assert.equal(resumed.error,undefined);
});

test("unrendered translations stay visible until the adopted PDF really uses the correction",async()=>{
  const {S,ctx,opts,state,calls}=fixture();
  state.model="working";
  state.worker=({mode})=>mode==="compile" && {pdfReady:true,pages:2,issues:[
    {id:"b-1",kind:"inline_fallback",severity:"error",message:"第 1 段暂用原文。缺少 $x$。"}]};
  const job=S.startStudy(ctx,"full",opts);
  await job.done;
  const {message,thread}=job,info=message.study;
  const initialAttachment=info.result;
  assert.ok(info.result);
  assert.equal(info.status,"1 段未译");
  assert.match(info.summary,/缺少 \$x\$/);
  assert.equal(info.samples.inline_fallback.translation,"原译");
  assert.deepEqual((await S.editions.load(info)).fallbacks,["b-1"]);
  S.forgetStudy(message);
  state.adopt=true;
  const repaired=S.recompile({...ctx,session:thread},info,"修复漏译");
  await repaired.done;
  await adoptLatest(S,ctx,thread,repaired.message);
  assert.equal(repaired.message.study.status,"已完成");
  assert.notEqual(repaired.message.study.result,initialAttachment);
  assert.deepEqual((await S.editions.load(repaired.message.study)).fallbacks,[]);
  assert.equal(calls.filter(c=>c==="translate").length,1);
  assert.equal(calls.filter(c=>c==="source").length,1);
});

test("a reused attachment keeps its warning and improved local typesetting creates a new revision",async()=>{
  const {S,ctx,opts,state,calls,attachments}=fixture();
  state.worker=({mode})=>mode==="compile" && {pdfReady:true,pages:2,issues:[
    {id:"b-1",kind:"inline_fallback",severity:"error",message:"未采用旧译文"}]};
  const original=S.startStudy(ctx,"full",{...opts,repair:false});
  await original.done;
  const reused=S.startStudy(ctx,"full",opts);
  await reused.done;
  assert.equal(reused.message.study.status,"1 段未译");
  assert.match(reused.message.study.summary,/未采用旧译文/);
  assert.equal(attachments.length,1);
  state.worker=({mode})=>mode==="compile" && {pdfReady:true,pages:2,issues:[
    {kind:"untranslated",severity:"warning",page:2,message:"图内仍有英文"}]};
  calls.length=0;
  const local=S.recompile({...ctx,session:original.thread},original.message.study,"",true);
  await local.done;
  await adoptLatest(S,ctx,original.thread,local.message);
  assert.equal(local.message.study.status,"已完成");
  assert.equal(attachments.length,2);
  assert.deepEqual(calls,["workspace","baseline","compile","publish:%PDF-base"]);
});
test("local warnings deliver without OpenCode, explicit edits never persist into a later compile",async()=>{
  const {S,ctx,opts,state,calls}=fixture();
  state.worker=({mode})=>mode==="compile" && {pdfReady:true,pages:32,originalPages:43,issues:[
    {kind:"vertical_overflow",severity:"error",overflowPt:31},{kind:"untranslated",severity:"warning"}]};
  const first=S.startStudy(ctx,"full",opts);
  await first.done;
  const info=first.message.study;
  assert.equal(info.repairDecision.requested,false);
  assert.deepEqual(calls,["source","baseline","prepare","translate","compile","publish:%PDF-base"]);
  state.model="correct";
  const manual=S.recompile({...ctx,session:first.thread},info,"只修改表题");
  await manual.done;
  assert.equal(calls.filter(c=>c==="correct:原译").length,1);
  const next={hint:"只修改表题"};
  S.translationStages.retry({info:manual.message.study,opts:next,stage:"compile"});
  assert.equal(next.hint,undefined);
  assert.equal(calls.filter(c=>c==="translate").length,1);
});
test("a confirmed warning alone can initiate repair, unless explicitly disabled",async()=>{
  for(const repair of [true,false]){
    const {S,ctx,opts,state,calls}=fixture();
    state.model="correct";
    state.adopt=true;
    state.worker=({mode})=>mode==="compile" && {pdfReady:true,pages:10,issues:[
      {kind:"image_overlap",confirmed:true,message:"图片压住正文",page:4,severity:"warning"}]};
    const job=S.startStudy(ctx,"full",{...opts,repair});
    await job.done;
    assert.equal(calls.includes("correct:原译"),repair);
    assert.equal(job.message.study.repairDecision.remaining,repair?0:1);
    assert.equal(job.message.study.status,"已完成");
  }
});

test("an interrupted 2.x receipt with no stage cursor resumes the saved trial without rebilling",async()=>{
  const {S,ctx,state,calls,files,opts}=fixture();
  state.adopt=true;
  const job=S.startStudy(ctx,"full",opts);
  await job.done;
  const message=JSON.parse(JSON.stringify(job.message));
  const {study}=message;
  delete study.state; // 2.x stored a localized status only.
  delete study.stage;
  delete study.repairError;
  delete study.error;
  study.status="进行中";
  study.stages.find(r=>r.key==="repair").state="running";
  const fixturePath="/legacy.json";
  files.set(fixturePath,JSON.stringify({version:1,projects:{[ctx.key]:{active:"old",sessions:[
    {id:"old",status:"idle",backend:"chat",messages:[message]}
  ]}}}));
  await S.store.init(fixturePath);
  const thread=S.store.liveProject(ctx.key).sessions[0],restored=thread.messages[0];
  assert.equal(restored.study.status,"已中断");
  assert.equal(restored.study.stages.find(s=>s.key==="repair").state,"waiting");
  state.adopt=false;state.model="fixed";state.full=false;calls.length=0;
  const retry=S.retryStudy(ctx,thread,restored,undefined,{resume:true});
  await retry.done;
  assert.equal(retry.error,undefined);
  assert.equal(retry.pipeline.start,"repair");
  assert.deepEqual(calls,["fixed:改译","publish:%PDF-repaired"]);
});

test("the typed workflow retains upstream data and isolates the retry from its original receipt",()=>{
  const {translationPlan:core}=require("./core.cjs");
  const info={mode:"tex",stage:"repair",inputHash:"a",main:"first.tex",mainChoices:["first.tex","second.tex"],
    projectId:"original",repair:true,publication:{result:"item"},requests:{requests:4},error:"lost",
    stages:[{key:"source",state:"done"},{key:"translate",state:"done",edition:"draft"},
      {key:"compile",state:"done",edition:"base",pdf:true},{key:"repair",state:"waiting",edition:"fix",pdf:true},
      {key:"publish",state:"pending"}]};
  const opts={mode:"tex",newRevision:true,hint:"previous",saved:true};
  const before=JSON.stringify({opts,info});
  const {options}=core.retry({info,opts,stage:"compile"});
  const flow=core.create(options,info);
  assert.equal(flow.initial.edition,"draft");
  assert.equal(flow.initial.inputHash,"a");
  assert.equal(flow.initial.requests.requests,4);
  assert.equal(flow.initial.previousRuns[0].error,"lost");
  assert.equal(flow.initial.publication,undefined);
  assert.equal(options.hint,undefined);
  assert.equal(options.newRevision,undefined);
  assert.equal(flow.row("repair").state,"invalid");
  assert.equal(flow.row("repair").edition,undefined);
  flow.claim("compile","run");
  flow.save("new",true);
  flow.complete("done","compiled");
  flow.claim("review","run","new");
  flow.complete("done","reviewed");
  const attempt=flow.claim("repair","run","new");
  assert.throws(()=>flow.claim("repair","run"),/顺序/);
  flow.complete("waiting","offline");
  assert.deepEqual([attempt.phaseId,attempt.attemptId,attempt.inputRef,attempt.reason],["repair","run/repair","new","offline"]);
  assert.equal(flow.row("repair").state,"waiting");
  assert.equal(flow.row("publish").state,"pending");
  const other=core.retry({info,opts,stage:"source",main:"second.tex"});
  assert.equal(other.forkProject,true);
  assert.equal(other.options.saved,false);
  assert.equal(other.options.projectId,undefined);
  assert.equal(JSON.stringify({opts,info}),before);
  assert.throws(()=>core.retry({info,opts,stage:"publish"}),/不可重试/);
});

test("PDF workflows have no repair stage and publication resumes the exact PDF and page map",()=>{
  const {translationPlan:core}=require("./core.cjs");
  const info={mode:"current",stage:"publish",pageMap:[0,2],pdfPages:[{page:1},{page:2}],
    publication:{result:"imported"},stages:[{key:"source",state:"done"},{key:"translate",state:"done"},
      {key:"compile",state:"done",edition:"pdf",pdf:true},{key:"publish",state:"waiting"}]};
  const {options}=core.retry({info,opts:{mode:"current"},resume:true});
  const flow=core.create(options,info);
  assert.equal(flow.row("repair"),undefined);
  assert.throws(()=>flow.claim("repair","run"),/顺序/);
  assert.equal(flow.initial.publication.result,"imported");
  assert.deepEqual(flow.initial.pageMap,[0,2]);
  assert.deepEqual(flow.restore("pdf","base",{baseEdition:"pdf",projectId:"local"}),{pdf:true,projectId:"local"});
  flow.claim("publish","run");
  flow.complete("done","已入库");
  assert.equal(flow.row("publish").summary,"已入库");
});
