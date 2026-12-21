const baseTest=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const script=fs.readFileSync("plugin/src/watch.js","utf8");
const nativeSetInterval=globalThis.setInterval,nativeClearInterval=globalThis.clearInterval;
function test(name,fn){
  baseTest(name,async()=>{
    try{await fn();}
    finally{globalThis.setInterval=nativeSetInterval;globalThis.clearInterval=nativeClearInterval;}
  });
}
function setup(){
  const state={scans:0,paid:[],flushed:0,remote:[],opened:[],errors:[],data:{},reports:[]};
  let serial=0;
  const items=[],files=new Map(),timers=new Map(),collection={key:"FOLDER01",name:"研究",libraryID:1};
  function add(fields={}){
    const item={libraryID:1,key:"P"+String(++serial).padStart(7,"0"),title:"Adaptive memory",tags:[],folder:collection.key,
      isRegularItem:()=>true,getField:k=>item[k],getTags:()=>item.tags,getAttachments:()=>item.files,files:[],...fields};
    items.push(item);return item;
  }
  function attach(item){
    const pdf={isPDFAttachment:()=>true,key:"A"+String(++serial).padStart(7,"0"),attachmentModificationTime:Date.now()};
    files.set(pdf.key,pdf);item.files.push(pdf.key);return pdf;
  }
  const win={AbortController,setInterval:fn=>{const id=++serial;timers.set(id,fn);return id;},clearInterval:id=>timers.delete(id)};
  state.windows=[win];
  const ctx={libraryID:1,win};
  globalThis.setInterval=fn=>{const id=++serial;timers.set(id,fn);return id;};
  globalThis.clearInterval=id=>{timers.delete(id);};
  const zotero={
    Search:class{
      addCondition(field,op,value){if(field==="collection")this.folder=value;}
      search(){state.scans++;return items.filter(i=>!this.folder || i.folder===this.folder);}
    },
    Collections:{getByLibraryAndKey:(lib,key)=>key===collection.key?collection:null},
    Libraries:{get:()=>({name:"我的文库"})},Items:{getAsync:rows=>rows,get:keys=>keys.map(k=>files.get(k))},
    Utilities:{randomString:()=>"id"+(++serial)},logError:e=>state.errors.push(e),
    getMainWindow:()=>state.windows.find(candidate=>!candidate.closed) || null,
    getMainWindows:()=>state.windows.filter(candidate=>!candidate.closed)};
  const S={selectedCollection:()=>collection,arxivID:item=>item.arxiv,parseArxiv:s=>s.trim(),
    memory:{questions:()=>[{text:"记忆中的问题"}]},focus:{questions:()=>[{question:"阅读断点问题",title:"测试文章"}]},
    arxiv:{async record(win,base){
      state.remote.push(base);
      if(state.offline)throw Error("HTTP 429 冷却中");
      return {id:base+"v"+state.version,title:"测试题录"};
    }},
    lab:{data:()=>state.data,register:f=>state.feature=f,open:(ctx,id,opts)=>state.opened.push({id,opts})},
    store:{touch(){},flush:async()=>{state.flushed++;}},
    evidence:{list:()=>state.reports,async run(ctx,owner,opts){
      state.paid.push(opts);
      assert.ok(state.flushed>=state.paid.length);
      await state.model?.(opts);
      if(opts.signal.aborted)throw Error("已取消");
      const snap={id:"e"+(++serial),question:opts.question,project:opts.project || "project",comparison:"新结果与此前结论相反。"};
      state.reports.unshift(snap);return snap;
    }}};
  function reload(){
    new Function("Scholar","Zotero",script)(S,zotero);
  }
  reload();
  const act=(action,rule,opts={})=>S.watch.invoke(ctx,{}, {action,id:rule?.id,...opts});
  const create=opts=>S.watch.create(ctx,{question:"泛化改善了吗？",...opts});
  return {S,state,ctx,add,attach,act,create,reload,timers,collection,zotero};
}
test("I02 implicit collection comes from submission, explicit key wins, missing or deleted never broadens",async()=>{
  const {S,ctx,collection,zotero,state,add}=setup();
  add();
  const earlier={...collection,key:"EARLIER1",name:"提交时分类"};
  zotero.Collections.getByLibraryAndKey=(lib,key)=>[earlier,collection].find(c=>c.key===key);
  S.selectedCollection=()=>assert.fail("should not read live selection");
  const create=(target,collectionKey)=>S.watch.invoke(ctx,{},{
    action:"create",scope:"collection",question:"test",collectionKey
  },{collection:target});
  const first=await create(earlier);
  assert.equal(first.collectionKey,earlier.key);
  assert.equal(first.baseline,0);
  assert.equal((await create(earlier,collection.key)).baseline,1);
  earlier.deleted=true;
  await assert.rejects(create(earlier),/已删除/);
  await assert.rejects(create(null),/选择一个分类/);
  await assert.rejects(create({...collection,libraryID:2}),/选择一个分类/);
  assert.equal(state.scans,2);
  const implicit=opts=>S.watch.invoke(ctx,{},{action:"create",question:"test",...opts},{collection:earlier});
  await assert.rejects(implicit({}),/已删除/);
  assert.equal((await implicit({collectionKey:collection.key})).collectionKey,collection.key);
  assert.equal((await implicit({scope:"library"})).scope,"library");
});
test("G01 library and explicit category stay fixed, removal and pause stop new work",async()=>{
  const {act,state,add,create,S,ctx,collection}=setup();
  add();add({folder:"OTHER000"});add({libraryID:2});
  assert.equal((await act("list")).questions.length,2);
  const rule=await create({scope:"collection",frequency:"daily",keywords:"memory,注意力"});
  assert.equal(rule.baseline,1);
  add({folder:"OTHER000"});add({title:"Other"});add({libraryID:2});
  assert.equal((await act("check",rule)).update,null);
  await act("pause",rule);
  const fresh=add({title:"注意力机制"});
  await assert.rejects(act("check",rule),/停止/);
  await act("resume",rule);
  const {update}=await act("check",rule);
  assert.deepEqual(update.changes.map(c=>c.key),[fresh.key]);
  assert.equal(state.feature.badge(ctx),1);
  assert.equal(state.paid.length,0);
  await act("seen",rule,{entry:update.id});
  assert.equal(state.feature.badge(ctx),0);
  collection.deleted=true;
  await assert.rejects(act("check",rule),/分类/);
  assert.equal(rule.updates.length,1);
  await assert.rejects(S.watch.invoke({libraryID:2},{},{action:"remove",id:rule.id}),/当前文库/);
  await act("remove",rule);
  await assert.rejects(act("check",rule),/当前文库/);
});
test("G02 no model traffic for metadata edits, duplicates, older versions or repeated scans",async()=>{
  const {act,state,add,attach,create}=setup();
  const first=add({arxiv:"2310.09971v3"});
  const rule=await create({actionMode:"compare"});
  first.title+=".";first.author="Updated_AUTHOR";
  add({arxiv:"2310.09971v2"});
  add({arxiv:"2310.09971v3"});
  await act("check",rule);
  assert.equal(state.paid.length,0);
  const later=add({arxiv:"2310.09971v4"});
  const file=attach(later);
  await act("check",rule);await act("check",rule);
  assert.equal(state.paid.length,1);
  assert.deepEqual(state.paid[0].items,[{key:later.key,attachmentKey:file.key}]);
  assert.equal(rule.updates[0].changes[0].type,"新版本");
  file.attachmentModificationTime+=200;
  await act("check",rule);await act("check",rule);
  assert.equal(state.paid.length,2);
});
test("G03 skip leaves all notes untouched, later preview explicitly targets both versions",async()=>{
  const {state,add,create,act}=setup();
  state.reports.push({id:"initial",question:"旧论点",project:"p1"});
  const rule=await create({snapshot:"initial",actionMode:"compare"});
  add();
  const {update}=await act("check",rule);
  assert.equal(update.before,"initial");
  assert.equal(state.paid[0].project,"p1");
  assert.ok(update.after);
  await act("skip",rule,{entry:update.id});
  assert.deepEqual(state.opened,[]);
  await act("preview",rule,{entry:update.id});
  assert.deepEqual(state.opened,[{id:"notes",opts:{snapshot:update.after}}]);
  await act("compare",rule,{entry:update.id});
  assert.equal(state.paid.length,1);
});
test("G04 offline check retains previous updates, obeys remote backoff and never downloads or pays automatically",async()=>{
  const {state,create,act}=setup();
  state.version=4;
  const rule=await create({arxiv:"2310.09971v3",actionMode:"compare",frequency:"weekly"});
  const {update}=await act("check",rule);
  assert.equal(update.changes[0].arxiv,"2310.09971v4");
  assert.deepEqual(state.remote,["2310.09971"]);
  state.offline=true;
  await act("check",rule);
  assert.match(rule.error,/429/);
  assert.equal(rule.updates[0].id,update.id);
  assert.ok(rule.next>Date.now());
  state.offline=false;
  await act("check",rule);
  assert.equal(rule.updates.length,1);
  assert.equal(state.paid.length,0);
});
test("G04 missed periods coalesce after reload, no replay of unfinished paid work",async()=>{
  const {S,ctx,state,timers,add,reload,create}=setup();
  const rule=await create({frequency:"daily",actionMode:"compare"});
  add();
  rule.next=Date.now()-18*86400000;
  state.data=JSON.parse(JSON.stringify(state.data));
  reload();
  S.watch.start(ctx.win);S.watch.start(ctx.win);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(timers.size,1);
  assert.equal(state.scans,2);
  assert.equal(state.paid.length,1);
  const r=S.watch.list(ctx)[0];
  assert.equal(r.updates.length,1);
  r.updates[0].state="比较中";r.next=Date.now()-1;
  S.watch.stop(ctx.win);
  state.data=JSON.parse(JSON.stringify(state.data));
  reload();
  S.watch.start(ctx.win);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(S.watch.list(ctx)[0].updates[0].state,"比较中断");
  assert.equal(state.scans,3);
  assert.equal(state.paid.length,1);
  S.watch.stop(ctx.win);
  assert.equal(timers.size,0);
  assert.deepEqual(state.errors,[]);
});
test("pause aborts in-flight work without losing its notification or blindly retrying",async()=>{
  const {state,add,act,create}=setup();
  const rule=await create({actionMode:"compare"});
  add();
  state.model=()=>act("pause",rule);
  await assert.rejects(act("check",rule),/取消/);
  assert.equal(rule.updates[0].state,"比较未完成");
  await act("resume",rule);
  await act("check",rule);
  assert.equal(state.paid.length,1);
  state.model=null;
  await act("compare",rule,{entry:rule.updates[0].id});
  assert.equal(state.paid.length,2);
  assert.equal(rule.updates[0].state,"已生成对照");
});
test("a remote version then its local attachment appear once and skip stays effective",async()=>{
  const {state,create,act,add,attach}=setup();
  state.version=5;
  const rule=await create({arxiv:"2310.09971v4",actionMode:"compare"});
  const {update}=await act("check",rule);
  await act("skip",rule,{entry:update.id});
  const local=add({arxiv:"2310.09971v5"});
  const pdf=attach(local);
  await act("check",rule);await act("check",rule);
  assert.equal(rule.updates.length,1);
  assert.equal(rule.updates[0].changes[0].attachmentKey,pdf.key);
  assert.equal(rule.updates[0].unread,false);
  assert.equal(state.paid.length,0);
  await act("compare",rule,{entry:update.id});
  assert.equal(state.paid.length,1);
});
test("agent cancellation stops an in-flight local check before comparison",async()=>{
  const {S,ctx,state,create,add}=setup();
  const rule=await create({actionMode:"compare"});
  const external=new AbortController();
  add();
  const request=S.watch.invoke(ctx,{},{action:"check",id:rule.id},{signal:external.signal});
  external.abort();
  await assert.rejects(request,/停止/);
  assert.equal(state.paid.length,0);
  assert.equal(rule.updates.length,0);
});
test("remote version joins a later multi-item poll without duplicating a skipped notification",async()=>{
  const {state,act,create,add,attach}=setup();
  state.version=2;
  const rule=await create({arxiv:"2310.09971v1",actionMode:"compare"});
  const {update:remote}=await act("check",rule);
  await act("skip",rule,{entry:remote.id});
  const a=add({arxiv:"2310.09971v2"}),b=add();
  attach(a);attach(b);
  const {update:fresh}=await act("check",rule);
  assert.deepEqual(rule.updates.map(u=>u.changes.map(c=>c.key)),[[b.key],[a.key]]);
  assert.equal(remote.skipped,true);
  assert.equal(remote.unread,false);
  assert.equal(fresh.unread,true);
  assert.deepEqual(state.paid.map(p=>p.items.map(i=>i.key)),[[b.key]]);
  await act("check",rule);
  assert.equal(state.paid.length,1);
});
test("mixed historical and new batches merge one version and send only newly available papers",async()=>{
  const {state,act,create,add,attach}=setup();
  state.version=2;
  const rule=await create({arxiv:"2310.09971v1",actionMode:"compare"});
  const first=add();
  const {update:remote}=await act("check",rule);
  assert.equal(remote.changes.length,2);
  const previous=remote.after;
  const a=add({arxiv:"2310.09971v2"}),b=add();
  attach(a);attach(b);
  const {update:fresh}=await act("check",rule);
  assert.equal(rule.updates.flatMap(u=>u.changes).filter(c=>c.arxiv===a.arxiv).length,1);
  assert.equal(remote.before,previous);
  assert.equal(remote.after,fresh.after);
  assert.deepEqual(state.paid.map(p=>p.items.map(i=>i.key)),[[first.key],[a.key,b.key]]);
  assert.equal(state.paid[1].baseSnapshot,previous);
  await act("check",rule);
  assert.equal(state.paid.length,2);
});
test("subscription compares with its saved snapshot even if the user has since changed project scope",async()=>{
  const {state,act,create,add}=setup();
  state.reports.push({id:"saved",project:"p",question:"saved question"});
  const rule=await create({snapshot:"saved",actionMode:"compare"});
  state.reports.unshift({id:"newer",project:"p",question:"different question"});
  add();
  await act("check",rule);
  assert.equal(state.paid[0].baseSnapshot,"saved");
  assert.equal(rule.updates[0].before,"saved");
});
for(const action of ["pause","remove"]){
  test(action+" during checkpoint flush prevents paid dispatch",async()=>{
    const {S,state,act,create,add,ctx}=setup();
    const rule=await create({actionMode:"compare"});
    add();
    S.store.flush=async()=>{
      state.flushed++;
      await act(action,rule);
    };
    await assert.rejects(act("check",rule),/停止/);
    assert.equal(state.paid.length,0);
    assert.equal(state.flushed,1);
    assert.equal(S.watch.list(ctx).length,action==="remove"?0:1);
    if(action==="pause"){
      await act("resume",rule);
      await act("check",rule);
      assert.equal(state.paid.length,0);
    }
  });
}
test("manual comparison rechecks the saved folder and observed PDF version before reading",async()=>{
  const {state,act,create,add,attach}=setup();
  const rule=await create({scope:"collection"});
  const item=add(),pdf=attach(item);
  const {update}=await act("check",rule);
  const compare=()=>act("compare",rule,{entry:update.id});
  item.inCollection=()=>false;
  state.model=({checkSource})=>checkSource({item,key:item.key,attachmentKey:pdf.key},pdf.attachmentModificationTime);
  await assert.rejects(compare(),/离开订阅分类/);
  item.inCollection=()=>true;
  pdf.attachmentModificationTime++;
  await assert.rejects(compare(),/附件已变化/);
});
test("watch scheduling is plugin-owned: one timer across windows and survives closing the first window",async()=>{
  const {S,state,ctx,add,create,timers}=setup();
  const first=ctx.win,second={AbortController,
    setInterval(){throw Error("watch must not schedule on a window");},
    clearInterval(){throw Error("watch must not clear a window timer");}};
  state.windows=[first,second];
  const rule=await create({frequency:"daily"});
  add();
  rule.next=Date.now()-1;
  S.watch.start(first);S.watch.start(second);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(timers.size,1);
  assert.equal(state.scans,2);
  first.closed=true;
  state.windows=[second];
  const fresh=add({title:"second"});
  rule.next=Date.now()-1;
  timers.values().next().value();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(timers.size,1);
  assert.equal(state.scans,3);
  assert.equal(rule.updates[0].changes[0].key,fresh.key);
  assert.deepEqual(state.errors,[]);
  S.watch.stop();
  assert.equal(timers.size,0);
});
test("watch mount only subscribes to plugin changes and unsubscribes on destroy",async()=>{
  const {S,state,ctx,timers}=setup();
  const node=tag=>({tag,children:[],style:{},dataset:{},open:false,value:"",textContent:"",
    append(...children){this.children.push(...children);},
    replaceChildren(...children){this.children=[...children];},
    setAttribute(){},addEventListener(){}});
  const el=(tag,cls="",text="")=>{const item=node(tag);item.className=cls;item.textContent=text;return item;};
  const button=(label,fn)=>{const item=node("button");item.textContent=label;item.onclick=fn;return item;};
  const root=node("div");
  const view=state.feature.mount({ctx,root,el,button,options:{}});
  const feed=root.children[1];
  assert.equal(feed.children.length,0);
  assert.equal(timers.size,0);
  await S.watch.create(ctx,{question:"first"});
  assert.equal(feed.children.length,1);
  view.destroy();
  await S.watch.create(ctx,{question:"second"});
  assert.equal(feed.children.length,1);
  assert.equal(S.watch.list(ctx).length,2);
  assert.equal(timers.size,0);
});
test("host window lifecycle keeps Reader events but starts and stops plugin services once",async()=>{
  const calls=[],registered=[],unregistered=[];
  const node=()=>({remove(){},setAttribute(){},addEventListener(){}});
  const menu={append(){}};
  const S={id:"scholar",
    columns:{start:()=>calls.push("columns.start"),stop:()=>calls.push("columns.stop")},
    batches:{start:()=>calls.push("batches.start"),stop:()=>calls.push("batches.stop")},
    watch:{start:()=>calls.push("watch.start"),stop:()=>calls.push("watch.stop")},
    stopStudy:()=>calls.push("stopStudy"),abortAll:()=>calls.push("abortAll"),
    el:()=>({prepend(){},setAttribute(){},addEventListener(){}}),icon:()=>node(),alert(){}};
  const Zotero={
    Reader:{registerEventListener:(name)=>registered.push(name),
      unregisterEventListener:(name)=>unregistered.push(name)},
    getMainWindows:()=>[]};
  new Function("Scholar","Zotero",fs.readFileSync("plugin/src/host.js","utf8"))(S,Zotero);
  const win={document:{getElementById:id=>id==="menu_ToolsPopup"?menu:null,
    createXULElement:()=>node(),querySelectorAll:()=>[]}};
  S.addWindow(win);
  assert.deepEqual(calls,[]);
  S.start();
  assert.deepEqual(calls,["columns.start","batches.start","watch.start"]);
  assert.deepEqual(registered,["renderToolbar","renderTextSelectionPopup"]);
  S.removeWindow(win);
  assert.deepEqual(calls,["columns.start","batches.start","watch.start"]);
  S.stop();
  assert.ok(calls.includes("batches.stop"));
  assert.ok(calls.includes("watch.stop"));
  assert.deepEqual(unregistered,["renderToolbar","renderTextSelectionPopup"]);
});
