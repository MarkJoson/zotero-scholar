const fs=require("node:fs"),test=require("node:test"),assert=require("node:assert/strict");
const code=fs.readFileSync("plugin/src/focus.js","utf8");
function fixture(){
  let data={},panel,feature,rows=[],closed=0,stream,ready;
  const generated=[],navigated=[],notes=[],owner={messages:[]},root=el("div");
  const ctx={parent:{key:"P"},win:{AbortController},title:"Research",item:{id:5,libraryID:1,key:"A",attachmentModificationTime:1},
    reader:{navigate:async target=>navigated.push(target)}};
  function el(tag,cls="",text=""){
    return {tag,textContent:text,children:[],classList:{add(){}},append(...nodes){this.children.push(...nodes);},
      replaceChildren(...nodes){this.children=nodes;},setAttribute(){},addEventListener(type,fn){this[type]=fn;},removeEventListener(){}};
  }
  const button=(name,click)=>({...el("button","",name),click});
  const S={core:require("./core.cjs"),store:{touch(){}},lab:{register:f=>feature=f,data:()=>data,open:()=>open(),async generate(ctx,owner,req){
    generated.push(req);
    if(stream)return stream(req);
    return "局限在于样本。";
  }},pdfParagraphs:async()=>rows,refreshStudySessions(){},async prepareReplyNote(ctx,msg){
    notes.push(msg.source);return {status:"pending"};
  }};
  new Function("Scholar","Zotero",code)(S,{Items:{getByLibraryAndKey:()=>null}});
  function open(){
    panel?.destroy();
    root.replaceChildren();
    panel=feature.mount({ctx,root,el,button,ask(){},close(){closed++;panel.destroy();},session:()=>owner});
  }
  function set(...pages){
    rows=pages.flatMap((page,p)=>page.map((text,i)=>({id:"p"+(p+1)+"."+(i+1),text,pageIndex:p,rects:[[i,20,i+30,30]]})));
  }
  const call=(action,args={})=>feature.invoke(ctx,owner,{action,...args});
  return {call,set,open,ctx,root,S,owner,generated,notes,navigated,restart(){
    data=JSON.parse(JSON.stringify(data));open();
  },stream(fn){stream=fn;},get closed(){return closed;}};
}
test("native positions follow SDT order across columns and pages, navigation has zero model calls",async()=>{
  const f=fixture();
  f.set(["left","right"],Array.from({length:22},(_,i)=>"row "+i));
  f.open();
  const state=await f.call("status");
  assert.equal(state.number,1);
  assert.equal((await f.call("next")).current.text,"right");
  assert.deepEqual(f.navigated[0],{position:{pageIndex:0,rects:[[1,20,31,30]]}});
  assert.equal((await f.call("next")).current.page,2);
  for(let i=0;i<20;i++)await f.call("next");
  assert.equal((await f.call("previous")).current.text,"row 19");
  assert.equal(f.generated.length,0);
  f.root.keydown({key:"Escape",preventDefault(){},stopPropagation(){}});
  assert.equal(f.closed,1);
});
test("I08 tool and button agree on the submitted passage without opening a panel",async()=>{
  const f=fixture();
  const source={pageIndex:0,text:"selected sentence",attachmentID:5,attachmentKey:"A"};
  f.set(["first","second selected sentence","third"]);
  f.S.lab.open=()=>assert.fail("tool must not open a panel");
  const workspace={source,focusScope:{}};
  const invoke=action=>f.S.focus.invoke(f.ctx,f.owner,{action},workspace);
  const brief=invoke("brief");
  f.ctx.selection={pageIndex:0,text:"third"};
  assert.equal((await brief).current.id,"p1.2");
  f.open();
  assert.equal((await f.call("status")).current.id,"p1.3");
  assert.equal((await invoke("save")).bookmark.id,"p1.2");
  f.ctx.selection=source;
  f.open();
  assert.equal((await f.call("brief")).current.id,"p1.2");
  assert.deepEqual(f.generated.map(r=>r.text),["second selected sentence"]);
  assert.equal((await invoke("next")).current.id,"p1.3");
  assert.equal((await invoke("save")).bookmark.id,"p1.3");
  await assert.rejects(f.S.focus.invoke(f.ctx,f.owner,{action:"brief"},{source:{...source,attachmentKey:"B"}}),/附件/);
});
test("I08 ambiguous matches cannot dispatch or bookmark the first paragraph",async()=>{
  const f=fixture();
  f.set(["first","duplicate","duplicate"]);
  const workspace={source:{text:"duplicate",pageIndex:0}};
  const invoke=(action,id)=>f.S.focus.invoke(f.ctx,f.owner,{action,id},workspace);
  const result=await invoke("brief");
  assert.equal(result.current,null);
  assert.deepEqual(result.candidates.map(r=>r.id),["p1.2","p1.3"]);
  assert.equal((await invoke("save")).bookmark,undefined);
  await invoke("pick","p1.3");
  assert.equal((await invoke("save")).bookmark.id,"p1.3");
  assert.equal(f.generated.length,0);
});
test("save and continue require explicit navigation, isolate libraries, keep a question on a corrected location",async()=>{
  const f=fixture();
  f.set(["abstract","method"],["results"]);
  await f.call("next");
  await f.call("save",{text:"有消融吗？"});
  f.navigated.length=0;
  f.restart();
  assert.equal((await f.call("status")).bookmark.page,1);
  assert.equal(f.navigated.length,0);
  assert.equal((await f.call("resume")).current.text,"method");
  assert.equal(f.S.focus.questions(1)[0].question,"有消融吗？");
  assert.equal(f.S.focus.questions(2).length,0);
  f.ctx.item.key="B";f.set(["abstract"],["method","method"]);f.restart();
  await assert.rejects(f.call("resume"),/尚未保存/);
  f.navigated.length=0;
  const moved=await f.call("resume",{attachment:"A"});
  assert.deepEqual(moved.candidates.map(r=>r.id),["p2.1","p2.2"]);
  assert.equal(f.navigated.length,0);
  await f.call("pick",{id:"p2.2"});
  f.restart();
  const again=await f.call("resume");
  assert.equal(again.current.id,"p2.2");
  assert.equal(again.question,"有消融吗？");
  assert.equal(f.generated.length,0);
});
test("duplicate text with swapped neighbours cannot silently restore to the same page and id",async()=>{
  const f=fixture();
  f.set(["left","same","A","right","same","B"]);
  await f.call("pick",{id:"p1.2"});
  await f.call("save",{text:"why"});
  f.set(["right","same","B","left","same","A"]);
  f.restart();
  const before=f.navigated.length;
  const {candidates}=await f.call("resume");
  assert.deepEqual(candidates.map(r=>r.id),["p1.5","p1.2"]);
  assert.equal(f.navigated.length,before);
});
test("scans and missing text report the limitation without modifying the reading position",async()=>{
  const f=fixture();
  f.set([]);
  await assert.rejects(f.call("status"),/OCR/);
  f.set(["original"]);f.restart();
  await f.call("save",{text:"why"});
  f.ctx.item.attachmentModificationTime=3;
  await assert.rejects(f.call("next"),/附件已变化/);
  f.set(["new"]);f.restart();
  const result=await f.call("resume");
  assert.match(result.notice,/未找到原句/);
  assert.equal(f.navigated.length,0);
});
test("summaries send just the requested scope, reuse cache, and only explicit preview makes a note card",async()=>{
  const f=fixture();
  f.ctx.selection={pageIndex:0,text:"second"};
  f.set(["first","second","third","fourth"]);
  assert.equal((await f.call("status")).current.text,"second");
  await f.call("brief");await f.call("brief");
  assert.deepEqual(f.generated.map(r=>r.text),["second"]);
  f.restart();await f.call("brief");
  assert.equal(f.generated.length,1);
  assert.equal(f.owner.messages.length,0);
  await f.call("note");
  assert.equal(f.owner.messages[0].changes[0].status,"pending");
  assert.equal(f.notes[0].text,"second");
  await f.call("context");
  assert.deepEqual(Object.values(JSON.parse(f.generated[1].text)),["first","second","third"]);
  f.ctx.item.attachmentModificationTime=5;
  f.restart();await f.call("brief");
  assert.equal(f.generated.length,3);
});
test("a late response cannot overwrite the next paragraph or seed the cache",async()=>{
  const f=fixture();
  f.set(["one","two"]);
  let finish,started;
  const ready=new Promise(resolve=>started=resolve);
  f.stream(req=>new Promise(resolve=>{finish=resolve;started();}));
  const task=f.call("brief");
  await ready;
  await f.call("next");
  assert.equal(f.generated[0].signal.aborted,true);
  finish("late");
  assert.equal((await task).answer,"");
  f.stream(null);
  await f.call("previous");await f.call("brief");
  assert.equal(f.generated.length,2);
});
test("selected sentence also repeated in another paragraph requires a choice",async()=>{
  const f=fixture();
  f.set(["Sentence.","Also here. Sentence."]);
  const result=await f.S.focus.invoke(f.ctx,f.owner,{action:"brief"},{source:{text:"Sentence.",pageIndex:0}});
  assert.equal(result.candidates.length,2);
  assert.equal(f.generated.length,0);
});
test("aborting an outer research tool cancels the independent summary",async()=>{
  const f=fixture(),control=new AbortController();
  f.set(["first"]);
  f.stream(req=>{control.abort();assert.ok(req.signal.aborted);return "late";});
  const result=await f.S.focus.invoke(f.ctx,f.owner,{action:"brief"},{source:null,signal:control.signal});
  assert.equal(result.answer,"");
  f.stream(null);
  await f.call("brief");
  assert.equal(f.generated.length,2);
});
test("explicit focus opens the resolved attachment and returns to the originating library conversation",async()=>{
  const calls=[],session={id:"conversation"},ctx={key:"library:5",libraryID:5,
    win:{ZoteroPane:{getSelectedLibraryIDs:()=>[5]},Zotero_Tabs:{select:tab=>calls.push(tab)},focus(){}}};
  const ref={attachmentKey:"CHINESE2",libraryID:5};
  const panel={item:{key:"CHINESE2"}},reader={itemID:13};
  let options;
  const S={lab:{register(){},open(target,id,args){assert.equal(target,panel);assert.equal(id,"focus");options=args;}},
    panel:r=>{assert.equal(r,reader);return panel;},
    documents:{open:r=>{assert.equal(r,ref);return {item:{id:13}};}},
    openLibrary:()=>({view:{state:()=>({session:{id:"another"}}),render(){}},root:{querySelector:()=>null}}),
    store:{select:(key,id)=>calls.push(key,id)}};
  new Function("Scholar","Zotero",code)(S,{Reader:{open:async id=>{calls.push(id);return reader;}}});
  await S.focus.openDocument(ref,ctx,session);
  assert.deepEqual(calls,[13]);
  options.back();
  assert.deepEqual(calls,[13,"zotero-pane","library:5","conversation"]);
});
