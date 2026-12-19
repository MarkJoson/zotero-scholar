/* Store only Scholar credentials in the current Zotero profile's login manager. */
(function(S){
  "use strict";
  const origin="chrome://zotero-scholar";
  const realm="Scholar API Key";
  // Paths matter for gateways serving more than one API on the same origin.
  const identity=ep=>JSON.stringify([ep.id,ep.url]);
  const records=()=>new Map(Services.logins.findLogins(origin,null,realm)
    .map(login=>[login.username,login]));
  function login(username,password){
    const info=Components.classes["@mozilla.org/login-manager/loginInfo;1"]
      .createInstance(Components.interfaces.nsILoginInfo);
    info.init(origin,null,realm,username,password,"","");
    return info;
  }

  function read(endpoints){
    const values=new Map();
    if(!endpoints.some(ep=>ep.keyUsed))return {values};
    try{
      const saved=records();
      for(const ep of endpoints){
        const item=ep.keyUsed && saved.get(identity(ep));
        if(item)values.set(ep.id,item.password);
      }
      return {values};
    }catch{
      // Never treat an unavailable login manager as an instruction to erase keys.
      return {values:new Map(),unavailable:true};
    }
  }

  let saving=false;
  async function commit(before,endpoints,values,savePreferences){
    if(saving)throw Error("另一窗口正在保存接入点，请稍后重新打开设置。");
    if(before.unavailable)throw Error("无法读取 Zotero 登录管理器。请解锁后重新打开设置。");
    saving=true;
    const undo=[];
    try{
      const wanted=new Map();
      for(const ep of endpoints){
        const value=values.get(ep.id);
        if(value && ep.keyUsed && ep.url)wanted.set(identity(ep),value);
      }
      if(wanted.size || before.values.size){
        await Services.logins.initializationPromise;
        const current=records();
        // A second settings window or a manual credential removal may have intervened.
        for(const [key,value] of before.values){
          if(current.get(key)?.password!==value)throw Error();
        }
        for(const [key,value] of wanted){
          const old=current.get(key);
          if(old?.password===value)continue;
          if(old && !before.values.has(key))throw Error();
          const next=login(key,value);
          if(old){
            Services.logins.modifyLogin(old,next);
            undo.push(()=>Services.logins.modifyLogin(next,old));
          }else{
            const added=await Services.logins.addLoginAsync(next);
            undo.push(()=>Services.logins.removeLogin(added || next));
          }
        }
        for(const key of before.values.keys()){
          if(wanted.has(key))continue;
          const old=current.get(key);
          Services.logins.removeLogin(old);
          undo.push(()=>Services.logins.addLoginAsync(old));
        }
      }
      savePreferences();
    }catch{
      let failed=false;
      for(const restore of undo.reverse()){
        try{await restore();}catch{failed=true;}
      }
      throw Error(failed?"保存未完成，请重新打开设置核对各接入点的密钥。":
        "保存失败，请检查 Zotero 登录管理器是否可用，或重新打开设置后重试。");
    }finally{saving=false;}
  }

  // Freeze the original endpoint identities before the editor mutates its drafts.
  function edit(endpoints){
    const {values,unavailable}=read(endpoints);
    const original=new Map();
    for(const ep of endpoints)if(values.has(ep.id))original.set(identity(ep),values.get(ep.id));
    return {values,unavailable,save:(eps,apply)=>commit({values:original,unavailable},eps,values,apply)};
  }
  S.credentials={read,edit};
})(Scholar);
