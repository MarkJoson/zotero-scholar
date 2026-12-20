const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");

// The host's actual details elements are exercised in host-smoke. This
// fixture tracks node identity and ordering across asynchronous updates.
function fixture(){
  let copied;
  const doc={defaultView:{setTimeout(){}}};
  class Node{
    constructor(tag,text=""){
      this.tag=tag;this.text=text;this.ownerDocument=doc;
      this.children=[];this.dataset={};
    }
    get firstChild(){return this.children[0] || null;}
    get lastChild(){return this.children.at(-1) || null;}
    get nextSibling(){
      const siblings=this.parentNode.children;
      return siblings[siblings.indexOf(this)+1] || null;
    }
    get textContent(){return this.text+this.children.map(n=>n.textContent).join("");}
    set textContent(text){this.replaceChildren();this.text=text;}
    remove(){
      if(!this.parentNode)return;
      const a=this.parentNode.children;
      a.splice(a.indexOf(this),1);
      this.parentNode=null;
    }
    insertBefore(child,anchor){
      child.remove();
      assert.ok(!anchor || anchor.parentNode===this,"stale insertion point");
      this.children.splice(anchor?this.children.indexOf(anchor):this.children.length,0,child);
      child.parentNode=this;
    }
    replaceWith(next){this.parentNode.insertBefore(next,this);this.remove();}
    replaceChildren(){for(const c of [...this.children])c.remove();this.text="";}
    append(...nodes){for(const n of nodes)this.insertBefore(n,null);}
    expand(){this.open=true;this.ontoggle();}
  }
  const S={el:(_,tag,text)=>new Node(tag,text),icon:()=>new Node("svg"),tasks:{},toolLabels:{bash:"运行命令"}};
  const Zotero={Utilities:{Internal:{copyTextToClipboard(text){copied=text;}}}};
  for(const script of ["ui","study-ui"])
    new Function("Scholar","Zotero",fs.readFileSync("plugin/src/"+script+".js","utf8"))(S,Zotero);
  return {S,box:new Node("div"),clipboard:()=>copied};
}

test("live command, late public text, grouped commands and guidance stay in order",()=>{
  const {S,box,clipboard}=fixture();
  const command={type:"tool",tool:"bash",name:"scholar_bash",args:{command:"cat main.log"},status:"running"};
  const events=[{type:"request",model:"mock",goal:"修复原稿",text:"实际请求",historyCount:3,tools:["scholar_bash"]},command];
  const paint=()=>S.renderTimeline(box,events);
  paint();
  const [request,,first]=box.children;
  assert.match(box.textContent,/模型请求 · mock.*运行命令 · cat main.log进行中/);
  request.expand();first.expand();
  assert.match(request.textContent,/修复原稿.*实际请求.*历史消息.*3 条.*声明的工具.*scholar_bash/);
  assert.match(first.textContent,/scholar_bash/);
  const input=request.lastChild.children[1];
  input.firstChild.lastChild.onclick();
  assert.equal(clipboard(),"实际请求");
  events.splice(1,0,{type:"text",text:"我先检查日志。"});
  Object.assign(command,{status:"completed",result:{stdout:"first\nsecond",exitCode:0}});
  paint();
  assert.equal(box.children[3],first);
  assert.equal(first.open,true);
  assert.match(first.textContent,/已完成.*first\nsecond/s);
  const another={type:"tool",tool:"bash",status:"running",args:{command:"kpsewhich bbm10.tfm"}};
  events.push(another,{type:"guidance",guideId:1,text:"保留原稿"},{type:"tool",tool:"bash",status:"stopped"});
  paint();
  const group=box.children[3];
  assert.ok(group.open);
  assert.equal(group.lastChild.firstChild,first);
  assert.match(group.firstChild.textContent,/2 次进行中/);
  Object.assign(another,{status:"error",summary:"未找到字体"});
  paint();
  assert.equal(group.dataset.status,"error");
  assert.match(box.textContent,/未找到字体.*保留原稿.*已停止/);
  assert.equal(request.lastChild.children[1],input);
  events.splice(3,0,{type:"text",text:"现在查询字体。"});
  paint();
  assert.equal(box.children[3],first);
  assert.equal(first.open,true);
  assert.match(box.textContent,/现在查询字体。运行命令 · kpsewhich bbm10.tfm失败/);
  S.renderSteps(box,[{text:"历史步骤"}]);
  assert.equal(box.textContent,"历史步骤");
});

