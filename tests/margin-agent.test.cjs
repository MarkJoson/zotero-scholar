const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
function setup({direct=false,count=3}={}){
  const session={id:"chat",messages:[]},pdf={id:101,key:"PDF",parentID:1,libraryID:1,attachmentModificationTime:10};
  const ctx={win:{AbortController,crypto:require("node:crypto").webcrypto,TextEncoder},key:"paper",title:"Title",parent:{id:1,key:"P",libraryID:1},item:pdf,session};
  const Zotero={Items:{getByLibraryAndKey:()=>pdf},Utilities:{randomString:()=>"testjob"}};
  const data=Array.from({length:count},(_,i)=>({id:"p"+(i+1),pageIndex:0,text:"Paragraph "+(i+1)}));
  const S={config:()=>direct?{baseURL:"demo",model:"test"}:{managed:{id:"mock",url:"demo",model:"test"}},
    pdfParagraphs:async()=>data,store:{liveProject:()=>({}),taskEntry(){},touch(){}},refreshStudySessions(){}};
  for(const name of ["agents","study","alignment","agent-turn","margin-agent","tasks"])
    new Function("Scholar","Zotero",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S,Zotero);
  function start(){return S.startStudy(ctx,"margin",{scope:"page",pageIndex:0,instruction:"只写重点"});}
  function resume(text){return S.agents.invoke("margin","resume",{ctx,session},text);}
  return {S,start,resume,ctx,session,pdf};
}
const propose=(call,...rows)=>call("margin_propose",{rows:rows.map(([id,comment])=>({id,comment}))});
test("a command resumes the same OpenCode session, retaining selection, edits and paragraph order",async()=>{
  const {S,ctx,session,start,resume}=setup();
  let turn=0;
  S.generate=async({session:remote,messages,research,onRemote})=>{
    const call=research.invoke,args=JSON.parse(messages[1].content);
    for(const t of research.tools)assert.ok(messages[0].content.includes(t.description));
    assert.equal(args.instruction,"只写重点");
    if(!turn++){
      onRemote("ses_original");
      const r=await propose(call,["p2","第二条"],["p1","第一条"],["p3",""]);
      assert.equal(r.remaining,0);
    }else{
      assert.equal(remote.remoteId,"ses_original");
      if(turn===2){
        assert.equal(args.followUp,"保留第一条，改写第二条，补第三条");
        const {rows}=await call("margin_read",{});
        assert.deepEqual(rows.map(r=>r.state),["draft","draft","skipped"]);
        assert.equal(rows[1].checked,false);
        await propose(call,["p2","乙"],["p3","丙"]);
      }else if(turn===3)await propose(call,["p2",""]);
      else{
        assert.equal((await call("margin_read",{id:"p2"})).rows[0].state,"skipped");
        await propose(call,["p2","新乙"]);
      }
    }
    return "已更新候选";
  };
  const job=start();
  await job.done;
  assert.ok(!job.error,job.error);
  const first=job.cards[0];
  job.cards[1].checked=false;
  await S.agents.route(ctx,session,"/继续旁注 保留第一条，改写第二条，补第三条");
  await job.done;
  assert.ok(!job.error,job.error);
  assert.equal(job.cards[0],first);
  assert.deepEqual(job.cards.map(c=>c.options.comment),["第一条","乙","丙"]);
  assert.deepEqual(job.cards.map(c=>c.checked),[true,false,true]);
  await resume("去掉第二条").done;
  assert.deepEqual(job.cards.map(c=>c.number),[1,3]);
  const delegated=S.agents.delegate("margin_start",{ctx,session},{scope:"resume",instruction:"加回第二条"});
  assert.equal(delegated.job,job.id);
  await job.done;
  assert.ok(!job.error,job.error);
  assert.equal(job.cards[1].checked,false);
  assert.equal(job.cards[1].options.comment,"新乙");
  assert.equal(job.message.study.activity.length,4);
  assert.equal(session.messages.filter(m=>m.study).length,1);
});
test("written and duplicate notes survive modifications, deletion proposals, and undo",async()=>{
  const {S,start,resume}=setup();
  let saved,erased;
  S.writeMark=async(_,p)=>{
    if(p.id==="p2")throw Object.assign(Error("duplicate"),{code:"DUPLICATE"});
    return saved={key:"MARK"};
  };
  S.eraseMark=async item=>{erased=item;};
  S.generate=async({session,onRemote,research:{invoke}})=>{
    if(!session.remoteId){
      onRemote("ses_marks");
      await propose(invoke,["p1","甲"],["p2","乙"],["p3","丙"]);return;
    }
    const {rows}=await invoke("margin_read",{});
    assert.deepEqual(rows.map(r=>r.state),["written","existing","draft"]);
    const {results}=await propose(invoke,["p1",""],["p2","覆盖"],["p3","编辑"],["bad","未知"]);
    assert.ok(results[0].error && results[1].error && results[3].error);
  };
  const job=start();
  await job.done;
  job.cards[2].checked=false;
  await S.changeMarks(job,false);
  await resume("改写").done;
  assert.ok(!job.error,job.error);
  assert.equal(job.cards[0].item,saved);
  assert.equal(job.cards[1].duplicate,true);
  assert.deepEqual(job.cards.map(c=>c.options.comment),["甲","乙","编辑"]);
  await S.changeMarks(job,true);
  assert.equal(erased,saved);
});
test("partial results survive tool failure and resume without reading a changed PDF",async()=>{
  const {S,ctx,session,start,resume,pdf}=setup();
  let calls=0;
  S.generate=async({research:{invoke},onRemote})=>{
    if(!calls++){
      onRemote("ses_recovery");
      await propose(invoke,["p1","保留"]);
      throw Error("disconnected");
    }
    const data=await invoke("margin_read",{pendingOnly:true,limit:1});
    assert.equal(data.nextOffset,1);assert.equal(data.rows[0].number,2);
    await propose(invoke,["p2","第二段"],["p3","第三段"]);
  };
  const job=start();
  await job.done;
  assert.equal(job.error,"disconnected");
  assert.equal(job.cards[0].options.comment,"保留");
  const work=resume();
  assert.match(resume(),/运行/);
  await work.done;
  assert.ok(!job.error,job.error);
  assert.equal(job.cards.length,3);
  pdf.attachmentModificationTime++;
  await resume("重新检查").done;
  assert.match(job.error,/变化/);
  assert.equal(calls,2);
  assert.match(S.agents.invoke("margin","resume",{ctx,session:{...session}},""),/本会话/);
});
test("direct chat retains previous accepted batches, retries pending rows only, and carries unchecked drafts",async()=>{
  const {S,start,resume}=setup({direct:true,count:17});
  let turn=0;
  S.generate=async({messages})=>{
    const rows=JSON.parse(messages[1].content);
    turn++;
    if(turn===2)throw Error("offline");
    if(turn===3)assert.deepEqual(rows.map(r=>r.id),["p17"]);
    if(turn===4){
      assert.equal(rows[0].checked,false);
      assert.equal(rows[0].comment,"p1");
      assert.match(messages[0].content,/删掉第一段/);
    }
    return JSON.stringify(rows.map(({id})=>({id,text:turn===4 && id==="p1"?"":id})));
  };
  const job=start();
  await job.done;
  assert.equal(job.error,"offline");
  assert.equal(job.cards.length,16);
  job.cards[0].checked=false;
  await resume().done;
  assert.ok(!job.error,job.error);
  assert.equal(job.cards.length,17);
  await resume("删掉第一段").done;
  assert.ok(!job.error,job.error);
  assert.equal(job.cards[0].p.id,"p2");
  assert.equal(job.cards.length,16);
});
test("bare direct continuation resumes a failed revision at the right batch with the original instruction",async()=>{
  const {S,start,resume}=setup({direct:true,count:17});
  let calls=0;
  S.generate=async({messages})=>{
    const rows=JSON.parse(messages[1].content);
    calls++;
    if(calls===4)throw Error("offline");
    if(calls===5){
      assert.match(messages[0].content,/换成英文/);
      assert.deepEqual(rows.map(r=>r.id),["p17"]);
    }
    return JSON.stringify(rows.map(({id})=>({id,text:calls>2?"English":"中文"})));
  };
  const job=start();
  await job.done;
  await resume("换成英文").done;
  assert.equal(job.error,"offline");
  assert.equal(job.cards[16].options.comment,"中文");
  await resume().done;
  assert.ok(!job.error,job.error);
  assert.equal(calls,5);
  assert.ok(job.cards.every(c=>c.options.comment==="English"));
});

