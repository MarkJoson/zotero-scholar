// Runs only in the disposable host-smoke profile.
(async()=>{
 const dir=PathUtils.parent(Zotero.Profile.dir);
 let result="OK";
 try{
   await Zotero.uiReadyPromise;
   const win=Zotero.getMainWindow();
   await new Promise(resolve=>win.setTimeout(resolve,850));
   const {Sqlite}=ChromeUtils.importESModule("resource://gre/modules/Sqlite.sys.mjs");
   const path=PathUtils.join(Zotero.Profile.dir,"probe.sqlite");
   const open=()=>Scholar.core.openJournal(()=>Sqlite.openConnection({path}));
   let db=await open();
   await db.commit(new Map([["id","one"]]),[]);
   await db.close();
   db=await open();
   if((await db.read()).get("id")!=="one")throw Error("reopen");
   let failed=false;
   try{await db.commit(new Map([["bad",null]]),["id"]);}catch{failed=true;}
   if(!failed || (await db.read()).get("id")!=="one")throw Error("rollback");
   await db.close();
   // Freeze the old schema before opening the upgraded journal. Exercise
   // Gecko's numeric bindings and rollback of failed table migration.
   const oldDB=await Sqlite.openConnection({path});
   const legacyRows={
     manifest:{schema:3,legacy:"frozen",fields:{version:1},projects:["p"],research:[],plans:[["s","t"]]},
     '["project","p"]':{attrs:{active:"s"},sessions:["s"],composer:false},
     '["session","s"]':{info:{title:"Archived",backend:"chat"},count:1},
     '["draft","p","s"]':"pending",
     '["message","s",0]':{body:{role:"assistant",text:"ready"},task:"t"},
     '["task","s","t"]':{id:"t",revisions:[{number:1,adopted:true}]},
     '["plan","s","t"]':{plan:{owner:"s",id:"t",seq:1,phases:[]},events:1,runs:1},
     '["event","s","t",0]':{seq:1},
     '["run","s","t",0]':{number:1}
   };
   await oldDB.execute("DELETE FROM records");
   for(const [key,row] of Object.entries(legacyRows))
     await oldDB.execute("INSERT INTO records(key,value) VALUES(:key,:value)",{key,value:JSON.stringify(row)});
   await oldDB.close();
   db=await open();
   const previous=await db.read();
   let rolledBack=false;
   try{await db.upgrade(previous,new Map([["bad",null]]));}catch{rolledBack=true;}
   if(!rolledBack || (await db.read()).get("manifest")!==previous.get("manifest"))throw Error("upgrade rollback");
   const records=new Scholar.core.Records(db);
   const migrated=(await records.open("frozen")).state;
   if(!migrated.tasks[0].study.revisions[0].adopted ||
      migrated.projects.p.sessions[0].messages[0].taskRef.taskId!=="t")throw Error("task migration");
   const messages=Array.from({length:55},(_,i)=>({sessionId:"s",seq:i+1,body:{text:String(i+1)}}));
   const plan=migrated.plans[0];
   for(let i=0;i<55;i++)plan.events.push({seq:++plan.seq});
   if(!await records.commit({messages,plans:[plan]}))throw Error("incremental write");
   const last=await records.messages("s");
   if(last.length!==50 || last[0].seq!==6 || (await records.messages("s",6)).at(-1).body.text!=="5" ||
      (await records.events("t",54))[1].seq!==56 || (await records.sessions("p"))[0].title!=="Archived")
     throw Error("numeric pages");
   migrated.projects.p.sessions.push({id:"paged",title:"Pages",draft:"",
     messages:Array.from({length:121},(_,i)=>({text:String(i)}))});
   migrated.projects.p.sessions[0].messages.push(...messages.map(m=>m.body));
   await records.save(migrated);
   const paged=(await records.open("frozen",{paged:true})).state;
   const [linked,ordinary]=paged.projects.p.sessions;
   if(linked.messages.length!==56 || ordinary.historyOffset!==71 || ordinary.messages[0].text!=="71")
     throw Error("paged startup");
   ordinary.title="Changed";
   await records.save(paged);
   const middle=await records.messages("paged",ordinary.historyOffset);
   const first=await records.messages("paged",middle[0].seq);
   if(middle.length!==50 || first.length!==21 || first[0].body.text!=="0")
     throw Error("paged transcript was truncated by save");
   const reopened=(await records.open("frozen")).state;
   reopened.projects.p.sessions=[];
   reopened.projects.p.active=null;
   await records.save(reopened);
   await db.close();
   db=await open();
   const detached=(await new Scholar.core.Records(db).open("frozen")).state;
   if(detached.tasks[0].id!=="t" || detached.projects.p.sessions.length || detached.plans[0].events.length!==56)
     throw Error("detached restart");
   await db.close();
   const legacy=PathUtils.join(Zotero.Profile.dir,"scholar-sessions.json");
   const store=Scholar.store;
   const digest=()=>IOUtils.computeHexDigest(legacy,"sha256");
   const original=await digest();
   const old=store.liveProject("legacy").sessions[0];
   if(old?.draft!=="old draft")throw Error("missing migrated draft");
   await store.flush();
   // Exercise the packaged journal with real Sqlite.sys.mjs, including an
   // independent read while a provider request is still in flight.
   const op={fingerprint:"same",value:{taskId:"test"}};
   await store.acceptOperation("operation/one",op,()=>{old.title="accepted";});
   const intent={id:"publish/probe",kind:"publish",owner:{sessionId:old.id},inputDigest:"digest",payload:{known:[]}};
   const starts=await Promise.all([store.intents.begin(intent),store.intents.begin(intent)]);
   if(starts.map(r=>r.state).join(",")!=="started,pending")throw Error("concurrent begin");
   await store.intents.update(intent.id,{candidate:"key"});
   const entry=(await store.intents.pending("publish")).find(p=>p.id===intent.id);
   if(entry?.payload.candidate!=="key")throw Error("pending publication");
   old.title="published";
   await store.intents.finish(intent.id,{result:"key"},{snapshot:true});
   const request={win,usageOwner:old,usageKind:"chat",signal:new win.AbortController().signal};
   const spec={kind:"chat",model:"test",input:"not persisted"};
   await Scholar.usage.dispatchCall(request,spec,async ticket=>{
     const path=PathUtils.join(Zotero.Profile.dir,"scholar-v3.sqlite");
     const reader=await Scholar.core.openJournal(()=>Sqlite.openConnection({path}));
     try{
       const pending=await reader.pending("model");
       if(pending.length!==1 || JSON.stringify(pending).includes(spec.input))throw Error("intent before dispatch");
     }finally{await reader.close();}
     ticket.usage({total_tokens:123});
   });
   if((await store.readPersisted()).projects.legacy.sessions[0].usage.chat.total!==123)throw Error("usage projection");
   // A fork freezes a read-only revision, without a second (taskId,seq)
   // event stream. Force SQLite commit and reopen to catch UNIQUE violations.
   const taskSession=store.createLive("branch-test","chat","default");
   const taskMessage={role:"assistant",text:"task",study:{id:"branch-origin",kind:"margin",status:"已完成",title:"shared"}};
   taskSession.messages.push(taskMessage,{role:"assistant",text:"branch here"});
   const sourcePlan=Scholar.plans.init(taskSession,taskMessage);
   const frozen=sourcePlan.seq;
   const fork=store.fork("branch-test",taskSession.id,1);
   if(!fork)throw Error("missing fork");
   Scholar.plans.event(sourcePlan,"phase.done",{id:"draft"});
   await store.flush();
   const samples=[];
   for(let i=0;i<50;i++){
     const start=win.performance.now();
     old.draft="new draft "+i;
     store.touchDraft("legacy",old);
     await store.flush();
     samples.push(win.performance.now()-start);
   }
   await store.init(legacy);
   const branch=store.liveProject("branch-test").sessions.find(s=>s.id===fork.id);
   const copy=Scholar.plans.get(branch,branch.messages[0]);
   if(!copy.readOnly || copy.seq!==frozen || store.taskEntries("branch-test").length!==1 ||
      store.plans().get(taskSession.id+"/branch-origin").seq!==frozen+1)throw Error("fork cursor or owner");
   const done=await store.intents.begin(intent);
   if(done.state!=="done" || done.receipt.result!=="key" || store.operation("operation/one")?.fingerprint!=="same" ||
      store.liveProject("legacy").sessions[0].title!=="published")throw Error("ledger reopen");
   if(await digest()!==original || store.liveProject("legacy").sessions.length!==1 ||
      store.liveProject("legacy").sessions[0].draft!=="new draft 49")throw Error("migration replay");
   await IOUtils.writeUTF8(legacy,(await IOUtils.readUTF8(legacy))+" ");
   await store.init(legacy);
   if(!store.migrationNotice || store.liveProject("legacy").sessions[0].draft!=="new draft 49")throw Error("legacy divergence");
   await IOUtils.writeUTF8(PathUtils.join(dir,"draft-times"),JSON.stringify(samples));
   Scholar.removeWindow(win);
   Scholar.addWindow(win);
   if(!Scholar.openLibrary(win))throw Error("mount");
 }catch(e){result=String(e)+"\n"+e.stack;}
 await IOUtils.writeUTF8(PathUtils.join(dir,"result"),result);
})();
