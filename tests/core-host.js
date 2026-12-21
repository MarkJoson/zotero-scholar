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
   const samples=[];
   for(let i=0;i<50;i++){
     const start=win.performance.now();
     old.draft="new draft "+i;
     store.touchDraft("legacy",old);
     await store.flush();
     samples.push(win.performance.now()-start);
   }
   await store.init(legacy);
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
