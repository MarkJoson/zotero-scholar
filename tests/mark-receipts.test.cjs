const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const {Intents}=require("./core.cjs");
const win={crypto:require("node:crypto").webcrypto,TextEncoder};

function fixture(){
  const items=new Map(),entries=new Map(),errors=[];
  let serial=0;
  const mark={key:"OLD",parentID:1,annotationType:"highlight",annotationText:"old",annotationComment:"comment",
    annotationColor:"#123456",annotationPosition:"{}",getTags:()=>[{tag:"tag"}]};
  function pdf(id,key){
    const item={id,key,libraryID:1,parentID:10,attachmentModificationTime:42,
      getAnnotations:()=>[...items.values()].filter(a=>a.parentID===id && !a.deleted),
      isEditable:()=>true,isPDFAttachment:()=>true};
    items.set(key,item);
    return item;
  }
  const src=pdf(1,"SRC"),dst=pdf(2,"DST");
  items.set(mark.key,mark);
  const f={mark,src,dst,entries,items,errors,writes:0,erases:0};
  const Zotero={getMainWindow:()=>f.early?null:win,logError:e=>errors.push(e),
    Items:{getByLibraryAndKey:(lib,key)=>lib===1 && items.get(key)},
    Utilities:{generateObjectKey:()=>"NEW"+(++serial)},
    SDT:{getReader:async()=>({
      getCatalog:async()=>({pages:[{viewRect:[0,0,600,800]}]}),
      getTopLevelBlockCount:()=>1,getBlocks:async()=>[{type:"paragraph",content:[{text:"quote",
        anchor:{textMap:"[[0,0,150,500,200,510,10,10,10,10,10]]"}}]}]
    })},
    Annotations:{saveFromJSON:async(parent,data)=>{
      assert.ok([...entries.values()].some(e=>e.intent.payload.key===data.key && !e.receipt));
      assert.ok(!items.has(data.key));
      if(f.beforeSave)throw Error("host rollback");
      f.writes++;
      const item={key:data.key,libraryID:1,parentID:parent.id,parentItem:parent,dateModified:"day 1",isEditable:()=>true,
        annotationType:data.type,annotationPosition:JSON.stringify(data.position),annotationPageLabel:data.pageLabel,
        annotationComment:data.comment,annotationColor:data.color,annotationSortIndex:data.sortIndex,
        annotationText:data.type==="highlight"?data.text:null,getTags:()=>data.tags.map(t=>({tag:t.name})),
        async eraseTx(){f.erases++;items.delete(this.key);}};
      items.set(data.key,item);
      if(f.afterSave)throw Error("lost host result");
      return item;
    }}};
  const ledger={lookup:async id=>structuredClone(entries.get(id)),pending:async kind=>
    [...entries.values()].filter(e=>e.intent.kind===kind && !e.receipt).map(e=>e.intent)};
  f.open=async(kind="margin",session="session")=>{
    const intents=new Intents(ledger,async({entry})=>{
      if(f.fail===(entry.receipt?"finish":"begin"))throw Error("disk full");
      entries.set(entry.intent.id,JSON.parse(JSON.stringify(entry)));
      f.committed?.(entry);
    });
    const S={toolLabels:{},store:{intents,flush:async()=>{}},migrationNotes:{plan:async()=>[]}};
    for(const name of ["agents","study","anchors","migration-marks","margin-agent","migration-agent"])
      new Function("Scholar","Zotero","globalThis",fs.readFileSync("plugin/src/"+name+".js","utf8"))(S,Zotero,{});
    const message={study:{id:"task",kind,startedAt:1}};
    const job={id:"task",kind,win,message,thread:{id:session,messages:[message]},ctx:{item:kind==="margin"?dst:src},
      opts:{scope:"all",target:dst},validators:[],signal:{},config:{},refresh(){},update(){}};
    const task=S.agents.task(kind);
    const restore=async saved=>task.restore({job,api:S.studyAPI},saved);
    const [row]=await S.pdfParagraphs({},dst);
    if(kind==="margin"){
      await restore();
      job.margin.propose({id:row.id,comment:"旁注"});
      job.margin.refresh(job);
    }else{
      await restore();
      job.cards=S.migrationMarks.plan(src,dst,[{source:mark,p:row,text:"quote",decision:"include",
        paragraphRevision:await S.studyAPI.fingerprint(win,row.text)}]);
    }
    return {S,job,restore,snapshot:()=>structuredClone(task.checkpoint(job)),
      write:()=>S.changeMarks(job,false),undo:()=>S.changeMarks(job,true)};
  };
  return f;
}
test("margin receipt survives a lost commit, restores undo only to its own preview and supports another write",async()=>{
  const f=fixture(),a=await f.open(),saved=a.snapshot();
  f.fail="begin";
  await a.write();
  assert.match(a.job.error,/disk full/);
  assert.equal(f.writes,0);
  f.fail=null;f.beforeSave=true;
  await a.write();
  const [first]=f.entries.values();
  assert.match(a.job.error,/host rollback/);
  f.beforeSave=false;f.fail="finish";
  await a.write();
  assert.match(a.job.error,/disk full/);
  assert.equal(f.writes,1);
  assert.ok(f.items.has(first.intent.payload.key));
  f.fail=null;
  const b=await f.open();
  await b.S.recoverMarks();
  assert.equal(f.writes,1);
  assert.equal((await b.S.store.intents.pending("mark")).length,0);
  await b.restore(saved);
  const item=b.job.cards[0].item;
  assert.equal(item.key,first.intent.payload.key);
  const other=await f.open("margin","fork");
  await other.restore(saved);
  assert.ok(other.job.cards[0].duplicate);
  await assert.rejects(b.S.eraseMark(item,other.job),/保留/);
  item.dateModified="day 2";
  await b.undo();
  assert.match(b.job.error,/保留/);
  assert.equal(f.erases,0);
  item.dateModified="day 1";f.fail="finish";
  await b.undo();
  assert.match(b.job.error,/disk full/);
  assert.equal(f.erases,1);
  f.fail=null;
  await b.undo();
  assert.equal(f.erases,1);
  assert.equal(b.job.cards[0].item,null);
  b.job.cards[0].checked=true;
  await b.write();
  assert.equal(f.writes,2);
  assert.notEqual(b.job.cards[0].item.key,item.key);
});