test("study results interleave subprocesses and agent turns without replaying legacy steps",()=>{
  const {S,box}=fixture();
  const info={
    timeline:[{type:"tool",tool:"xelatex",at:1,status:"running",args:{command:"xelatex main.tex"}}],
    activity:[]
  };
  S.renderStudyTimeline(box,info);
  assert.match(box.textContent,/xelatex main.tex进行中/);
  info.timeline[0].status="error";
  info.timeline.push({type:"progress",text:"恢复翻译",at:6});
  info.activity.push({
    timeline:[{type:"request",model:"mock",at:2},{type:"text",text:"检查字体",at:3},
      {type:"tool",tool:"read",status:"completed",at:3,endedAt:5}],
    steps:[{text:"旧日志"}],trace:["旧记录"],text:"修复成功"
  });
  info.diagnostic={error:"编译失败",compiler:{stderr:"<title>\nmissing font",exitCode:1,logs:["main.log"]}};
  S.renderStudyTimeline(box,info);
  assert.match(box.textContent,/失败.*模型请求.*检查字体.*读取文件.*修复成功恢复翻译.*查看诊断详情/);
  assert.doesNotMatch(box.textContent,/旧日志|旧记录/);
  const diagnostic=box.children.at(-2);
  diagnostic.expand();
  assert.match(diagnostic.textContent,/<title>\nmissing font/);
  assert.match(diagnostic.textContent,/main.log/);
  S.renderStudyTimeline(box,info);
  assert.equal(diagnostic.open,true);
  assert.equal(box.textContent.split("修复成功").length,2);
});

test("timeline shows elapsed durations and the latest grouped command",()=>{
  const {S,box}=fixture();
  const first={type:"tool",tool:"bash",name:"scholar_bash",args:{command:"sleep 1"},status:"completed",at:1000,endedAt:2500};
  const second={type:"tool",tool:"bash",name:"scholar_bash",args:{command:"sleep 2"},status:"running",at:3000};
  const events=[first,second];
  const realNow=Date.now;
  Date.now=()=>4500;
  try{S.renderTimeline(box,events);}finally{Date.now=realNow;}
  const group=box.children[0];
  assert.match(group.firstChild.textContent,/运行命令 · sleep 2 · 2 次进行中 · 3\.5 秒/);
  group.expand();
  assert.match(group.textContent,/sleep 1.*已完成 · 1\.5 秒.*sleep 2.*进行中 · 1\.5 秒/s);
  Object.assign(second,{status:"completed",endedAt:6000});
  S.renderTimeline(box,events);
  assert.match(group.firstChild.textContent,/2 次已完成 · 5\.0 秒/);
});

