(function (S) {
  "use strict";
  const pref = "extensions.zotero.scholar.config";
  S.el = (doc, tag, text = "", css = "") => {
    const el = doc.createElementNS("http://www.w3.org/1999/xhtml", tag);
    el.style.cssText = css;
    el.textContent = text;
    return el;
  };
  S.alert = (win, message) => Services.prompt.alert(win, "Scholar", String(message));
  S.dialog = (win, title, label, build, submit, {cancellable=false}={}) => {
    const doc = win.document;
    const el = (...args) => S.el(doc, ...args);
    const d = el("dialog", "", "color-scheme:light dark;color:CanvasText;background:Canvas;border:1px solid #8886;border-radius:14px;box-shadow:0 20px 60px #0003;padding:22px;width:min(470px,80vw);max-height:84vh;overflow:auto;font:14px/1.55 system-ui");
    d.className = "scholar-modal";
    const body = el("div");
    const error = el("p", "", "color:#d65c48");
    const bar = el("div", "", "display:flex;justify-content:flex-end;gap:8px;margin-top:16px");
    const cancel = el("button", "取消");
    const ok = el("button", label, "background:#146c64;color:white");
    for (const btn of [cancel, ok]) btn.style.cssText += ";appearance:none;border:1px solid #8885;border-radius:7px;padding:6px 14px;cursor:pointer";
    bar.append(cancel, ok);
    d.append(el("h2", title, "margin:0 0 12px;font-size:18px"), body, error, bar,el("style",S.activityCSS));
    const head=d.firstChild;
    head.prepend(S.icon(doc,"logo",25));
    head.style.cssText+=";display:flex;align-items:center;gap:9px";
    ok.className="scholar-submit";
    error.setAttribute("role","alert");
    build(body, el, error);
    doc.documentElement.append(d);
    let request;
    cancel.onclick = () => {request?.abort();d.close();};
    d.onclose = () => {request?.abort();d.remove();};
    d.oncancel = event => {
      if(cancel.disabled)event.preventDefault();
      else request?.abort();
    };
    ok.onclick = async () => {
      if (ok.disabled) return;
      cancel.disabled = !cancellable;
      if(cancellable)request=new doc.defaultView.AbortController();
      error.textContent = "";
      const busy=S.busyButton(ok,"正在保存");
      try {
        await submit(busy.phase,request?.signal);
        d.close();
      } catch (e) {
        if(!request?.signal.aborted)error.textContent = e.message || String(e);
        cancel.disabled = false;
      } finally {busy.finish();}
    };
    d.showModal();
    return d;
  };

  const loopback = u => ["127.0.0.1", "[::1]", "localhost"].includes(u.hostname);
  S.access = {
    localOnly:()=>JSON.parse(Services.prefs.getStringPref(pref,"{}")).localOnly===true,
    check(url,enabled=false){
      if(!enabled && !S.access.localOnly())return;
      let u;
      try{u=new URL(url);}catch{}
      if(!u || !loopback(u) || !["http:","https:"].includes(u.protocol) || u.username || u.password)
        throw Error("已开启仅本机访问，请使用本机模型接入点或本地缓存。");
    }
  };
  S.endpoint = (value, local = false) => {
    const u = new URL(value);
    const loop = loopback(u);
    if (u.username || u.password || u.search || u.hash ||
        (local && !loop) || !(u.protocol === "https:" || (loop && u.protocol === "http:"))) {
      throw new Error(local ? "OpenCode 仅允许本机回环地址" : "请使用 HTTPS 或本机 HTTP 地址，勿在地址中包含凭据或参数");
    }
    return u.href.replace(/\/+$/, "");
  };

  // Protocol belongs to this endpoint's managed OpenCode provider. Direct
  // requests, including translation, retain their independent chat transport.
  const protocols = new Map([
    ["chat",{label:"OpenAI Chat Completions",npm:"@ai-sdk/openai-compatible",path:"/chat/completions"}],
    ["responses",{label:"OpenAI Responses",npm:"@ai-sdk/openai",path:"/responses"}],
    ["anthropic",{label:"Anthropic Messages",npm:"@ai-sdk/anthropic",path:"/messages"}]
  ]);
  S.ocProvider=(url,protocol="chat")=>{
    const provider=protocols.get(protocol);
    if(!provider)throw Error("请选择 OpenCode 接口协议。");
    let baseURL=S.endpoint(url);
    if(protocol==="anthropic" && new URL(baseURL).pathname==="/")baseURL+="/v1";
    return {...provider,baseURL};
  };
  const roles = [
    ["chat","对话","chat","baseURL","model","apiKey"],
    ["translate","划词快译","translate","translateURL","translateModel","translateKey"],
    ["full","全文翻译","page","fullURL","fullModel","fullKey"],
    ["oc","OpenCode","agent"]
  ];
  const defaultConcurrency=16;
  const concurrencyLevels=Array.from({length:defaultConcurrency},(_,i)=>i+1);
  function read() {
    const cfg = JSON.parse(Services.prefs.getStringPref(pref,"{}"));
    // Retire service endpoints without turning a local service password into
    // an API key, or rebinding any session to an unrelated provider.
    const endpoints=[],routes={};
    if (cfg.version===2 || cfg.version===3) {
      for(const ep of cfg.endpoints) {
        if(ep.oc)continue;
        const {id,name,url,models,keyUsed}=ep;
        endpoints.push({id,name,url,models:models || [],keyUsed,
          ocProtocol:protocols.has(ep.ocProtocol)?ep.ocProtocol:"chat"});
      }
      for(const [role] of roles) {
        const r=cfg.routes[role];
        if(r && endpoints.some(ep=>ep.id===r.endpoint))
          routes[role]={endpoint:r.endpoint,model:r.model || ""};
      }
    } else {
      for(const [role,title,,url,model] of roles) {
        if(!url || !cfg[url])continue;
        endpoints.push({id:role,name:role==="chat"?"对话服务":title,url:cfg[url],models:[]});
        routes[role]={endpoint:role,model:cfg[model] || ""};
      }
    }
    if(!endpoints.length){
      endpoints.push({id:"chat",name:"对话服务",url:"",models:[]});
      routes.chat={endpoint:"chat",model:""};
    }
    for(const [role] of roles)routes[role]??={endpoint:"",model:""};
    const oc=cfg.openCode || {};
    const openCode={
      effort:["low","medium","high"].includes(oc.effort)?oc.effort:"default",
      timeout:[60,180,300,600,900].includes(oc.timeout)?oc.timeout:180,
      auto:oc.auto!==false, background:oc.background!==false,
      instructions:typeof oc.instructions==="string"?oc.instructions.slice(0,4000):""
    };
    // Old settings saved 4 even if the concurrency control was never touched.
    const oldDefault=cfg.translationConcurrencyDefault===undefined && cfg.translationConcurrency===4;
    const translationConcurrency=!oldDefault && concurrencyLevels.includes(cfg.translationConcurrency)
      ? cfg.translationConcurrency : defaultConcurrency;
    const localOnly=cfg.localOnly===true;
    const usageLimit=value=>Number.isInteger(value) && value>=0 && value<=1000000000 ? value : 0;
    const maxTranslationRequests=usageLimit(cfg.maxTranslationRequests);
    const maxTranslationChars=usageLimit(cfg.maxTranslationChars);
    return {version:3,endpoints,routes,openCode,translationConcurrency,translationConcurrencyDefault:defaultConcurrency,
      localOnly,maxTranslationRequests,maxTranslationChars};
  }
  S.config = () => {
    const state=read(), cfg={openCode:state.openCode,translationConcurrency:state.translationConcurrency,
      localOnly:state.localOnly,maxTranslationRequests:state.maxTranslationRequests,maxTranslationChars:state.maxTranslationChars};
    const {values}=S.credentials.read(state.endpoints);
    for (const [role,,,url,model,key] of roles) {
      const route=state.routes[role];
      const ep=state.endpoints.find(e=>e.id===route.endpoint);
      const secret=ep && values.get(ep.id) || "";
      if (role==="oc") {
        if(!ep || !ep.url || !route.model)continue;
        cfg.managed={options:state.openCode,id:ep.id,url:ep.url,protocol:ep.ocProtocol || "chat",
          model:route.model,apiKey:secret,missingKey:!!ep.keyUsed && !secret};
        continue;
      }
      cfg[role+"EndpointId"]=ep?.id;
      cfg[url]=ep?.url || "";
      cfg[model]=ep ? route.model : "";
      cfg[key]=secret;
      if(ep?.keyUsed && !secret)cfg[role+"MissingKey"]=true;
    }
    return cfg;
  };
  S.indexModels = async (win,ep,secret,signal) => {
    const {baseURL:url}=S.ocProvider(ep.url,ep.ocProtocol);
    S.access.check(url);
    const headers={Accept:"application/json"};
    if(ep.ocProtocol==="anthropic"){
      headers["anthropic-version"]="2023-06-01";
      if(secret)headers["x-api-key"]=secret;
    }else if (secret)headers.Authorization="Bearer "+secret;
    const res=await win.fetch(url+"/models",{headers,signal,redirect:"error",credentials:"omit"});
    if (!res.ok)throw new Error("HTTP "+res.status);
    if (!res.headers.get("content-type")?.includes("json"))throw new Error("服务没有提供模型列表");
    const data=await res.json();
    let ids=(data.data || data).map(m=>typeof m==="string"?m:m.id);
    ids=[...new Set(ids.filter(id=>typeof id==="string" && id.trim() && id.length<512))].sort();
    if (!ids.length) throw new Error("列表为空");
    return ids;
  };

  S.settings = (win,initialTab="models",role) => {
    let commit;
    const initialConfig=Services.prefs.getStringPref(pref,"{}");
    const state=read(), eps=state.endpoints, routes=state.routes;
    const credentials=S.credentials.edit(eps);
    const {values}=credentials;
    const saved=new Map(values), edited=new Set(), pending=new Map(), statuses=new Map();
    let current=eps.find(ep=>ep.id===routes[role]?.endpoint) || eps[0], closed=false;
    const dialog = S.dialog(win,"Scholar 设置","保存设置",(body,el,error)=>{
      if(S.store?.migrationNotice)body.append(el("p",S.store.migrationNotice,"color:var(--zs-danger)"));
      const oc=state.openCode;
      let localOnly, maxRequestsInput, maxCharsInput;
      let invalid;
      function clearError(){
        invalid?.removeAttribute("aria-invalid");
        invalid?.removeAttribute("aria-describedby");
        invalid=null;
        error.textContent="";
      }
      body.addEventListener("input",clearError,true);
      body.addEventListener("change",clearError,true);
      const icon=(name,n)=>S.icon(win.document,name,n);
      const tabs=el("div","","display:flex;gap:4px;border-bottom:1px solid #84999e59;margin-bottom:12px");
      tabs.setAttribute("role","tablist");
      tabs.setAttribute("aria-label","设置分类");
      const models=el("div"), agent=el("div"), privacy=el("div");
      const pages=[["models","模型与接入点","endpoint",models],["oc","OpenCode","agent",agent],["privacy","隐私与用量","settings",privacy]];
      function show(id,focus=false){
        for(const [key,,,panel,btn] of pages){
          const active=id===key;
          panel.hidden=!active;
          btn.setAttribute("aria-selected",String(active));
          btn.tabIndex=active?0:-1;
          btn.style.borderBottomColor=active?"#168978":"transparent";
          btn.style.opacity=active?"1":".68";
          btn.style.fontWeight=active?"650":"400";
          if(active && focus)btn.focus();
        }
      }
      for(const page of pages){
        const [id,title,symbol,panel]=page;
        const btn=el("button","","display:flex;align-items:center;gap:6px;padding:8px 13px;border:0;border-bottom:3px solid transparent;background:transparent;color:inherit;cursor:pointer;font:14px system-ui");
        btn.append(icon(symbol,16),title);
        btn.dataset.tab=id;
        btn.id="scholar-tab-"+id;
        panel.id="scholar-panel-"+id;
        btn.setAttribute("role","tab");
        btn.setAttribute("aria-controls",panel.id);
        panel.setAttribute("role","tabpanel");
        panel.setAttribute("aria-labelledby",btn.id);
        btn.onclick=()=>show(id);
        btn.onkeydown=e=>{
          if(!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;
          e.preventDefault();
          const order=["models","oc","privacy"];
          const next=e.key==="Home"?"models":e.key==="End"?"privacy":
            order[(order.indexOf(id)+(e.key==="ArrowRight"?1:order.length-1))%order.length];
          show(next,true);
        };
        page.push(btn);
        tabs.append(btn);
      }
      body.append(tabs,models,agent,privacy);
      show(["oc","privacy"].includes(initialTab)?initialTab:"models");
      const section=(parent,name,title)=>{
        const h=el("strong","","display:flex;gap:7px;align-items:center;font-size:14px;margin:12px 0");
        h.append(icon(name,17),title);
        parent.append(h);
      };
      const control=(tag,id,placeholder="")=>{
        const node=el(tag,"","box-sizing:border-box;width:100%;min-width:0;height:34px;font:13px system-ui;border:1px solid #8a9a9f66;border-radius:7px;padding:5px 8px;color:CanvasText;background:Canvas;appearance:auto;margin:0");
        node.dataset.field=id;
        node.setAttribute("aria-label",placeholder || id);
        if (tag==="input") {node.placeholder=placeholder;node.autocomplete="off";}
        return node;
      };
      const options=(select,rows,id)=>{
        select.replaceChildren(...rows.map(([value,name])=>{
          const o=el("option",name);o.value=value;return o;
        }));
        select.value=id;
      };
      function action(name,title,fn) {
        const button=el("button","","background:transparent;color:inherit;cursor:pointer;border:1px solid #84999e59;display:inline-flex;gap:4px;align-items:center;justify-content:center;height:34px;border-radius:7px;white-space:nowrap;padding:0 9px;font:12px system-ui");
        button.title=title;
        button.setAttribute("aria-label",title);
        button.append(icon(name,15));
        if(name!=="delete") button.append(title);
        button.onclick=fn;
        return button;
      }
      const grid=cols=>el("div","","display:grid;grid-template-columns:"+cols+";gap:8px;align-items:center;margin:9px 0");
      const hint=text=>el("div",text,"font-size:12px;line-height:1.6;opacity:.76");
      section(models,"endpoint","接入点");
      const editor=el("div","","border-radius:11px;padding:6px 14px 12px;background:color-mix(in srgb,CanvasText 4%,Canvas);border:1px solid #84999e38");
      const picker=control("select","endpoint","编辑接入点"), name=control("input","name","名称"),
        url=control("input","url","接口根地址"), key=control("input","secret","API Key");
      key.type="password";
      key.autocomplete="off";
      const status=hint("");
      const line=grid("minmax(0,1fr) auto auto");
      const remove=action("delete","删除接入点",()=>{
        const ix=eps.indexOf(current);
        if (eps.length<2 || !Services.prompt.confirm(win,"删除接入点","删除「"+current.name+"」及其用途绑定？保存设置后生效。")) return;
        cancel(current);values.delete(current.id);
        for (const r of Object.values(routes)) if (r.endpoint===current.id) Object.assign(r,{endpoint:"",model:""});
        eps.splice(ix,1); current=eps[0]; edit();
      });
      line.append(picker,action("add","新增",()=>{
        current={id:Zotero.Utilities.randomString(16),url:"",name:"新接入点",models:[]};
        eps.push(current);edit();name.select();
      }),remove);
      const labels=grid("1fr 1.5fr");
      labels.append(name,url);
      url.placeholder="https://api.example.com/v1";
      key.placeholder="API Key";
      const auth=grid("minmax(0,1fr) auto auto");
      const fetchModels=action("refresh","获取模型",()=>{
        if(!current.url){url.focus();statuses.set(current.id,"请先填写接口地址。");statusLine();return;}
        schedule(current,0,true);
      });
      const forget=action("delete","清除密钥",()=>{
        cancel(current);
        invalidate(current);
        key.value="";
        edited.add(current.id);
        values.delete(current.id);
        current.keyUsed=false;
        statuses.delete(current.id);
        refresh();
        key.focus();
      });
      forget.append("清除");
      auth.append(key,forget,fetchModels);
      status.setAttribute("role","status");
      if(credentials.unavailable)editor.append(hint("无法读取 Zotero 登录管理器，请解锁后重新打开设置。"));
      function protocolField(parent,id,selected){
        const row=grid("104px minmax(0,1fr)");
        const select=control("select",id,"OpenCode 协议");
        const address=hint("");
        address.style.cssText+=";grid-column:2;overflow-wrap:anywhere";
        row.append(el("span","OpenCode 协议","font:13px system-ui"),select,address);
        parent.append(row);
        select.onchange=()=>{
          const ep=selected();
          if(!ep)return;
          const authChanged=(ep.ocProtocol==="anthropic")!==(select.value==="anthropic");
          ep.ocProtocol=select.value;
          if(authChanged){
            ep.models=[];
            schedule(ep);
          }
          refresh();
        };
        return ()=>{
          const ep=selected();
          const protocol=ep?.ocProtocol || "chat";
          options(select,Array.from(protocols,([k,p])=>[k,p.label]),protocol);
          select.disabled=!ep;
          address.textContent=ep?"填写接口根地址，通常以 /v1 结尾。":"";
          if(ep?.url){
            try{
              const {baseURL,path}=S.ocProvider(ep.url,protocol);
              address.textContent="请求地址  "+baseURL+path;
            }catch{}
          }
        };
      }
      editor.append(line,labels);
      const updateProvider=protocolField(editor,"endpoint-protocol",()=>current);
      editor.append(auth,status);
      models.append(editor);
      section(models,"effort","各功能使用的模型");
      const testHint="手动测试会发送样例，可能计费。✓ 通过，! 未通过。结果仅在本次设置窗口保留。";
      models.append(hint(testHint));
      const modelColumns="96px minmax(0,1fr) minmax(0,1.3fr) 72px";
      const header=grid(modelColumns);
      header.append(hint("用途"),hint("接入点"),hint("模型"));
      models.append(header);
      const manage=action("settings","管理接入点",()=>{
        current=eps.find(e=>e.id===routes.oc.endpoint) || current;
        show("models");edit();picker.focus();
      });
      const modelBar=grid("1fr auto");
      section(modelBar,"agent","会话模型");
      modelBar.append(manage);
      const ocHeader=header.cloneNode(true);
      ocHeader.firstChild.textContent="";
      const keyHint=hint("");
      agent.append(modelBar,ocHeader);

      const testRevision=new Map(),stopTests=[];
      function invalidate(ep){
        testRevision.set(ep.id,(testRevision.get(ep.id) || 0)+1);
      }
      const rows=roles.map(([role,title,symbol])=>{
        const route=routes[role];
        const row=grid(modelColumns);
        const label=el("span","","display:flex;align-items:center;gap:6px;font:13px system-ui");
        label.append(icon(symbol,15),title);
        const endpoint=control("select",role+"-endpoint",title+"接入点");
        const model=control("select",role+"-model",title+"模型");
        const manual=control("input",role+"-custom","模型 ID");
        manual.style.gridColumn="2 / 4";
        let custom=false;
        const results=new Map();
        const feedback=hint("");
        feedback.setAttribute("role","status");
        feedback.dataset.testResult=role;
        feedback.style.cssText+=";grid-column:2 / -1;overflow-wrap:anywhere;margin-top:-4px";
        const test=action("play","测试",runTest);
        test.dataset.field=role+"-test";
        const normal=[...test.childNodes];
        const selected=()=>eps.find(ep=>ep.id===route.endpoint);
        const protocol=ep=>role==="oc"?ep.ocProtocol || "chat":"chat";
        const level=()=>role==="oc"?effort.value:"default";
        const testKey=(ep,id)=>JSON.stringify([ep.id,testRevision.get(ep.id),protocol(ep),id,level()]);
        let pendingTest;
        function stopTest(){
          pendingTest?.ctrl.abort();
          pendingTest=null;
        }
        stopTests.push(stopTest);
        function report(text,state){
          feedback.hidden=!text;
          feedback.textContent=text;
          feedback.dataset.state=state;
          feedback.style.color=state==="ok"?"#178370":state==="error"?"#d65c48":"inherit";
        }
        function syncTest(){
          const ep=selected();
          const id=ep && testKey(ep,route.model);
          if(pendingTest && pendingTest.id!==id)stopTest();
          test.disabled=!ep?.url || !route.model;
          test.style.opacity=test.disabled?".5":"1";
          test.title=pendingTest?"取消测试":test.disabled?"请先填写地址并选择模型":"测试"+title+"模型";
          test.setAttribute("aria-label",test.title);
          if(pendingTest)return;
          test.replaceChildren(...normal);
          const result=results.get(id);
          report(result?.text || "",result?.state || "");
        }
        async function runTest(){
          if(pendingTest){stopTest();syncTest();report("已取消测试","");return;}
          const ep=selected();
          if(!ep?.url || !route.model)return;
          const apiKey=values.get(ep.id) || "";
          if(ep.keyUsed && !apiKey){report("未读取到密钥，请重新填写 API Key。","error");return;}
          try{
            S.endpoint(ep.url);
            if(role==="oc")S.openCodeFile({url:ep.url,model:route.model,protocol:protocol(ep)});
          }catch{report("请检查接入点地址和模型 ID。","error");return;}
          try{S.access.check(ep.url,localOnly.checked);}
          catch{report("当前隐私与用量设置不允许访问该地址。","error");return;}
          const attempt=pendingTest={id:testKey(ep,route.model),ctrl:new win.AbortController()};
          const start=Date.now();
          const busy=el("span","取消");
          busy.className="zs-activity";
          test.replaceChildren(busy);
          syncTest();
          const progress=text=>{if(pendingTest===attempt)report(text+"…","running");};
          let outcome;
          try{
            outcome=await S.testModel(win,{role,url:ep.url,apiKey,model:route.model,protocol:protocol(ep),effort:level()},
              attempt.ctrl.signal,progress);
          }catch{outcome={ok:false,detail:"测试未完成，请检查连接及模型设置。"};}
          if(closed || pendingTest!==attempt)return;
          pendingTest=null;
          const ms=Date.now()-start;
          const elapsed=ms<1000?ms+" ms":(ms/1000).toFixed(1)+" 秒";
          results.set(attempt.id,{state:outcome.ok?"ok":"error",text:outcome.detail+" · "+elapsed});
          update();
        }
        row.append(label,endpoint,model,test,manual,feedback);
        (role==="oc"?agent:models).append(row);
        endpoint.onchange=()=>{
          route.endpoint=endpoint.value;route.model="";custom=false;
          const ep=eps.find(e=>e.id===route.endpoint);
          if (ep?.url && !ep.models.length) schedule(ep,0);
          update();
        };
        model.onchange=()=>{
          custom=model.value===":custom";
          route.model=custom ? "" : model.value;
          update(); if(custom)manual.focus();
        };
        manual.oninput=()=>{route.model=manual.value.trim();syncTest();};
        function update(){
          options(endpoint,[["","未启用"],...eps.map(e=>[e.id,e.name || "未命名接入点"])],route.endpoint);
          const ep=eps.find(e=>e.id===route.endpoint);
          if(role==="oc")keyHint.textContent=!ep?"请选择接入点，或通过「管理接入点」新增。":
            ep.keyUsed && !values.get(ep.id)?"请点「管理接入点」重新填写该服务的 API Key。":"协议随接入点保存。对话、划词快译和全文翻译仍使用 Chat Completions。";
          if(role==="oc")updateAgentProvider();
          const ids=[...ep?.models || []];
          const absent=route.model && ids.length && !ids.includes(route.model);
          if(route.model && !ids.includes(route.model))ids.unshift(route.model);
          options(model,[["","选择模型"],...ids.map(id=>{
            const outcome=results.get(testKey(ep,id));
            const mark=outcome?(outcome.state==="ok"?"✓ ":"! "):"";
            return [id,mark+id+(absent && id===route.model?"（未在列表中）":"")];
          }),[":custom","手动输入…"]],custom?":custom":route.model);
          model.disabled=!ep;
          manual.hidden=!ep || !custom;
          manual.value=route.model;
          model.title=absent?route.model+" 未在此接入点的模型列表中。可以切换型号或继续使用手动 ID。":route.model;
          syncTest();
        }
        return update;
      });
      const parallel=grid(modelColumns);
      const parallelLabel=el("span","","display:flex;align-items:center;gap:6px;font:13px system-ui");
      parallelLabel.append(icon("effort",15),"全部论文共用的翻译并发数");
      const concurrency=control("select","translation-concurrency","全文翻译并发数");
      options(concurrency,concurrencyLevels.map(n=>[String(n),n+" 个请求"+(n===defaultConcurrency?"（默认）":n===1?"（串行）":"")]),String(state.translationConcurrency));
      parallel.append(parallelLabel,concurrency,hint("仅用于全文翻译。遇到限流可调低。"));
      parallel.lastChild.style.gridColumn="3 / -1";
      models.append(parallel,hint("对话与 OpenCode 可按需读取当前文库的题录、PDF、批注和笔记，按要求导入和翻译论文。对话模型需支持 Chat Completions 工具调用。"),hint("API Key 由本机 Zotero 登录管理器加密保存。更换地址、删除接入点或清除密钥后，点击「保存设置」生效。"));
      const updateAgentProvider=protocolField(agent,"oc-protocol",()=>eps.find(e=>e.id===routes.oc.endpoint));
      agent.append(keyHint,hint(testHint));
      section(agent,"effort","会话偏好");
      function selectSetting(id,label,choices,value){
        const node=control("select",id,label);
        options(node,choices,String(value));
        const wrap=el("label","","display:grid;gap:5px;min-width:0;font-size:13px");
        wrap.append(label,node);
        defaults.append(wrap);
        return node;
      }
      const defaults=grid("minmax(0,1fr) minmax(0,1fr)");
      const effort=selectSetting("oc-effort","新会话思考等级",[["default","自动"],["low","低"],["medium","中"],["high","高"]],oc.effort);
      effort.onchange=()=>refresh();
      const timeout=selectSetting("oc-timeout","单次请求超时",[1,3,5,10,15].map(n=>[String(n*60),n+" 分钟"]),oc.timeout);
      const compression=grid("1fr 1fr");
      function toggle(id,title,checked){
        const label=el("label","","display:flex;align-items:center;gap:7px;font-size:13px");
        const check=el("input","","accent-color:#146c64;margin:0");
        check.type="checkbox";check.dataset.field=id;check.checked=checked;
        label.append(check,title);compression.append(label);
        return check;
      }
      const auto=toggle("oc-auto","自动压缩长对话",oc.auto);
      const background=toggle("oc-background","允许后台压缩",oc.background);
      background.onchange=()=>{oc.background=background.checked;};
      auto.onchange=()=>{
        background.disabled=!auto.checked;
        background.checked=auto.checked && oc.background;
      };
      auto.onchange();
      const instructions=control("textarea","oc-instructions","附加指令");
      instructions.maxLength=4000;
      instructions.style.cssText+=";height:78px;resize:vertical;margin:6px 0";
      instructions.placeholder="例如，解释公式时先列出符号定义，再给出推导。";
      instructions.value=oc.instructions;
      agent.append(defaults,compression,hint("OpenCode 可按需将当前库的 PDF 正文、高亮、评论与笔记发送给所选模型。长对话压缩可能丢失细节。"));
      section(agent,"note","附加指令");
      agent.append(instructions,hint("保存在本机，每轮随 OpenCode 请求发送。请勿填写密钥或敏感信息。"));
      const box=grid("minmax(0,1fr) auto");
      box.style.cssText+=";margin-top:16px;padding:12px;border-radius:10px;background:color-mix(in srgb,CanvasText 4%,Canvas)";
      const info=el("div");
      const runtimeStatus=hint("");
      const runtimeTitle=el("strong","","display:flex;align-items:center;gap:6px");
      runtimeTitle.append(icon("agent",16),"OpenCode "+S.runtime.version+" · 插件托管");
      info.append(runtimeTitle,runtimeStatus);
      const install=action("import","安装运行时",()=>S.runtime.ensure(win).catch(()=>{}));
      box.append(info,install);
      agent.append(box);
      const unsubscribe=S.runtime.subscribe(state=>{
        runtimeStatus.textContent=state.message;
        install.disabled=state.busy;
        install.style.display=state.ready?"none":"inline-flex";
      });
      S.runtime.inspect();
      section(privacy,"settings","隐私与用量");
      const privacyPanel=el("div","","display:grid;gap:12px;margin:9px 0");
      const localLabel=el("label","","display:flex;align-items:flex-start;gap:8px;font-size:13px;line-height:1.55");
      localOnly=el("input","","accent-color:#146c64;margin:3px 0 0");
      localOnly.type="checkbox";
      localOnly.dataset.field="local-only";
      localOnly.checked=state.localOnly;
      localOnly.setAttribute("aria-label","仅允许本机回环模型服务");
      const localText=el("span");
      localText.append(
        el("strong","仅本机访问"),
        el("div","仅连接本机模型（包括 OpenCode 提供商）。arXiv 和运行包只读本机缓存，禁用宿主命令。已发送的请求不会撤回。本机服务自身的联网行为由该服务控制。","font-size:12px;line-height:1.6;opacity:.76;margin-top:2px")
      );
      localLabel.append(localOnly,localText);
      privacyPanel.append(localLabel);
      const limits=grid("minmax(0,1fr) minmax(0,1fr)");
      function limitField(id,label,value){
        const wrap=el("label","","display:grid;gap:5px;min-width:0;font-size:13px");
        const input=control("input",id,label);
        input.type="number";
        input.placeholder="0";
        input.min="0";
        input.max="1000000000";
        input.step="1";
        input.inputMode="numeric";
        input.value=String(value);
        wrap.append(label,input);
        limits.append(wrap);
        return input;
      }
      maxRequestsInput=limitField("max-translation-requests","每次完整翻译最多请求数",state.maxTranslationRequests);
      maxCharsInput=limitField("max-translation-chars","每次完整翻译输入字符上限",state.maxTranslationChars);
      privacyPanel.append(limits,hint("请求数与字符数按一次完整翻译尝试累计，重试也计入；字符数含提示词，0 表示不限。达到上限后停止后续翻译请求。仅约束 Scholar 翻译，不回溯正在运行的调用，OpenCode 不受限制。"));
      privacyPanel.append(hint("关闭仅本机访问时，当前模型可按需接收题录、PDF 原文、笔记和工具输出。全文翻译向独立接入点发送正文。"));
      privacy.append(privacyPanel);
      function waitingForKey(ep) {
        if (!ep.url || values.get(ep.id)) return false;
        try { return !loopback(new URL(ep.url)); } catch { return false; }
      }
      let indexing=null;
      function statusLine() {
        const value=values.get(current.id);
        const stored=saved.has(current.id) && !edited.has(current.id);
        key.placeholder=stored?"已保存 · 输入新密钥可替换":"API Key";
        forget.disabled=!value;
        forget.style.opacity=value?"1":".45";
        const keyHint=stored?"密钥已保存在本机":value?"保存设置后记住密钥":
          saved.has(current.id)?"保存设置后清除旧密钥":current.keyUsed?"请重新填写一次 API Key":"";
        const request=pending.get(current.id);
        if(indexing && indexing.request!==request){
          indexing.busy.finish();indexing=null;
        }
        if(request?.started && !indexing)
          indexing={request,busy:S.busyButton(fetchModels,"获取中")};
        const hint=waitingForKey(current)
          ? "请填写 API Key 后自动获取模型。免鉴权服务可直接点「获取模型」。"
          : current.models.length?"已索引 "+current.models.length+" 个模型":"填写地址和凭据后自动获取模型。";
        status.textContent=[keyHint,statuses.get(current.id) || hint].filter(Boolean).join(" · ");
      }
      function refresh(){
        options(picker,eps.map(e=>[e.id,e.name || "未命名接入点"]),current.id);
        updateProvider();
        for(const update of rows)update();
        statusLine();
      }
      function cancel(ep) {
        const prev=pending.get(ep.id);
        if(prev){win.clearTimeout(prev.timer);prev.ctrl.abort();pending.delete(ep.id);}
      }
      function schedule(ep,delay=500,manual=false) {
        cancel(ep);
        if (!ep.url || (!manual && waitingForKey(ep))) {statuses.delete(ep.id);statusLine();return;}
        const secret=values.get(ep.id);
        const job={ctrl:new win.AbortController(),started:manual};
        pending.set(ep.id,job);
        statuses.set(ep.id,"正在获取模型…");statusLine();
        job.timer=win.setTimeout(async()=>{
          job.started=true;statusLine();
          const timeout=win.setTimeout(()=>job.ctrl.abort(),12000);
          try {
            try{S.access.check(ep.url,localOnly.checked);}
            catch{
              if(pending.get(ep.id)===job && !closed)
                statuses.set(ep.id,"获取失败 · 当前隐私与用量设置不允许访问该地址");
              return;
            }
            const ids=await S.indexModels(win,ep,secret,job.ctrl.signal);
            if (pending.get(ep.id)!==job || closed) return;
            ep.models=ids;
            statuses.set(ep.id,"已索引 "+ids.length+" 个模型");
          } catch(e) {
            if (pending.get(ep.id)!==job || closed) return;
            if (e.message==="HTTP 401") {
              const field="API Key";
              statuses.set(ep.id,secret
                ? "HTTP 401 · 已发送"+field+"，服务拒绝认证。请核对接入点、凭据和有效期。"
                : "HTTP 401 · 未发送"+field+"。请填写后重试。");
            } else {
              statuses.set(ep.id,"获取失败 · "+(/^HTTP \d+$/.test(e.message)?e.message:"请检查地址和凭据")+"，可手动输入模型 ID");
            }
          } finally {
            win.clearTimeout(timeout);
            if (pending.get(ep.id)===job) {pending.delete(ep.id);refresh();}
          }
        },delay);
      }
      function edit() {
        remove.disabled=eps.length===1;
        name.value=current.name;url.value=current.url;
        key.value=edited.has(current.id)?values.get(current.id) || "":"";
        refresh();
      }
      picker.onchange=()=>{current=eps.find(e=>e.id===picker.value);edit();};
      name.oninput=()=>{current.name=name.value.trim();refresh();};
      function resetConnection(){
        invalidate(current);
        cancel(current);values.delete(current.id);edited.add(current.id);key.value="";current.models=[];delete current.keyUsed;
        saved.delete(current.id);
        for(const r of Object.values(routes)) if (r.endpoint===current.id) {
          r.model="";
        }
        statuses.delete(current.id);
      }
      url.oninput=()=>{
        if (url.value.trim()===current.url) return;
        resetConnection();current.url=url.value.trim();refresh();
      };
      url.onchange=()=>schedule(current);
      function readKey(){
        invalidate(current);
        const raw=key.value.trim().replace(/^(?:Authorization:\s*)?Bearer\s+/i,"").trim();
        if(!raw && saved.has(current.id)){
          edited.delete(current.id);
          values.set(current.id,saved.get(current.id));
          key.value="";
        }else{
          edited.add(current.id);
          values.set(current.id,raw);
        }
        current.keyUsed=!!values.get(current.id);
      }
      key.oninput=()=>{readKey();refresh();schedule(current);};
      function fail(field,message){
        invalid=field;
        error.id="scholar-config-error";
        field.setAttribute("aria-invalid","true");
        field.setAttribute("aria-describedby",error.id);
        field.parentNode.after(error);
        field.focus();
        throw new Error(message);
      }
      commit=()=>{
        clearError();
        if(initialConfig!==Services.prefs.getStringPref(pref,"{}"))
          throw Error("设置已在其他窗口更改，请重新打开设置。");
        const parseUsage=(input,label)=>{
          const raw=input.value.trim();
          if(!/^\d+$/.test(raw) || Number(raw)>1000000000)
            {show("privacy");fail(input,label+"须为 0 到 1000000000 的整数，0 表示不限。");}
          return Number(raw);
        };
        const maxTranslationRequests=parseUsage(maxRequestsInput,"每次完整翻译最多请求数");
        const maxTranslationChars=parseUsage(maxCharsInput,"每次完整翻译输入字符上限");
        const endpoints=[];
        for(const ep of eps){
          const bindings=Object.entries(routes).filter(([,r])=>r.endpoint===ep.id);
          const unused=!bindings.length && !values.get(ep.id) && !ep.keyUsed;
          if(unused && !ep.url && (!ep.name || ep.name==="新接入点"))continue;
          const placeholder=["chat","translate"].includes(ep.id) && !values.get(ep.id) &&
            bindings.every(([role,r])=>role===ep.id && !r.model);
          function problem(field,message){
            current=ep;show("models");edit();
            fail(field,"接入点 "+(eps.indexOf(ep)+1)+(ep.name?"「"+ep.name+"」":"")+" "+message);
          }
          if(!ep.name)problem(name,"缺少名称，请填写或删除该接入点。");
          if(!ep.url && !placeholder)problem(url,"缺少接口地址，请填写或删除该接入点。");
          let normalized="";
          if(ep.url){
            try{normalized=S.endpoint(ep.url);}
            catch{problem(url,"地址无效，请填写 HTTPS 或本机 HTTP 根地址，去掉凭据和参数。");}
          }
          endpoints.push({...ep,url:normalized});
        }
        if(routes.oc.endpoint){
          const ep=endpoints.find(e=>e.id===routes.oc.endpoint);
          try{
            S.openCodeFile({url:ep.url,model:routes.oc.model,protocol:ep.ocProtocol});
          }catch{
            show("oc");
            const custom=agent.querySelector('[data-field="oc-custom"]');
            fail(custom.hidden?agent.querySelector('[data-field="oc-model"]'):custom,"请为 OpenCode 选择或输入有效的模型 ID。");
          }
        }
        const openCode={effort:effort.value,timeout:Number(timeout.value),auto:auto.checked,
          background:oc.background,instructions:instructions.value.trim()};
        const json=JSON.stringify({...state,endpoints,openCode,translationConcurrency:Number(concurrency.value),
          localOnly:localOnly.checked,maxTranslationRequests,maxTranslationChars});
        body.inert=true;
        return credentials.save(endpoints,()=>Services.prefs.setStringPref(pref,json))
          .then(()=>S.reconfigureManaged?.(S.config().managed))
          .finally(()=>{body.inert=false;});
      };
      body.dispose=()=>{closed=true;for(const stop of stopTests)stop();unsubscribe();indexing?.busy.finish();for(const ep of eps)cancel(ep);values.clear();saved.clear();key.value="";};
      edit();
      for(const ep of eps)if(ep.url && !ep.models.length)schedule(ep);
    },()=>commit());
    dialog.style.width="min(650px,85vw)";
    const body=dialog.querySelector("div");
    body.style.cssText="max-height:calc(84vh - 105px);overflow-y:auto;padding:3px;margin:-3px";
    const style=S.el(win.document,"style",".scholar-modal [aria-invalid=true]{outline:2px solid #d65c48}.scholar-modal [role=alert]:empty{display:none}");
    dialog.append(style);
    dialog.addEventListener("close",()=>body.dispose(),{once:true});
    if(role && routes[role]?.endpoint)body.querySelector('[data-field="secret"]').focus();
    return dialog;
  };
})(Scholar);
