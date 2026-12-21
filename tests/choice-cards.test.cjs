const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");

function fixture(){
  const writes=[],calls=[];
  const papers=["A","B","C"].map(key=>({
    key,libraryID:1,title:"论文 "+key,isRegularItem:()=>true,isEditable:()=>true,getField(){return this.title;},
    getTags(){return [...this.tags].map(tag=>({tag}));},getCollections(){return [...this.folders];},
    tags:new Set(),folders:new Set(),hasTag(v){return this.tags.has(v);},addTag(v){this.tags.add(v);},
    inCollection(id){return this.folders.has(id);},addToCollection(id){this.folders.add(id);},async save(){writes.push(key);}
  }));
  const folders=["控制","规划","必读","必读"].map((name,i)=>({name,id:i+1,libraryID:1,parentID:i>1?i-1:null}));
  const Zotero={
    DB:{executeTransaction:fn=>fn()},Libraries:{get:()=>({name:"我的文库"})},
    Collections:{getByLibrary:()=>folders,get:id=>folders.find(c=>c.id===id)},
    Items:{getByLibraryAndKey:(id,key)=>papers.find(p=>p.libraryID===id && p.key===key)}
  };
  const S={store:{touch(){},promote(_,s){assert.ok(s.pending);s.pending=false;}},refreshStudySessions(){},
    generate(){throw Error("unexpected model call");}};
  for(const src of ["agents","catalog","library","choice-cards"])
    new Function("Scholar","Zotero",fs.readFileSync("plugin/src/"+src+".js","utf8"))(S,Zotero);
  const session={messages:[],pending:true,id:"session",draft:"别覆盖草稿"};
  const ctx={win:{AbortController,ZoteroPane:{getSelectedItems:()=>papers.slice(0,2)}},libraryID:1,key:"library:1",title:"库"};
  const open=(kind,params={})=>{S.choiceCards.open(ctx,session,{kind,...params});return session.choicePlan;};
  const submit=(plan,value,folder)=>S.choiceCards.submit(ctx,session,{plan,value,folder});
  return {S,session,ctx,writes,papers,folders,open,submit,calls,Zotero};
}
test("confirmation writes the checked snapshot once, despite changed selection and double click",async()=>{
  const {ctx,session,writes,papers,open,submit}=fixture();
  const plan=open("tag");
  assert.equal(session.pending,true);
  plan.selected.delete("B");
  ctx.win.ZoteroPane.getSelectedItems=()=>[papers[2]];
  await Promise.all([submit(plan,"待读"),submit(plan,"待读")]);
  assert.deepEqual(writes,["A"]);
  assert.equal(session.messages.length,1);
  assert.deepEqual(session.messages[0].choice.updated,["A"]);
  assert.equal(session.draft,"别覆盖草稿");
  assert.equal(session.messages[0].local,true);
});
test("ambiguous names require a path, and an existing membership is not written twice",async()=>{
  const {session,writes,open,submit,papers}=fixture();
  const plan=open("folder",{value:"必读"});
  assert.equal(plan.folder,undefined);
  const target=plan.options.find(c=>c.path==="我的文库 / 规划 / 必读");
  papers[1].folders.add(target.id);
  await submit(plan,target.name,target);
  assert.deepEqual(writes,["A"]);
  assert.deepEqual([...papers[0].folders],[4]);
  assert.equal(session.messages[0].choice.value,target.path);
});
test("changed paper is skipped while deleted destination stops all writes",async()=>{
  const {session,writes,open,submit,papers,folders}=fixture();
  const plan=open("tag");
  papers[1].title="changed";
  await submit(plan,"待核对");
  const group=open("folder",{value:"控制"});
  folders[0].deleted=true;
  await submit(group,"控制",group.options[0]);
  assert.deepEqual(writes,["A"]);
  assert.deepEqual(session.messages.map(m=>m.choice.status),["done","error"]);
  assert.ok(!papers[1].hasTag("待核对"));
});
test("only the current plan may run and stopping arXiv search releases the session",async()=>{
  const {S,session,open,submit}=fixture();
  const old=open("tag");
  const plan=open("online");
  await submit(old,"不要写入");
  assert.ok(session.pending);
  S.arxiv={search:(_,q,signal)=>new Promise((resolve,reject)=>signal.addEventListener("abort",()=>reject(Error("cancelled"))))};
  const pending=submit(plan,"MIME");
  assert.ok(S.choiceCards.active(session.id));
  const m=session.messages[0];
  S.choiceCards.stop(m.choice);
  await pending;
  assert.equal(m.text,"检索已停止");
  assert.equal(S.choiceCards.active(session.id),false);
});
test("command forms invoke the registered action directly with the original task, keeping the draft",async()=>{
  const {S,session,open,submit,calls}=fixture();
  S.agents.register({id:"margin",commands:{继续旁注:{action:"resume"}},actions:{resume({message},arg){calls.push([message,arg]);}}});
  const command=S.agents.commands()[0];
  const message={study:{kind:"margin",id:1}};
  session.messages.push(message,{study:{kind:"margin",id:2}});
  const plan=open("command",{command,message});
  await submit(plan,"只改第二段");
  assert.deepEqual(calls,[[message,"只改第二段"]]);
  assert.equal(session.draft,"别覆盖草稿");
  assert.match(session.messages.at(-1).text,/用户选择/);
});
test("V10 root creation needs an explicit preview, records each success and retries by folder id",async()=>{
  const {S,session,folders,papers,open,submit,Zotero}=fixture();
  Zotero.Libraries.get=()=>({name:"研究库",editable:true});
  Zotero.Collection=class{async save(){this.id=folders.length+1;folders.push(this);}};
  const events=[];
  S.store.flush=async()=>{
    const undo=session.messages.at(-1).choice.undo;
    events.push([undo.folder,...undo.rows.map(row=>row.key)]);
  };
  const draft=open("folder",{value:"实验"});
  draft.create=true;
  assert.equal(folders.length,4);
  papers[1].isEditable=()=>false;
  await Promise.all([submit(draft,"实验"),submit(draft,"实验")]);
  assert.deepEqual(events,[[5],[5,"A"]]);
  assert.equal(folders.length,5);
  const message=session.messages.at(-1);
  assert.equal(message.choice.value,"研究库 / 实验");
  papers[1].isEditable=()=>true;
  const retry=open("folder",{retry:message,value:message.choice.value,targets:[{key:"B",title:"论文 B"}]});
  assert.equal(retry.folder,5);
  await submit(retry,"实验",retry.options.find(c=>c.id===5));
  assert.deepEqual(events.at(-1),[5,"A","B"]);
  const duplicate=open("folder",{value:"实验"});
  duplicate.create=true;
  await submit(duplicate,"实验");
  assert.equal(folders.length,5);
  assert.match(session.messages.at(-1).text,/同名/);
});
test("V10 duplicate review goes to the host and read-only libraries never create a collection",async()=>{
  const {S,ctx,session,open,submit,Zotero,writes,folders}=fixture();
  Zotero.Libraries.get=()=>({name:"研究库",editable:false});
  const draft=open("folder",{value:"新分类"});
  draft.create=true;
  await submit(draft,"新分类");
  assert.match(session.messages.at(-1).text,/只读/);
  assert.equal(folders.length,4);
  const calls=[];
  ctx.win.ZoteroPane.collectionsView={selectByID:id=>calls.push(id)};
  await S.choiceCards.open(ctx,session,{kind:"duplicates"});
  assert.deepEqual(calls,["D1"]);
  assert.deepEqual(writes,[]);
});