async function planFixture(){
  const {S,ctx,pdf}=setup({direct:true});
  let serial=0,data;
  const Zotero={Utilities:{randomString:()=>"task"+(++serial)},Items:{getByLibraryAndKey:()=>pdf}};
  const io={exists:async()=>!!data,readUTF8:async()=>data,writeUTF8:async(_,d)=>{data=d;}};
  S.core=require("./core.cjs");
  for(const name of ["store","agents","study","alignment","margin-agent","tasks","plans","plan-tools"])
    new Function("Scholar","Zotero","IOUtils",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S,Zotero,io);
  await S.store.init("store");
  const session=ctx.session=S.store.createLive(ctx.key,"chat");
  const submit=(requestId,scope,instructions,reading={})=>S.plans.create(ctx,ctx.session,
    {template:"paper.margin",target:{scope},requestId,instructions},reading);
  const prompts=[];
  S.generate=async({messages})=>{
    prompts.push(messages[0].content);
    return JSON.stringify(JSON.parse(messages[1].content).map(({id})=>({id,text:"draft"})));
  };
  return {S,ctx,session,submit,prompts,io,Zotero,serialized:()=>JSON.parse(data)};
}

async function documentFixture(){
  const fixture=await planFixture();
  const {S,ctx:{item:pdf,parent,win,key},session,Zotero}=fixture;
  const ctx={key,win,libraryID:1};
  Object.assign(pdf,{isPDFAttachment:()=>true,parentItem:parent,getField:()=>""});
  const other={...pdf,id:102,key:"NEW"};
  Object.assign(parent,{getField:()=>"Title",isRegularItem:()=>true,getAttachments:()=>[pdf.id,other.id]});
  const items=[parent,pdf,other];
  Zotero.Items.get=ids=>ids.map(id=>items.find(i=>i.id===id));
  Zotero.Items.getByLibraryAndKey=(id,k)=>items.find(i=>i.libraryID===id && i.key===k);
  Zotero.getMainWindow=()=>win;
  S.conversations={publish(){}};
  S.targets=()=>[];
  const source={role:"assistant",study:{kind:"full",id:"T",library:1,parent:parent.key,
    result:pdf.key,revisions:[{number:1,edition:"first",result:pdf.key,adopted:true},
      {number:2,edition:"second",result:other.key}]}};
  session.messages.push(source);
  S.store.registerTask(session,source,key);
  for(const name of ["revisions","documents","document-work"])
    new Function("Scholar","Zotero",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S,Zotero);
  return {...fixture,ctx,source,turn:S.agents.bindTools("reader")};
}
test("same-turn margin aliases keep the first binding, while a new request follows a new edition",async()=>{
  const {S,ctx,session,turn,source,prompts}=await documentFixture();
  const scope={ctx,session};
  const start=target=>turn.invoke("task_create",scope,{template:"paper.margin",instructions:"draft",target});
  const first=await turn.invoke("margin_start",scope,{scope:"all",instruction:"draft"});
  await S.studyJob(S.store.taskEntry(first.job).message).done;
  for(const target of [{job:"T"},{attachmentKey:"PDF"},{job:"T",version:1}]){
    const same=await start(target);
    assert.equal(same.reused,true);
    assert.equal(same.job,first.job);
    assert.equal(same.document.followAdopted,true);
  }
  assert.equal(prompts.length,1);
  const args={template:"paper.margin",target:{scope:"all"},requestId:"repeat"};
  const prior=await S.plans.create(ctx,session,args);
  await prior.done;
  const alias=await S.plans.create(ctx,session,{...args,target:{scope:"all",job:"T"}});
  assert.equal(alias.job,prior.job);
  source.study.revisions[0].adopted=false;
  source.study.revisions[1].adopted=true;
  source.study.result="NEW";
  assert.equal((await S.plans.create(ctx,session,args)).document.attachmentKey,"PDF");
  await assert.rejects(S.plans.create(ctx,session,{...args,instructions:"different"}),/不同/);
  const next=await S.plans.create(ctx,session,{...args,requestId:"fresh"});
  assert.equal(next.document.attachmentKey,"NEW");
  await next.done;
  assert.equal(prompts.length,3);
  await S.store.close();
});
test("selected and page cannot silently become a page range in a library conversation",async()=>{
  const {S,ctx,session,turn,prompts}=await documentFixture();
  for(const scope of ["selected","page"]){
    await assert.rejects(turn.invoke("margin_start",{ctx,session},{scope,pageFrom:3}),/页码/);
    await assert.rejects(turn.invoke("task_create",{ctx,session},
      {template:"paper.margin",target:{scope,pageTo:4}}),/页码/);
  }
  assert.equal(session.messages.length,1);
  assert.equal(prompts.length,0);
  await S.store.close();
});
test("a replaced published PDF blocks generation and writing even if its modification time is unchanged",async()=>{
  const {S,ctx,session,source,prompts}=await documentFixture();
  source.study.revisions[0].publication={sha256:"published"};
  let digest="replaced",writes=0;
  S.attachmentDigest=async pdf=>{
    assert.equal(pdf.key,"PDF");
    return digest;
  };
  S.writeMark=async()=>{writes++;};
  const first=await S.plans.create(ctx,session,{template:"paper.margin"});
  await first.done;
  const message=S.store.taskEntry(first.job).message;
  assert.match(message.study.error,/入库时的译稿不符/);
  assert.equal(prompts.length,0);
  digest="published";
  const retry=S.retryStudy(ctx,session,message);
  await retry.done;
  assert.equal(prompts.length,1);
  digest="replaced";
  await S.changeMarks(retry,false);
  assert.match(retry.error,/入库时的译稿不符/);
  assert.equal(writes,0);
  await S.store.close();
});
test("only the matching choice is committed with its task, and a failed commit restores the choice",async()=>{
  const {S,ctx,session,prompts,io,serialized}=await documentFixture();
  const resolution={kind:"choose",candidates:S.documents.resolve(ctx,session).candidates};
  const choice={action:"margin",scope:"range",requestId:"choice",origin:["template","parent"],resolution,pageFrom:3,pageTo:8};
  S.documentWork.present(ctx,session,choice);
  const other=await S.plans.create(ctx,session,{template:"paper.margin",requestId:"choice",target:{attachmentKey:"PDF"}});
  await other.done;
  assert.equal(session.documentPlan,choice);
  const submit=()=>S.plans.create(ctx,session,{template:"paper.margin",requestId:"choice",
    target:{attachmentKey:"PDF",scope:"range",pageFrom:3,pageTo:8}},{origin:["template","parent"]});
  const write=io.writeUTF8;
  io.writeUTF8=async()=>{throw Error("offline");};
  await assert.rejects(submit(),/offline/);
  io.writeUTF8=write;
  assert.equal(session.documentPlan,choice);
  assert.equal(prompts.length,1);
  const result=await submit();
  assert.equal(session.documentPlan,undefined);
  assert.equal(serialized().projects[ctx.key].sessions[0].documentPlan,undefined);
  await result.done;
  assert.equal(prompts.length,2);
  await S.store.close();
});
test("a waiting plan left beside a durable receipt clears on replay and resumes the linked parent once",async()=>{
  const {S,ctx,session,prompts}=await documentFixture();
  const target={scope:"all",job:"T"};
  const args={template:"paper.margin",target,requestId:"after/T"};
  const original=await S.plans.create(ctx,session,args);
  await original.done;
  const link={taskId:"template",phaseId:"phase"};
  session.documentPlan={action:"margin",requestId:args.requestId,request:target,link,
    resolution:{kind:"waiting",job:"T",candidates:[]}};
  S.store.touch({session});
  await S.store.flush();
  await S.store.init("store");
  const loaded=S.store.allSessions()[0],continued=[];
  S.templates={active:()=>false,continueChild:(_,owner,parent,job)=>continued.push([owner.id,parent,job])};
  const create=S.plans.create;
  let submitted;
  S.plans.create=(...args)=>submitted=create(...args);
  S.documentWork.start();
  const replay=await submitted;
  assert.equal(replay.job,original.job);
  assert.equal(replay.reused,true);
  assert.equal(loaded.documentPlan,undefined);
  await S.plans.create(ctx,loaded,args);
  assert.deepEqual(continued,[[session.id,link,original.job]]);
  assert.equal(prompts.length,1);
  S.documentWork.stop();
  await S.store.close();
});
test("O2 A starts once, B waits for A's preview, and replaying A after a normal save never sends again",async()=>{
  const {S,ctx,session,submit,prompts,serialized}=await planFixture();
  let release,started;
  const waiting=new Promise(resolve=>started=resolve),generate=S.generate;
  S.generate=async opts=>{
    if(!prompts.length){started();await new Promise(resolve=>release=resolve);}
    return generate(opts);
  };
  const a=await submit("A","all","first");
  await waiting;
  const b=await submit("B","resume","second");
  assert.equal(b.status,"排队中");
  assert.equal(b.job,a.job);
  assert.notEqual(b.operationId,a.operationId);
  const retry=await submit("A","all","first");
  assert.equal(retry.operationId,a.operationId);
  assert.equal(retry.reused,true);
  assert.equal(session.messages.filter(m=>m.study).length,1);
  assert.doesNotMatch(JSON.stringify(serialized().operations),/first|second/);
  release();await b.done;
  assert.equal(prompts.length,2);
  assert.match(prompts[0],/first/);
  assert.match(prompts[1],/最新要求 second/);
  session.draft="note";S.store.touch();await S.store.flush();
  await S.store.init("store");
  ctx.session=S.store.allSessions()[0];
  assert.equal((await submit("A","all","first")).operationId,a.operationId);
  assert.equal((await submit("B","resume","second")).operationId,b.operationId);
  assert.equal(prompts.length,2);
  await S.store.close();
});
test("O1 only the effective page and passage affect margin retries, failed commits never launch",async()=>{
  const {S,ctx,session,submit,prompts,io}=await planFixture();
  const write=io.writeUTF8;
  io.writeUTF8=async()=>{throw Error("offline");};
  await assert.rejects(submit("page","page","same",{page:1}),/offline/);
  assert.equal(prompts.length,0);
  assert.equal(session.messages.length,0);
  assert.equal(S.store.plans().size,0);
  io.writeUTF8=write;
  await (await submit("page","page","same",{page:1})).done;
  await assert.rejects(submit("page","page","same",{page:2}),/不同/);
  const source=ctx.selection={attachmentKey:"PDF",attachmentID:101,text:"Paragraph 1",pageIndex:0};
  const first=submit("quote","selected","same");
  source.text="Paragraph 2";
  await (await first).done;
  await assert.rejects(submit("quote","selected","same"),/不同/);
  const all=await submit("all","all","same",{page:1});
  await all.done;
  ctx.selection=null;
  assert.equal((await submit("all","all","same",{page:2})).reused,true);
  assert.equal(prompts.length,3);
  await S.store.close();
});
test("O2 an in-flight revision and the next instruction each run once across tool entry points",async()=>{
  const {S,ctx,session,submit,prompts}=await planFixture();
  const initial=await submit("initial","all","draft");
  await initial.done;
  const turn=S.agents.bindTools("reader"),scope={ctx,session};
  let release,started;
  const waiting=new Promise(resolve=>started=resolve),generate=S.generate;
  S.generate=async opts=>{
    if(prompts.length===1){started();await new Promise(resolve=>release=resolve);}
    return generate(opts);
  };
  const revise=(requestId,instruction)=>turn.invoke("margin_start",scope,{scope:"resume",instruction,requestId});
  const a=await revise("A","revise-A");
  await waiting;
  const b=await submit("B","resume","revise-B");
  const same=await turn.invoke("task_create",scope,{template:"paper.margin",instructions:"revise-A",target:{scope:"resume"},requestId:"A"});
  assert.equal(same.operationId,a.operationId);
  assert.equal(same.reused,true);
  assert.equal(b.job,initial.job);
  assert.equal(prompts.length,1);
  release();await b.done;
  assert.deepEqual(prompts.slice(1).map(p=>p.split("最新要求 ").at(-1)),["revise-A","revise-B"]);
  assert.equal(session.messages.filter(m=>m.study).length,1);
  await S.store.close();
});
test("O2 reopening with a queued revision waits for explicit continuation, then drains in order",async()=>{
  const {S,ctx,session,submit,prompts}=await planFixture();
  S.markIndex=()=>({});
  S.previewMark=()=>({});
  const draft=await submit("initial","all","draft");
  await draft.done;
  const message=session.messages.find(m=>m.study);
  const operationId='operation/["previous","B"]';
  await S.store.acceptOperation(operationId,{fingerprint:"accepted",value:{operationId,taskId:draft.job}},()=>{
    message.study.pendingCommands=[{id:operationId,hint:"before-restart"}];
  });
  await S.store.init("store");
  ctx.session=S.store.allSessions()[0];
  assert.equal(prompts.length,1);
  const next=await submit("C","resume","after-restart");
  await next.done;
  assert.deepEqual(prompts.slice(1).map(p=>p.split("最新要求 ").at(-1)),["before-restart","after-restart"]);
  assert.deepEqual(ctx.session.messages[0].study.pendingCommands,[]);
  await S.store.close();
});