test("migration reconciles a lost host result once and recognizes a completed undo after restart",async()=>{
  const f=fixture(),a=await f.open("migration"),saved=a.snapshot();
  f.afterSave=true;
  await a.write();
  assert.match(a.job.error,/lost host result/);
  f.afterSave=false;
  await a.write();
  assert.equal(a.job.error,"");
  assert.equal(f.writes,1);
  const b=await f.open("migration");
  await b.restore(saved);
  assert.equal(b.job.cards[0].item,a.job.cards[0].item);
  assert.equal(b.job.cards[0].p.id,"p1.1");
  b.S.migrationNotes.referenced=()=>new Set([b.job.cards[0].item.key]);
  await b.undo();
  assert.match(b.job.error,/仍引用/);
  assert.equal(f.erases,0);
  b.S.migrationNotes.referenced=()=>new Set(["OTHER"]);
  f.fail="finish";
  await b.undo();
  assert.match(b.job.error,/disk full/);
  f.fail=null;
  const c=await f.open("migration");
  await c.S.recoverMarks();
  assert.equal(f.erases,1);
  assert.equal((await c.S.store.intents.pending("erase-mark")).length,0);
  assert.equal(f.src.getAnnotations()[0],f.mark);
});

test("migration checks the original after begin and never takes ownership of edited copies",async()=>{
  const f=fixture(),a=await f.open("migration"),saved=a.snapshot();
  f.committed=()=>{f.mark.annotationComment="manual";};
  await a.write();
  assert.match(a.job.error,/原批注已修改/);
  assert.equal(f.writes,0);
  f.mark.annotationComment="comment";f.committed=null;f.afterSave=true;
  await a.write();
  const [copy]=f.dst.getAnnotations();
  copy.annotationComment="manual";
  const b=await f.open("migration");
  await b.S.recoverMarks();
  await b.restore(saved);
  assert.ok(b.job.cards[0].duplicate);
  assert.ok(!b.job.cards[0].item);
  assert.equal((await b.S.store.intents.pending("mark")).length,1);
  await assert.rejects(b.S.eraseMark(copy,b.job),/保留/);
  assert.equal(f.writes,1);
  assert.equal(f.erases,0);
});

test("parallel requests serialize at the anchor and restoring the preview reconciles after a windowless startup",async()=>{
  const f=fixture(),a=await f.open(),saved=a.snapshot(),[c]=a.job.cards;
  f.fail="finish";
  const write=()=>a.S.writeMark(f.dst,c.p,c.options,a.job);
  const results=await Promise.allSettled([write(),write()]);
  assert.ok(results.every(r=>r.reason?.message==="disk full"));
  assert.equal(f.writes,1);
  f.fail=null;
  const b=await f.open();
  f.early=true;
  await b.S.recoverMarks();
  assert.equal(f.errors.length,0);
  assert.equal((await b.S.store.intents.pending("mark")).length,1);
  f.early=false;
  await b.restore(saved);
  assert.ok(b.job.cards[0].item);
  assert.equal((await b.S.store.intents.pending("mark")).length,0);
  assert.equal(f.writes,1);
});

test("an object taking the reserved key during commit is never overwritten",async()=>{
  const f=fixture(),a=await f.open();
  f.committed=({intent:{payload:{key}}})=>f.items.set(key,{key,parentID:99});
  await a.write();
  assert.match(a.job.error,/保留/);
  assert.equal(f.writes,0);
});
