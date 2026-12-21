const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const code=fs.readFileSync("plugin/src/batches.js","utf8");
const tick=()=>new Promise(r=>setImmediate(r));
function fixture(data={},projects=new Map()){
  let i=100;
  const id=()=>"id"+(++i);
  const project=k=>{if(!projects.has(k))projects.set(k,{active:"foreground",sessions:[]});return projects.get(k);};
  const ctx={win:{},libraryID:1,key:"library:1"},origin={backend:"opencode",effort:"medium"};
  const items=new Map(),jobs=[],controls=[],priorities=[],margins=[],live=new Map();
  const selection=Array.from({length:10},(_,n)=>{
    const p={id:n+1,key:"PAPER00"+n,libraryID:1,getField:()=>"Paper "+n,arxiv:"2301.0000"+n+"v1",isRegularItem:()=>true};
    items.set(p.key,p);return {key:p.key};
  });
  const Zotero={Utilities:{randomString:id},Libraries:{get:()=>({filesEditable:true})},
    Items:{getByLibraryAndKey:(lib,key)=>items.get(key)?.libraryID===lib && items.get(key)}};
  const S={core:require("./core.cjs"),lab:{data:()=>data,register:d=>S.feature=d},config:()=>({managed:true}),
    targets:()=>selection,arxivID:p=>p.arxiv,capacity:{estimate:async()=>({requests:5,cached:2,basis:"sample"}),
      prioritize:key=>priorities.push(key)},
    store:{allSessions:()=>Array.from(projects.values()).flatMap(p=>p.sessions),touch(){},async flush(){},entries:()=>projects.entries(),liveProject:project,
      createLive(key,backend,effort,activate){
        const t={id:id(),backend,effort,messages:[]};
        const p=project(key);p.sessions.push(t);if(activate)p.active=t.id;return t;
      }},
    studyJob:m=>live.get(m),studyBusy:m=>!!live.get(m)?.running,
    tasks:{taskStatus:j=>j.running?"进行中":"已完成",control(job,action){
      controls.push([job.id,action]);if(action==="stop")job.finish("cancelled");
    }},
    revisions:{adopted:info=>info.revisions?.find(r=>r.adopted),
      attachment:(info,revision)=>items.get(revision.result),published:({message},pdf)=>{message.study.recovered=pdf.key;}},
    pdfParagraphs:async()=>[{text:"一段摘要",pageIndex:0}],
    startStudy(ctx,kind,opts){
      const session=ctx.session;
      if(kind==="full")assert.equal(session,ctx.translationSession);
      const info={id:id(),kind,library:1,parent:ctx.parent.key,status:"进行中",stage:"translate",stages:[]};
      const message={study:info};session.messages.push(message);
      let done;
      const job={id:info.id,message,session,ctx,opts,signal:new AbortController().signal,running:true,done:new Promise(resolve=>done=resolve),
        finish(error,approved=true){
          this.running=false;
          this.error=error;
          if(error)info.status="等待处理";
          else if(kind==="full"){
            const pdf={id:id(),key:id(),parentID:ctx.parent.id,attachmentModificationTime:123};
            info.result=pdf.key;info.status=approved?"已完成":"待采用";
            info.revisions=[{number:1,result:pdf.key,edition:id(),adopted:approved}];
            items.set(pdf.key,pdf);
          }
          done();
        }};
      live.set(message,job);
      if(kind==="margin"){margins.push(job);job.finish();}else jobs.push(job);
      return job;
    }};
  new Function("Scholar","Zotero",fs.readFileSync("plugin/src/translation.js","utf8"))(S,Zotero);
  require("./operation-store.cjs")(S,ctx);
  new Function("Scholar","Zotero",fs.readFileSync("plugin/src/documents.js","utf8"))(S,Zotero);
  new Function("Scholar","Zotero",code)(S,Zotero);
  return {S,b:S.batches,ctx,origin,items,selection,jobs,controls,priorities,margins,projects,data,Zotero};
}
test("ten selected papers, bounded launches, pause, cancellation, priority and background ownership",async()=>{
  const {b,S,ctx,origin,jobs,controls,priorities,selection,projects}=fixture();
  const draft=await b.estimate(ctx);
  assert.deepEqual(draft.rows[0].estimate,{requests:5,cached:2,basis:"sample"});
  selection.splice(0);
  const g=await b.submit(ctx,origin,draft,{request:"same"});
  assert.equal(await b.submit(ctx,origin,draft,{request:"same"}),g);
  assert.equal(g.rows.length,10);
  assert.equal(jobs.length,5);
  assert.equal(projects.get(ctx.key).active,"foreground");
  assert.equal(S.feature.badge(ctx),10);
  b.control(ctx,g,g.rows[9],"priority");
  b.control(ctx,g,g.rows[6],"pause");
  b.control(ctx,g,g.rows[7],"cancel");
  b.control(ctx,g,g.rows[2],"pause");
  assert.equal(jobs[5].ctx.parent.key,g.rows[9].key);
  assert.deepEqual(priorities,[jobs[5].id]);
  b.control(ctx,g,g.rows[2],"resume");
  assert.deepEqual(controls,[[jobs[2].id,"pause"]]);
  assert.equal(b.snapshot(ctx)[0].rows[2].status,"排队中");
  b.control(ctx,g,g.rows[6],"resume");
  for(const n of [0,1,3,4,5,2,6,7,8]){jobs[n].finish();await tick();}
  assert.deepEqual(controls,[[jobs[2].id,"pause"],[jobs[2].id,"resume"]]);
  assert.equal(jobs.length,9);
  assert.equal(new Set(jobs.map(j=>j.session)).size,9);
  assert.equal(S.feature.badge(ctx),0);
  assert.equal(b.snapshot(ctx)[0].rows.filter(r=>r.status==="已入库").length,9);
  assert.throws(()=>b.control({...ctx,libraryID:2},g,g.rows[0],"resume"));
  assert.deepEqual(b.snapshot({...ctx,libraryID:2}),[]);
});
test("manual restart after interrupted requests, reconcile written attachments once",async()=>{
  const one=fixture();
  const {ctx,origin,selection}=one;
  const g=await one.b.submit(ctx,origin,await one.b.estimate(ctx,selection.slice(0,2)));
  const stale=one.jobs[0].message.study;
  stale.status="已中断";
  const published=one.jobs[1].message.study;
  Object.assign(published,{publication:{sha256:"digest",edition:"E"},stage:"publish",edition:"E",status:"已中断"});
  one.b.stop();
  const copy=JSON.parse(JSON.stringify(one.data)),next=fixture(copy,one.projects);
  let lookups=0;
  next.S.findImported=async(p,prior,digest)=>{lookups++;assert.equal(digest,"digest");return {key:"ADOPTED"};};
  await next.b.start();await next.b.start();
  assert.equal(lookups,1);
  assert.equal(published.result,"ADOPTED");
  assert.equal(published.recovered,"ADOPTED");
  assert.equal(next.jobs.length,0);
  assert.equal(stale.status,"已中断");
  const group=copy.groups[0];
  let resumes=0;
  next.S.retryStudy=(ctx,session,message,stage,options)=>{
    resumes++;assert.equal(message.study,stale);assert.equal(stage,"translate");assert.equal(options.resume,true);
    return {message,done:Promise.resolve(),error:"interrupted"};
  };
  next.b.control(ctx,group,group.rows[0],"resume");
  assert.equal(resumes,1);
  assert.equal(group.id,g.id);
});
test("dependent previews bind to adopted output, preserve old previews and exclude mirrored costs",async()=>{
  const {ctx,b,origin,selection,jobs,margins}=fixture();
  await b.submit(ctx,origin,await b.estimate(ctx,selection.slice(0,2)),{margin:true,note:true});
  jobs[0].finish();jobs[1].finish(null,false);
  await tick();
  assert.equal(margins.length,1);
  const info=jobs[0].message.study;
  assert.equal(margins[0].ctx.item.key,info.result);
  assert.equal(margins[0].opts.document.taskId,info.id);
  assert.equal(margins[0].opts.document.edition,info.revisions[0].edition);
  assert.equal(margins[0].opts.document.attachmentKey,info.result);
  assert.equal(margins[0].opts.document.followAdopted,true);
  const bill={phase:"translate",round:1,usage:{full:{reported:1,total:105,missing:1}}};
  info.costs=[bill];
  margins[0].message.study.costs=[{...bill,phase:"draft"}];
  jobs[0].session.messages.push(margins[0].message,{study:{...info,job:"mirror",forkOwner:jobs[0].session.id}});
  const report=b.snapshot(ctx)[0];
  assert.equal(report.usage.total,210);
  assert.equal(report.usage.missing,2);
  assert.match(report.rows[0].note,/一段摘要/);
  assert.equal(report.rows[1].note,undefined);
  assert.equal(report.rows[0].needsUpdate,false);
  const thread=jobs[0].session,margin=margins[0].message;
  const note={batchNote:info.id,version:margin.study.batchVersion};
  thread.messages.push(note);
  b.validate(thread,note);
  b.validate(thread,margin);
  info.revisions[0].edition="NEW";
  assert.throws(()=>b.validate(thread,note),/已换版，请更新预览/);
  assert.throws(()=>b.validate(thread,margin),/已换版，请更新预览/);
  assert.doesNotThrow(()=>b.validate(thread,{study:{kind:"margin"}}));
  assert.equal(b.snapshot(ctx)[0].rows[0].needsUpdate,true);
  assert.equal(b.snapshot(ctx)[0].rows[1].needsUpdate,false);
});
test("concurrent submissions reserve before flush and storage failure releases the paper",async()=>{
  const {b,S,ctx,origin,selection,jobs}=fixture();
  const draft=await b.estimate(ctx,selection.slice(0,1));
  S.store.flush=async()=>{throw Error("disk");};
  await assert.rejects(b.submit(ctx,origin,draft),/disk/);
  assert.equal(b.snapshot(ctx).length,0);
  let release;
  S.store.flush=()=>new Promise(resolve=>release=resolve);
  const first=b.submit(ctx,origin,draft);
  await assert.rejects(b.submit(ctx,origin,draft),/已在队列/);
  assert.equal(jobs.length,0);
  release();const g=await first;
  assert.equal(jobs.length,1);
  b.control(ctx,g,g.rows[0],"pause");
  b.control(ctx,g,g.rows[0],"cancel");
  await tick();
  assert.equal(b.snapshot(ctx)[0].rows[0].status,"已取消");
  const next=b.submit(ctx,origin,draft);
  await tick();
  assert.throws(()=>b.control(ctx,g,g.rows[0],"resume"),/已有任务/);
  release();await next;
  assert.equal(jobs.length,2);
});
test("replacement of the adopted edition during note extraction invalidates both dependent previews",async()=>{
  const {b,S,ctx,origin,selection,jobs,margins}=fixture();
  let release;
  S.pdfParagraphs=(ctx,pdf,page)=>{
    assert.equal(page,0);
    assert.equal(pdf.key,jobs[0].message.study.result);
    return new Promise(resolve=>release=resolve);
  };
  await b.submit(ctx,origin,await b.estimate(ctx,selection.slice(0,1)),{note:true,margin:true});
  jobs[0].finish();
  await tick();
  jobs[0].message.study.revisions[0].edition="CHANGED";
  release([{text:"old note",pageIndex:0}]);
  await tick();
  const row=b.snapshot(ctx)[0].rows[0];
  assert.equal(row.needsUpdate,true);
  assert.equal(row.note,undefined);
  assert.equal(margins.length,0);
});
test("a cross-paper batch launched from a reader binds each child to its own project",async()=>{
  const {b,items,origin,selection,projects}=fixture();
  const ctx={parent:items.get(selection[0].key),win:{},key:"1:"+selection[0].key};
  const group=await b.submit(ctx,origin,await b.estimate(ctx,selection.slice(1,3)));
  assert.equal(projects.has(ctx.key),false);
  for(const row of group.rows){
    assert.equal(row.project,"1:"+row.key);
    assert.equal(projects.get(row.project).sessions[0].id,row.session);
  }
});