test("a range is bound to physical pages, survives retry and reports actual pending, duplicate and sticky counts",async()=>{
  const {S,ctx,session,pdf}=setup();
  const document={libraryID:1,parentKey:ctx.parent.key,attachmentKey:pdf.key,version:2};
  S.documents={open:()=>({item:pdf,parent:ctx.parent})};
  const reads=[];
  S.pdfParagraphs=async(_,item,start,end)=>{
    reads.push([item.key,start,end]);
    return Array.from({length:5},(_,i)=>({id:"p"+(i+3)+".1",text:"Row "+i,pageIndex:i+2}));
  };
  S.generate=async({messages,research:{invoke}})=>{
    const {scope,pageFrom,pageTo}=JSON.parse(messages[1].content);
    assert.deepEqual([scope,pageFrom,pageTo],["range",3,8]);
    await propose(invoke,["p3.1","甲"],["p4.1","乙"],["p5.1",""],["p6.1","丙"]);
    return "done";
  };
  const create=(pageFrom,pageTo)=>S.agents.delegate("margin_start",{ctx,session},{scope:"range",document,pageFrom,pageTo});
  for(const r of [[0,3],[3,2],[3.5,7],[3,undefined]])assert.match(create(...r).error,/页码/);
  assert.deepEqual(session.messages,[]);
  const launched=create(3,8);
  const m=session.messages.find(m=>m.study?.id===launched.job);
  await S.studyJob(m).done;
  assert.deepEqual(m.study.marginStats,{total:5,processed:4,pending:1,skipped:1,drafts:3,written:0,duplicates:0,sticky:0});
  S.forgetStudy(m);
  const retry=S.retryStudy({...ctx,item:{key:"other"}},session,m);
  await retry.done;
  assert.deepEqual(reads,[[pdf.key,2,7],[pdf.key,2,7]]);
  S.writeMark=async(_,row)=>{
    if(row.pageIndex===3)throw Object.assign(Error("duplicate"),{code:"DUPLICATE"});
    return {annotationType:row.pageIndex===2?"note":"text"};
  };
  await S.changeMarks(retry,false);
  assert.deepEqual(m.study.marginStats,{total:5,processed:4,pending:1,skipped:1,drafts:0,written:2,duplicates:1,sticky:1});
  assert.match(m.study.writeReceipt,/1 条.*便签/);
  assert.equal(m.study.state,"partial");
});

