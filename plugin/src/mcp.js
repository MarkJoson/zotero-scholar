(function(S){
  "use strict";
  S.version="0.15.8";
  S.toolRouter=tools=>{
    const sessions=new Map();
    let stopped=false;
    function bind(sid,invoke,signal,allowed=tools){
      if(stopped || !/^ses_[A-Za-z0-9_-]+$/.test(sid) || signal.aborted || sessions.has(sid))
        throw new Error("OpenCode 会话无法绑定到本次提问。");
      const run={invoke,signal,release,allowed:new Set(allowed.map(t=>t.name))};
      function release(){
        if(sessions.get(sid)===run)sessions.delete(sid);
        signal.removeEventListener("abort",release);
      }
      sessions.set(sid,run);
      signal.addEventListener("abort",release,{once:true});
      return release;
    }
    async function reply(msg){
      if(!msg || !Object.hasOwn(msg,"id"))return null;
      const {id,method,params={}}=msg;
      const ok=result=>({jsonrpc:"2.0",id,result});
      const error=(code,message)=>({jsonrpc:"2.0",id,error:{code,message}});
      if(stopped)return error(-32000,"Disconnected");
      if(method==="initialize")return ok({protocolVersion:params.protocolVersion,
        capabilities:{tools:{}},serverInfo:{name:"scholar",version:S.version}});
      if(method==="ping")return ok({});
      if(method==="tools/list")return ok({tools});
      if(method!=="tools/call")return error(-32601,"Unknown method");
      const sid=params?._meta?.["ai.opencode/sessionID"];
      const run=sessions.get(sid);
      if(!run || !run.allowed.has(params.name) || !tools.some(t=>t.name===params.name))
        return error(-32602,"Unknown session or tool");
      try{
        const data=await run.invoke(params.name,params.arguments ?? {},run.signal);
        if(run.signal.aborted || sessions.get(sid)!==run)return error(-32000,"Task stopped");
        return ok({content:[{type:"text",text:JSON.stringify(data)}]});
      } catch {
        if(run.signal.aborted || sessions.get(sid)!==run)return error(-32000,"Task stopped");
        return ok({isError:true,content:[{type:"text",text:"读取失败。请检查路径、附件是否可用及参数，必要时用 ls 查看目录。"}]});
      }
    }
    function stop(){
      stopped=true;
      for(const run of sessions.values())run.release();
    }
    return {bind,reply,stop};
  };
})(Scholar);