// Keep the real control, plan, lifecycle, usage and batch modules together.
// Only the host items and upstream work are simulated.
function pipeline(){
  const env=fixture(),{S,Zotero,jobs,items,margins,ctx}=env;
  ctx.win.AbortController=AbortController;
  const plans=new Map();
  S.store.plans=()=>plans;
  S.refreshStudySessions=()=>{};
  S.revisions.publishing=()=>false;
  for(const file of ["agents","study","plans","tasks","usage","translator"])
    new Function("Scholar","Zotero",fs.readFileSync("plugin/src/"+file+".js","utf8"))(S,Zotero);
  S.arxivID=p=>p.arxiv;
  S.capacity.estimate=async()=>({});
  S.agents.register({id:"translate",task:{kind:"full",label:"全文翻译",async run({job}){
    jobs.push(job);
    await new Promise(resolve=>{
      job.finish=resolve;
      job.signal.addEventListener("abort",resolve,{once:true});
    });
    await S.plans.checkpoint(job);
    const pdf={key:"pdf"+job.id,parentID:job.ctx.parent.id};
    items.set(pdf.key,pdf);
    job.result=pdf;
    job.message.study.revisions=[{result:pdf.key,edition:"v1",adopted:true}];
  }}});
  S.agents.register({id:"margin",task:{kind:"margin",label:"旁注",run({job}){margins.push(job);}}});
  return env;
}
test("I06/I07 ten papers, both control directions, queued cancellations and single dependent per adopted version",async()=>{
  const {S,b,ctx,origin,jobs,margins}=pipeline();
  const g=await b.submit(ctx,origin,await b.estimate(ctx),{margin:true});
  const active=()=>g.rows.filter(r=>r.state==="running").length;
  await tick();
  assert.equal(jobs.length,5);
  for(let i=0;i<5;i++){
    if(i%2)S.tasks.control(jobs[i],"pause");
    else b.control(ctx,g,g.rows[i],"pause");
    await tick();
    assert.equal(active(),5);
  }
  assert.equal(jobs.length,10);
  for(let i=0;i<5;i++){
    if(i%2)b.control(ctx,g,g.rows[i],"resume");
    else S.tasks.control(jobs[i],"resume");
    assert.equal(active(),5);
    assert.equal(S.tasks.taskStatus(jobs[i]),"排队中");
    assert.equal(b.snapshot(ctx)[0].rows[i].status,"排队中");
    assert.equal(S.plans.get(jobs[i].thread,jobs[i].message).runs.length,1);
  }
  S.tasks.control(jobs[4],"stop");
  await tick();
  for(const i of [5,6,7,8,9,0,1,2,3]){
    assert.equal(S.tasks.taskStatus(jobs[i]),"进行中");
    jobs[i].finish();
    await tick();
    assert.ok(active()<=5);
  }
  assert.equal(margins.length,9);
  assert.equal(b.snapshot(ctx)[0].rows[4].status,"已取消");
  assert.equal(b.snapshot(ctx)[0].rows.filter(r=>r.status==="已入库").length,9);
  const {thread,message}=jobs[0];
  for(const edition of ["v1","v2","v2","v1"]){
    message.study.revisions[0].edition=edition;
    b.adopted(ctx,thread,message);
    await tick();
  }
  assert.equal(margins.length,10);
});
test("I09 a late response resolves only its original call and run after resumption and reload",async()=>{
  const {S,b,ctx,origin,jobs,selection}=pipeline();
  const g=await b.submit(ctx,origin,await b.estimate(ctx,selection.slice(0,1)),{});
  await tick();
  const job=jobs[0],{thread,message}=job,task=message.study;
  const scope=S.usage.attribution(task);
  S.usage.record(thread,"full",null,scope);
  b.control(ctx,g,g.rows[0],"pause");
  S.tasks.control(job,"resume");
  const second=S.usage.attribution(task);
  const bill={total_tokens:50};
  S.usage.record(thread,"full",bill,second);
  thread.usage=S.usage.normalize(JSON.parse(JSON.stringify(thread.usage)));
  S.usage.record(thread,"full",bill,scope);
  S.usage.record(thread,"full",bill,scope);
  S.usage.record(thread,"full",bill,S.usage.attribution({...task,forkOwner:thread.id}));
  assert.deepEqual(task.costs.map(t=>[t.round,t.usage.full.total,t.usage.full.missing]),[[1,50,0],[2,50,0]]);
  assert.deepEqual(task.costs.map(t=>t.runId),S.plans.get(thread,message).runs.map(r=>r.id));
  assert.equal(thread.usage.full.total,100);
  assert.equal(b.snapshot(ctx)[0].usage.total,100);
  job.finish();await job.done;
});
test("V07 single-paper work shares slots with batches and in-flight requests drain before replacement",async()=>{
  const {S,b,ctx,origin,jobs,selection,items}=pipeline();
  const g=await b.submit(ctx,origin,await b.estimate(ctx,selection.slice(0,5)));
  await tick();
  const parent=items.get(selection[5].key);
  const direct=S.startStudy({...ctx,session:S.store.createLive(ctx.key),parent,title:"sixth"},"full",{mode:"tex"});
  assert.equal(S.tasks.taskStatus(direct),"排队中");
  const job=jobs[0];
  let finish;
  const translation=S.translateRows(job,[{id:"a",text:"Hello"}],null,null,
    ()=>new Promise(resolve=>finish=()=>resolve('[{"id":"1","text":"你好"}]')));
  await tick();
  b.control(ctx,g,g.rows[0],"pause");
  await tick();
  assert.equal(jobs.length,5);
  finish();await translation;await tick();
  assert.equal(jobs[5],direct);
  S.tasks.control(job,"resume");
  assert.equal(S.tasks.taskStatus(job),"排队中");
  direct.finish();await direct.done;await tick();
  assert.equal(S.tasks.taskStatus(job),"进行中");
  for(const job of jobs)job.finish();
  await Promise.all(jobs.map(j=>j.done));
});
test("V07 abort before admission consumes no run, human decisions yield and reacquire a seat",async()=>{
  const {S,b,ctx,origin,jobs,selection,items}=pipeline();
  const group=await b.submit(ctx,origin,await b.estimate(ctx,selection.slice(0,5)));
  const single=i=>S.startStudy({...ctx,session:S.store.createLive(ctx.key),parent:items.get(selection[i].key),
    title:"Paper "+i},"full",{mode:"tex"});
  const cancelled=single(5),next=single(6);
  await tick();
  S.tasks.control(cancelled,"stop");
  await cancelled.done;
  assert.equal(S.plans.get(cancelled.thread,cancelled.message).runs.length,0);
  assert.equal(jobs.length,5);
  let decide;
  const wait=S.paperQueue.waitForDecision(jobs[0],new Promise(resolve=>decide=resolve));
  await tick();
  assert.equal(jobs[5],next);
  assert.equal(b.snapshot(ctx)[0].rows[0].status,"等待确认");
  decide();await tick();
  assert.equal(S.tasks.taskStatus(jobs[0]),"排队中");
  assert.equal(group.rows[0].state,"queued");
  next.finish();await wait;
  assert.equal(group.rows[0].state,"running");
  assert.equal(S.tasks.taskStatus(jobs[0]),"进行中");
  for(const job of jobs)job.finish();
  await Promise.all(jobs.map(j=>j.done));
  await tick();
  assert.equal(S.feature.badge(ctx),0);
});
test("startup projects pending and committed deliveries outside batches without advancing interrupted repair",async()=>{
  const {S,b,ctx,selection}=fixture();
  const thread=S.store.createLive(ctx.key,"chat","default",true);
  const entries=new Map();
  const info=(i,stage="publish")=>{
    const study={kind:"full",library:1,id:"task"+i,parent:selection[i].key,stage,status:"已中断",edition:"edition"+i,
      revisions:[{edition:"edition"+i,number:1}],stages:[{key:stage,state:"failed"}]};
    const p={edition:study.edition,library:1,parent:study.parent,sha256:"digest",operation:"publish"+i,known:[]};
    thread.messages.push({study});
    entries.set(p.operation,{intent:S.publicationIntent(thread,study,p)});
    return study;
  };
  const waiting=info(0),repair=info(1,"repair"),done=info(2),empty=info(3);
  repair.revisions[0].publication=entries.get("publish1").intent.payload;
  done.publication=entries.get("publish2").intent.payload;
  entries.get("publish2").receipt={proof:"imported",result:"PDF2",sha256:"digest"};
  const writes=[];
  S.store.intents=new S.core.Intents({
    lookup:async id=>entries.get(id),
    pending:async()=>[...entries.values()].filter(e=>!e.receipt).map(e=>e.intent)
  },async({entry})=>{writes.push(entry.intent.id);entries.set(entry.intent.id,entry);});
  S.findImported=async(parent,p)=>p.edition===empty.edition?null:{key:p.result || "PDF"+parent.key.at(-1)};
  await b.start();
  assert.equal(waiting.result,"PDF0");
  assert.equal(waiting.publication.proof,"reconciled");
  assert.equal(done.result,"PDF2");
  assert.equal(done.publication.proof,"imported");
  assert.equal(repair.stage,"repair");
  assert.equal(repair.status,"已中断");
  assert.equal(repair.result,undefined);
  assert.equal(repair.revisions[0].result,"PDF1");
  assert.equal(empty.result,undefined);
  assert.equal(empty.status,"已中断");
  assert.deepEqual(writes,["publish0","publish1"]);
});
test("cancelled batch publications can finish the ledger without completing the task",async()=>{
  const {S,b,ctx,data,selection}=fixture(),session=S.store.createLive(ctx.key,"chat","default",true);
  const info={kind:"full",library:1,id:"cancelled",parent:selection[0].key,stage:"publish",edition:"ED",status:"已中断"};
  const row={key:info.parent,library:1,job:info.id,arxiv:"2301.00000v1",session:session.id,state:"cancelled"};
  data.groups=[{rows:[row]}];
  session.messages.push({study:info});
  const p={edition:info.edition,library:1,parent:info.parent,sha256:"sha",operation:"op",known:[]};
  const intent=S.publicationIntent(session,info,p);
  let receipt;
  S.store.intents=new S.core.Intents({lookup:async()=>({intent}),pending:async()=>[intent]},
    async({entry})=>{receipt=entry.receipt;});
  S.findImported=async()=>({key:"FOUND"});
  await b.start();
  assert.equal(receipt.result,"FOUND");
  assert.equal(row.state,"cancelled");
  assert.equal(info.result,undefined);
  assert.equal(info.status,"已中断");
});