test("a changed adopted edition cannot redirect pending notes, keeping the original works without re-generating",async()=>{
  const {S,pdf,ctx}=setup();
  const document={libraryID:1,parentKey:ctx.parent.key,attachmentKey:pdf.key,taskId:"full",version:1,edition:"V1",followAdopted:true};
  let latest=document,generated=0,written=0;
  S.documents={current:()=>latest};
  S.generate=async({research:{invoke}})=>{
    generated++;
    await propose(invoke,["p1","甲"],["p2","乙"],["p3",""]);
    return "done";
  };
  S.writeMark=async item=>{
    assert.equal(item,pdf);
    written++;
    return {annotationType:"text"};
  };
  const job=S.startStudy(ctx,"margin",{scope:"all",document});
  await job.done;
  assert.equal(S.tasks.versionChange(job.message.study),undefined);
  latest={...document,version:2,edition:"V2",attachmentKey:"NEW"};
  assert.equal(S.tasks.versionChange(job.message.study).version,2);
  await S.changeMarks(job,false);
  assert.match(job.error,/换版/);
  assert.equal(written,0);
  S.tasks.keepVersion(job.message);
  assert.equal(S.tasks.versionChange(job.message.study),undefined);
  assert.equal(job.opts.document.attachmentKey,pdf.key);
  assert.equal(job.message.study.document.followAdopted,false);
  await S.changeMarks(job,false);
  assert.equal(generated,1);
  assert.equal(written,2);
});

