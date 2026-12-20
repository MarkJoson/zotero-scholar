(function (S) {
  "use strict";

  // Archive sizes and SHA-256 values from the upstream release API. Never
  // download a checksum from the network at installation time.
  const version="2.6.4";
  const releases={
    "linux-x64":[129242444,"df2551f1e95cb7f2a2582643303693faf09d0cda16689d5f9f7b1ff380bdd170"],
    "linux-arm64":[127069543,"14416c34a8b777a9f4f1631eb17b6c4d075c0c7b9a715d45eb7782217437af19"],
    "darwin-x64":[113517831,"f96d1a9c8db1c083edcff77414a8ff401449d66f388a817d3492eca99da63a18"],
    "darwin-arm64":[113260601,"48cf893a28a3df18c03a541a2174dfe35fd0cdb316ceb841544500bcfaafc197"],
    "windows-x64":[130741810,"7c4144022253c815081f220c9a41ec1dd0177f731b3c82a433d581aea9d7b760"],
    "windows-arm64":[123415580,"573f4637ea57a3b8032070e3e0ffcc5ac928cbc1e3d0e24684b57635f5a45663"]
  };
  function target(os,abi) {
    const platform={Linux:"linux",Darwin:"darwin",WINNT:"windows"}[os];
    const cpu={x86_64:"x64",aarch64:"arm64",arm64:"arm64"}[abi.split("-")[0]];
    const name=platform+"-"+cpu;
    if(!releases[name])throw new Error("当前系统或架构暂无托管运行包。");
    const [size,sha]=releases[name];
    const tar=platform==="linux";
    const archive="opencode-"+name+(tar?".tar.gz":".zip");
    return {name,size,sha,tar,archive,bin:platform==="windows"?"opencode.exe":"opencode",
      url:"https://github.com/anomalyco/opencode/releases/download/v"+version+"/"+archive};
  }
  const pinnedBinary={"linux-x64":"8d9d02c4bc679046fe5bf91b9f6a073b35f6a0993da8d37f72b330208cb5be77"};
  function paths(){
    const asset=target(Services.appinfo.OS,Services.appinfo.XPCOMABI);
    const base=PathUtils.join(Zotero.Profile.dir,"scholar-opencode","runtime");
    const dir=PathUtils.join(base,version+"-"+asset.name);
    return {...asset,base,dir,file:PathUtils.join(dir,asset.bin),stamp:PathUtils.join(dir,"verified.json")};
  }

  let pending=null,controller=null;
  let state={message:"检查运行时…",busy:false,ready:false};
  const listeners=new Set();
  function publish(message,busy=false,ready=false){
    state={message,busy,ready};
    for(const fn of listeners)try{fn(state);}catch(e){Zotero.logError(e);}
  }
  async function cached(p) {
    try {
      const stamp=await IOUtils.readJSON(p.stamp);
      return stamp.archive===p.sha && /^[0-9a-f]{64}$/.test(stamp.binary) &&
        (await IOUtils.computeHexDigest(p.file,"sha256"))===(pinnedBinary[p.name] || stamp.binary);
    } catch {return false;}
  }
  async function inspect(){
    if(pending)return;
    try {
      const p=paths();
      const installed=await cached(p);
      if(!pending)publish(installed?"已安装 · 使用时自动启动":"首次使用自动下载约 "+Math.ceil(p.size/1048576)+" MiB，也可提前安装。",false,installed);
    } catch(e){publish(e.message);}
  }
  async function download(win,p,file,signal){
    S.access?.check(p.url);
    publish("正在连接 GitHub…",true);
    const response=await win.fetch(p.url,{signal,credentials:"omit",redirect:"follow",referrerPolicy:"no-referrer"});
    if(!response.ok || !response.body)throw new Error("运行包下载失败 · HTTP "+response.status);
    const reader=response.body.getReader();
    let total=0,last=-1,used=0;
    const buffer=new Uint8Array(1024*1024);
    await IOUtils.write(file,new Uint8Array(0));
    async function flush(){
      if(used)await IOUtils.write(file,buffer.subarray(0,used),{mode:"append"});
      used=0;
    }
    try {
      for(;;){
        const {done,value}=await reader.read();
        if(done)break;
        total+=value.length;
        if(total>p.size)throw new Error("运行包大小异常，已停止下载。");
        for(let i=0;i<value.length;){
          const length=Math.min(buffer.length-used,value.length-i);
          buffer.set(value.subarray(i,i+length),used);
          used+=length;i+=length;
          if(used===buffer.length)await flush();
        }
        const percent=Math.floor(100*total/p.size);
        if(last!==percent){publish("正在下载 OpenCode · "+percent+"%",true);last=percent;}
      }
      await flush();
      if(total!==p.size)throw new Error("运行包不完整，请重试。");
    } finally {await reader.cancel().catch(()=>{});}
  }
  async function extract(p,archive,dir){
    const file=PathUtils.join(dir,p.bin);
    if(p.tar){
      const {Subprocess}=ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
      const command=await IOUtils.exists("/usr/bin/tar")?"/usr/bin/tar":"/bin/tar";
      const proc=await Subprocess.call({command,arguments:["-xzf",archive,"-C",dir,p.bin],
        environment:{PATH:"/usr/bin:/bin"}});
      if((await proc.wait()).exitCode!==0)throw new Error("运行包解压失败，请检查系统 tar 和磁盘空间。");
    } else {
      const reader=Components.classes["@mozilla.org/libjar/zip-reader;1"].createInstance(Components.interfaces.nsIZipReader);
      reader.open(Zotero.File.pathToFile(archive));
      try {
        const entry=reader.hasEntry(p.bin)?p.bin:"./"+p.bin;
        reader.extract(entry,Zotero.File.pathToFile(file));
      } finally {reader.close();}
    }
    await IOUtils.setPermissions(file,0o700);
    return file;
  }
  async function install(win,signal){
    const p=paths();
    publish("校验 OpenCode 运行时…",true);
    if(await cached(p))return p.file;
    await IOUtils.makeDirectory(p.base,{permissions:0o700,ignoreExisting:true,createAncestors:true});
    const stage=PathUtils.join(p.base,"stage-"+Zotero.Utilities.randomString(20));
    await IOUtils.makeDirectory(stage,{permissions:0o700});
    try{
      // Also accept the pinned archive placed here for an offline install.
      const offline=PathUtils.join(p.base,p.archive);
      const archive=PathUtils.join(stage,p.archive);
      if(await IOUtils.exists(offline))await IOUtils.copy(offline,archive);
      else await download(win,p,archive,signal);
      publish("校验官方运行包…",true);
      if((await IOUtils.stat(archive)).size!==p.size ||
          await IOUtils.computeHexDigest(archive,"sha256")!==p.sha)
        throw new Error("运行包校验失败，未执行。请核对离线文件或重新下载。");
      if(signal.aborted)throw new Error("安装已取消");
      publish("正在解压 OpenCode…",true);
      const file=await extract(p,archive,stage);
      const binary=await IOUtils.computeHexDigest(file,"sha256");
      if(signal.aborted)throw new Error("安装已取消");
      if(pinnedBinary[p.name] && pinnedBinary[p.name]!==binary)throw new Error("可执行文件校验失败。");
      await IOUtils.makeDirectory(p.dir,{permissions:0o700,ignoreExisting:true});
      await IOUtils.move(file,p.file,{noOverwrite:false});
      await IOUtils.writeUTF8(p.stamp,JSON.stringify({archive:p.sha,binary}),{tmpPath:p.stamp+".tmp"});
      return p.file;
    } finally {await IOUtils.remove(stage,{recursive:true,ignoreAbsent:true});}
  }
  function ensure(win){
    if(!pending){
      controller=new win.AbortController();
      const timer=setTimeout(()=>controller.abort(),900000);
      pending=install(win,controller.signal).then(file=>{
        publish("已校验 · 使用时自动启动",false,true);
        return file;
      }).catch(e=>{
        const message=controller.signal.aborted?"安装已取消或超时":e.message || "请检查网络和磁盘空间";
        publish(message+" · 可重试");
        throw new Error("OpenCode 安装失败 · "+message);
      }).finally(()=>{clearTimeout(timer);controller=pending=null;});
    }
    return pending;
  }
  S.runtime={version,target,ensure,inspect,status:()=>({version,busy:state.busy,ready:state.ready}),
    subscribe(fn){listeners.add(fn);fn(state);return ()=>listeners.delete(fn);},
    async stop(){controller?.abort();await pending?.catch(()=>{});}
  };
})(Scholar);
