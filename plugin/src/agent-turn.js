(function(S){
"use strict";
S.toolLabels={};
// Each turn has its own scoped MCP binding. OpenCode drives the entire tool
// loop; nothing in the host chooses a quote, ranks a match or infers intent.
S.agentTurn=async(job,{agent,label,workspace:factory,tools,prompt,request})=>{
  const name=S.agents.label(agent);
  const {config,win,signal,message}=job;
  const controller=new win.AbortController();
  let timer,closed=false;
  const stop=()=>controller.abort();
  const guard=()=>{
    if(signal.aborted || closed)throw Error("已停止");
    if(controller.signal.aborted)throw Error(name+" 等待超时。");
  };
  const workspace=factory(job,guard);
  const remote=config.managed;
  const turn={trace:[],steps:[],text:""};
  const touch=()=>{
    clearTimeout(timer);
    timer=setTimeout(stop,(remote.options?.timeout || 180)*1000);
  };
  async function invoke(name,args){
    guard();touch();
    const label=S.toolLabels[name] || name;
    const detail=args.query || args.key || args.id || (args.page && "第 "+args.page+" 页") || "";
    const index=turn.trace.push([label,args.side,detail].filter(Boolean).join(" · "))-1;
    job.update(label);
    try{
      const data=await workspace.invoke(name,args);
      guard();
      if(data.results){
        const errors=data.results.filter(r=>r.error);
        turn.trace[index]+=" · "+data.results.length+" 项，剩余 "+data.remaining+" 项"+
          (errors.length?"\n"+errors.map(e=>(e.key || e.id || "未知编号")+" · "+e.error).join("\n"):"");
      }else if(data.rows)turn.trace[index]+=" · 共 "+data.total+" 项";
      return data;
    }catch(e){
      guard();
      turn.trace[index]+=" · "+e.message;
      return {error:e.message};
    }
  }
  try{
    guard();
    if(!workspace.remaining() && !job.remoteId && !request.followUp)return;
    if(!remote || remote.missingKey){
      job.missingKey=!!remote?.missingKey;
      throw Error("请配置支持工具调用的 OpenCode 接入点、模型和密钥。");
    }
    const endpoint=remote.id+" "+remote.url+" "+remote.model;
    if(job.provider!==endpoint)job.remoteId=null;
    job.provider=endpoint;
    const session={title:"Scholar · "+name,backend:"opencode",effort:job.thread.effort,remoteId:job.remoteId};
    (message.study.activity ||= []).push(turn);
    signal.addEventListener("abort",stop,{once:true});
    touch();
    job.update(name+" · 连接 OpenCode");
    const data={...request,pending:workspace.remaining()};
    const result=await S.generate({win,config,session,signal:controller.signal,steer:{session:job.thread,agent,label},
      research:{tools,invoke},
      messages:[{role:"system",content:prompt},{role:"user",content:JSON.stringify(data)}],
      onDelta(){},onRemote(id){job.remoteId=id;job.trackRemote(id);},
      onPhase(phase){if(!closed)job.update(name+" · "+phase);},
      onProgress({steps,text,phase}){
        if(closed || controller.signal.aborted)return;
        touch();Object.assign(turn,{steps,text});job.update(name+" · "+phase);
      }});
    guard();
    if(result)turn.text=result;
    job.undecided=workspace.remaining();
  }catch(e){
    guard();
    throw e;
  }finally{
    closed=true;clearTimeout(timer);signal.removeEventListener("abort",stop);
    for(const step of turn.steps)if(step.status==="running")step.status="stopped";
  }
};
})(Scholar);
