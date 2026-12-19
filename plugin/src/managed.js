(function(S){
  "use strict";
  // Keep instructions and secrets out of the generated file.
  S.openCodeFile = ({url,model,protocol,options={}}) => {
    const {baseURL,npm}=S.ocProvider(url,protocol);
    if (!model || /[{}\x00-\x1f]/.test(model+url) ||
        ["__proto__","constructor","prototype"].includes(model))
      throw new Error("请检查 OpenCode 接入点与模型 ID。");
    return {
      enabled_providers:["scholar"],
      compaction:{auto:options.auto!==false,background:options.auto!==false && options.background!==false},
      model:"scholar/"+model,
      provider:{scholar:{
        npm,name:"Scholar",
        options:{baseURL,apiKey:"{env:SCHOLAR_API_KEY}"},
        models:{[model]:{name:model}}
      }}
    };
  };
  let service=null;
  const same=(a,b)=>b && a.id===b.id && a.url===b.url && a.protocol===b.protocol && a.model===b.model && a.apiKey===b.apiKey &&
    a.options?.auto===b.options?.auto && a.options?.background===b.options?.background;
  const shutdown=()=>{S.stopManaged().catch(()=>{});};

  // --port 0 requests an available port from the OS. Use only the address
  // announced by our child, never fall back to an existing service.
  async function address(proc){
    let output="";
    while(output.length<16384){
      const chunk=await proc.stdout.readString();
      if(!chunk)break;
      output+=chunk;
      const match=output.match(/https?:\/\/127\.0\.0\.1:(\d{1,5})\s/);
      if(match && Number(match[1])>0 && Number(match[1])<=65535)
        return "http://127.0.0.1:"+match[1];
    }
    throw new Error("OpenCode 启动失败，未检测到本机端口。请检查程序版本及模型配置。");
  }
  async function drain(proc){
    try { while(await proc.stdout.readString()) { /* never copy logs into Zotero */ } }
    catch { /* process closed */ }
  }

  async function start(win,entry){
    const {Subprocess}=ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
    const command=await S.runtime.ensure(win);
    if(entry.closing || !entry.users)throw new Error("OpenCode 已停止");
    const dir=entry.dir || PathUtils.join(Zotero.Profile.dir,"scholar-opencode");
    const file=PathUtils.join(dir,"opencode.json");
    const spec=entry.spec;
    const config=S.openCodeFile(spec);
    await IOUtils.makeDirectory(dir,{ignoreExisting:true,permissions:0o700});
    await IOUtils.writeUTF8(file,JSON.stringify(config,null,2),{tmpPath:file+".tmp"});
    if(entry.closing)throw new Error("OpenCode 已停止");
    const password=Array.from(win.crypto.getRandomValues(new win.Uint8Array(32)),
      n=>n.toString(16).padStart(2,"0")).join("");
    const environment={
      PATH:PathUtils.parent(command),HOME:dir,USERPROFILE:dir,XDG_CONFIG_HOME:PathUtils.join(dir,"config"),
      XDG_DATA_HOME:PathUtils.join(dir,"data"),XDG_CACHE_HOME:PathUtils.join(dir,"cache"),
      XDG_STATE_HOME:PathUtils.join(dir,"state"),OPENCODE_CONFIG:file,
      OPENCODE_DISABLE_AUTOUPDATE:"1",OPENCODE_DISABLE_MODELS_FETCH:"1",
      SCHOLAR_API_KEY:spec.apiKey || "",OPENCODE_SERVER_PASSWORD:password
    };
    // Deliberately exclude inherited OpenCode overrides and provider secrets.
    const parent=Subprocess.getEnvironment();
    for(const key of ["SystemRoot","WINDIR","TEMP","TMP","TMPDIR","LANG","LC_ALL"])
      if(parent[key])environment[key]=parent[key];
    const proc=entry.proc=await Subprocess.call({
      command,arguments:["serve","--hostname","127.0.0.1","--port","0"],
      environment,workdir:dir,stderr:"stdout"
    });
    proc.wait().then(()=>{entry.exited=true;});
    if(entry.closing){await proc.kill();throw new Error("OpenCode 已停止");}
    let timeout;
    try{
      const ocURL=await Promise.race([address(proc),new Promise((_,reject)=>{
        timeout=setTimeout(()=>reject(new Error("OpenCode 启动超时，请检查本机程序。")),15000);
      })]);
      drain(proc);
      return {ocURL,ocPassword:password,ocModel:config.model,protocol:spec.protocol};
    } finally {clearTimeout(timeout);}
  }

  // A draft provider must never replace a running agent, change its saved
  // config, inherit a conversation, or expose Zotero tools to the probe.
  S.withModelTest=async(win,spec,signal,send,tools)=>{
    if(signal.aborted)throw Error("测试已停止");
    const dir=PathUtils.join(Zotero.Profile.dir,"scholar-test-"+Zotero.Utilities.randomString(20));
    const entry={dir,spec,users:1};
    await IOUtils.makeDirectory(dir,{ignoreExisting:false,permissions:0o700});
    function stop(){
      entry.users=0;
      entry.closeBridge?.();
      if(entry.proc && !entry.exited)entry.proc.kill().catch(()=>{});
    }
    signal.addEventListener("abort",stop,{once:true});
    try{
      if(signal.aborted)throw Error("测试已停止");
      const local=await start(win,entry);
      if(signal.aborted)throw Error("测试已停止");
      const router=await S.startBridge(win,local,tools,entry);
      if(signal.aborted)throw Error("测试已停止");
      return await send({...local,router});
    }finally{
      signal.removeEventListener("abort",stop);
      stop();
      if(entry.proc)await entry.proc.wait().catch(()=>{});
      await IOUtils.remove(dir,{recursive:true,ignoreAbsent:true});
    }
  };
  S.stopManaged = async ()=>{
    const entry=service;
    if(!entry)return;
    if(!entry.closing){
      entry.closing=(async()=>{
        entry.closeBridge?.();
        if(entry.proc && !entry.exited)await entry.proc.kill();
        await entry.ready.catch(()=>{});
        if(service===entry){
          service=null;
          Services.obs.removeObserver(shutdown,"quit-application-granted");
        }
      })();
    }
    await entry.closing;
  };
  // A tool can request reconnection from inside its own OpenCode turn.
  // Drain active clients first, including the calling tool's response.
  S.managedStatus=()=>({state:!service?"未启动":service.closing?"关闭中":service.exited?"已退出":
    service.recycle || service.retire?"等待重连":service.proc?"进程已启动":"正在启动",clients:service?.users || 0});
  S.recycleManaged=async()=>{
    if(!service)return {message:"托管 OpenCode 未运行，下次使用时自动启动。"};
    if(service.users){
      service.recycle=true;
      return {message:"已安排重连。当前 OpenCode 请求结束后释放服务，下次使用时重新启动。"};
    }
    await S.stopManaged();
    return {message:"已释放托管 OpenCode，下次使用时重新启动。"};
  };
  S.reconfigureManaged = spec=>{
    if(service && !same(service.spec,spec)){
      service.retire=true;
      if(!service.users)shutdown();
    }
  };
  S.withManaged = async (win,spec,signal,send,tools)=>{
    if(service && (service.closing || service.exited || service.retire || !same(service.spec,spec))){
      if(service.users && !service.closing)throw new Error("旧配置仍有 OpenCode 任务在运行，请等待完成或停止后重试。");
      await S.stopManaged();
      return S.withManaged(win,spec,signal,send,tools);
    }
    if(signal.aborted)throw new Error("已停止");
    if(!service){
      const entry=service={spec,users:0};
      Services.obs.addObserver(shutdown,"quit-application-granted");
      entry.ready=start(win,entry);
      entry.ready.catch(()=>{
        entry.retire=true;
        if(!entry.users && service===entry)shutdown();
      });
    }
    const entry=service;
    entry.users++;
    try{
      let local;
      let abort;
      try {
        local=await Promise.race([entry.ready,new Promise((_,reject)=>{
          abort=()=>reject(new Error("已停止"));
          signal.addEventListener("abort",abort,{once:true});
        })]);
      } catch(e){
        if(!signal.aborted)entry.retire=true;
        throw e;
      } finally {signal.removeEventListener("abort",abort);}
      if(entry.closing || signal.aborted)throw new Error("已停止");
      if(tools){
        // One persistent relay advertises all built-ins; session permissions
        // and the local router independently restrict each individual turn.
        if(!entry.bridge){
          const all=[...(S.readingTools?.() || []),...(S.repairTools || []),...(S.migrationTools || []),...(S.marginTools || []),...tools];
          entry.bridge=S.startBridge(win,local,[...new Map(all.map(t=>[t.name,t])).values()],entry);
        }
        let router;
        try{router=await entry.bridge;}catch(e){entry.retire=true;throw e;}
        if(entry.closing || signal.aborted)throw new Error("已停止");
        return await send({...local,router});
      }
      return await send(local);
    } finally {
      entry.users--;
      if(!entry.users && (entry.retire || entry.recycle) && service===entry)await S.stopManaged();
    }
  };
})(Scholar);