function journalFixture(){
  const f=fixture(),{S,Zotero,papers,session,folders}=f;
  let id=0;
  Zotero.Utilities={randomString:()=>"op"+(++id),generateObjectKey:()=>"K"+(++id)};
  Zotero.Libraries.get=()=>({name:"文库",editable:true});
  Zotero.Collection=class{
    async loadPrimaryData(){assert.ok(this.key);this.loaded=true;}
    async save(){assert.ok(this.loaded);this.id=folders.length+1;folders.push(this);}
  };
  Zotero.Collections.getByLibraryAndKey=(library,key)=>folders.find(c=>c.libraryID===library && c.key===key);
  for(const item of papers){
    item.version=1;
    item.removeTag=v=>item.tags.delete(v);
    item.removeFromCollection=id=>item.folders.delete(id);
    item.save=async()=>{item.version++;f.writes.push(item.key);};
  }
  const entries=new Map();
  const {Intents}=require("./core.cjs");
  const ledger={lookup:async id=>structuredClone(entries.get(id))};
  let snapshot;
  S.store.allSessions=()=>[session];
  S.store.flush=async()=>{snapshot=structuredClone(session.messages);};
  const load=()=>{
    S.store.intents=new Intents(ledger,async({entry})=>{
      f.before?.(entry);
      entries.set(entry.intent.id,structuredClone(entry));
      f.after?.(entry);
    });
  };
  load();
  f.restart=async()=>{
    load();
    session.messages=structuredClone(snapshot);
    for(const {choice} of session.messages)if(choice?.status==="running")choice.status="error";
    await S.recoverCatalog();
    return session.messages.at(-1);
  };
  return Object.assign(f,{entries});
}

