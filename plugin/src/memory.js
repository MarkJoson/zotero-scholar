// Explicit research memories and reversible transcript compression. The
// transcript remains authoritative. No model-generated text becomes a memory.
(function(S){
"use strict";
const kinds={preference:"偏好 / 术语",rejected:"已放弃的方法",hypothesis:"待验证假设",question:"研究问题"};
const scopes={paper:"论文",collection:"分类",global:"全局"};
const data=()=>S.lab.data("memory");
const entries=()=>data().entries ||= [];
const clip=(s,n)=>s.length>n?s.slice(0,n-1)+"…":s;
const compact=s=>String(s || "").trim().replace(/\s+/g," ");
const key=s=>compact(s).normalize("NFKC").toLowerCase();
const library=ctx=>ctx.libraryID || ctx.parent?.libraryID;
const current=ctx=>S.selectedCollection?.(ctx.win) || null;
function locations(ctx,collection){
  const libraryID=library(ctx),places=[];
  if(ctx.parent?.key && ctx.parent.libraryID===libraryID)
    places.push({scope:"paper",libraryID,paperKey:ctx.parent.key,label:ctx.title});
  // A reader may remain open after changing the library's active collection.
  // Never infer membership from the first of a paper's many collections.
  if(collection?.key && collection.libraryID===libraryID &&
    (!ctx.parent || ctx.parent.inCollection?.(collection.id)))
    places.push({scope:"collection",libraryID,collectionKey:collection.key,label:collection.name});
  places.push({scope:"global",label:"全部文库"});
  return places;
}
function matches(a,b){
  return a.scope===b.scope && a.libraryID===b.libraryID && a.paperKey===b.paperKey && a.collectionKey===b.collectionKey;
}
function list(ctx,collection=current(ctx)){
  return locations(ctx,collection).flatMap(place=>entries().filter(row=>matches(row,place)));
}
function active(ctx,collection=current(ctx)){
  const topics=new Set();
  return list(ctx,collection).filter(row=>{
    if(row.paused)return false;
    if(!row.topic)return true;
    const name=row.kind+" "+key(row.topic);
    if(topics.has(name))return false;
    topics.add(name);
    return true;
  });
}
const questions=(ctx,collection)=>active(ctx,collection).filter(r=>r.kind==="question");
const watchers=new Set();
function changed(){
  for(const validate of watchers)validate();
  S.store.touch();
  S.refreshStudySessions?.();
}
function save(ctx,session,fields,collection=current(ctx)){
  const place=locations(ctx,collection).find(p=>p.scope===fields.scope);
  if(!place || fields.scope==="collection" && fields.collectionKey!==place.collectionKey)
    throw Error("分类或论文已切换，请重新选择保存范围。");
  const text=fields.text?.trim(),topic=compact(fields.topic);
  if(!text || !Object.hasOwn(kinds,fields.kind))throw Error("请填写内容并选择类型。");
  const old=fields.id && list(ctx,collection).find(row=>row.id===fields.id);
  if(fields.id && (!old || old.version!==fields.version))throw Error("这条记忆已发生变化，请重新打开。");
  const same=entries().find(row=>row!==old && matches(row,place) && row.kind===fields.kind &&
    (topic?key(row.topic)===key(topic):!row.topic && row.text===text));
  if(same)throw Error("这个范围已有相同主题或内容，请直接编辑原记录。");
  const source=old?.source || {session:session.id,title:session.title,project:ctx.title,
    attachment:ctx.item?.key,page:ctx.selection?.pageIndex!=null?ctx.selection.pageIndex+1:undefined};
  const row={...place,id:old?.id || Zotero.Utilities.randomString(16),kind:fields.kind,text,topic,source,
    updated:Date.now(),version:(old?.version || 0)+1,paused:!!old?.paused};
  if(old)entries().splice(entries().indexOf(old),1,row);
  else entries().unshift(row);
  changed();
  return row;
}
function mutate(ctx,row,action,collection=current(ctx)){
  if(!list(ctx,collection).includes(row))throw Error("记录或范围已改变，请重新选择。");
  if(action==="forget")entries().splice(entries().indexOf(row),1);
  else if(action==="pause"){row.paused=!row.paused;row.version++;}
  else throw Error("未知的记忆操作。");
  changed();
}

function visible(m){
  return !m.study && m.text && !m.failed && !m.partial &&
    (!m.local || m.guide && m.to==="reader" && ["follow","tool"].includes(m.guide.state));
}
const lastUsage=session=>session.messages.findLast(m=>m.contextUsage?.sources)?.contextUsage;
const stamp=row=>row.id+"."+row.version;
const activeKeys=(ctx,collection)=>new Set(active(ctx,collection).map(stamp));
function canReplay(message,keys=new Set()){
  if(message.role==="user")return true;
  const refs=message.contextUsage?.keys ?? message.memoryKeys;
  return Array.isArray(refs) && refs.every(k=>keys.has(k));
}
function valid(ctx,collection,usage){
  return canReplay({contextUsage:usage},activeKeys(ctx,collection));
}
function transcript(raw,keys){
  return raw.map((m,i)=>({m,i})).filter(({m})=>visible(m) && canReplay(m,keys));
}
// A prompt may acquire new sources through tools and delegated guidance.
// Share its key list with the outgoing answer and the room binding.
function track(ctx,collection,keys=[],record=()=>{},session){
  record.keys=keys;
  record.add=refs=>{
    for(const k of refs || [])if(!keys.includes(k))keys.push(k);
  };
  record.accepts=refs=>valid(ctx,collection,{keys:refs});
  record.check=()=>{
    if(!keys.length || record.accepts(keys))return;
    if(session?.remoteId && !record.accepts(session.remoteKeys))detach(session);
    throw Object.assign(Error("研究记忆已改变，已停止沿用原提示。请重新发送。"),{memoryChanged:true});
  };
  record.watch=stop=>{
    const validate=()=>{
      if(record.accepts(keys))return;
      watchers.delete(validate);
      stop();
    };
    watchers.add(validate);
    return ()=>watchers.delete(validate);
  };
  return record;
}
function excerpt({m,i}){
  const source=m.source?.pageIndex!=null?" · 第 "+(m.source.pageIndex+1)+" 页":"";
  const refs=Object.keys(m.citations || {}).join(" ");
  return ["#"+(i+1),m.role==="user"?"用户":"助手推断",clip(compact(m.text),150)+source,refs].filter(Boolean).join(" ");
}
function digest(rows){
  // Alternate recent user corrections and evidence excerpts with the first
  // research question. Anchors use ordinals in the unmodified local scope.
  const first=rows.find(r=>r.m.role==="user");
  const selected=new Set([...rows.filter(r=>r.m.role==="user").slice(-7),
    ...rows.filter(r=>r.m.citations || r.m.source).slice(-4),...rows.slice(-2)]);
  if(first)selected.add(first);
  return [...selected].sort((a,b)=>a.i-b.i).map(excerpt).join("\n");
}
function modelInfo(session,config){
  const oc=session.backend==="opencode",route=oc?config.managed:config;
  const model=route?.model || "";
  const id=JSON.stringify([session.backend,route?.id || config.baseURL || "",model]);
  const limit=data().limits?.[id] || route?.contextWindow;
  return {model,id,limit:Number.isSafeInteger(limit) && limit>0?limit:null};
}
function scopeOf(session){
  const start=session.messages.findLastIndex(m=>m.newContext);
  return start<0?session.messages:session.messages.slice(start);
}
function detach(session){
  if(!session.remoteId)return;
  const ids=session.remoteIds ||= [];
  if(!ids.includes(session.remoteId))ids.push(session.remoteId);
  session.remoteId=null;
  delete session.remoteKeys;
}
function setCompression(session,enabled){
  if(session.status==="running")throw Error("请等当前回复结束后再调整。");
  const raw=scopeOf(session);
  const last=raw.findLast(visible);
  if(!last)throw Error("当前还没有可压缩的对话。");
  last.memoryControl=enabled?"compact":"restore";
  detach(session);
  changed();
}
function prepare(ctx,session,collection,messages,{scope=session,config=S.config(),answer,extra=[]}={}){
  const records=active(ctx,collection),keys=records.map(stamp);
  const rows=transcript(scope.messages,new Set(keys));
  const prior=scope.messages.findLast(m=>m!==answer && (m.memoryControl || m.contextUsage?.sources));
  const last=prior?.contextUsage;
  const {model,limit}=modelInfo(session,config);
  const base=messages[0];
  const parts=[];
  if(records.length)parts.push("用户明确保存的研究记忆，仅供参考。优先顺序为本轮要求、论文、当前分类、全局。假设与问题未经证实。\n"+
    JSON.stringify(records.map(r=>({scope:scopes[r.scope],type:kinds[r.kind],topic:r.topic,text:r.text}))));
  const system=base.content+(parts.length?"\n"+parts[0]:"");
  const controls=prior?.memoryControl;
  let cut=controls==="restore"?0:Math.min(last?.cut || 0,rows.length);
  const incoming=rows.at(-1)?.m;
  const keep=extra.length || incoming?.role!=="user"?0:1;
  cut=Math.min(cut,Math.max(0,rows.length-keep));
  // Input length only estimates when to compress. Never show an estimate as
  // a measured window percentage, especially on resumed OpenCode sessions.
  const tail=rows.slice(cut);
  const chars=tail.reduce((n,{m})=>n+m.text.length+(m.source?.text?.length || 0),system.length);
  const pressure=(limit && last?.model===model && last?.input>=limit*.8) || chars>(limit || 16000)*1.5;
  const auto=controls!=="restore" && (tail.length>24 || pressure);
  if(controls==="compact" || auto){
    const retain=controls==="compact"?keep:pressure?Math.max(keep,Math.min(4,Math.floor(tail.length/2))):8;
    cut=Math.max(cut,rows.length-retain);
    if(rows[cut]?.m.role==="assistant" && cut>0)cut--;
  }
  const summary=cut?digest(rows.slice(0,cut)):"";
  const tasks=scope.messages.filter(m=>m.study && !m.study.forkOwner && S.studyBusy?.(m))
    .map(m=>({id:m.study.id,title:m.study.title,phase:m.study.phase}));
  const notes=[system];
  if(summary)notes.push("已压缩历史的本地摘录。助手内容仅为推断，按需用 scholar_memory 的 read 读取原消息。\n"+summary);
  if(tasks.length)notes.push("本会话进行中的任务\n"+JSON.stringify(tasks));
  base.content=notes.join("\n");
  messages.length=1;
  for(const {m} of rows.slice(cut)){
    const quote=m.role==="user" && m.source?"\n\n以下为文献选段（第 "+(m.source.pageIndex+1)+" 页）\n"+m.source.text:"";
    messages.push({role:m.role,content:m.text+quote});
  }
  messages.push(...extra);
  if((last?.cut || 0)!==cut || session.remoteId && !valid(ctx,collection,{keys:session.remoteKeys}) ||
     controls || pressure && !cut)detach(session);
  let info={keys,model,limit,input:null,cut,history:session.backend==="opencode" && session.remoteId?
    null:Math.max(0,messages.length-2),summary,
    sources:[ctx.libraryID?"文库":"论文",rows.at(-1)?.m.source && "选段",collection && collection.libraryID===library(ctx) && collection.name,
      ...new Set(records.map(r=>scopes[r.scope]+"记忆")),tasks.length && "任务"].filter(Boolean)};
  if(answer)answer.contextUsage=info;
  S.store.touch();
  function record(input){info.input=Number.isSafeInteger(input) && input>0?input:null;}
  track(ctx,collection,keys,record,session);
  // The model may request an ordinal from a summary outside the UI page.
  if(session.historyOffset)record.history=scope.messages;
  record.follow=next=>{
    info.keys=[...keys];
    info={...info,keys,input:null,history:info.history===null?null:info.history+2};
    next.contextUsage=info;
  };
  return record;
}
function describe(session){
  const info=lastUsage(session);
  if(!info)return [];
  const {input,limit,history,keys,sources,cut}=info;
  const label=input?input.toLocaleString("en-US"):"未上报";
  const background=(S.store.allSessions?.() || []).filter(s=>s.id!==session.id &&
    (s.status==="running" || S.studyActive?.(s.id))).length;
  return [["最近阅读请求 · 输入",label,"source"],
    ["上下文窗口",limit?limit.toLocaleString("en-US")+(input?" · "+(100*input/limit).toFixed(1)+"%":""):"上限未知"],
    ["来源",sources.join("、")],["记忆",keys.length+" 条"],
    ["历史",history===null?"OpenCode 续接":history+" 条"+(cut?" · 压缩 "+cut+" 条":"")],
    ["其他运行会话",String(background)]];
}

function mount({ctx,root,el,button,session,ask,options={}}){
  let owner=session(),collection=current(ctx);
  const records=el("div"),editor=el("section","zs-lab-card");
  const status=el("small"),context=el("details","zs-lab-card");
  const digestView=el("div"),limit=el("input");
  const line=(...nodes)=>{const row=el("div","zs-lab-row");row.append(...nodes);return row;};
  const select=(name,choices)=>{
    const picker=el("select");
    picker.setAttribute("aria-label",name);
    for(const [value,label] of choices){
      const opt=el("option","",label);opt.value=value;picker.append(opt);
    }
    return picker;
  };
  function edit(row={}){
    const scopesNow=locations(ctx,collection);
    const scope=select("记忆范围",scopesNow.map(p=>[p.scope,scopes[p.scope]+" · "+clip(p.label,24)]));
    if(row.scope)scope.value=row.scope;
    const kind=select("类型",Object.entries(kinds));
    kind.value=row.kind || "preference";
    const text=el("textarea"),topic=el("input");
    text.placeholder="我希望接下来的对话记得…";text.value=row.text || "";
    topic.placeholder="主题（选填，同主题按范围覆盖）";topic.value=row.topic || "";
    topic.style.width="100%";
    const commit=()=>{
      const place=scopesNow.find(p=>p.scope===scope.value);
      save(ctx,owner,{id:row.id,version:row.version,kind:kind.value,text:text.value,topic:topic.value,
        scope:scope.value,collectionKey:place?.collectionKey});
      editor.hidden=true;
      showRecords();
    };
    editor.replaceChildren(line(kind,scope),topic,text,line(button(row.id?"保存修订":"记住",commit),
      button("取消",()=>{editor.hidden=true;})));
    editor.hidden=false;
    text.focus();
  }
  function showRecords(){
    const all=list(ctx,collection),used=new Set(active(ctx,collection));
    records.replaceChildren();
    status.textContent="下次对话带入 "+used.size+" 条 · 本轮要求优先，其次为论文、分类、全局。";
    for(const row of all){
      const card=el("section","zs-lab-card");
      const meta=el("small","",[kinds[row.kind],scopes[row.scope],row.label,
        row.paused?"已暂停":!used.has(row)?"被同主题覆盖":""].filter(Boolean).join(" · "));
      const origin=el("small","",["来自",row.source.project,row.source.title,
        row.source.page?"第 "+row.source.page+" 页":"",new Date(row.updated).toLocaleDateString()].filter(Boolean).join(" · "));
      origin.title=[row.source.session,row.source.attachment].filter(Boolean).join(" · ");
      const controls=line(button("编辑",()=>{edit(row);root.scrollTop=0;}),
        button(row.paused?"恢复":"暂停",()=>{mutate(ctx,row,"pause");showRecords();}),
        button("忘记",()=>{mutate(ctx,row,"forget");showRecords();}));
      if(row.kind==="question")controls.prepend(button("继续追问",()=>ask(row.text)));
      card.append(meta);
      if(row.topic)card.append(el("div","",row.topic));
      card.append(el("div","",row.text),origin,controls);
      records.append(card);
    }
  }
  function showContext(){
    const raw=scopeOf(owner);
    const last=raw.findLast(m=>m.memoryControl || m.contextUsage?.sources);
    const info=last?.contextUsage;
    const preview=last?.memoryControl==="compact"?digest(transcript(raw,activeKeys(ctx,collection))):
      last?.memoryControl==="restore"?"下一轮恢复完整对话。":info?.summary;
    digestView.style.whiteSpace="pre-wrap";
    digestView.textContent=preview || "尚未压缩。原始消息始终保留在本地，可继续回看。";
    const m=modelInfo(owner,S.config());
    limit.value=m.limit || "";
    limit.placeholder=m.model?clip(m.model,20)+" · 窗口未知":"未选择模型";
  }
  const command=enabled=>()=>{setCompression(owner,enabled);showContext();};
  limit.type="number";limit.min=1;limit.step=1;
  limit.setAttribute("aria-label","当前模型上下文上限（Token）");
  context.append(el("summary","","会话摘要与上下文窗口"),
    el("small","","本地摘录不产生模型费用。上下文接近上限或超过 24 条时自动压缩。"),
    line(button("压缩历史",command(true)),button("恢复原消息",command(false))),digestView,
    el("small","","当前模型窗口（Token），留空表示未知。"),
    line(limit,button("保存上限",()=>{
      const n=Number(limit.value);
      if(limit.validity.badInput || limit.value && (!Number.isSafeInteger(n) || n<=0))throw Error("请填写正整数。");
      const {model,id}=modelInfo(owner,S.config());
      if(!model)throw Error("请先配置当前模型。");
      const limits=data().limits ||= {};
      if(n)limits[id]=n;else delete limits[id];
      changed();
      showContext();
    })));
  editor.hidden=true;
  root.append(line(button("新增记忆",()=>edit()),status),editor,context,records);
  showRecords();showContext();
  if(options.draft)edit(options.draft);
  let previous=lastUsage(owner);
  return {refresh(){
    const next=session(),place=current(ctx);
    if(owner!==next || place?.key!==collection?.key || place?.libraryID!==collection?.libraryID){
      owner=next;collection=place;editor.hidden=true;showRecords();showContext();
    }
    const last=lastUsage(owner);
    if(last!==previous && limit!==root.ownerDocument.activeElement)showContext();
    previous=last;
  }};
}
const tools=[{name:"memory",description:"list 查看当前研究记忆，read 按摘录的 number 取回本对话原消息。用户明确要求记住时用 propose 打开可编辑草稿，用户点击保存后才会写入。show 打开研究记忆以修改、暂停、忘记或压缩历史。",
  inputSchema:{type:"object",required:["action"],additionalProperties:false,properties:{
    action:{type:"string",enum:["list","read","propose","show"]},
    number:{type:"integer",minimum:1},scope:{type:"string",enum:Object.keys(scopes)},
    kind:{type:"string",enum:Object.keys(kinds)},topic:{type:"string"},text:{type:"string"}
  }}}];
function invoke(ctx,session,args,workspace={}){
  const collection=Object.hasOwn(workspace,"collection")?workspace.collection:current(ctx);
  if(args.action==="list"){
    const records=active(ctx,collection);
    workspace.onContextInput?.add(records.map(stamp));
    return {records};
  }
  if(args.action==="read"){
    const row=transcript(workspace.onContextInput?.history || scopeOf(session),activeKeys(ctx,collection)).find(({i})=>i===args.number-1)?.m;
    if(!Number.isSafeInteger(args.number) || !row)throw Error("未找到当前范围可用的原消息。");
    if(row.role!=="user")workspace.onContextInput?.add(row.contextUsage?.keys ?? row.memoryKeys);
    return {role:row.role,text:row.text,source:row.source,citations:row.citations};
  }
  if(args.action==="show" || args.action==="propose"){
    if(ctx.view?.state?.().session!==session)throw Error("请先回到发起请求的会话再打开记忆面板。");
    if(args.action==="show"){S.lab.open(ctx,"memory");return {opened:true};}
    const place=locations(ctx,collection).find(p=>!args.scope || p.scope===args.scope);
    if(!place || !args.text?.trim() || !locations(ctx,current(ctx)).some(p=>matches(p,place)))
      throw Error("请确认记忆内容和当前可用范围。");
    const draft={scope:place.scope,kind:args.kind,topic:args.topic,text:args.text};
    S.lab.open(ctx,"memory",{draft});
    return {pending:true,message:"已展示草稿，等待用户保存。"};
  }
  throw Error("未知的记忆操作。");
}
S.memory={prepare,describe,save,mutate,list,active,questions,setCompression,valid,canReplay,activeKeys,track,detach};
S.lab.register({id:"memory",title:"研究记忆",icon:"explain",mount,tools,invoke});
})(Scholar);
