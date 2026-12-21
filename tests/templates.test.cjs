const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");

function fixture(){
  let n=0;
  const storage=[],sessions=[],calls=[],plans=new Map();
  const Zotero={getMainWindow:()=>({AbortController}),
    Utilities:{randomString:()=>"generated"+(++n)},
    Items:{getByLibraryAndKey:(libraryID,key)=>({libraryID,key,getField:()=>"paper "+key})}
  };
  const S={core:require("./core.cjs"),store:{plans:()=>plans,templates:()=>storage,touch(){},allSessions:()=>sessions},refreshStudySessions(){},
    config:()=>({apiKey:"fake-token",baseURL:"https://example.test/",model:"test"}),
    toolLabels:{},targets:ctx=>[{key:ctx.key}],
    researchTurn:(ctx,source,selected)=>({
      tools:[{name:"read"},{name:"ls"}],description:"Test",refs:new Map(),
      async invoke(name,args){
        calls.push({name,args,selected});
        return {text:"body "+selected[0].key,total:1};
      }
    }),
    agentRuntime:{async run(opts){
      calls.push({name:"agent",prompt:opts.messages.at(-1).content});
      return "总结完成";
    }}
  };
  for(const src of ["agents","events","tasks","plans","templates","template-ui","plan-tools"])
    new Function("Scholar","Zotero",fs.readFileSync("plugin/src/"+src+".js","utf8"))(S,Zotero);
  const ctx={libraryID:1,key:"ITEM0001",win:{AbortController}};
  const session={id:"s",messages:[],backend:"chat"};
  require("./operation-store.cjs")(S,ctx);
  sessions.push(session);
  return {S,T:S.templates,storage,calls,ctx,session};
}
const setup=()=>({title:"总结资料",phases:[
  {id:"a",title:"读取题录",executor:"tool",tool:"read"},
  {id:"b",title:"摘要",executor:"agent",instruction:"简短",dependsOn:["a"]}
]});

