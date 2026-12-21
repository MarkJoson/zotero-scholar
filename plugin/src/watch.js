// Desktop subscriptions are local checkpoints. Compare only newly observed
// evidence, preserve old snapshots and leave every note write to its preview.
(function(S){
"use strict";
const day=86400000,periods={manual:0,daily:day,weekly:7*day};
const lib=ctx=>ctx.libraryID || ctx.parent.libraryID;
const now=()=>Date.now(),uid=()=>Zotero.Utilities.randomString(18);
const rules=()=>S.lab.data("watch").rules ||= [];
const list=ctx=>rules().filter(rule=>rule.libraryID===lib(ctx));
const snapshots=ctx=>S.evidence.list(ctx);
const active=new Map(),subscribers=new Set();
let timer=null,started=false,generation=0;
const next=rule=>periods[rule.frequency]?now()+periods[rule.frequency]:null;
const changed=()=>{
  S.conversations?.publish();
  for(const listener of [...subscribers]){
    try{listener();}catch(e){Zotero.logError(e);}
  }
};
const save=()=>{S.store.touch({collection:"watch"});changed();};
function subscribe(listener){
  subscribers.add(listener);
  return ()=>subscribers.delete(listener);
}
function availableWindow(){
  try{
    const win=Zotero.getMainWindow?.();
    if(win && !win.closed)return win;
    return (Zotero.getMainWindows?.() || []).find(candidate=>candidate && !candidate.closed) || null;
  }catch{return null;}
}
function controllerFor(ctx){
  const Controller=ctx?.win?.AbortController || availableWindow()?.AbortController || AbortController;
  return new Controller();
}
const tidy=value=>typeof value==="string"?value.trim():"";
const format=ms=>new Date(ms).toLocaleString();
const badge=ctx=>list(ctx).reduce((n,r)=>n+(r.notify==="badge"?r.updates.filter(u=>u.unread).length:0),0);
function requireRule(ctx,id){
  const rule=list(ctx).find(r=>r.id===id);
  if(!rule)throw Error("当前文库没有这条订阅。");
  return rule;
}
function guard(rule,signal){
  if(signal.aborted || rule.paused || !rules().includes(rule))throw Error("检查已停止。");
}
function split(id){
  return {base:id.replace(/v\d+$/,""),version:Number(id.match(/v(\d+)$/)?.[1] || 0)};
}
function matches(rule,item){
  const terms=rule.keywords.toLowerCase().split(/[,，\n]+/u).map(s=>s.trim()).filter(Boolean);
  if(!terms.length)return true;
  const text=[item.getField("title"),item.getField("abstractNote"),...item.getTags().map(t=>t.tag)].join("\n").toLowerCase();
  return terms.some(t=>text.includes(t));
}
function folder(rule){
  if(rule.scope==="library")return null;
  const value=Zotero.Collections.getByLibraryAndKey(rule.libraryID,rule.collectionKey);
  if(!value || value.deleted || value.libraryID!==rule.libraryID)throw Error("原分类已删除或不可用，未扩大检索范围。");
  return value;
}
async function scan(rule,signal){
  const query=new Zotero.Search(),collection=folder(rule);
  query.libraryID=rule.libraryID;
  query.addCondition("noChildren","true");
  if(collection)query.addCondition("collection","is",collection.key);
  const items=await Zotero.Items.getAsync(await query.search());
  const latest=new Map();
  for(const item of items){
    if(signal?.aborted)throw Error("检查已停止。");
    if(item.libraryID!==rule.libraryID || item.deleted || !item.isRegularItem())continue;
    const arxiv=S.arxivID(item),{base,version}=split(arxiv || "");
    const id=base?"arxiv:"+base:"item:"+item.key;
    if(latest.has(id) && latest.get(id).version>=version)continue;
    const row={id,version,key:item.key,arxiv,title:item.getField("title") || item.key,files:{},matched:matches(rule,item)};
    // Metadata edits never make an existing PDF a new version. Compare local
    // file stamps for matching entries; leave downloaded content untouched.
    const previous=rule.seen[id];
    if(row.matched || previous?.matched){
      for(const pdf of Zotero.Items.get(item.getAttachments())){
        if(pdf.deleted || !pdf.isPDFAttachment())continue;
        let stamp;
        try{stamp=await pdf.attachmentModificationTime;}catch{continue;}
        if(stamp)row.files[pdf.key]=stamp;
      }
    }
    latest.set(id,row);
  }
  return latest;
}
function diff(rule,latest){
  const seen={...rule.seen},changes=[];
  for(const row of latest.values()){
    const prior=seen[row.id];
    if(prior && row.version<prior.version)continue;
    const pdfs=Object.entries(row.files).filter(([key,stamp])=>prior?.files[key]!==stamp);
    const attachmentKey=pdfs.sort((a,b)=>b[1]-a[1])[0]?.[0];
    const newer=!prior || row.version>prior.version;
    if(row.matched && (newer || prior.matched && attachmentKey)){
      const type=!prior?"新增文献":newer?"新版本":"附件更新";
      changes.push({type,key:row.key,attachmentKey,modified:row.files[attachmentKey],title:row.title,arxiv:row.arxiv});
    }
    // Keep stamps of removed PDFs to avoid replay on re-attachment.
    seen[row.id]={version:row.version,matched:row.matched,
      files:newer?row.files:{...prior.files,...row.files}};
  }
  return {seen,changes};
}
async function create(ctx,args,signal,submitted){
  const source=args.snapshot && snapshots(ctx).find(s=>s.id===args.snapshot);
  if(args.snapshot && !source)throw Error("所选证据表不在当前文库。");
  const question=tidy(args.question) || source?.question;
  if(!question)throw Error("请填写研究问题。");
  const scope=args.scope ?? (args.collectionKey!=null || submitted?"collection":"library");
  const frequency=args.frequency || "manual",actionMode=args.actionMode || "notify",notify=args.notify || "badge";
  if(!Object.hasOwn(periods,frequency) || !["notify","compare"].includes(actionMode) ||
     !["library","collection"].includes(scope) || !["badge","silent"].includes(notify))
    throw Error("请选择范围、频率、执行方式和通知方式。");
  const id=tidy(args.arxiv) && S.parseArxiv(args.arxiv);
  let collectionKey;
  if(scope==="collection"){
    if(args.collectionKey!=null)collectionKey=tidy(args.collectionKey);
    else{
      const collection=submitted===undefined?S.selectedCollection(ctx.win):submitted;
      if(collection?.libraryID===lib(ctx))collectionKey=collection.key;
    }
    if(!collectionKey)throw Error("请明确选择一个分类。");
  }
  const rule={id:uid(),libraryID:lib(ctx),question,scope,collectionKey,
    frequency,keywords:tidy(args.keywords),actionMode,notify,arxiv:id || null,remoteVersion:split(id).version,
    project:source?.project,snapshot:source?.id,created:now(),updates:[],seen:{},paused:false};
  rule.scopeName=folder(rule)?.name || Zotero.Libraries.get(rule.libraryID).name;
  const baseline=await scan(rule,signal);
  if(signal?.aborted)throw Error("订阅已取消。");
  folder(rule);
  const result=diff(rule,baseline);
  rule.seen=result.seen;
  rule.baseline=result.changes.length;
  rule.next=next(rule);
  rules().unshift(rule);
  save();
  return rule;
}
async function operation(ctx,rule,fn,external){
  if(active.has(rule.id))throw Error("此订阅正在处理。");
  const control=controllerFor(ctx);
  if(external?.aborted)throw Error("检查已停止。");
  const abort=()=>control.abort();
  external?.addEventListener("abort",abort,{once:true});
  const task={control};
  active.set(rule.id,task);
  changed();
  try{
    guard(rule,control.signal);
    return await fn(control.signal);
  }finally{
    external?.removeEventListener("abort",abort);
    if(active.get(rule.id)===task)active.delete(rule.id);
    save();
  }
}
// Match individual versions even when either poll grouped unrelated papers.
// Notification identity and skip/read decisions stay with the original row.
// Only newly available local sources belong to this poll's comparison.
function reconcile(rule,changes){
  const announcements=new Map();
  for(const entry of rule.updates){
    entry.changes.forEach((change,index)=>{
      if(change.type==="arXiv 新版")announcements.set(change.arxiv,{entry,index});
    });
  }
  const batches=new Map();
  let fresh;
  for(const change of changes){
    const prior=change.key && announcements.get(change.arxiv);
    let entry;
    if(prior){
      ({entry}=prior);
      entry.changes[prior.index]=change;
      if(entry.after){
        entry.before=entry.after;
        delete entry.after;
        entry.state="已导入新版";
      }
    }else{
      if(!fresh){
        fresh={id:uid(),at:rule.last,changes:[],unread:true,state:"待查看",before:rule.snapshot};
        rule.updates.unshift(fresh);
      }
      entry=fresh;
      entry.changes.push(change);
    }
    if(!batches.has(entry))batches.set(entry,[]);
    if(change.key)batches.get(entry).push(change);
  }
  return {entry:fresh || batches.keys().next().value,batches};
}
async function compare(ctx,rule,batches,signal){
  const entries=Array.from(batches.keys());
  const changes=Array.from(batches.values()).flat();
  const items=changes.map(({key,attachmentKey})=>({key,attachmentKey}));
  if(!items.length)throw Error("远程版本尚无本地附件，请先导入该版文献。");
  for(const entry of entries){
    entry.state="比较中";
    entry.before=rule.snapshot;
    delete entry.error;
  }
  save();
  try{
    // Commit the notification and intent before dispatching a paid request.
    // An interrupted job is manually recoverable, never replayed on startup.
    await S.store.flush();
    guard(rule,signal);
    const result=await S.evidence.run(ctx,rule,{question:rule.question,project:rule.project,
      baseSnapshot:rule.snapshot,items,incremental:true,signal,
      checkSource({item,key,attachmentKey},modified){
        const collection=folder(rule);
        if(!item || item.deleted || collection && item.inCollection && !item.inCollection(collection.id))
          throw Error("条目已移除或离开订阅分类，已停止比较。");
        const saved=changes.find(row=>row.key===key);
        if(!saved || saved.modified && (saved.attachmentKey!==attachmentKey || saved.modified!==modified))
          throw Error("订阅附件已变化，请重新检查更新。");
      },
      onProgress:phase=>{
        for(const entry of entries)entry.progress=phase;
        changed();
      }});
    guard(rule,signal);
    for(const entry of entries){
      entry.after=result.id;
      entry.state="已生成对照";
    }
    rule.project=result.project;
    rule.snapshot=result.id;
    return entries[0];
  }catch(e){
    for(const entry of entries){
      entry.state="比较未完成";
      entry.error=e.message || String(e);
    }
    throw e;
  }finally{for(const entry of entries)delete entry.progress;}
}
async function check(ctx,id,external){
  const rule=requireRule(ctx,id);
  return operation(ctx,rule,async signal=>{
    try{
      const latest=await scan(rule,signal);
      guard(rule,signal);
      const {seen,changes}=diff(rule,latest);
      const base=split(rule.arxiv || "").base;
      let remoteVersion=Math.max(rule.remoteVersion,latest.get("arxiv:"+base)?.version || 0);
      delete rule.error;
      if(base){
        try{
          const remote=await S.arxiv.record(ctx.win,base,signal);
          const {version}=split(remote.id);
          if(version>remoteVersion){
            changes.push({type:"arXiv 新版",title:remote.title,arxiv:remote.id});
            remoteVersion=version;
          }
        }catch(e){
          guard(rule,signal);
          rule.error="远端未核对 · "+e.message;
        }
      }
      guard(rule,signal);
      rule.remoteVersion=remoteVersion;
      rule.seen=seen;
      rule.last=now();
      if(!changes.length)return null;
      const {entry,batches}=reconcile(rule,changes);
      save();
      if(rule.actionMode==="compare"){
        for(const [notice,local] of batches)if(notice.skipped || !local.length)batches.delete(notice);
        if(batches.size)await compare(ctx,rule,batches,signal);
      }
      return entry;
    }catch(e){
      if(!signal.aborted)rule.error=e.message;
      throw e;
    }finally{rule.next=next(rule);}
  },external);
}
function control(ctx,id,action){
  const rule=requireRule(ctx,id);
  if(action==="pause" || action==="remove")active.get(id)?.control.abort();
  if(action==="remove")rules().splice(rules().indexOf(rule),1);
  else if(action==="pause")rule.paused=true;
  else if(action==="resume")rule.paused=false;
  else throw Error("未知的订阅操作。");
  save();
  return {id,action};
}
async function due(win){
  const cycle=generation;
  for(const rule of [...rules()]){
    if(cycle!==generation)break;
    if(!rule.next || rule.next>now() || rule.paused || active.has(rule.id))continue;
    const ctx={win:win || availableWindow(),libraryID:rule.libraryID,key:"library:"+rule.libraryID};
    try{await check(ctx,rule.id);}
    catch(e){if(!rule.error && !rule.paused && rules().includes(rule))Zotero.logError(e);}
  }
}
function start(win){
  if(started)return;
  started=true;
  for(const rule of rules()){
    for(const entry of rule.updates){
      if(!active.has(rule.id) && entry.state==="比较中"){
        entry.state="比较中断";
        entry.error="上轮请求结果未知，请先检查已有证据表，再决定是否重新比较。";
        delete entry.progress;
        save();
      }
    }
  }
  timer=setInterval(()=>due().catch(e=>Zotero.logError(e)),60000);
  due(win).catch(e=>Zotero.logError(e));
}
function stop(){
  if(timer!==null){clearInterval(timer);timer=null;}
  started=false;
  generation++;
  for(const task of active.values())task.control.abort();
  active.clear();
}
function questions(ctx,collection){
  return [
    ...snapshots(ctx).map(s=>({question:s.question,snapshot:s.id,label:"证据表 · "+s.question+" · "+format(s.created)})),
    ...S.focus.questions(lib(ctx)).map(m=>({question:m.question,label:"阅读断点 · "+m.question+" · "+m.title})),
    ...S.memory.questions(ctx,collection).map(m=>({question:m.text,label:"研究记忆 · "+m.text}))
  ];
}
function summary(r){
  const {seen,updates,...fields}=r;
  return {...fields,tracked:Object.keys(seen).length,updates:updates.map(({id,state,changes,at,unread,after,error,before})=>
    ({id,state,at,unread,after,before,error,count:changes.length}))};
}
async function invoke(ctx,session,args,workspace={}){
  const {action,id,entry}=args;
  if(action==="list")return {rules:list(ctx).map(summary),questions:questions(ctx,workspace.collection)};
  if(action==="create")return summary(await create(ctx,args,workspace.signal,
    Object.hasOwn(workspace,"collection")?workspace.collection ?? null:undefined));
  if(["pause","resume","remove"].includes(action))return control(ctx,id,action);
  const rule=requireRule(ctx,id);
  if(action==="check"){
    const update=await check(ctx,id,workspace.signal);
    return {rule:summary(rule),update};
  }
  const record=rule.updates.find(u=>u.id===entry);
  if(!record)throw Error("请从更新历史选择一条记录。");
  if(action==="read")return record;
  if(action==="compare"){
    if(record.after)return record;
    const batch=new Map([[record,record.changes.filter(change=>change.key)]]);
    return operation(ctx,rule,signal=>compare(ctx,rule,batch,signal),workspace.signal);
  }
  if(action==="preview"){
    if(!record.after)throw Error("请先比较新证据。");
    S.lab.open(ctx,"notes",{snapshot:record.after});
    return {pending:true,snapshot:record.after};
  }
  if(action==="skip" || action==="seen"){
    record.skipped=action==="skip";
    record.unread=false;
    save();
    return {entry,skipped:record.skipped};
  }
  throw Error("订阅操作无效。");
}
const str={type:"string"};
const tool={name:"watch",description:"持续研究。list 查研究问题及订阅，create 从 question 或 snapshot 建立本地基线。默认使用提交时的分类，指定 collectionKey 可改选分类；没有分类时使用文库。明确要求全库时传 scope=library。keywords 匹配标题、摘要或标签，逗号分隔，留空为全部。默认仅手查和通知。用户要求自动比较时用 actionMode=compare，联网跟踪指定版本传 arxiv。id 指订阅，entry 指更新。compare 用对话模型，preview 打开指定笔记的更新预览，绝不自动改写。",
  inputSchema:{type:"object",properties:{
    action:{type:"string",enum:["list","create","check","pause","resume","remove","read","compare","preview","skip","seen"]},
    question:str,snapshot:str,id:str,entry:str,keywords:str,arxiv:str,collectionKey:str,
    scope:{type:"string",enum:["library","collection"]},frequency:{type:"string",enum:Object.keys(periods)},
    notify:{type:"string",enum:["badge","silent"]},actionMode:{type:"string",enum:["notify","compare"]}
  },required:["action"],additionalProperties:false}};
function mount({ctx,root,el,button,options={}}){
  const row=(...nodes)=>{const node=el("div","zs-lab-row");node.append(...nodes);return node;};
  const text=(tag,value)=>el(tag,"",value);
  function picker(label,choices){
    const out=el("select");
    out.setAttribute("aria-label",label);
    choices.forEach(([value,name])=>{const option=text("option",name);option.value=value;out.append(option);});
    return out;
  }
  const cached=questions(ctx);
  const source=picker("研究问题",[["","手动填写问题"],...cached.map((p,i)=>[String(i),p.label])]);
  const question=el("textarea"),keywords=el("input"),arxiv=el("input");
  const current=S.selectedCollection(ctx.win),scopes=[];
  if(current?.libraryID===lib(ctx))scopes.push(["collection","分类 · "+current.name]);
  scopes.push(["library","文库 · "+Zotero.Libraries.get(lib(ctx)).name]);
  const range=picker("文献范围",scopes);
  const period=picker("频率",[["manual","手动检查"],["daily","每天"],["weekly","每周"]]);
  const mode=picker("后续步骤",[["notify","只提示变化"],["compare","自动比较新证据（调用模型）"]]);
  const notification=picker("提醒方式",[["badge","侧栏角标"],["silent","仅记录"]]);
  for(const [node,hint] of [[question,"想持续了解的问题"],[keywords,"匹配词，用逗号分隔，留空为全部"],[arxiv,"可选 · 联网跟踪一个 arXiv ID"]]){
    node.placeholder=hint;node.setAttribute("aria-label",hint);node.style.width="100%";
  }
  source.onchange=()=>{question.value=cached[source.value]?.question || "";};
  const initial=cached.findIndex(s=>options.snapshot && s.snapshot===options.snapshot);
  if(initial>=0){source.value=String(initial);source.onchange();}
  else question.value=options.question || "";
  const add=button("建立订阅",async()=>{
    add.disabled=true;
    add.textContent="正在建立本地基线…";
    try{
      await create(ctx,{question:question.value,snapshot:cached[source.value]?.snapshot,scope:range.value,
        collectionKey:current?.key,keywords:keywords.value,frequency:period.value,actionMode:mode.value,
        notify:notification.value,arxiv:arxiv.value});
      form.open=false;
      refresh();
    }finally{add.disabled=false;add.textContent="建立订阅";}
  });
  const form=el("details"),feed=el("div");
  form.open=!!options.snapshot || !list(ctx).length;
  form.append(text("summary","新建持续研究订阅"),source,question,keywords,row(range,period),row(mode,notification),arxiv,
    text("small","先记录当前范围，后续只处理新增或更新的文献。联网检查仅查版本，笔记须预览后写入。"),row(add));
  root.append(form,feed);
  const expanded=new Set();
  let signature;
  function refresh(){
    const all=list(ctx);
    const token=JSON.stringify(all.map(r=>[summary(r),active.has(r.id),r.updates.map(u=>[u.progress,u.skipped])]));
    if(token===signature)return;
    signature=token;
    feed.replaceChildren();
    for(const rule of all){
      const {id}=rule;
      const action=(name,entry)=>invoke(ctx,null,{action:name,id,entry});
      const card=el("div","zs-lab-card"),busy=active.has(id);
      card.style.marginBlock="8px";
      card.append(text("strong",rule.question),
        text("div",[rule.scopeName,rule.keywords || "全部条目",rule.arxiv,rule.actionMode==="compare"?"自动比较":"仅提醒",
          rule.notify==="badge"?"角标":"静默",({daily:"每日",weekly:"每周",manual:"手动"})[rule.frequency]].filter(Boolean).join(" · ")),
        text("small",[rule.baseline+" 篇基线",rule.last && "上次 "+format(rule.last),
          rule.paused?"已暂停":busy?"检查中":rule.next && "下次 "+format(rule.next)].filter(Boolean).join(" · ")));
      if(rule.error)card.append(text("div",rule.error));
      const usage=S.usage?.describe(rule.usage);
      if(usage)card.append(text("div","比较用量 · "+usage.badge+" tokens"));
      const controls=row();
      if(!rule.paused && !busy)controls.append(button("立即检查",()=>action("check")));
      controls.append(button(rule.paused?"恢复":"暂停",()=>action(rule.paused?"resume":"pause")),
        button("删除",()=>controls.replaceChildren(button("确认删除订阅",()=>action("remove")),
          button("取消",()=>{signature=null;refresh();}))));
      card.append(controls);
      for(const update of rule.updates){
        const {id:entry,changes,after,before}=update;
        const detail=el("details");
        detail.open=expanded.has(entry);
        detail.ontoggle=()=>{if(detail.open)expanded.add(entry);else expanded.delete(entry);};
        detail.append(text("summary",(update.unread?"● ":"")+format(update.at)+" · "+changes.length+" 项 · "+
          (update.progress || (update.skipped?"已跳过":update.state))));
        if(update.error)detail.append(text("div",update.error));
        for(const change of changes)detail.append(text("div",[change.type,change.arxiv,change.title].filter(Boolean).join(" · ")));
        for(const [label,snapshot] of [["上轮",before],["本轮",after]]){
          const report=snapshot && snapshots(ctx).find(r=>r.id===snapshot);
          if(!report)continue;
          detail.append(text("p",label+"判断　"+(report.comparison || "暂无综合结论")),
            button("查看"+label+"证据",()=>S.lab.open(ctx,"evidence",{snapshot})));
        }
        if(after)detail.append(button("更新笔记预览",()=>action("preview",entry)));
        else if(!busy && !rule.paused && changes.some(c=>c.key))detail.append(button("比较新证据（调用模型）",()=>action("compare",entry)));
        if(update.unread || update.skipped)detail.append(button("已读",()=>action("seen",entry)));
        if(!update.skipped)detail.append(button("跳过",()=>action("skip",entry)));
        card.append(detail);
      }
      feed.append(card);
    }
  }
  refresh();
  const unsubscribe=subscribe(refresh);
  return {refresh,destroy(){unsubscribe();}};
}
S.watch={start,stop,create,check,list,invoke,due,subscribe};
S.lab.register({id:"watch",title:"持续研究",icon:"watch",badge,mount,invoke,tools:[tool]});
})(Scholar);
