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
   Scholar.removeWindow(win);
   Scholar.addWindow(win);
   if(!Scholar.openLibrary(win))throw Error("mount");
 }catch(e){result=String(e)+"\n"+e.stack;}
 await IOUtils.writeUTF8(PathUtils.join(dir,"result"),result);
})();