test("X01 template snapshots carry definitions but no borrowed attachment, credential or execution",async()=>{
  const {T,ctx,session,calls,storage}=fixture();
  const t=setup();
  Object.assign(t.phases[0],{state:"done",summary:"private text",instruction:"fake-token",remoteId:"prior",permission:"write",target:"OLDITEM1"});
  const saved=T.save(t);
  assert.doesNotMatch(JSON.stringify(storage),/private text|fake-token|prior|OLDITEM1|write/);
  const opts={template:saved.id,instructions:"只在本轮生效",requestId:"ui1"};
  const first=await T.create(ctx,session,opts);
  const copy=await T.create(ctx,session,opts);
  assert.equal(first.job,copy.job);
  await first.done;
  assert.equal(session.messages[0].study.status,"已完成");
  assert.equal(calls.length,2);
  assert.equal(calls[0].args.path,"papers/ITEM0001/meta.json");
  assert.match(calls[1].prompt,/只在本轮生效/);
  const draft=T.fromTask(session,session.messages[0]);
  assert.doesNotMatch(JSON.stringify(draft),/ITEM0001|body|只在本轮生效|fake-token/);
  const another=T.save(draft);
  ctx.key="ITEM0002";
  await (await T.create(ctx,session,{template:another.id})).done;
  assert.equal(calls[2].args.path,"papers/ITEM0002/meta.json");
  assert.doesNotMatch(calls[3].prompt,/ITEM0001|只在本轮生效/);
  assert.match(calls[3].prompt,/ITEM0002/);
});
test("X02 existing task resumes its snapshot after template update or deletion",async()=>{
  const {S,T,ctx,session,calls}=fixture();
  const base=setup();
  base.phases.unshift({id:"check",executor:"user",title:"核实"});
  base.phases[1].dependsOn=["check"];
  const saved=T.save(base);
  await (await T.create(ctx,session,{template:saved.id})).done;
  const m=session.messages[0];
  assert.equal(m.study.status,"待确认");
  saved.phases[1].tool="ls";
  const updated=T.save(saved);
  assert.equal(updated.version,2);
  assert.throws(()=>T.save(saved),/更新/);
  assert.equal(m.study.templateSnapshot.version,1);
  assert.equal(m.study.templateSnapshot.phases[1].tool,"read");
  T.remove(updated);
  ctx.key="ITEM0002";
  S.plans.edit(session,m,S.plans.get(session,m).version,{action:"complete",id:"step1"});
  await T.resume(ctx,session,m).done;
  assert.equal(m.study.status,"已完成");
  assert.equal(calls[0].name,"read");
  assert.equal(calls[0].args.path,"papers/ITEM0001/meta.json");
});
test("X02 missing tool stops the dependent step, editing plan recovers",async()=>{
  const {S,T,ctx,session,calls}=fixture();
  const base=setup();
  base.phases[0].tool="grep";base.phases[0].instruction="关键词";
  const saved=T.save(base);
  await (await T.create(ctx,session,{template:saved.id})).done;
  const m=session.messages[0];
  assert.match(m.study.error,/grep/);
  assert.deepEqual(S.plans.get(session,m).phases.map(p=>p.state),["waiting","pending"]);
  assert.equal(calls.length,0);
  S.plans.edit(session,m,S.plans.get(session,m).version,{action:"update",id:"step1",tool:"read"});
  await T.resume(ctx,session,m).done;
  assert.equal(m.study.status,"已完成");
  assert.equal(calls.length,2);
});
test("custom phases are validated and execute in dependency order",async()=>{
  const {T,ctx,session,calls}=fixture();
  const t=setup();t.phases[0].dependsOn=["b"];
  assert.throws(()=>T.save(t),/循环/);
  t.phases[0].dependsOn=["missing"];
  assert.throws(()=>T.save(t),/不存在/);
  const reversed=setup();
  reversed.phases.reverse();
  const saved=T.save(reversed);
  await (await T.create(ctx,session,{template:saved.id})).done;
  assert.deepEqual(calls.map(c=>c.name),["read","agent"]);
});
test("pause does not commit late agent response and second resume joins the same run",async()=>{
  const {S,T,ctx,session}=fixture();
  const task=T.save({title:"审稿",phases:[{id:"one",executor:"agent",title:"核对"}]});
  let complete;
  S.agentRuntime.run=()=>new Promise(resolve=>{complete=resolve;});
  const receipt=await T.create(ctx,session,{template:task.id});
  const m=session.messages[0];
  assert.ok(T.active(m));
  assert.ok(T.busy(session.id));
  T.stop(session,m,"pause");
  complete("迟到答复");await receipt.done;
  assert.equal(m.study.status,"已暂停");
  assert.equal(S.plans.get(session,m).phases[0].state,"waiting");
  assert.ok(!T.active(m));
  const resumed=T.resume(ctx,session,m);
  assert.equal(resumed.done,T.resume(ctx,session,m).done);
  complete("最新答复");await resumed.done;
  assert.equal(m.study.phaseResults.step1,"最新答复");
  assert.doesNotMatch(JSON.stringify(session),/迟到答复/);
});
test("X02 task snapshot and plan survive restart using real store even if the template has changed",async()=>{
  const {S,T,ctx,calls}=fixture();
  let data;
  const io={async exists(){return !!data;},async readUTF8(){return data;},async writeUTF8(_,d){data=d;}};
  new Function("Scholar","IOUtils",fs.readFileSync("plugin/src/store.js","utf8"))(S,io);
  await S.store.init("store");
  const t=setup();
  t.phases[0].executor="user";
  const saved=T.save(t),s=S.store.compose(ctx.key,"chat");
  const {job,done}=await T.create(ctx,s,{template:saved.id,requestId:"req1"});
  await done;
  const replacement=setup();
  const changed=T.save({...saved,phases:replacement.phases});
  assert.equal(changed.version,2);
  await S.store.flush();
  await S.store.init("store");
  const loaded=S.store.allSessions()[0],m=loaded.messages[0];
  const p=S.plans.get(loaded,m);
  assert.equal(p.templateVersion,1);
  assert.equal(p.id,job);
  assert.equal(p.phases[0].executor,"user");
  assert.equal(p.phases[0].state,"waiting");
  assert.equal(T.list()[0].version,2);
  assert.equal((await T.create(ctx,loaded,{template:saved.id,requestId:"req1"})).reused,true);
  S.plans.edit(loaded,m,p.version,{action:"complete",id:"step1"});
  await S.plans.control(ctx,loaded,m,"resume").done;
  assert.equal(m.study.status,"已完成");
  assert.equal(calls[0].name,"agent");
  assert.equal(p.runs.length,2);
  assert.deepEqual(p.runs.map(run=>run.status),["待确认","已完成"]);
  assert.equal(S.store.allSessions().length,1);
  await S.store.flush();
});

