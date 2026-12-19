// Appended to the disposable XPI only. Each phase runs in a fresh Zotero process.
(async () => {
  const S=Scholar, dir=PathUtils.parent(Zotero.Profile.dir);
  const marker=n=>PathUtils.join(dir,"keys-"+n);
  const step=await IOUtils.exists(marker(2))?3:await IOUtils.exists(marker(1))?2:1;
  const assert=(pass,label)=>{if(!pass)throw Error(label);};
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const first="fixture-secret-one", second="fixture-secret-two", rotated="fixture-secret-three";
  let result="OK";
  try {
    await Zotero.uiReadyPromise;
    const win=Zotero.getMainWindow();
    assert(Zotero.DataDirectory.dir===PathUtils.join(dir,"data"),"not isolated");
    S.indexModels=async()=>["demo"];
    const check=(a,b)=>{
      const c=S.config();
      assert(c.apiKey===a && c.translateKey===a,"chat or selection credential");
      assert(c.fullKey===b && c.managed?.apiKey===b,"full text or OpenCode credential");
      assert(c.managed.protocol==="responses","protocol survives restart and credential edits");
    };
    let dialog;
    const field=name=>dialog.querySelector('[data-field="'+name+'"]');
    const change=(name,value)=>{
      const el=field(name);
      el.value=value;
      el.dispatchEvent(new win.Event("input"));
      el.dispatchEvent(new win.Event("change"));
    };
    const clear=()=>dialog.querySelector('[aria-label="清除密钥"]').click();
    const save=async()=>{
      dialog.querySelector(".scholar-submit").click();
      for(let i=0;i<80 && dialog.open;i++)await wait(100);
      assert(!dialog.open,"settings save failed");
    };
    if(step===1){
      const a={endpoint:"chat",model:"demo"},b={endpoint:"second",model:"demo"};
      Services.prefs.setStringPref("extensions.zotero.scholar.config",JSON.stringify({
        version:3, endpoints:["chat","second"].map(id=>({id,name:id,url:"https://example.invalid/v1",models:["demo"],keyUsed:true})),
        routes:{chat:a,translate:a,full:b,oc:b}
      }));
      assert(S.config().fullMissingKey,"legacy key missing");
      dialog=S.settings(win);
      change("secret",first);
      change("endpoint","second");
      change("secret",second);
      change("endpoint-protocol","responses");
      assert(field("oc-protocol").value==="responses","OpenCode tab follows endpoint");
      change("endpoint","chat");
      assert(field("endpoint-protocol").value==="chat" && field("oc-protocol").value==="responses","protocol belongs to its endpoint");
      await save();
      check(first,second);
    }else if(step===2){
      check(first,second);
      const {endpoints}=JSON.parse(Services.prefs.getStringPref("extensions.zotero.scholar.config"));
      const draft=S.credentials.edit(endpoints);
      draft.values.set("chat",rotated);
      let reached=false, failed=false;
      try {
        await draft.save([endpoints[0]],()=>{reached=true;throw Error("test preference failure");});
      }catch{failed=true;}
      assert(reached && failed,"simulate preference write failure");
      check(first,second);
      dialog=S.settings(win);
      assert(!field("secret").value && field("secret").placeholder.includes("已保存"),"masked saved state");
      change("secret",rotated);
      change("secret","");
      assert(field("secret").placeholder.includes("已保存"),"discard incomplete replacement");
      clear();
      dialog.close();
      check(first,second);
      dialog=S.settings(win);
      change("secret",rotated);
      change("endpoint","second");
      clear();
      await save();
      check(rotated,"");
    }else{
      check(rotated,"");
      dialog=S.settings(win);
      change("url","https://example.invalid/other");
      await save();
      check("","");
    }
    Services.prefs.savePrefFile(null);
  }catch(e){
    result="Phase "+step+" failed: "+e.message;
  }
  await IOUtils.writeUTF8(marker(step),result);
  Services.startup.quit(Components.interfaces.nsIAppStartup.eForceQuit);
})();
