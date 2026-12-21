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