test("a saved translation calls the native workflow once with the new paper and no old attachment keys",async()=>{
  const {S,T,ctx,session}=fixture();
  const old={study:{kind:"full",id:"OLDID",parent:"OLDPAPER",result:"OLDKEY01",arxiv:"2310.09971v4",
    instructions:"do not copy",mode:"tex"}};
  session.messages.push(old);
  S.plans.init(session,old);
  const t=T.save(T.fromTask(session,old));
  assert.equal(t.phases[0].tool,"paper.translate");
  assert.doesNotMatch(JSON.stringify(t),/OLD|2310|do not copy/);
  let started=0;
  S.plans.create=async(c,s,opts)=>{
    assert.equal(opts.template,"paper.translate");
    assert.deepEqual(opts.target,{paperKey:"ITEM0001"});
    started++;
    s.messages.push({study:{id:"child",status:"已完成",kind:"full",title:"NEW"}});
    return {job:"child",background:true};
  };
  S.studyJob=()=>null;
  const trigger=()=>T.create(ctx,session,{template:t.id,requestId:"req2"});
  const [{done}]=await Promise.all([trigger(),trigger()]);
  await done;
  assert.equal(started,1);
  assert.equal(session.messages[1].study.status,"已完成");
});

test("model and UI manage the same versioned templates and run through the same plan tool",async()=>{
  const {S,T,ctx,session,calls}=fixture();
  const scope={ctx,session};
  const templates=args=>S.agents.delegate("template",scope,args);
  const saved=await templates({action:"save",...setup()});
  assert.deepEqual(T.list(),[saved]);
  const result=await S.agents.delegate("task_create",scope,{requestId:"first",template:saved.id,target:{paperKey:"ITEM0012"}});
  assert.ok(result.job);
  assert.ok(!Object.hasOwn(result,"done"));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(session.messages[0].study.status,"已完成");
  assert.equal(calls[0].args.path,"papers/ITEM0012/meta.json");
  const copy=await templates({action:"copyPlan",title:"阅读副本",job:result.job});
  assert.equal(copy.title,"阅读副本");
  assert.doesNotMatch(JSON.stringify(copy),/ITEM0012/);
  assert.equal(templates({action:"list"}).templates.length,2);
  assert.equal(templates({action:"remove",id:copy.id,version:copy.version}).removed,true);
  assert.equal(T.list().length,1);
});

test("template editor creates, runs and removes a reusable plan from the sidebar",async()=>{
  const {S,T,ctx,session,calls}=fixture();
  class Element{
    constructor(tag,text=""){this.tag=tag;this.textContent=text;this.children=[];}
    append(...args){
      for(const n of args)if(n instanceof Element){this.children.push(n);n.parent=this;}
    }
    prepend(n){this.children.unshift(n);n.parent=this;}
    before(n){this.parent.children.splice(this.parent.children.indexOf(this),0,n);n.parent=this.parent;}
    replaceChildren(...args){this.children=[];this.append(...args);}
    remove(){this.parent.children.splice(this.parent.children.indexOf(this),1);}
    setAttribute(name,value){this[name]=value;}
    focus(){}
    all(){return [this,...this.children.flatMap(node=>node.all())];}
    querySelector(sel){return this.all().find(n=>n.className?.split(" ").some(k=>"."+k===sel));}
  }
  S.el=(_,tag,text)=>new Element(tag,text);
  S.icon=()=>new Element("svg");
  const root=ctx.root=new Element("aside"),composer=new Element("section");
  composer.className="zs-composer";
  root.append(composer);
  const click=async text=>{
    const b=root.all().find(n=>n.tag==="button" && n.textContent===text);
    assert.ok(b,"button "+text);
    await b.onclick();
    const error=root.all().find(n=>n.role==="alert");
    assert.ok(!error?.textContent,error?.textContent);
  };
  const edit=(name,value)=>{
    const node=root.all().find(n=>n["aria-label"]===name);
    assert.ok(node);
    node.value=value;
    node.oninput?.();
  };
  S.templateUI.open(ctx,session);
  assert.equal(root.children.at(-1),composer);
  await click("新建模板");
  edit("模板名称","工作流 A");
  await click("保存");
  assert.equal(T.list()[0].title,"工作流 A");
  await click("使用");
  edit("本次要求（不写入模板）","检查附录");
  await click("创建任务");
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(root.children.length,1);
  assert.equal(session.messages[0].study.status,"已完成");
  assert.match(calls.at(-1).prompt,/检查附录/);
  assert.doesNotMatch(JSON.stringify(T.list()),/检查附录/);
  S.templateUI.open(ctx,session);
  await click("编辑");
  await click("删除");
  assert.equal(T.list().length,1);
  await click("确认删除");
  assert.equal(T.list().length,0);
});

