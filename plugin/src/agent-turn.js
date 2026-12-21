// One lifetime for a model request, its steering queue and every tool it owns.
// The transport still decides how to talk to the provider and bind MCP.
(function(S){
"use strict";
S.toolLabels ||= {};

async function run(opts){
  const {signal:parent,win,session,config,research,timeoutLabel="",onInstall}=opts;
  const managed=session?.backend==="opencode";
  const timeoutMs=opts.timeoutMs ?? ((managed && config?.managed?.options?.timeout || 180)*1000);
  const controller=new win.AbortController(),{signal}=controller;
  const pending=new Set();
  let timer,unsubscribe,installing=false,closed=false,timedOut=false;
  const stop=()=>controller.abort();
  function guard(){
    if(timedOut)throw Object.assign(Error(timeoutLabel+"等待超时。"),{code:"TURN_TIMEOUT"});
    if(closed || signal.aborted || parent?.aborted)throw Error("已停止");
  }
  function touch(){
    clearTimeout(timer);
    if(!installing && !closed && !signal.aborted)
      timer=setTimeout(()=>{timedOut=true;stop();},timeoutMs);
  }
  function observe(fn){
    return fn && ((...args)=>{
      if(closed || signal.aborted)return;
      touch();
      return fn(...args);
    });
  }
  async function invoke(name,args){
    guard();
    touch();
    const action=Promise.resolve().then(()=>{
      guard();
      return research.invoke(name,args,signal);
    });
    pending.add(action);
    try{
      const data=await action;
      guard();
      return data;
    }finally{
      pending.delete(action);
      touch();
    }
  }
  guard();
  parent?.addEventListener("abort",stop,{once:true});
  try{
    touch();
    // Installation has its own deadline. It must not consume inference time.
    if(managed)unsubscribe=S.runtime?.subscribe?.(state=>{
      if(closed || signal.aborted)return;
      installing=state.busy;touch();onInstall?.(state);
    });
    guard();
    // A provider may stall even after its signal was cancelled. Never let
    // its late reply or callback become part of a later turn.
    const cancelled=new Promise(resolve=>signal.addEventListener("abort",()=>resolve(),{once:true}));
    const response=S.generate({...opts,signal,
      research:research && {...research,invoke},
      onDelta:observe(opts.onDelta),onProgress:observe(opts.onProgress),
      onRemote:observe(opts.onRemote),onPhase:observe(opts.onPhase),onFollow:observe(opts.onFollow)});
    const result=await Promise.race([response,cancelled]);
    guard();
    return result;
  }catch(error){
    guard();
    throw error;
  }finally{
    closed=true;clearTimeout(timer);unsubscribe?.();
    parent?.removeEventListener("abort",stop);
    // An MCP request can outlive a disconnected model. Revoke the binding
    // and wait for writers to finish before handing the workspace back.
    stop();
    if(pending.size)await Promise.allSettled(pending);
  }
}
S.agentRuntime={run};

// Workspace agents share the same request protocol. An inline turn belongs
// to the task receipt. A child streams into its parent conversation.
S.agentTurn=async(job,{agent,label,workspace:factory,tools,prompt,request,child,progress,goal})=>{
  const name=S.agents.label(agent) || label || agent;
  const {config,win,signal,message}=job;
  let bound=signal;
  const guard=()=>{
    if(signal.aborted || bound.aborted)throw Error("已停止");
  };
  guard();
  const workspace=factory(job,guard);
  const pending=workspace.remaining?.();
  if(pending===0 && !job.remoteId && !request.followUp)return;
  const remote=config.managed;
  if(!remote || remote.missingKey){
    job.missingKey=!!remote?.missingKey;
    throw Error("请配置支持工具调用的 OpenCode 接入点、模型和密钥。");
  }
  const endpoint=JSON.stringify([remote.id,remote.url,remote.model,remote.protocol]);
  if(!child && job.provider!==endpoint)job.remoteId=null;
  if(!child)job.provider=endpoint;
  const session=child || {title:"Scholar · "+name,backend:"opencode",effort:job.thread.effort,remoteId:job.remoteId,remoteKeys:job.remoteKeys};
  const turn=child?null:{steps:[],text:"",contextUsage:{keys:job.onContextInput?.keys || []}};
  if(turn){
    (message.study.activity ||= []).push(turn);
    job.activeTurn=turn;
  }
  async function invoke(name,args={},signal){
    bound=signal;
    guard();
    const label=S.toolLabels[name] || name;
    job.update(label);
    if(turn && !S.events)(turn.trace ||= []).push(label);
    try{
      const data=await workspace.invoke(name,args,signal);
      guard();
      return data;
    }catch(e){
      guard();
      return {error:e.message};
    }
  }
  try{
    const live=progress?.();
    job.update(name+" · 连接 OpenCode");
    const result=await S.agentRuntime.run({win,config,session,signal,timeoutLabel:name+" ",usageOwner:job.thread,
      usageScope:S.usage?.attribution(message?.study,agent==="repair"),
      onContextInput:job.onContextInput,steer:{session:job.thread,stream:job.stream,agent,label,jobId:job.id},
      events:S.events?.recorder({job,target:turn || (()=>job.stream?.current || message?.study),
        agent,goal:goal || request.goal || request.followUp || request.instruction || request.request || label || name,
        refresh:turn && job.notify?()=>job.notify():undefined}),
      research:{tools,invoke},
      messages:[{role:"system",content:prompt},{role:"user",content:JSON.stringify({...request,pending})}],
      onDelta(){},onRemote(id,keys){
        if(!child)job.remoteId=id;
        session.remoteId=id;
        session.remoteKeys=keys;
        job.trackRemote?.(id,keys);
      },
      onPhase(phase){if(!workspace.busy?.())job.update(name+" · "+phase);},
      onProgress(frame){
        if(turn){
          const {steps,text,phase}=frame;
          Object.assign(turn,{steps,text});
          job.update(name+" · "+phase);
        }
        live?.(frame);
      }});
    if(turn && result)turn.text=result;
    if(workspace.remaining)job.undecided=workspace.remaining();
    return result;
  }finally{
    if(job.activeTurn===turn)delete job.activeTurn;
    for(const step of turn?.steps || [])if(step.status==="running")step.status="stopped";
  }
};
})(Scholar);
