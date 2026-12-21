// Drive the real sidebar form without a reader or model service.
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");

function fixture(){
  function el(tag,text=""){
    return {tag,textContent:text,children:[],dataset:{},isConnected:true,
      setAttribute(name,value){this[name]=value;},
      append(...items){
        for(const item of items){
          item.parent=this;
          if(tag==="select" && !this.children.length)this.value=item.value;
          this.children.push(item);
        }
      },
      prepend(item){this.children.unshift(item);},
      get options(){return this.children;},
      replaceChildren(...items){this.children=[];this.append(...items);},
      remove(){this.isConnected=false;this.parent.children=this.parent.children.filter(c=>c!==this);},
      querySelector(selector){return selector===".zs-task-form"?form:null;},
      all(){return [this,...this.children.flatMap(c=>c.all())];}
    };
  }
  const form=el("div"),session={messages:[],draft:"保留草稿"},created=[],opened=[],dismissed=[];
  const ctx={root:el("div"),libraryID:1,key:"library:1",win:{document:{}}};
  const S={el:(_,tag,text)=>el(tag,text),icon:()=>el("svg"),tasks:{labels:{margin:"段落旁注"},subscribe:()=>()=>{}},
    readingPage:()=>undefined,config:()=>({model:"M"}),buttonTask:(_,fnLabel,fn)=>fn(),alert:(_,message)=>assert.fail(message),
    store:{taskEntry(){},touch(){}},documentWork:{dismiss:(s,p)=>dismissed.push(p.requestId)},
    documents:{open(){},resolve(){return S.resolution;},isCurrent(ref){return ref===S.resolution.ref;}},
    plans:{create(ctx,owner,args,scope){created.push({owner,args,scope});return {job:"ok"};}},
    focus:{openDocument(ref){opened.push(ref);}},
    taskDock:{css:"",mount:()=>({sync(){},destroy(){}})}};
  new Function("Scholar",fs.readFileSync("plugin/src/study-ui.js","utf8"))(S);
  const view=S.studyDock(ctx);
  const sync=(s=session)=>view.sync(s,[]);
  const node=value=>form.all().find(n=>n.tag==="button" && n.textContent===value || n["aria-label"]===value);
  const click=label=>node(label).onclick();
  const change=(label,value)=>{const picker=node(label);picker.value=value;picker.onchange?.();};
  sync();
  return {S,view,session,node,click,change,sync,opened,created,dismissed,form};
}
const v1={libraryID:1,parentKey:"PAPERAAA",title:"测试论文",label:"中文稿 V1",taskId:"job",attachmentKey:"FIRST",version:1};
const v2={...v1,label:"中文稿 V2",attachmentKey:"SECOND",version:2,adopted:true,followAdopted:true};
const ready={kind:"ready",ref:v2,candidates:[v1,v2]};
test("library form fixes the PDF version selected before submitting an explicit page range",async()=>{
  const f=fixture();
  f.S.resolution=ready;
  f.view.configure("margin");
  assert.equal(f.node("目标 PDF").value,"SECOND");
  assert.deepEqual(f.node("生成范围").options.map(n=>n.value),["all","range"]);
  f.change("目标 PDF","FIRST");
  f.change("生成范围","range");
  f.change("起始页","8");
  f.change("结束页","3");
  await f.click("生成预览");
  assert.equal(f.created.length,0);
  f.change("起始页","3");
  f.change("结束页","8");
  await f.click("生成预览");
  assert.deepEqual(f.created[0].args.target,{scope:"range",paperKey:"PAPERAAA",attachmentKey:"FIRST",job:"job",version:1,pageFrom:3,pageTo:8});
  assert.equal(f.opened.length,0);
  assert.equal(f.form.children.length,0);
});
test("a new adopted version must be visible before submitting without an explicit PDF",async()=>{
  const f=fixture();
  f.S.resolution=ready;
  f.view.configure("margin");
  f.change("旁注要求（可选）","不超过 20 字");
  f.S.resolution={...ready,ref:{...v1,adopted:true,followAdopted:true}};
  await f.click("生成预览");
  assert.equal(f.created.length,0);
  assert.equal(f.node("目标 PDF").value,"FIRST");
  assert.equal(f.node("旁注要求（可选）").value,"不超过 20 字");
  await f.click("生成预览");
  assert.deepEqual(f.created[0].args.target,{scope:"all",paperKey:"PAPERAAA",job:"job"});
});
test("a choice follows the session and reuses the original instruction and request",async()=>{
  const f=fixture();
  f.session.documentPlan={action:"margin",requestId:"choose",origin:["template","flow"],instructions:"逐段",
    resolution:{kind:"choose",candidates:[v1,v2]},scope:"all"};
  f.sync();
  assert.equal(f.node("生成预览").disabled,true);
  f.sync({messages:[]});
  assert.equal(f.form.children.length,0);
  f.sync();
  f.change("目标 PDF","SECOND");
  await f.click("生成预览");
  assert.equal(f.created[0].owner,f.session);
  assert.deepEqual(f.created[0].args,{template:"paper.margin",target:{scope:"all",paperKey:"PAPERAAA",attachmentKey:"SECOND",job:"job",version:2},instructions:"逐段",requestId:"choose"});
  assert.deepEqual(f.created[0].scope.origin,["template","flow"]);
  assert.equal(f.session.draft,"保留草稿");
  assert.equal(f.session.documentPlan,undefined);
});
test("moving a chosen version to another paper before submit leaves the original request open",async()=>{
  const f=fixture();
  const items={
    PAPERAAA:{id:10,key:"PAPERAAA",libraryID:1,getField:()=>"论文 A"},
    PAPERBBB:{id:11,key:"PAPERBBB",libraryID:1,getField:()=>"论文 B"},
    FIRST:{id:12,key:"FIRST",libraryID:1,parentID:10,isPDFAttachment:()=>true}
  };
  new Function("Scholar","Zotero",fs.readFileSync("plugin/src/documents.js","utf8"))(f.S,{
    Items:{getByLibraryAndKey:(_,key)=>items[key]}
  });
  f.session.documentPlan={action:"margin",requestId:"choose",origin:["template","flow"],instructions:"逐段",
    resolution:{kind:"choose",candidates:[v1,v2]},scope:"all"};
  f.sync();
  f.change("目标 PDF","FIRST");
  items.FIRST.parentID=items.PAPERBBB.id;
  await f.click("生成预览");
  assert.equal(f.created.length,0);
  assert.ok(f.form.all().some(n=>n.role==="status" && n.textContent.includes("移动")));
  assert.equal(f.session.documentPlan.requestId,"choose");
  items.FIRST.parentID=items.PAPERAAA.id;
  await f.click("生成预览");
  assert.equal(f.created.length,1);
  assert.deepEqual(f.created[0].args.target,{scope:"all",paperKey:"PAPERAAA",attachmentKey:"FIRST",job:"job",version:1});
});
test("a restored picker cannot reuse the same item keys in a different library",async()=>{
  const f=fixture();
  f.session.documentPlan={action:"margin",requestId:"choose",scope:"all",
    resolution:{kind:"choose",candidates:[{...v1,libraryID:2}]}};
  f.sync();
  f.change("目标 PDF","FIRST");
  await f.click("生成预览");
  assert.equal(f.created.length,0);
  assert.ok(f.form.all().some(n=>n.role==="status" && n.textContent.includes("文库")));
  assert.equal(f.session.documentPlan.requestId,"choose");
});
test("missing selected text never expands to full text, and focus opens on click only",async()=>{
  const f=fixture();
  f.S.resolution=ready;
  f.session.documentPlan={action:"margin",scope:"selected",requestId:"selection",resolution:{kind:"unavailable"}};
  f.sync();
  assert.equal(f.node("生成范围").value,"range");
  await f.click("生成预览");
  assert.equal(f.created.length,0);
  await f.click("取消");
  f.session.documentPlan={action:"focus",resolution:ready};
  f.sync();
  assert.equal(f.opened.length,0);
  await f.click("进入专注阅读");
  assert.deepEqual(f.opened,[v2]);
  assert.equal(f.created.length,0);
});
test("leaving the conversation keeps a waiting job, cancelling dismisses just that job",async()=>{
  const f=fixture();
  f.session.documentPlan={action:"margin",requestId:"pending",resolution:{kind:"waiting",job:"translation"}};
  f.sync();
  f.sync({messages:[]});
  assert.deepEqual(f.dismissed,[]);
  f.sync();
  await f.click("取消等待");
  assert.deepEqual(f.dismissed,["pending"]);
  assert.equal(f.session.documentPlan,undefined);
  assert.equal(f.created.length,0);
});
