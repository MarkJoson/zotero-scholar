const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
function runtime(){
  const disk=new Map(),store={touch(){},promote(_,session){session.pending=false;}};
  const parent={key:"ABCDEFGH",libraryID:1,getField:name=>name==="title"?"Example":"2401.16889v2"};
  const S={toolLabels:{},core:require("./core.cjs"),store,refreshStudySessions(){},config:()=>({fullURL:"local",fullModel:"translator",managed:{}}),
    arxivID:()=>"2401.16889v2"};
  const IOUtils={writeUTF8:async(k,v)=>disk.set(k,v),readUTF8:async k=>disk.get(k),exists:async k=>disk.has(k)};
  for(const name of ["agents","project","translator","translation-agent","repair"]){
    new Function("Scholar","PathUtils","IOUtils","Zotero",fs.readFileSync("plugin/src/"+name+".js","utf8"))(
      S,require("node:path"),IOUtils,{Items:{getByLibraryAndKey:()=>parent}});
  }
  S.translationDirectory=()=>"/paper";
  const session={messages:[],status:"idle"},ctx={win:{AbortController},parent,title:"Paper"};
  const segments=Array.from({length:43},(_,n)=>({id:"s"+n,text:"Source "+n}));
  const zh=Object.fromEntries(segments.map((r,n)=>[r.id,"译文 "+n]));
  const info={id:"0123456789abcdefgh",kind:"full",mode:"tex",library:1,parent:parent.key,arxiv:"2401.16889v2"};
  const job={id:info.id,opts:{arxiv:info.arxiv},thread:session,message:{study:info},config:S.config(),signal:new AbortController().signal};
  return {S,A:S.agents,session,ctx,segments,zh,info,job,disk};
}
test("whole manuscript can be paged or searched without issue ids, truncation, or another model",async()=>{
  const {S,A,session,ctx,segments,zh,job}=runtime();
  zh.s22="x".repeat(6000)+"稀有术语";
  await S.editions.save(job,"/paper",segments,zh);
  session.messages.push(job.message);
  const seen=[];
  const signal=new AbortController().signal;
  let offset=0;
  do{
    const page=await S.readTranslation(session,ctx,{offset},signal);
    seen.push(...page.rows.map(r=>r.id));
    offset=page.nextOffset;
  }while(offset!=null);
  assert.deepEqual(seen,segments.map(s=>s.id));
  await A.route(ctx,session,"@译文 稀有术语");
  assert.ok(session.messages.at(-1).text.includes(zh.s22));
  assert.equal(session.status,"idle");
});
test("edition references survive a restart and never fall through to another revision",async()=>{
  const {S,info,segments,zh,job,disk}=runtime();
  await S.editions.save(job,"/paper",segments,zh);
  const original=JSON.parse(JSON.stringify(info));
  job.id="9876543210abcdefgh";zh.s1="修订版";
  await S.editions.save(job,"/paper",segments,zh);
  assert.equal((await S.editions.load(original)).zh.s1,"译文 1");
  assert.equal((await S.editions.load(info)).zh.s1,"修订版");
  disk.delete(S.editions.file("/paper",original.edition));
  await assert.rejects(S.editions.load(original),/清理/);
  assert.throws(()=>S.editions.file("/paper","../bad"),/编号/);
});
test("user and repair agent delegate to the same translation endpoint, with no implicit changes",async()=>{
  const {S,A,ctx,session,segments,zh,job}=runtime();
  const calls=[];
  S.askStudy=async(_,system,data,role)=>{calls.push({system,data,role});return "新译";};
  await S.editions.save(job,"/paper",segments,zh);
  session.messages.push(job.message);
  await A.route(ctx,session,"/补译 2 保留缩写");
  const value=await A.delegate("translation_draft",{session,job,signal:job.signal,edition:{segments,zh},from:"repair"},
    {id:"s1",instruction:"保留缩写"});
  assert.equal(value.applied,false);
  assert.equal(value.text,"新译");assert.equal(zh.s1,"译文 1");
  assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);
  assert.equal(calls[0].role,"full");assert.equal(calls[0].data.source,"Source 1");
  assert.deepEqual(session.messages.slice(-2).map(m=>m.from),["user","repair"]);
  assert.equal(A.history(session,job.message).at(-1).from,"translator");
});
test("a repair draft masks math in both the source and the previous translation",async()=>{
  const {S,A,session,job}=runtime();
  const id="b-1",edition={segments:[{id,text:"Compare $x_i$ and \\(y_j\\)."}],
    zh:{[id]:"比较 \\(y_j\\) 和 $x_i$。"}};
  S.askStudy=async(_,system,data)=>{
    assert.equal(data.source,"Compare $M1$ and $M2$.");
    assert.equal(data.previous,"比较 $M2$ 和 $M1$。");
    return "比较 $M1$ 和 $M2$。";
  };
  const result=await A.delegate("translation_draft",{session,job,signal:job.signal,edition,from:"repair"},{id});
  assert.equal(result.text,"比较 $x_i$ 和 \\(y_j\\)。");
});
test("translation commands open a separate thread and repairs stay in it",async()=>{
  const {S,A,ctx,session:origin,job}=runtime();
  const session={messages:[]};
  S.store.liveProject=()=>({sessions:[origin],active:origin.id});
  S.store.createLive=()=>session;
  let start;
  S.startStudy=(context,kind,opts)=>{start={context,kind,opts}};
  await A.route(ctx,origin,"/翻译");
  assert.deepEqual(origin.messages,[]);
  assert.equal(session.messages[0].text,"/翻译");
  assert.equal(start.context.translationSession,session);
  assert.equal(start.kind,"full");assert.equal(start.context.session,session);
  assert.equal(start.opts.arxiv,"2401.16889v2");
  session.messages.push(job.message);
  S.studyJob=()=>null;
  await A.route(ctx,session,"@修复 请核对图 2");
  assert.equal(start.opts.hint,"请核对图 2");
  assert.ok(start.opts.saved && start.opts.repair);
  assert.equal(start.context.session,session);
  assert.equal(session.messages.at(-1).to,"repair");
});
