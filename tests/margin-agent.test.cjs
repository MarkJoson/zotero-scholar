const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
function setup({direct=false,count=3}={}){
  const session={id:"chat",messages:[]},pdf={id:101,key:"PDF",parentID:1,libraryID:1,attachmentModificationTime:10};
  const ctx={win:{AbortController,crypto:require("node:crypto").webcrypto,TextEncoder},key:"paper",title:"Title",parent:{id:1,key:"P",libraryID:1},item:pdf,session};
  const Zotero={Items:{getByLibraryAndKey:()=>pdf},Utilities:{randomString:()=>"testjob"}};
  const data=Array.from({length:count},(_,i)=>({id:"p"+(i+1),pageIndex:0,text:"Paragraph "+(i+1)}));
  const S={config:()=>direct?{baseURL:"demo",model:"test"}:{managed:{id:"mock",url:"demo",model:"test"}},
    pdfParagraphs:async()=>data,store:{liveProject:()=>({}),touch(){}},refreshStudySessions(){}};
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