test("timeline reports diff body additions and deletions only when a diff exists",()=>{
  const {S,box}=fixture();
  const first={
    type:"tool",tool:"bash",name:"scholar_bash",args:{command:"apply"},status:"completed",at:0,endedAt:1200,
    result:{command:"apply",stdout:"",stderr:"",exitCode:0,changes:[
      {path:"src/main.tex",status:"modified",diff:"--- a/src/main.tex\n+++ b/src/main.tex\n@@ -1,2 +1,3 @@\n-old\n+new\n+added"},
      {path:"logo.png",status:"modified",diff:"Binary files a/logo.png and b/logo.png differ"},
      {path:"notes.md",status:"modified"}
    ]}
  };
  S.renderTimeline(box,[first]);
  const row=box.children[0];
  assert.match(row.firstChild.textContent,/运行命令 · apply已完成 · 1\.2 秒 · \+2 -1/);
  assert.doesNotMatch(row.firstChild.textContent,/\+3 -2/);
  const second={
    type:"tool",tool:"bash",name:"scholar_bash",args:{command:"append"},status:"completed",at:2000,endedAt:2300,
    result:{stdout:"",stderr:"",exitCode:0,changes:[
      {path:"b.txt",status:"added",diff:"--- /dev/null\n+++ b/b.txt\n+one\n+two"}
    ]}
  };
  S.renderTimeline(box,[first,second]);
  const group=box.children[0];
  assert.match(group.firstChild.textContent,/2 次已完成 · 2\.3 秒 · \+4 -1/);
  S.renderTimeline(box,[{type:"tool",tool:"bash",name:"scholar_bash",args:{command:"check"},status:"completed",
    result:{stdout:"",stderr:"",exitCode:0,changes:[{path:"notes.md",status:"modified"}]}}]);
  assert.doesNotMatch(box.children[0].firstChild.textContent,/\+0 -0|\+[0-9]+ -[0-9]+/);
});

test("rejected requests list declared tools without claiming execution; shared prompts update in place",()=>{
  const {S,box}=fixture();
  const batch={type:"request",text:"翻译正文",batch:true,count:1};
  const events=[batch,{type:"request",model:"mock",text:"修复排版",tools:["scholar_project"]},
    {type:"progress",text:"HTTP 400"}];
  S.renderTimeline(box,events);
  const [shared,,repair]=box.children;
  shared.expand();repair.expand();
  batch.count=16;
  S.renderTimeline(box,events);
  assert.match(box.textContent,/翻译指令 · 16 批.*共享指令.*翻译正文.*声明的工具.*scholar_project.*HTTP 400/);
  assert.ok(box.children.every(node=>!node.className.includes("zs-step-tool")));
  assert.equal(shared.open,true);
  assert.equal(repair.open,true);
});

test("a file patch and its command can be copied without copying the whole tool response",()=>{
  const {S,box,clipboard}=fixture();
  const command="sed -i 's/old/new/' main.tex";
  const diff="--- main.tex\n+++ main.tex\n-old\n+new";
  const result={command,stdout:"",stderr:"",exitCode:0,changes:[{path:"src/main.tex",status:"modified",diff}]};
  S.renderTimeline(box,[{type:"tool",tool:"bash",name:"scholar_bash",args:{command},result,status:"completed"}]);
  const item=box.firstChild;
  item.expand();
  const fields=item.lastChild.children;
  const copy=key=>fields.find(f=>f.dataset.field===key).firstChild.lastChild.onclick();
  copy("命令");
  assert.equal(clipboard(),command);
  copy("文件变更 · src/main.tex");
  assert.equal(clipboard(),diff);
  assert.equal(item.lastChild.textContent.split(command).length,2);
});

test("live tool output updates in place and native edits expose a copyable diff",()=>{
  const {S,box}=fixture();
  const event={type:"tool",tool:"bash",status:"running",args:{command:"test"},result:{stdout:"one\ntwo\n"}};
  S.renderTimeline(box,[event]);
  assert.match(box.textContent,/two/);
  const node=box.firstChild;
  node.expand();
  event.result={stdout:"one\ntwo\nthree",stderr:"voice"};
  S.renderTimeline(box,[event]);
  assert.equal(box.firstChild,node);
  assert.match(node.textContent,/three.*标准错误.*voice/s);
  const edit={type:"tool",tool:"project",args:{action:"edit",path:"main.tex"},status:"completed",
    result:{changes:[{path:"src/main.tex",diff:"-bad\n+good"}]}};
  S.renderTimeline(box,[edit]);
  box.firstChild.expand();
  assert.match(box.textContent,/编辑文件 · main.tex.*文件变更 · src\/main.tex.*good/s);
});
