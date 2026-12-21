const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
function setup(){
  let serial=0;
  const items=new Map(),logs=[],opens=[],data={},ctx={libraryID:1,
    win:{AbortController,ZoteroPane:{selectItem:id=>opens.push({id})}}};
  function add(key,abstract=""){
    const item={libraryID:1,key,id:++serial,getField:k=>k==="title"?key:k==="abstractNote"?item.abstract:null,
      abstract,isRegularItem:()=>true,getAttachments:()=>item.pdfs.map(p=>p.key),pdfs:[]};
    items.set(key,item);
    return item;
  }
  function attach(item,key,pages){
    const pdf={key,id:++serial,libraryID:1,parentID:item.id,getField:()=>key,isPDFAttachment:()=>true,
      attachmentModificationTime:++serial,pages,fileExists:()=>!pdf.offline};
    item.pdfs.push(pdf);
    items.set(key,pdf);
    return pdf;
  }
  const zotero={Utilities:{randomString:()=>"id"+(++serial)},
    Items:{get:keys=>keys.map(k=>items.get(k)),getByLibraryAndKey:(id,k)=>items.get(k)},
    Reader:{open:(id,location)=>opens.push({id,...location})}};
  const state={selected:[],touch:0};
  const S={store:{touch(){state.touch++;}},targets:()=>state.selected,
    pdfParagraphs:async(ctx,pdf,index)=>{
      await state.onRead?.(pdf);
      return pdf.pages.map((text,pageIndex)=>({text,pageIndex})).filter(r=>index===undefined||r.pageIndex===index);
    },
    lab:{data:()=>data,register:feature=>{state.feature=feature;},has:()=>false,open(){},
      async generate(ctx,session,req){
        const input=JSON.parse(req.text);
        logs.push(input);
        const response={comparison:"训练目标不同，无法直接排名。",papers:input.papers.map(({key,chunks})=>{
          const {page,id,text}=chunks[0];
          return {key,inference:"训练预算可能影响结果",findings:[{page,id,quote:text.slice(0,60),claim:"历史窗口有影响",stance:"支持",condition:"相同算力",dimension:"长序列"}]};
        })};
        await state.inject?.(response,input);
        return JSON.stringify(response);
      }}};
  new Function("Scholar","Zotero",fs.readFileSync("plugin/src/evidence.js","utf8"))(S,zotero);
  const session={};
  const a=add("PARENT01"),b=add("PARENT02"),c=add("PARENT03"),d=add("PARENT04");
  const p=attach(a,"PDF00001",["First paper uses a sliding context window.","Second passage."]);
  const q=attach(b,"PDF00002",["Another strategy using long memory."]);
  const r=attach(c,"PDF00003",["Contradiction given limited resources."]);
  state.selected=[a,b,c];
  const run=opts=>S.evidence.run(ctx,session,{question:"历史表示、训练目标和长序列处理",...opts});
  return {S,run,session,ctx,logs,opens,state,a,b,c,d,p,q,r,attach};
}
test("D01 freezes the three submitted papers before reading, scans all pages and discloses excerpt limits",async()=>{
  const {S,run,ctx,p,d,state,logs}=setup();
  p.pages=Array.from({length:100},(_,i)=>"This sample contains multiple sentences. ".repeat(15)+(i===68?"ablation":""));
  state.onRead=()=>{state.selected=[d];};
  const result=await run({terms:"ablation"});
  assert.equal(result.rows.length,3);
  assert.equal(logs.length,1);
  assert.deepEqual(logs[0].papers.map(p=>p.key),["PARENT01","PARENT02","PARENT03"]);
  assert.equal(result.rows[0].coverage.totalTextPages,100);
  assert.equal(result.rows[0].coverage.matched,1);
  assert.ok(result.rows[0].coverage.omitted>0);
  assert.ok(logs[0].papers[0].chunks.some(p=>p.page===69));
  assert.equal(S.evidence.list(ctx)[0],result);
  assert.deepEqual(S.evidence.list({libraryID:2}),[]);
});
test("D02 verifies excerpts within their paper, rejecting invented pages and invalid cross-paper quotes",async()=>{
  const {run,S,ctx,opens,p,state}=setup();
  state.inject=({papers})=>{
    const f=papers[0].findings[0];
    papers[0].findings.push({...f,page:999},{...f,quote:papers[1].findings[0].quote},{...f,id:"missing"});
  };
  const result=await run(),row=result.rows[0],finding=row.findings[0];
  assert.equal(row.findings.length,1);
  assert.match(row.status,/排除 3/);
  const note=S.evidence.noteRows(result)[0];
  assert.equal(note.sources[0].attachmentKey,p.key);
  assert.equal(note.sources[0].modified,p.attachmentModificationTime);
  assert.equal(note.sources[0].page,1);
  assert.ok(!note.text.includes(row.inference));
  await S.evidence.open(ctx,result,row,finding);
  assert.deepEqual(opens,[{id:p.id,pageIndex:0}]);
  p.pages=["replaced text"];
  await assert.rejects(S.evidence.open(ctx,result,row,finding),/原页/);
  p.attachmentModificationTime++;
  await assert.rejects(S.evidence.open(ctx,result,row,finding),/替换/);
  await assert.rejects(S.evidence.open({libraryID:2},result,row,finding),/范围/);
  assert.equal(opens.length,1);
});
test("D03 distinguishes abstract-only material, offline PDF, missing evidence and model inference",async()=>{
  const {run,S,ctx,b,c,d,q,r,logs,opens,state}=setup();
  b.abstract="A standalone abstract that contains a measured result.";
  q.offline=true;
  r.offline=true;
  state.inject=({papers})=>{papers[0].findings=[];papers[1].findings.push({...papers[1].findings[0],page:999});};
  const result=await run({items:["PARENT01",b,c,d]});
  assert.equal(logs[0].papers.length,2);
  const [a,abstract,offline,missing]=result.rows;
  assert.match(a.status,/未找到/);
  assert.ok(a.inference);
  assert.match(abstract.status,/未下载.*仅摘要/);
  assert.match(offline.status,/未下载/);
  assert.match(missing.status,/没有 PDF/);
  assert.equal(abstract.findings[0].source,"abstract");
  await S.evidence.open(ctx,result,abstract,abstract.findings[0]);
  assert.deepEqual(opens,[{id:b.id}]);
  assert.equal(S.evidence.noteRows(result).length,1);
  assert.equal(await run({project:result.project}),result);
  assert.deepEqual((await run({items:[c,d]})).rows.map(row=>row.findings),[[],[]]);
  assert.equal(logs.length,1);
});
test("D04 narrowing the question refreshes scope, changing one attachment only reads that paper, old links work",async()=>{
  const {S,ctx,run,a,attach,p,opens,logs}=setup();
  const one=await run();
  const request={project:one.project,question:"只看消融实验"};
  const two=await run(request);
  assert.equal(logs[1].papers.length,3);
  const newer=attach(a,"PDFALT01",["The new ablation in the revised version."]);
  const three=await run({...request,items:[{key:a.key,attachmentKey:newer.key}]});
  assert.equal(three.previous,two.id);
  assert.deepEqual(three.changed,[a.key]);
  assert.deepEqual(three.reused,["PARENT02","PARENT03"]);
  assert.equal(logs[2].papers.length,1);
  assert.equal(logs[2].retained.length,2);
  assert.equal(three.rows[0].attachmentKey,newer.key);
  assert.equal(two.rows[0].attachmentKey,p.key);
  await S.evidence.open(ctx,two,two.rows[0],two.rows[0].findings[0]);
  assert.equal(opens[0].id,p.id);
  assert.equal(await run(request),three);
  assert.equal(logs.length,3);
  assert.equal(S.evidence.noteRows(three)[0].id,S.evidence.noteRows(one)[0].id);
  await assert.rejects(S.evidence.run({libraryID:2},{},request),/当前文库/);
});
test("cancelled or stale model results cannot overwrite snapshots",async()=>{
  const {run,S,ctx,state,p}=setup();
  const controller=new AbortController();
  state.inject=()=>controller.abort();
  await assert.rejects(run({signal:controller.signal}),/已停止/);
  state.inject=()=>{p.attachmentModificationTime++;};
  await assert.rejects(run(),/比较期间/);
  assert.equal(S.evidence.list(ctx).length,0);
  assert.equal(state.touch,0);
});
test("agent operations use the bound selection, revalidate sources and preserve library boundaries",async()=>{
  const {session,ctx,state,c,r,opens}=setup();
  const invoke=(args,workspace)=>state.feature.invoke(ctx,session,args,workspace);
  const snapshot=await invoke({action:"compare",question:"任务限制"},{selected:[c]});
  assert.deepEqual(snapshot.scope,[{key:c.key,attachmentKey:r.key}]);
  assert.equal((await invoke({action:"list"})).snapshots[0].id,snapshot.id);
  assert.equal(await invoke({action:"read",snapshot:snapshot.id}),snapshot);
  await invoke({action:"open",snapshot:snapshot.id,key:c.key,index:1});
  assert.equal(opens[0].id,r.id);
  await assert.rejects(invoke({action:"open",snapshot:snapshot.id,key:c.key,index:2}),/证据编号/);
});
test("saved subscription keeps its original research snapshot after a manual project change",async()=>{
  const {run,a,b,c,logs}=setup();
  const base=await run({items:[a]});
  await run({items:[b],project:base.project,replace:true,question:"不同的问题"});
  const update=await run({items:[c],project:base.project,baseSnapshot:base.id});
  assert.deepEqual(update.rows.map(r=>r.key),[a.key,c.key]);
  assert.deepEqual(logs.at(-1).retained.map(r=>r.key),[a.key]);
});
test("I01 watch sends only changed in-scope papers and never resolves the other papers",async()=>{
  const {run,S,ctx,logs,a,b,p,q,state}=setup();
  const base=await run({items:[a]});
  const folder=[],collection={key:"FOLDER02",name:"B only",libraryID:1};
  S.selectedCollection=()=>collection;
  S.arxivID=()=>null;
  S.store.flush=async()=>{};
  new Function("Scholar","Zotero",fs.readFileSync("plugin/src/watch.js","utf8"))(S,{
    Search:class{addCondition(){} search(){return folder;}},
    Collections:{getByLibraryAndKey:()=>collection},
    Items:{getAsync:items=>items,get:ids=>[p,q].filter(pdf=>ids.includes(pdf.key))},
    Utilities:{randomString:()=>"rule"}
  });
  const rule=await S.watch.create(ctx,{snapshot:base.id,scope:"collection",actionMode:"compare"});
  p.pages=["New text outside the subscribed folder."];
  p.attachmentModificationTime++;
  const reads=[];
  state.onRead=pdf=>reads.push(pdf.key);
  folder.push(b);
  const original=a.getAttachments;
  a.getAttachments=()=>assert.fail("out-of-scope metadata lookup");
  const update=await S.watch.check(ctx,rule.id);
  assert.deepEqual(update.changes.map(c=>c.key),[b.key]);
  assert.deepEqual(reads,[q.key]);
  assert.deepEqual(logs.at(-1).papers.map(r=>r.key),[b.key]);
  assert.deepEqual(logs.at(-1).retained.map(r=>r.key),[a.key]);
  assert.doesNotMatch(JSON.stringify(logs.at(-1)),/New text outside|First paper uses/);
  const saved=S.evidence.list(ctx)[0];
  assert.deepEqual(saved.historical,[a.key]);
  assert.deepEqual(saved.rows[0],base.rows[0]);
  a.getAttachments=original;
  await run({project:base.project});
  assert.deepEqual(reads,[q.key,p.key]);
  assert.match(JSON.stringify(logs.at(-1)),/New text outside/);
});
test("narrowing an explicit snapshot via a tool preserves the old links and need not call the model",async()=>{
  const {run,state,logs,ctx,session,b}=setup();
  const base=await run();
  const compare=items=>state.feature.invoke(ctx,session,{
    action:"compare",project:base.project,snapshot:base.id,replace:true,items
  });
  await assert.rejects(compare([]),/新范围/);
  const restricted=await compare([{key:b.key}]);
  assert.deepEqual(restricted.rows.map(r=>r.key),[b.key]);
  assert.equal(restricted.previous,base.id);
  assert.equal(base.rows.length,3);
  assert.equal(logs.length,1);
});