test("native steps keep their positions and dependencies while discarding runtime authority",async()=>{
  const {S,T,ctx,session}=fixture();
  const msg={study:{kind:"full",mode:"tex",library:1,parent:"OLDPAPER",id:"T"}};
  session.messages.push(msg);
  const plan=S.plans.init(session,msg);
  S.plans.edit(session,msg,plan.version,{action:"add",id:"q1",title:"查找术语",executor:"tool",tool:"grep",
    instruction:"rollout",after:"translate",dependsOn:["translate"]});
  S.plans.edit(session,msg,plan.version,{action:"add",id:"q2",title:"核对",executor:"user",parentId:"review",dependsOn:["q1"]});
  const appended=plan.phases.find(p=>p.id==="q1");
  Object.assign(appended,{status:"done",state:"done",proof:"no",authorization:"OLD",credential:"private"});
  const saved=T.save(T.fromTask(session,msg));
  assert.equal(saved.phases.length,1);
  const [first,second]=saved.phases[0].overlay.phases;
  assert.equal(first.anchor,"compile");
  assert.equal(first.tool,"grep");
  assert.equal(first.instruction,"rollout");
  assert.deepEqual(first.dependsOn,["translate"]);
  assert.equal(second.anchor,"repair");
  assert.equal(second.parentId,"review");
  assert.deepEqual(second.dependsOn,[first.id]);
  assert.doesNotMatch(JSON.stringify(saved),/OLD|private|state|proof|credential/);
  S.plans.create=async(c,s,opts)=>{
    assert.equal(opts.template,"paper.translate");
    assert.deepEqual(opts.overlay,saved.phases[0].overlay);
    s.messages.push({study:{id:"child",kind:"full",status:"已完成"}});
    return {job:"child",background:true};
  };
  S.studyJob=()=>null;
  await (await T.create(ctx,session,{template:saved.id})).done;
  assert.equal(session.messages[1].study.status,"已完成");
  first.tool="paper.translate";
  assert.throws(()=>T.save(saved),/不能嵌套/);
  first.tool="ls";
  first.id="compile";
  assert.throws(()=>T.save(saved),/编号无效/);
  assert.equal(T.list()[0].phases[0].overlay.phases[0].tool,"grep");
});

test("copying a native plan restores its added tool between translate and compile, only once",async()=>{
  const {S,T,ctx,session,calls}=fixture();
  const old={study:{id:"source",kind:"full",mode:"tex",library:1,parent:"FIRSTDOC"}};
  session.messages.push(old);
  const original=S.plans.init(session,old);
  S.plans.edit(session,old,original.version,{action:"add",id:"reviewer",title:"读取当前题录",
    executor:"tool",tool:"read",after:"translate",dependsOn:["translate"]});
  const template=T.save(T.fromTask(session,old));
  S.studyJob=()=>null;
  S.agents.registerTools("reader",[{name:"translation_start"}],async(_,scope,args)=>{
    const m={study:{id:"next",kind:"full",mode:"tex",library:1,parent:args.paperKey,title:"New paper"}};
    session.messages.push(m);
    S.plans.overlay(session,m,scope.ctx.planOverlay.phases);
    const plan=S.plans.get(session,m);
    const phases=plan.phases.map(p=>p.id);
    assert.ok(phases.indexOf("extra1")===phases.indexOf("translate")+1);
    assert.ok(phases.indexOf("compile")===phases.indexOf("extra1")+1);
    const job={message:m,ctx:{parent:{libraryID:1,key:args.paperKey}},win:ctx.win,thread:session,signal:new AbortController().signal};
    await S.plans.boundary(job,"translate");
    assert.equal(calls.length,0);
    plan.phases.find(p=>p.id==="translate").state="done";
    await S.plans.boundary(job,"compile");
    await S.plans.boundary(job,"end");
    m.study.status="已完成";
    return {job:m.study.id};
  });
  const receipt=await S.plans.create(ctx,session,{template:template.id,target:{paperKey:"NEXTDOC1"}});
  const result=await receipt.done;
  assert.equal(result.error,undefined);
  assert.deepEqual(calls.map(c=>c.args.path),["papers/NEXTDOC1/meta.json"]);
});