test("an explicit range is part of the operation key and survives a durable restore without another request",async()=>{
  const {S,ctx,session,prompts}=await planFixture();
  const windows=[];
  S.markIndex=()=>({});
  S.previewMark=()=>({});
  S.pdfParagraphs=async(_,pdf,from,to)=>{
    windows.push([pdf.key,from,to]);
    return [{id:"p3.1",text:"row",pageIndex:from}];
  };
  const submit=pageTo=>S.plans.create(ctx,session,{template:"paper.margin",requestId:"pages",
    target:{scope:"range",pageFrom:3,pageTo}});
  const first=await submit(8);
  await first.done;
  assert.equal((await submit(8)).reused,true);
  await assert.rejects(submit(9),/不同/);
  await S.store.flush();
  await S.store.init("store");
  const entry=S.store.taskEntry(first.job);
  const restored=S.tasks.restore({ctx,...entry});
  await restored.done;
  assert.ok(!restored.error,restored.error);
  assert.equal(prompts.length,1);
  assert.deepEqual(windows,[["PDF",2,7],["PDF",2,7]]);
  assert.equal(entry.message.study.marginStats.drafts,1);
  assert.match(S.reportText(entry.message),/第 3 到 8 页/);
  await S.store.close();
});

test("the PDF in the agent prompt survives adoption mid-turn without overriding an explicit version",async()=>{
  const {S,ctx,session,source}=await documentFixture();
  const defaultDocument=S.documents.resolve(ctx,session,{scope:"all"},{libraryID:1,selected:[]}).ref;
  source.study.revisions[0].adopted=false;
  source.study.revisions[1].adopted=true;
  source.study.result="NEW";
  const request=target=>S.plans.create(ctx,session,{template:"paper.margin",target},{defaultDocument});
  const original=await request({scope:"all"});
  await original.done;
  assert.equal(original.document.attachmentKey,"PDF");
  assert.equal(S.tasks.versionChange(S.store.taskEntry(original.job).message.study).attachmentKey,"NEW");
  const explicit=await request({scope:"all",version:2});
  await explicit.done;
  assert.equal(explicit.document.attachmentKey,"NEW");
  await S.store.close();
});

