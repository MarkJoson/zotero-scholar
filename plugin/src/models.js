(function(S){
  "use strict";
  function paid(opts,spec,send){
    if(S.usage?.dispatchCall)return S.usage.dispatchCall(opts,spec,send);
    opts.onContextInput?.check?.();
    return send({});
  }
  function modelUnavailable(problem){
    let upstream;
    if(typeof problem?.response?.body==="string"){
      try{upstream=JSON.parse(problem.response.body)?.error;}catch{}
    }
    return /model_not_found|not supported by any configured account|model.*(?:not found|does not exist|not available)/i
      .test([problem?.message,problem?.code,problem?.type,upstream?.code,upstream?.type].filter(Boolean).join(" "));
  }
  const modelHint=model=>"当前通道不提供模型 "+model+"。请在 Scholar 设置里重新获取模型，再选择该用途的模型。";
  async function checked(win, url, headers, data, signal) {
    S.access?.check(url);
    const res = await win.fetch(url, {method:"POST",headers,redirect:"error",credentials:"omit",body:JSON.stringify(data),signal});
    if(!res.ok){
      let unavailable=false,toolProtocol=false,unsupportedUsage=false;
      if([400,403,404,422].includes(res.status)){
        try{
          const problem=(await res.json()).error;
          unavailable=modelUnavailable(problem);
          unsupportedUsage=[400,422].includes(res.status) && /stream_options|include_usage/i.test(
            [problem?.param,problem?.message].join(" "));
          toolProtocol=/requires Responses for tool calls/i.test(problem?.message || "");
        }catch{}
      }
      const error=new Error("HTTP "+res.status+(unavailable?"，"+modelHint(data.model):res.status===429?"，服务限流，请降低并发数或稍后重试。":
        res.status>=500?"，模型服务暂时不可用。":"，请检查服务地址、模型和凭据。"));
      error.status=res.status;
      error.unsupportedUsage=unsupportedUsage;
      error.modelUnavailable=unavailable;
      error.toolProtocol=toolProtocol;
      const retry=res.headers?.get("retry-after");
      if(retry)error.retryAfter=/^\d+$/.test(retry)?Number(retry)*1000:Math.max(0,Date.parse(retry)-Date.now());
      throw error;
    }
    return res;
  }
  // The OpenCode message endpoint returns snapshots. Restrict each one to
  // this prompt, and never pass reasoning, tool payloads or raw errors to UI.
  function readTurn(items,queued,meter,final=false){
    const index=items.findIndex(m=>m.type==="user");
    if(index<1 || items[index].id!==queued.id ||
        items[index].sessionID && items[index].sessionID!==queued.sessionID)return null;
    const turn=items.slice(0,index).reverse();
    if(turn.some(m=>m.sessionID && m.sessionID!==queued.sessionID ||
        m.type==="assistant" && m.parentID && m.parentID!==queued.id))return null;
    meter?.(turn,final);
    const steps=[];
    let text="",phase="思考中";
    for(const m of turn){
      if(m.type!=="assistant")continue;
      for(const part of m.content || []){
        if(part.type==="text" && typeof part.text==="string" && part.text){
          text+=(text?"\n":"")+part.text;
          phase="生成回答中";
        }else if(part.type==="tool"){
          if(text)steps.push({text});
          text="";
          const name=String(part.name || "").replace(/^scholar_/,"");
          const status=part.state?.status;
          const done=status==="completed" || status==="error" || status==="failed";
          steps.push({tool:name,status:done?status:"running"});
          phase=done?"思考中":"执行工具中";
        }else if(part.type==="reasoning")phase="思考中";
      }
    }
    return {steps,text,phase,problem:turn.find(m=>m.error)?.error,messages:turn};
  }
  async function loadTurn(get,path,queued,meter,recoveryRoom){
    for(let limit=50;limit<=800;limit*=2){
      const {data}=await get(path+"/message?order=desc&limit="+limit);
      const index=data.findIndex(m=>m.type==="user" && (!recoveryRoom || m.id===queued.id));
      if(index<0 && data.length>=limit)continue;
      if(index<1)return null;
      // Recovery may be looking behind a different prompt. The room's
      // outcome describes only its latest turn, never an earlier one.
      const start=recoveryRoom?data.slice(0,index).findLastIndex(m=>m.type==="user")+1:0;
      const turn=readTurn(data.slice(start,index+1),queued,meter,true);
      if(!recoveryRoom || !turn)return turn;
      const last=turn.messages.findLast(m=>m.type==="assistant");
      if(!start && recoveryRoom.outcome!=="succeeded")return null;
      if(turn.problem || !last || (start || last.finish) && last.finish!=="stop")return null;
      return turn;
    }
  }
  async function recoverTurn(get,sessionID,id){
    const path="/api/session/"+sessionID;
    const {data:room}=await get(path);
    if(room?.id!==sessionID || room.time?.busy>(room.time?.idle || 0))return;
    return loadTurn(get,path,{sessionID,id},null,room);
  }
  function watchTurn(get,path,queued,signal,emit,meter){
    if(!emit)return ()=>{};
    let stopped=false,timer,last="",limit=8;
    const active=()=>!stopped && !signal.aborted;
    async function tick(){
      if(!active())return;
      try{
        const {data}=await get(path+"/message?order=desc&limit="+limit);
        if(!active())return;
        if(data.length>=limit && !data.some(m=>m.type==="user"))limit=Math.min(512,limit*2);
        const turn=readTurn(data,queued,meter);
        if(turn){
          const {steps,text,phase}=turn;
          const signature=JSON.stringify([steps,text,phase]);
          if(signature!==last){last=signature;emit({steps,text,phase});}
        }
      }catch{} // A missed preview never cancels the authoritative wait.
      if(active())timer=setTimeout(tick,280);
    }
    timer=setTimeout(tick,120);
    return ()=>{stopped=true;clearTimeout(timer);};
  }
  // OpenCode 2 queues prompts. Wait for completion and bind the response to
  // the exact returned user message, even if another client posts a message.
  async function v2Prompt({get,post,session,model,signal,onRemote,onPhase,onProgress,text,system,research,router,history,protocol,onRequest,billing,onContextInput}) {
    const rule = {action:"*", resource:"*", effect:"deny"};
    const rules=[rule,...(research?.tools || []).map(t=>({action:"scholar_"+t.name,resource:"*",effect:"allow"}))];
    function validate(room) {
      if (room?.permissions?.length!==rules.length || rules.some((r,i)=>
          Object.keys(r).some(k=>room.permissions[i]?.[k]!==r[k]))) {
        throw new Error("OpenCode 未确认工具权限，已停止。");
      }
      if (!/^ses_[A-Za-z0-9_-]+$/.test(room.id) || (session.remoteId && session.remoteId !== room.id))
        throw new Error("OpenCode 会话标识不符。");
      return room;
    }
    const effort = session.effort && session.effort !== "default" ? session.effort : undefined;
    let room;
    if (session.remoteId) {
      const existing=(await get("/api/session/"+session.remoteId)).data;
      // Rebind a known Scholar tool set in a fresh room when upgrading
      // or switching surfaces. Never mutate permissions in place.
      const old=existing?.permissions;
      const matches=(p,r)=>r && Object.keys(rule).every(k=>p?.[k]===r[k]);
      if(research && existing?.id===session.remoteId && Array.isArray(old) &&
          old.length>0 && matches(old[0],rule) &&
          (old.length!==rules.length || old.some((p,i)=>!matches(p,rules[i]))) &&
          new Set(old.map(p=>p?.action)).size===old.length &&
          old.slice(1).every(p=>rules.slice(1).some(r=>matches(p,r)) ||
            (["scholar_focus","scholar_open_focus"].includes(p.action) &&
              rules.some(r=>["scholar_focus","scholar_open_focus"].includes(r.action)) &&
              matches(p,{action:p.action,resource:"*",effect:"allow"})))){
        if(existing.time?.busy > (existing.time?.idle || 0))throw new Error("旧会话仍在运行，请稍后重试。");
        onPhase?.("接续旧版会话");
        return v2Prompt({get,post,session:{...session,remoteId:null},model,signal,onRemote,onPhase,onProgress,
          text:history,system,research,router,protocol,onRequest,billing,onContextInput});
      }
      room = validate(existing);
      if (room.time?.busy > (room.time?.idle || 0)) throw new Error("此 OpenCode 会话仍在运行，请稍后重试。");
    }
    const target = model || room?.model || (await get("/api/model/default")).data;
    if (!target?.id || !target.providerID) throw new Error("未找到 OpenCode 默认模型，请在 Scholar 设置中填写 provider/model。");
    const ref = {providerID:target.providerID, id:target.id, variant:effort};
    if (!room) {
      const response = await post("/api/session", {title:session.title, model:ref, permissions:rules});
      room = validate((await response.json()).data);
    }
    const path = "/api/session/" + room.id;
    if (room.model?.providerID !== ref.providerID || room.model?.id !== ref.id ||
        (room.model?.variant || "default") !== (ref.variant || "default")) {
      await post(path+"/model",{model:ref});
    }
    let unwatch,interrupted=false,boundCount=0;
    const interrupt = () => {
      if(interrupted)return;
      interrupted=true;
      unwatch?.();
      post(path+"/interrupt",undefined,null).catch(()=>{});
    };
    if(signal.aborted)throw new Error("已停止");
    let accept;
    const invoked=[];
    const queuedOK=new Promise(r=>{accept=r;});
    const release=research && router.bind(room.id,async (...args)=>{
      if(!await queuedOK || signal.aborted)throw new Error("已停止");
      onContextInput?.check?.();
      invoked.push("scholar_"+args[0]);
      const result=await research.invoke(...args);
      onContextInput?.check?.();
      if(onContextInput?.keys?.length>boundCount)bindSources();
      return result;
    },signal,research.tools);
    function bindSources(){
      const keys=onContextInput?.keys || [];
      boundCount=keys.length;
      onRemote?.(room.id,[...keys]);
    }
    function promptRoom(prompt){
      onContextInput?.check?.();
      if(onContextInput)onContextInput.sent=true;
      if(!session.remoteId || onContextInput)bindSources();
      signal.addEventListener("abort",interrupt,{once:true});
      unwatch=onContextInput?.watch?.(()=>{
        if(release)release();
        interrupt();
        S.memory.detach(session);
        onRemote?.(null);
      });
      return post(path+"/prompt",{text:prompt});
    }
    try {
      // V2 accepts plain prompt text rather than a separate system field.
      const prompt = system ? system+"\n\n用户提问\n"+text : text;
      return await paid(billing,{kind:"opencode",model:ref.id,provider:billing.endpointId ?? ref.providerID,remoteId:room.id,input:prompt},
        ticket=>submit(prompt,ticket));
    } finally { unwatch?.();accept(false);if(release)release();signal.removeEventListener("abort",interrupt); }

    async function submit(prompt,ticket){
      onRequest?.(ref.id,system,text);
      const queued = (await (await promptRoom(prompt)).json()).data;
      if (!queued?.id || queued.sessionID !== room.id || queued.type !== "user")
        throw new Error("OpenCode 未确认这条消息，请检查服务端记录。");
      try{await ticket.queued?.(queued.id);}
      catch(error){interrupt();throw error;}
      const {meter}=ticket;
      accept(true);
      onPhase?.("思考中");
      const stop=watchTurn(get,path,queued,signal,onProgress,meter);
      try{await post("/api/experimental/session/"+room.id+"/wait");}
      finally{stop();unwatch?.();}
      onPhase?.("读取回答中");
      const state = validate((await get(path)).data);
      const turn=await loadTurn(get,path,queued,meter);
      if(!turn)throw new Error("未能确认本轮回答归属，请检查 OpenCode 会话。");
      ticket.complete?.();
      const {steps,text:answer,problem}=turn;
      if(!signal.aborted)onProgress?.({steps,text:answer,phase:"读取回答中",final:true});
      if (state.outcome !== "succeeded") {
        if(modelUnavailable(problem))throw Object.assign(Error("OpenCode · "+modelHint(ref.id)),
          {modelUnavailable:true,status:problem.status});
        if(/requires Responses for tool calls/i.test(problem?.message || "")){
          const names=research?.tools.map(t=>"scholar_"+t.name).join("、");
          const e=Error("OpenCode 请求被拒绝（HTTP "+(problem.status || 400)+"）。"+ref.id+
            " 调用工具需要 Responses API。"+(protocol==="responses"
              ?"当前已选 Responses，请核对服务地址及令牌分组是否支持此模型的工具调用。"
              :"请在「设置 → OpenCode → OpenCode 协议」选择 OpenAI Responses，并核对令牌分组。")+
            (names?"本轮声明了 "+names+"。":"")+
            (invoked.length?"此前已调用 "+invoked.join("、")+"。":"本轮未执行工具。"));
          e.toolProtocol=true;
          throw e;
        }
        const status=Number.isInteger(problem?.status)?" · HTTP "+problem.status:"";
        throw Object.assign(Error("OpenCode 未完成回答"+status+"，请检查模型和工具调用支持。"),{status:problem?.status});
      }
      return onProgress?answer:[...steps.map(s=>s.text),answer].filter(Boolean).join("\n");
    }
  }

  async function opencode({win,config,session,messages,signal,onRemote,onPhase,onProgress,research,onRequest,usageOwner,usageScope,onContextInput}) {
    const url = new win.URL(config.ocURL);
    if (!["localhost","127.0.0.1","[::1]"].includes(url.hostname) || !["http:","https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
      throw new Error("OpenCode 只接受回环地址。");
    const headers = {"Content-Type":"application/json"};
    if (config.ocPassword) {
      const bytes = new win.TextEncoder().encode("opencode:"+config.ocPassword);
      headers.Authorization = "Basic "+win.btoa(String.fromCharCode(...bytes));
    }
    const base = url.href.replace(/\/+$/,"");
    const post = (path,data,abort=signal) => checked(win,base+path,headers,data,abort);
    if(session.remoteId && S.memory){
      if(onContextInput?.accepts?.(session.remoteKeys)){
        onContextInput.add(session.remoteKeys);
      }else{
        S.memory.detach(session);
        onRemote?.(null);
      }
    }
    const id = session.remoteId;
    const resuming = Boolean(id);
    if (id && !/^ses_[A-Za-z0-9_-]+$/.test(id)) throw new Error("会话标识无效");
    const get = async (path,abort=signal) => {
      const res = await win.fetch(base+path,{headers,signal:abort,redirect:"error",credentials:"omit"});
      if (!res.ok) throw new Error("OpenCode HTTP "+res.status+"，请检查服务、凭据和会话是否仍存在。");
      return res.json();
    };
    const info=await get("/api/info");
    if(info.version!==S.runtime.version)throw new Error("托管 OpenCode 版本不符，请重新安装运行时。");
    // Borrow this authenticated managed connection only. Model probes run
    // in a separate profile and must never inspect real conversations.
    if(usageOwner && S.usage?.reconcileOpenCode){
      const deadline=win.AbortSignal?.timeout(3000);
      await S.usage.reconcileOpenCode((room,prompt)=>recoverTurn(path=>get(path,deadline),room,prompt));
    }
    const parts = messages.filter(m=>m.role!=="system");
    const history=parts.map(m=>m.role+" · "+m.content).join("\n\n");
    const text = resuming || parts.length===1 ? parts.at(-1)?.content : history;
    const system = messages.find(m=>m.role==="system")?.content;
    let model;
    if (config.ocModel) {
      const [providerID,...name] = config.ocModel.split("/");
      if (!providerID || !name.join("/")) throw new Error("模型格式应为 provider/model");
      model={providerID,id:name.join("/")};
    }
    return v2Prompt({get,post,session,model,signal,onRemote,onPhase,onProgress,text,system,research,router:config.router,history,protocol:config.protocol,
      onContextInput,billing:{win,usageOwner,usageScope,onContextInput,signal,endpointId:config.id},
      onRequest:(id,system,input)=>onRequest?.(id,system,(system?"用户提问\n":"")+parts.at(-1)?.content,
        input===history?parts.length-1:0)});
  }
  // Observe each real prompt after steering has amended it. Probes use the
  // private generate() directly and never appear as conversation activity.
  const send=opts=>opts.events?opts.events.run(opts,generate):generate(opts);
  S.generate=opts=>opts.steer && S.guidance?S.guidance.generate(opts,send):send(opts);
  // The challenge is revealed only in the tool result. Echoing the prompt
  // or merely accepting a tools array cannot pass the round trip.
  S.testModel=async(win,{role,url,model,apiKey,protocol="chat",effort="default"},signal,phase=()=>{})=>{
    const agent=role==="oc",tools=agent || role==="chat";
    const result=(ok,detail)=>({ok,detail});
    const baseURL=S.endpoint(url);
    const ctl=new win.AbortController();
    let repeated=false,called=false,timeout=false;
    const cancel=()=>ctl.abort();
    if(signal.aborted)return result(false,"测试已取消");
    signal.addEventListener("abort",cancel,{once:true});
    const timer=win.setTimeout(()=>{timeout=true;cancel();},60000);
    try{
      const code=tools?Array.from(win.crypto.getRandomValues(new win.Uint8Array(6)),b=>b.toString(16).padStart(2,"0")).join(""):"";
      const research=tools?{
        tools:[{name:"model_test",description:"Return a one-time test code. No inputs.",
          inputSchema:{type:"object",properties:{},additionalProperties:false}}],
        async invoke(name){
          if(called || name!=="model_test"){repeated=true;cancel();throw Error("重复测试");}
          called=true;
          phase("已调用工具，等待返回测试码");
          return {code};
        }
      }:null;
      const full=role==="full";
      const content=tools?"Call scholar_model_test exactly once. Reply only with the code from its result.":
        full?S.translationSample.text:"The robot walks.";
      const messages=tools?[]:[{role:"system",content:full?S.translationSample.system:"翻译为简体中文，只输出译文。"}];
      messages.push({role:"user",content});
      const opts={win,signal:ctl.signal,session:{backend:agent?"opencode":"chat",title:"Scholar 模型测试",effort:agent?effort:"default"},
        messages,research,onRemote(){},onPhase:p=>{if(!called)phase(p);}};
      phase(agent?"正在启动独立测试会话":tools?"等待模型调用工具":"正在测试短句翻译");
      const answer=agent?
        await S.withModelTest(win,{url:baseURL,model,apiKey,protocol},ctl.signal,local=>opencode({...opts,config:local}),research.tools):
        await generate({...opts,config:{baseURL,model,apiKey}});
      if(ctl.signal.aborted)throw Error("停止");
      if(tools){
        if(!called)return result(false,"已收到回答，但模型没有调用测试工具。");
        if(!answer.includes(code))return result(false,"工具已执行，但模型没有返回正确的测试码。");
        return result(true,"工具调用与结果回传通过");
      }
      const chinese=text=>/\p{Script=Han}/u.test(text);
      if(!chinese(answer))return result(false,"服务已响应，未收到中文译文。");
      if(full){
        const parts=S.translationSample.parse(answer);
        if(!parts || !parts.every(chinese) || !/\$\s*M\s*1\s*\$/.test(parts[0]))
          return result(false,"收到译文，但样例的分段或公式代号未保留。");
      }
      return result(true,full?"中文翻译、分段和公式代号通过":"短句翻译通过");
    }catch(e){
      if(repeated)return result(false,"模型重复调用了测试工具，已停止。");
      if(timeout)return result(false,"测试超时（60 秒），请检查连接或稍后重试。");
      if(signal.aborted)return result(false,"测试已取消");
      const status=e.status?"HTTP "+e.status+" · ":"";
      if(e.modelUnavailable)return result(false,status+"该模型在当前通道不可用，请更换模型或核对令牌分组。");
      if(e.toolProtocol)return result(false,agent && protocol==="responses"?"已选 Responses，请核对令牌分组的工具支持。":
        "工具调用需要 Responses。请在 OpenCode 选择 OpenAI Responses。");
      const hint={400:"请求被拒绝，请检查协议和模型能力。",401:"认证失败，请核对 API Key。",403:"访问被拒绝，请核对令牌分组。",404:"请核对接口地址和模型 ID。",429:"请求受限，请检查额度或稍后重试。"};
      if(e.status)return result(false,status+(hint[e.status] || "服务请求失败。"));
      if(agent && /^OpenCode 安装失败|^OpenCode 启动失败|^OpenCode 启动超时/.test(e.message))
        return result(false,"托管 OpenCode 启动失败，请检查运行时。");
      return result(false,called?"工具已调用，后续回答失败。":"测试未完成，请检查连接、协议及模型返回格式。");
    }finally{
      win.clearTimeout(timer);
      signal.removeEventListener("abort",cancel);
    }
  };
  const noStreamUsage=new Set();
  const generate = async opts => {
    const {win,config,session,messages,signal,onDelta} = opts;
    if(session.backend==="opencode") {
      if(!config.managed)throw new Error("请先选择 OpenCode 的接入点与模型。");
      return S.withManaged(win,config.managed,signal,local=>opencode({...opts,config:{...local,id:config.managed.id}}),opts.research?.tools);
    }
    const headers={"Content-Type":"application/json"};
    if(config.apiKey) headers.Authorization="Bearer "+config.apiKey;
    const body={model:config.model,messages,stream:true};
    const metered=opts.usageOwner && S.usage;
    const url=config.baseURL.replace(/\/+$/,"")+"/chat/completions";
    const usageKey=JSON.stringify([url,config.model]);
    if(metered && !noStreamUsage.has(usageKey))body.stream_options={include_usage:true};
    if(session.effort && session.effort!=="default") body.reasoning_effort=session.effort;
    const available=new Map((opts.research?.tools || []).map(tool=>["scholar_"+tool.name,tool]));
    if(available.size){
      body.messages=[...messages];
      body.tools=Array.from(available,([name,t])=>({type:"function",function:{name,description:t.description,parameters:t.inputSchema}}));
    }
    const steps=[];
    let lastExchange,announced=false;
    const frame=(text,phase)=>opts.onProgress?.({steps:steps.map(s=>({...s})),text,phase});
    for(;;){
      if(signal?.aborted)throw Error("已停止");
      // Refuse an offline route before recording a billable attempt. checked()
      // checks again at fetch time if the preference changed during the write.
      S.access?.check(url);
      const request=()=>paid(opts,{kind:opts.usageKind || "chat",model:config.model,
        provider:config.id ?? config.chatEndpointId,input:body},async ticket=>{
        if(!announced){
          announced=true;
          opts.onRequest?.(config.model,messages.find(m=>m.role==="system")?.content,
            messages.at(-1)?.content,Math.max(0,messages.filter(m=>m.role!=="system").length-1));
        }
        const res=await checked(win,url,headers,body,signal);
        ticket.received?.(res.headers?.get?.("x-request-id"));
        return completion(res,win,opts,(piece,answer)=>{
          if(steps.length)frame(answer,"生成回答中");
          else onDelta?.(piece);
        },value=>{if(value)ticket.usage?.(value);});
      });
      let turn;
      try{turn=await request();}
      catch(error){
        if(!body.stream_options || !error.unsupportedUsage || signal?.aborted)throw error;
        noStreamUsage.add(usageKey);
        delete body.stream_options;
        turn=await request();
      }
      if(!turn.calls.length)return turn.text;
      if(!available.size || turn.reason!=="tool_calls")throw Error("服务未完整返回工具请求，未执行。");
      if(opts.onContextInput)opts.onContextInput.sent=true;
      const calls=turn.calls;
      if(calls.some(c=>!c.id || !available.has(c.function.name)) || new Set(calls.map(c=>c.id)).size!==calls.length)
        throw Error("服务返回了未声明或重复的工具调用。");
      if(turn.text)steps.push({text:turn.text});
      body.messages.push({role:"assistant",content:turn.text || null,tool_calls:calls});
      const exchange=[];
      for(const call of calls){
        opts.onContextInput?.check?.();
        if(signal.aborted)throw Error("已停止");
        const name=available.get(call.function.name).name;
        const step={tool:name,status:"running"};
        steps.push(step);
        frame("","执行工具中");
        let result,parsed=false;
        try{
          const args=JSON.parse(call.function.arguments || "{}");
          if(!args || typeof args!=="object" || Array.isArray(args))throw Error("工具参数必须是对象。");
          parsed=true;
          result=await opts.research.invoke(name,args,signal);
        }catch(e){
          if(signal.aborted)throw e;
          result={error:parsed?e.message || "工具执行失败":"工具参数必须是有效 JSON 对象。"};
          if(!parsed)opts.onInvalidTool?.(name,call.function.arguments,result.error);
        }
        if(signal.aborted)throw Error("已停止");
        const content=JSON.stringify(result);
        body.messages.push({role:"tool",tool_call_id:call.id,content});
        exchange.push([call.function,content]);
        step.status=S.events?.toolStatus(result) || (result?.error?"error":"completed");
        frame("","思考中");
      }
      const snapshot=JSON.stringify(exchange);
      if(snapshot===lastExchange)throw Error("模型重复了相同的工具请求，结果没有变化。已停止继续请求。");
      lastExchange=snapshot;
    }
  };
  // Decode one Chat Completions response. A partial SSE function call is never
  // executed, even when its current argument buffer happens to be valid JSON.
  async function completion(res,win,opts,emit,report){
    const calls=new Map();
    let text="",reason;
    function append(choice,stream){
      if(choice?.finish_reason)reason=choice.finish_reason;
      const part=stream?choice?.delta:choice?.message;
      if(!part)return;
      if(part.reasoning_content || part.reasoning)opts.onPhase?.("思考中");
      if(typeof part.content==="string" && part.content){
        text+=part.content;
        if(stream)emit(part.content,text);
      }
      for(const [i,delta] of (part.tool_calls || []).entries()){
        const index=delta.index ?? i;
        const call=calls.get(index) || {id:"",type:"function",function:{name:"",arguments:""}};
        if(delta.id)call.id+=delta.id;
        call.function.name+=delta.function?.name || "";
        call.function.arguments+=delta.function?.arguments || "";
        calls.set(index,call);
      }
    }
    if((res.headers.get("content-type")||"").includes("application/json")){
      const data=await res.json();
      report(data.usage);
      const choice=data.choices?.[0];
      append(choice,false);
      if(!calls.size && typeof choice?.message?.content!=="string" && !opts.latexBlock)
        throw Error("响应中没有回答");
    }else{
      const reader=res.body.getReader(),decoder=new win.TextDecoder();
      let pending="",finished=false;
      try{
        while(!finished){
          const {done,value}=await reader.read();
          pending+=decoder.decode(value,{stream:!done});
          const lines=pending.split(/\r?\n/);
          pending=done?"":lines.pop();
          for(const line of lines){
            if(!line.startsWith("data:"))continue;
            const raw=line.slice(5).trim();
            if(raw==="[DONE]"){finished=true;break;}
            if(!raw)continue;
            let data;
            try{data=JSON.parse(raw);}catch{throw Error("流式响应无效");}
            report(data.usage);
            if(data.error)throw Error("服务端返回错误");
            append(data.choices?.[0],true);
          }
          if(done)break;
        }
      }finally{await reader.cancel().catch(()=>{});}
      if(!finished && !reason)throw Error("回答意外中断。");
    }
    if(opts.latexBlock && ["length","content_filter"].includes(reason))text="";
    return {text,reason,calls:[...calls.entries()].sort(([a],[b])=>a-b).map(([,c])=>c)};
  }
})(Scholar);