test("O2 a failed template acceptance dispatches nothing, retries use one original snapshot",async()=>{
  const {S,T,ctx,session,calls}=fixture();
  const t=T.save(setup()),args={template:t.id,requestId:"accept"};
  const submit=()=>S.plans.create(ctx,session,args);
  S.store.flush=async()=>{throw Error("disk");};
  await assert.rejects(submit(),/disk/);
  assert.equal(session.messages.length,0);
  assert.equal(S.store.plans().size,0);
  assert.equal(calls.length,0);
  let release;
  S.store.flush=()=>new Promise(resolve=>release=resolve);
  const one=submit(),two=submit();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.length,0);
  release();
  const [a,b]=await Promise.all([one,two]);
  assert.equal(a.operationId,b.operationId);
  assert.equal(b.reused,true);
  await a.done;
  T.save({...t,title:"update"});
  assert.equal((await submit()).job,a.job);
  await assert.rejects(S.plans.create(ctx,session,{...args,version:2}),/不同/);
  ctx.key="ITEM0002";
  await assert.rejects(submit(),/不同/);
  assert.equal(calls.length,2);
});

function linkedTemplate(){
  const {S,T,ctx,session}=fixture();
  const requests=[];
  let commit;
  const project={sessions:[session]};
  Object.assign(S.store,{
    onCommit(fn){commit=fn;return ()=>{commit=null;};},
    liveProject:()=>project,entries:()=>[[ctx.key,project]]
  });
  const child={study:{id:"translation",title:"译文",kind:"full",status:"待采用"}};
  S.documents={accepted(t){
    if(t?.result)return {pdf:{key:t.result},ref:{taskId:t.id,version:2,edition:"edition2",attachmentKey:t.result,label:"中文稿 V2"}};
  }};
  const saved=T.save({title:"先翻译再旁注",phases:[
    {id:"translation",title:"翻译入库",executor:"tool",tool:"paper.translate"},
    {id:"metadata",title:"查题录",executor:"tool",tool:"read",dependsOn:["translation"]},
    {id:"notes",title:"全文旁注",executor:"tool",tool:"paper.margin",dependsOn:["metadata"]}
  ]});
  S.plans.create=async(c,s,opts)=>{
    requests.push(opts);
    const m=opts.template==="paper.translate"?child:{study:{id:"notes",title:"旁注",kind:"margin",status:"待确认"}};
    s.messages.push(m);
    return {job:m.study.id,background:true};
  };
  const flush=async()=>{commit?.({full:true});await new Promise(r=>setImmediate(r));};
  return {S,T,ctx,session,requests,child,flush,async run(){
    T.start();
    await (await T.create(ctx,session,{template:saved.id})).done;
    return session.messages[0];
  }};
}
test("translation dependency survives restart, wakes once after unarchive, and feeds exact V2 through a non-PDF step",async()=>{
  const {S,T,session,requests,child,flush,run}=linkedTemplate();
  const m=await run();
  assert.equal(m.study.status,"等待处理",m.study.error);
  assert.equal(requests.length,1);
  T.stopAll();
  session.archived=true;
  child.study.result="VERSION2";
  S.targets=()=>[{key:"OTHERDOC"}];
  T.start();
  await flush();
  assert.equal(requests.length,1);
  session.archived=false;
  await flush();
  await flush();
  assert.equal(m.study.status,"已完成",m.study.error);
  assert.equal(m.study.outputs.step1.attachmentKey,"VERSION2");
  assert.deepEqual(requests.map(r=>r.template),["paper.translate","paper.margin"]);
  assert.deepEqual(requests[1].target,{scope:"all",version:2,job:"translation",attachmentKey:"VERSION2"});
  assert.equal(m.study.awaitingChild,undefined);
});
test("pausing a waiting template prevents a later publication from starting margin until manual resume",async()=>{
  const {S,ctx,session,requests,child,flush,run}=linkedTemplate();
  const m=await run();
  assert.equal(S.plans.control(ctx,session,m,"pause").status,"已暂停");
  child.study.result="VERSION2";
  await flush();
  assert.equal(requests.length,1);
  await S.plans.control(ctx,session,m,"resume").done;
  assert.equal(requests.length,2);
  assert.equal(m.study.status,"已完成",m.study.error);
});
test("a cancelled upstream leaves no dependent task and cannot auto-restart",async()=>{
  const {session,requests,child,flush,run}=linkedTemplate();
  const m=await run();
  child.study.state="cancelled";
  await flush();
  child.study.result="VERSION2";
  await flush();
  assert.equal(requests.length,1);
  assert.equal(session.messages.some(x=>x.study?.kind==="margin"),false);
  assert.equal(m.study.awaitingChild,undefined);
});