test("O1 ordered targets, skipped items and execution flags determine the batch receipt",async()=>{
  const {S,b,ctx,origin,jobs,selection}=fixture();
  const rows=selection.slice(0,2);
  const draft=await b.estimate(ctx,rows);
  draft.skipped=["unknown"];
  const opts={request:"fixed",instruction:"test",margin:true};
  const group=await b.submit(ctx,origin,draft,opts);
  draft.rows[0].title="different";
  draft.rows[0].estimate={requests:200};
  assert.equal(await b.submit(ctx,origin,draft,{...opts,note:false}),group);
  await assert.rejects(b.submit(ctx,origin,draft,{...opts,margin:false}),/不同/);
  await assert.rejects(b.submit(ctx,origin,{...draft,skipped:[]},opts),/不同/);
  await assert.rejects(b.submit(ctx,origin,{...draft,rows:[...draft.rows].reverse()},opts),/不同/);
  await assert.rejects(b.submit(ctx,origin,await b.estimate(ctx,selection.slice(2,4)),opts),/不同/);
  assert.equal(jobs.length,2);
  let release;
  S.store.flush=()=>new Promise(resolve=>release=resolve);
  const submit=()=>S.feature.invoke(ctx,origin,{action:"submit",request:"same"},{selected:selection.slice(2,3)});
  const first=submit(),retry=submit();
  await tick();
  assert.equal(jobs.length,2);
  release();
  const one=await first,two=await retry;
  assert.equal(one.batch,two.batch);
  assert.equal(two.reused,true);
  assert.equal(jobs.length,3);
});
test("an interrupted new publication on a reuse task recovers its own key and ignores copied receipts",async()=>{
  const {S,b,ctx,selection}=fixture(),session=S.store.createLive(ctx.key,"chat","default",true);
  const info={kind:"full",library:1,id:"remix",parent:selection[0].key,stage:"publish",edition:"NEW",status:"已中断",reusedFrom:"source"};
  const p={edition:"NEW",library:1,parent:info.parent,sha256:"digest",operation:"publish-id",known:[]};
  info.revisions=[{edition:"COPY",reused:true,publication:{...p,edition:"COPY",operation:"other"}},
    {edition:"NEW",publication:p}];
  session.messages.push({study:info});
  const intent=S.publicationIntent(session,info,p);
  const writes=[],lookups=[];
  S.store.intents=new S.core.Intents({lookup:async id=>{lookups.push(id);return {intent};},pending:async()=>[intent]},
    async({entry})=>writes.push(entry.receipt));
  S.findImported=async()=>({key:"NEWPDF"});
  await b.start();
  assert.equal(info.status,"已完成");
  assert.equal(info.result,"NEWPDF");
  assert.equal(info.revisions[1].result,"NEWPDF");
  assert.equal(info.revisions[0].result,undefined);
  assert.ok(lookups.every(id=>id==="publish-id"));
  assert.equal(writes.length,1);
  assert.equal(writes[0].result,"NEWPDF");
});

