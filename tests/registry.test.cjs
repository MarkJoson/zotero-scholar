const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");

// Exercise the extension's actual loading order. No profile, HTTP or UI.
async function startup(){
  const Services={scriptloader:{loadSubScriptWithOptions(file){
    new Function("Scholar",fs.readFileSync(file,"utf8"))(Scholar);
    if(file.endsWith("/host.js")){
      Scholar.store.init=async()=>{};
      Scholar.start=()=>{};
    }
  }}};
  const {Scholar,startup}=new Function("Services","PathUtils","Zotero","ChromeUtils",
    fs.readFileSync("plugin/bootstrap.js","utf8")+"\nreturn {Scholar,startup};")(Services,path,{Profile:{dir:"."}},{importESModule:()=>({Sqlite:{shutdown:{addBlocker(){},removeBlocker(){}},openConnection:()=>({execute(){return [];},executeTransaction:fn=>fn(),close(){}})}})});
  Scholar.core=require("./core.cjs");
  await startup({id:"test",rootURI:"plugin/"});
  return Scholar;
}
const names=tools=>tools.map(tool=>tool.name);

test("one schema catalogue, separate reader, migration, repair and margin bindings",async()=>{
  const S=await startup(),A=S.agents;
  assert.equal(A.tasks().length,new Set(A.tasks().map(t=>t.kind)).size);
  assert.equal(A.task("full").agent,"translator");
  assert.equal(A.task("unknown"),undefined);
  const all=names(A.allTools());
  assert.equal(new Set(all).size,all.length);
  for(const name of ["bash","project","translation_read","translation_draft"]){
    assert.ok(A.hasTool(name) && A.hasTool(name,"repair"));
    assert.equal(A.tools().find(t=>t.name===name),A.tools("repair").find(t=>t.name===name));
  }
  assert.deepEqual(A.tools("margin"),S.marginTools);
  assert.deepEqual(A.tools("migration"),S.migrationTools);
  assert.deepEqual(A.tools("repair"),S.repairTools);
  assert.deepEqual(A.tools("source"),S.projects.tools);
  for(const name of ["repair_decide","margin_propose","migration_propose"]){
    assert.ok(all.includes(name));
    assert.ok(!A.hasTool(name));
    assert.throws(()=>A.delegate(name,{},{}),/未注册/);
  }
  const router=S.toolRouter(A.allTools()),signal=new AbortController().signal;
  for(const group of ["reader","source","repair","migration","margin"]){
    const sid="ses_"+group;
    router.bind(sid,name=>({name}),signal,A.tools(group));
    for(const name of all){
      const reply=await router.reply({id:1,method:"tools/call",params:{_meta:{"ai.opencode/sessionID":sid},name}});
      assert.equal(!!reply.result,A.hasTool(name,group),group+" · "+name);
    }
  }
  router.stop();
});

test("duplicate or malformed registrations leave the registry unchanged",async()=>{
  const A=(await startup()).agents,all=A.allTools(),before=A.tools();
  const task={kind:"custom",run(){}};
  assert.throws(()=>A.register({id:"custom",task,tools:[{name:"custom"},{name:"read"}],
    actions:{custom(){},read(){}}}),/冲突/);
  assert.throws(()=>A.register({id:"custom",task,tools:[{name:"custom"}]}),/未绑定/);
  assert.equal(A.task("custom"),undefined);
  assert.throws(()=>A.register({id:"custom",task:{...task,kind:"full"}}),/任务重复/);
  assert.deepEqual(A.allTools(),all);
  assert.deepEqual(A.tools(),before);
  A.register({id:"custom",task});
  assert.equal(A.task("custom").agent,"custom");
});

test("reader files, catalogue and note previews share the registry but no turn-local state",async()=>{
  const S=await startup();
  const signal=new AbortController().signal;
  const turns=[1,2].map(libraryID=>{
    const proposals=[];
    const turn=S.researchTurn({libraryID},null,[],null,()=>{},p=>proposals.push(p),{messages:[]});
    assert.deepEqual(turn.tools,S.agents.tools());
    return {invoke:(name,args)=>turn.invoke(name,args,signal),proposals};
  });
  S.catalogCommand=()=>({action:"统计"});
  S.runCatalog=async({libraryID})=>({text:String(libraryID)});
  S.planChange=(libraryID,name,args)=>({libraryID,name,text:args.text});
  for(const [i,turn] of turns.entries()){
    assert.ok((await turn.invoke("ls",{})).rows.some(row=>row.name==="papers"));
    assert.equal((await turn.invoke("catalog",{})).text,String(i+1));
    for(let n=0;n<2;n++)assert.ok((await turn.invoke("propose_note",{text:"note"})).pending);
    assert.deepEqual(turn.proposals,[{change:{libraryID:i+1,name:"propose_note",text:"note"}}]);
  }
});

test("deduplication is owned by the registered operation, never its name",async()=>{
  const S=await startup(),A=S.agents;
  let actions=0;
  const act=()=>({counter:++actions});
  const previous=A.bindTools("reader");
  A.register({id:"probe",tools:[{name:"mutable_read"},{name:"query_start"}],
    once:{mutable_read:args=>args.save},actions:{mutable_read:act,query_start:act}});
  await assert.rejects(previous.invoke("mutable_read",{},{save:true}),/未注册/);
  const turn=A.bindTools("reader");
  const [a,b]=await Promise.all([
    turn.invoke("mutable_read",{},{save:true,meta:{a:1,b:2}}),
    turn.invoke("mutable_read",{},{meta:{b:2,a:1},save:true})
  ]);
  assert.equal(a.counter,b.counter);
  assert.equal(b.reused,true);
  for(const name of ["mutable_read","query_start"]){
    const first=await turn.invoke(name,{},{save:false});
    assert.equal((await turn.invoke(name,{},{save:false})).counter,first.counter+1);
  }
  assert.ok(!(await A.bindTools("reader").invoke("mutable_read",{},{save:true,meta:{a:1,b:2}})).reused);
});

test("V14 quit during initial SQLite read closes once without mounting UI",async()=>{
  let finish,blocker,started=0,closed=0;
  const opening=new Promise(resolve=>{finish=resolve;});
  const client={
    addBlocker(name,callback){assert.match(name,/Scholar/);blocker=callback;},
    removeBlocker(callback){assert.equal(callback,blocker);}
  };
  const Sqlite={shutdown:client,openConnection:()=>opening};
  const host=new Function("ChromeUtils","Services","PathUtils","Zotero",
    fs.readFileSync("plugin/bootstrap.js","utf8")+"\nreturn {Scholar,startup,shutdown};")(
    {importESModule:()=>({Sqlite})},{scriptloader:{loadSubScriptWithOptions(){}}},path,{Profile:{dir:"."}});
  let journal;
  Object.assign(host.Scholar,{core:require("./core.cjs"),start(){started++;},
    store:{async init(_,db){journal=db;},async close(){await journal.close();}}});
  const ready=host.startup({id:"fixture",version:"3.0.0",rootURI:"."});
  const earlyQuit=blocker();
  finish({async execute(){return [];},executeTransaction:fn=>fn(),async close(){closed++;}});
  await Promise.all([ready,earlyQuit,host.shutdown()]);
  assert.equal(closed,1);
  assert.equal(started,0);
});
