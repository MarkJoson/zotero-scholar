(function(S) {
  "use strict";
  // One private transport per managed instance. Secrets travel only over stdin.
  S.startBridge=async (win,local,tools,entry)=>{
    const {Subprocess}=ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
    const command="/usr/bin/python3";
    if(Services.appinfo.OS==="WINNT" || !await IOUtils.exists(command))throw new Error("文库工具需要 /usr/bin/python3。可先使用直连对话。");
    const router=S.toolRouter(tools);
    const proc=await Subprocess.call({command,arguments:["-I","-S","-u","-c",S.relaySource],
      environment:{PATH:"/usr/bin:/bin",LANG:"C.UTF-8"},stderr:"pipe"});
    let closed=false;
    const stop=()=>{
      if(closed)return;
      closed=true;
      router.stop();
      proc.stdin.close().catch(()=>{});
      proc.kill().catch(()=>{});
    };
    entry.closeBridge=stop;
    if(entry.closing){stop();throw new Error("OpenCode 已停止");}
    let ready, fail, timer;
    const connected=new Promise((resolve,reject)=>{ready=resolve;fail=reject;});
    const disconnect=()=>{
      if(closed)return;
      entry.retire=true;
      stop();
      fail(new Error("OpenCode 文库工具连接中断。"));
    };
    let writes=Promise.resolve();
    async function answer(msg){
      const result=await router.reply(msg);
      if(closed || !result)return;
      writes=writes.then(()=>proc.stdin.write(JSON.stringify(result)+"\n"));
      await writes;
      if(msg.method==="tools/list")ready();
    }
    async function serve(){
      await proc.stdin.write(JSON.stringify({port:Number(new win.URL(local.ocURL).port),
        authorization:"Basic "+win.btoa("opencode:"+local.ocPassword)})+"\n");
      let buf="";
      while(!closed){
        const chunk=await proc.stdout.readString();
        if(!chunk)break;
        buf+=chunk;
        if(buf.length>4194304)throw new Error("工具请求过长");
        const frames=buf.split("\n");
        buf=frames.pop();
        for(const line of frames)answer(JSON.parse(line)).catch(disconnect);
      }
    }
    timer=setTimeout(disconnect,12000);
    serve().then(disconnect,disconnect);
    try{await connected;return router;}
    finally{clearTimeout(timer);}
  };
})(Scholar);
