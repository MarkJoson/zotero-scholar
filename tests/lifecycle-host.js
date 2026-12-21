// A separate test extension observes the actual unmodified signed-off XPI.
// Do not run outside the isolated host-smoke profile.
function install() {}
function uninstall() {}
function shutdown() {}
function startup() {
  Zotero.uiReadyPromise.then(async()=>{
    const dir=PathUtils.parent(Zotero.Profile.dir);
    const checks=[];
    let result="OK";
    try {
      if(Zotero.DataDirectory.dir!==PathUtils.join(dir,"data") ||
        !await IOUtils.exists(PathUtils.join(dir,"scholar-disposable")))throw Error("not isolated");
      const {AddonManager}=ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
      const win=Zotero.getMainWindow();
      const wait=async(label,predicate)=>{
        for(let i=0;i<150;i++){
          if(await predicate()){checks.push(label);return;}
          await new Promise(resolve=>win.setTimeout(resolve,80));
        }
        throw Error("Timeout: "+label);
      };
      const button=()=>win.document.querySelectorAll("#scholar-library");
      const id="scholar@zotero-scholar.local";
      const get=()=>AddonManager.getAddonByID(id);
      await wait("started",()=>button().length===1);
      const addon=await get();
      const version=await IOUtils.readUTF8(PathUtils.join(dir,"scholar-disposable"));
      if(!addon.isActive || addon.version!==version)throw Error("unexpected build");
      button()[0].click();
      await wait("library",()=>win.document.querySelector(".scholar-panel"));
      await addon.disable();
      await wait("disabled",()=>!button().length && !win.document.querySelector(".scholar-panel"));
      await addon.enable();
      await wait("enabled once",()=>button().length===1);
      button()[0].click();
      await wait("works after enable",()=>win.document.querySelectorAll(".scholar-panel").length===1);
      await addon.uninstall();
      await wait("uninstalled",async()=>!await get() && !button().length);
      if(!await IOUtils.exists(PathUtils.join(Zotero.Profile.dir,"scholar-v3.sqlite")))throw Error("data lost");
      checks.push("data retained");
    } catch(error){result=String(error)+"\n"+error.stack;}
    await IOUtils.writeUTF8(PathUtils.join(dir,"checks"),JSON.stringify(checks));
    await IOUtils.writeUTF8(PathUtils.join(dir,"result"),result);
  });
}