test("I06 a suspended workspace and five blocked duplicates leave capacity for unrelated work and resume",async()=>{
  const {S,ctx,jobs,items,selection}=pipeline();
  const direct=i=>S.startStudy({...ctx,parent:items.get(selection[i].key),session:S.store.createLive(ctx.key),
    title:"Paper "+i},"full",{mode:"tex"});
  const first=direct(0);
  await tick();
  S.tasks.control(first,"pause");
  const blocked=Array.from({length:5},()=>direct(0));
  const other=direct(1);
  await tick();
  assert.deepEqual(jobs,[first,other]);
  assert.ok(blocked.every(j=>j.queued));
  S.tasks.control(first,"resume");
  await tick();
  assert.equal(S.tasks.taskStatus(first),"进行中");
  first.finish();other.finish();
  await Promise.all([first.done,other.done]);
  for(const job of blocked){
    await tick();
    assert.equal(jobs.at(-1),job);
    job.finish();await job.done;
  }
});
test("I07 an explicit conversation retry supersedes cancellation and produces one preview",async()=>{
  const {S,b,ctx,origin,selection,jobs,margins}=pipeline();
  const group=await b.submit(ctx,origin,await b.estimate(ctx,selection.slice(0,1)),{margin:true});
  await tick();
  const old=jobs[0];
  b.control(ctx,group,group.rows[0],"cancel");
  await old.done;await tick();
  assert.equal(b.snapshot(ctx)[0].rows[0].status,"已取消");
  const next=S.retryStudy(ctx,old.thread,old.message);
  await tick();
  assert.equal(next.id,old.id);
  assert.equal(b.snapshot(ctx)[0].rows[0].status,"进行中");
  next.finish();
  await next.done;await tick();
  assert.equal(b.snapshot(ctx)[0].rows[0].status,"已入库");
  assert.equal(margins.length,1);
  b.adopted(ctx,next.thread,next.message);
  await tick();
  assert.equal(margins.length,1);
});
test("R3 atomic submission reserves ten tasks, reverses all on failure, and admits only five",async()=>{
  const {S,b,ctx,origin,jobs,projects}=pipeline();
  S.store.stageSession=(key,backend,effort)=>{
    const session=S.store.createLive(key,backend,effort,false);
    const list=projects.get(key).sessions;
    list.pop();
    return {session,apply(){list.push(session);},rollback(){list.splice(list.indexOf(session),1);}};
  };
  let fail=true;
  const draft=await b.estimate(ctx);
  S.store.flush=async()=>{
    assert.equal(jobs.length,0);
    assert.equal(S.store.plans().size,10);
    assert.equal(S.store.allSessions().length,10);
    assert.ok(S.store.allSessions().every(s=>s.messages[0].study.queueState==="queued"));
    if(fail)throw Error("disk");
  };
  await assert.rejects(b.submit(ctx,origin,draft),/disk/);
  assert.equal(S.store.allSessions().length,0);
  assert.equal(S.store.plans().size,0);
  fail=false;
  const group=await b.submit(ctx,origin,draft);
  await tick();
  assert.equal(jobs.length,5);
  assert.equal(new Set(group.rows.map(r=>r.job)).size,10);
  b.control(ctx,group,group.rows[7],"pause");
  b.control(ctx,group,group.rows[6],"cancel");
  const stopped=S.store.allSessions()[6].messages[0];
  assert.equal(stopped.study.status,"已停止");
  assert.equal(S.plans.get(S.store.allSessions()[6],stopped).runs.length,0);
  b.control(ctx,group,group.rows[7],"resume");
  for(let i=0;i<9;i++){jobs[i].finish();await tick();}
  assert.equal(jobs.length,9);
  const again=S.retryStudy(ctx,S.store.allSessions()[6],stopped);
  await tick();
  assert.equal(jobs.length,10);
  assert.equal(jobs[9],again);
  assert.equal(again.id,group.rows[6].job);
  again.finish();await again.done;
  assert.equal(b.snapshot(ctx)[0].rows[6].status,"已入库");
  assert.equal(S.plans.get(again.thread,stopped).runs.length,1);
  assert.equal(S.store.allSessions().length,10);
});

