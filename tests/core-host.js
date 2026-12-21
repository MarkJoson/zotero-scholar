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
   const samples=[];
   for(let i=0;i<50;i++){
     const start=win.performance.now();
     old.draft="new draft "+i;
     store.touchDraft("legacy",old);
     await store.flush();
     samples.push(win.performance.now()-start);
   }
   await store.init(legacy);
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