test("catalog begin failure leaves the host untouched and existing tags have no inverse",async()=>{
  const f=journalFixture();
  f.before=()=>{throw Error("no disk");};
  await f.submit(f.open("tag"),"X");
  assert.deepEqual(f.writes,[]);
  assert.equal(f.entries.size,0);
  f.before=null;
  f.papers[0].tags.add("X");
  await f.submit(f.open("tag"),"X");
  const [existing,added]=[...f.entries.values()];
  assert.equal(existing.receipt.unchanged,true);
  assert.equal(added.receipt.stamp.version,2);
  assert.deepEqual(f.session.messages.at(-1).choice.undo.rows.map(row=>row.key),["B"]);
});

test("catalog interrupted apply and undo recover without repeating either host action",async()=>{
  const f=journalFixture(),{S,session,ctx,open,submit,writes}=f;
  f.before=entry=>{if(entry.receipt)throw Error("finish failed");};
  await submit(open("tag"),"X");
  assert.deepEqual(writes,["A"]);
  f.before=null;
  const message=await f.restart();
  assert.deepEqual(message.choice.undo.rows.map(row=>row.key),["A"]);
  assert.deepEqual(writes,["A"]);
  await submit(open("tag",{retry:message,value:"X"}),"X");
  assert.deepEqual(writes,["A","B"]);
  assert.deepEqual(message.choice.undo.rows.map(row=>row.key),["A","B"]);
  f.papers[1].tags.add("手工标签");
  S.choiceCards.reviewUndo(ctx,session,message);
  f.before=entry=>{if(entry.receipt)throw Error("finish failed");};
  await submit(session.choicePlan);
  assert.deepEqual(writes,["A","B","A"]);
  f.before=null;
  const recovered=await f.restart();
  assert.deepEqual(recovered.choice.undo.rows.map(row=>row.key),["B"]);
  S.choiceCards.reviewUndo(ctx,session,recovered);
  await submit(session.choicePlan);
  assert.deepEqual(writes,["A","B","A"]);
  assert.ok(f.papers[1].tags.has("X"));
});

test("catalog restart finds a committed collection by reserved key and projects completed additions",async()=>{
  const f=journalFixture(),{folders,open,submit,writes}=f;
  const create=open("folder",{value:"新分类"});
  create.create=true;
  f.after=entry=>{if(entry.receipt)throw Error("projection interrupted");};
  await submit(create,"新分类");
  assert.equal(folders.length,5);
  const message=await f.restart();
  assert.equal(message.choice.folder,5);
  assert.deepEqual(writes,[]);
  const retry=open("folder",{retry:message,value:message.choice.value});
  await submit(retry,"新分类",retry.options.find(o=>o.id===5));
  assert.deepEqual(writes,["A"]);
  f.after=null;
  const recovered=await f.restart();
  assert.deepEqual(recovered.choice.undo.rows.map(row=>row.key),["A"]);
  const last=open("folder",{retry:recovered,value:recovered.choice.value});
  await submit(last,"新分类",last.options.find(o=>o.id===5));
  assert.deepEqual(writes,["A","B"]);
  assert.equal(folders.length,5);
});

test("catalog reconciliation keeps unrelated edits out of the undo receipt",async()=>{
  const f=journalFixture();
  f.before=entry=>{if(entry.receipt)throw Error("finish failed");};
  const plan=f.open("tag");
  plan.selected.delete("B");
  await f.submit(plan,"X");
  f.before=null;
  f.papers[0].tags.add("手改");
  const m=await f.restart();
  assert.equal(m.choice.undo,undefined);
  await f.submit(f.open("tag",{retry:m,targets:[{key:"A",title:"论文 A"}]}),"X");
  assert.equal(m.choice.undo,undefined);
  assert.deepEqual(f.writes,["A"]);
});

test("catalog proposal retries after host disconnect keep the original owner and never grant undo to a fork",async()=>{
  const f=journalFixture(),{Zotero,session,S,ctx,submit,open,writes}=f;
  const proposal={id:"P",kind:"tag",value:"X",targets:[{key:"A",title:"论文 A"}]};
  session.messages.push({proposal});
  Zotero.DB.executeTransaction=async fn=>{await fn();throw Error("lost acknowledgement");};
  await submit(open("tag",{proposalId:"P"}),"X");
  assert.deepEqual(writes,["A"]);
  assert.ok(f.papers[0].tags.has("X"));
  Zotero.DB.executeTransaction=fn=>fn();
  await submit(open("tag",{proposalId:"P"}),"X");
  assert.deepEqual(writes,["A"]);
  assert.equal(session.messages.length,2);
  const m=session.messages.at(-1);
  assert.equal(m.choice.undo.operation.owner.proposalId,"P");
  const copy=structuredClone(m);
  const fork={id:"fork",messages:[copy]};
  S.choiceCards.reviewUndo(ctx,fork,copy);
  await S.choiceCards.submit(ctx,fork,{plan:fork.choicePlan});
  assert.deepEqual(writes,["A"]);
});