test("a stale lease cannot release the next execution, including after a failed dispatch",()=>{
  const {PaperScheduler}=require("./core.cjs"),leases=[];
  let scheduler=new PaperScheduler((id,lease)=>{
    if(id==="fail")throw Error("workspace");
    leases.push(lease);
  },1);
  assert.throws(()=>scheduler.enqueue("fail",1,"A"),/workspace/);
  scheduler.enqueue("one",1,"A");
  const first=leases[0];
  scheduler.suspend("one",first);
  scheduler.enqueue("two",10,"A");
  scheduler.enqueue("one",0,"A");
  assert.equal(leases.length,2);
  assert.equal(scheduler.release("one",first),false);
  assert.equal(scheduler.queued("two"),true);
  assert.equal(scheduler.release("one",leases[1]),true);
  assert.equal(leases[2].id,"two");
});

test("queue snapshots are data only and commands re-resolve the live task by ID",async()=>{
  const {b,ctx,origin,jobs,selection,controls}=fixture();
  await b.submit(ctx,origin,await b.estimate(ctx,selection.slice(0,1)));
  const view=b.queue(ctx),batch=view.batches[0],row=batch.rows[0];
  assert.deepEqual(structuredClone(view),view);
  assert.ok(!("message" in row || "session" in row));
  assert.deepEqual(row.actions,["priority","pause","cancel"]);
  row.title="changed";row.actions.length=0;
  assert.equal(b.queue(ctx).batches[0].rows[0].title,"Paper 0");
  b.command(ctx,batch.batch,row.id,"pause");
  assert.deepEqual(controls,[[jobs[0].id,"pause"]]);
  assert.deepEqual(b.queue(ctx).batches[0].rows[0].actions,["resume","cancel"]);
  assert.throws(()=>b.command(ctx,batch.batch,"gone","cancel"),/变化/);
  assert.throws(()=>b.command({...ctx,libraryID:2},batch.batch,row.id,"resume"),/文库/);
  b.command(ctx,batch.batch,row.id,"cancel");
  await tick();
});
test("a direct translation cancelled before its first seat can retry the same stage exactly once",async()=>{
  const {S,ctx,jobs,items,selection,Zotero}=pipeline();
  new Function("Scholar","Zotero",fs.readFileSync("plugin/src/translation-stages.js","utf8"))(S,Zotero);
  const task=S.agents.task("full");
  S.revisions.carry=()=>{};
  Object.assign(task,{initialize:S.translationStages.prepare,retry:S.translationStages.retry});
  const direct=i=>S.startStudy({...ctx,parent:items.get(selection[i].key),session:S.store.createLive(ctx.key),
    title:"Paper "+i},"full",{mode:"tex"});
  const busy=Array.from({length:5},(_,i)=>direct(i));
  const pending=direct(5);
  await tick();
  assert.equal(pending.queued,true);
  S.tasks.control(pending,"stop");
  await pending.done;
  const {thread,message}=pending;
  assert.equal(message.study.queueState,"cancelled");
  assert.equal(S.plans.get(thread,message).runs.length,0);
  const retry=S.retryStudy(ctx,thread,message);
  busy[0].finish();await tick();
  assert.equal(jobs[5],retry);
  assert.equal(message.study.queueState,undefined);
  assert.equal(S.plans.get(thread,message).runs.length,1);
  for(const job of jobs)job.finish();
  await Promise.all(jobs.map(j=>j.done));
});
test("a retained batch preview can write only to the pinned file after adopting a different edition",async()=>{
  const {b,S,ctx,origin,jobs,margins,items,selection}=pipeline();
  await b.submit(ctx,origin,await b.estimate(ctx,selection.slice(0,1)),{margin:true});
  await tick();
  jobs[0].finish();
  await tick();
  const {thread,message}=jobs[0],preview=margins[0].message;
  const pinned=preview.study.document,pdf=items.get(pinned.attachmentKey);
  Object.assign(pdf,{libraryID:1,isPDFAttachment:()=>true});
  assert.equal(pinned.followAdopted,true);
  const next={id:999,key:"another",parentID:pdf.parentID};
  items.set(next.key,next);
  message.study.revisions[0].adopted=false;
  message.study.revisions.push({result:next.key,adopted:true,edition:"v2",number:2});
  message.study.result=next.key;
  assert.throws(()=>b.validate(thread,preview),/已换版/);
  S.tasks.keepVersion(preview);
  b.validate(thread,preview);
  assert.equal(preview.study.item,pdf.key);
  pdf.deleted=true;
  assert.throws(()=>b.validate(thread,preview),/已移动或删除/);
});