test("waiting while archived or after an upstream failure does not start a model call until the same translation recovers",async()=>{
  const {S,ctx,session,source,prompts}=await documentFixture();
  S.documentWork.start();
  const study=source.study;
  const v2=study.revisions[1];
  delete v2.result;
  const args={template:"paper.margin",target:{scope:"all",job:"T",version:2},requestId:"later"};
  const result=await S.plans.create(ctx,session,args);
  assert.equal(result.pending,true);
  S.store.archive(ctx.key,session.id,true);
  v2.result="NEW";
  await S.store.flush();
  assert.equal(prompts.length,0);
  study.failed=true;
  S.store.archive(ctx.key,session.id,false);
  await S.store.flush();
  assert.equal(prompts.length,0);
  const create=S.plans.create;
  let trigger;
  S.plans.create=(...args)=>trigger=create(...args);
  study.failed=false;
  S.store.touch({task:study.id});
  await S.store.flush();
  const receipt=await trigger;
  await receipt.done;
  assert.equal(receipt.document.attachmentKey,"NEW");
  assert.equal(session.documentPlan,undefined);
  assert.equal(prompts.length,1);
  S.documentWork.stop();
  await S.store.close();
});

test("a reply choosing V2 keeps the waiting range, goal and request identity from the original turn",async()=>{
  const {S,ctx,session,turn}=await documentFixture();
  const resolution={kind:"choose",candidates:S.documents.resolve(ctx,session).candidates};
  const choice={action:"margin",requestId:"my-choice",scope:"range",pageFrom:3,pageTo:8,
    instructions:"每段一句",resolution};
  S.documentWork.present(ctx,session,choice);
  const scope={ctx,session,pendingDocument:choice};
  const receipt=await turn.invoke("margin_start",scope,{scope:"range",requestId:choice.requestId,attachmentKey:"NEW"});
  const m=S.store.taskEntry(receipt.job).message;
  await S.studyJob(m).done;
  assert.equal(m.study.document.attachmentKey,"NEW");
  assert.deepEqual([m.study.pageFrom,m.study.pageTo,m.study.instruction],[3,8,"每段一句"]);
  assert.equal(session.documentPlan,undefined);
  await S.store.close();
});
