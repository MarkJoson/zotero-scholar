// The editor belongs to the sidebar, outside the conversation's scroll area.
// Draft fields remain local until explicitly saved or used for this run.
(function(S){
"use strict";
function open(ctx,session,message){
  const {root}=ctx,doc=root.ownerDocument,T=S.templates;
  const el=(...args)=>S.el(doc,...args);
  root.querySelector(".zs-template-sheet")?.remove();
  const sheet=el("section","","display:flex;flex-direction:column;max-height:56%;min-height:0;margin:0 8px 6px;flex:0 1 auto;box-shadow:var(--zs-shadow)");
  sheet.className="zs-work zs-template-sheet";
  const head=el("div"),body=el("div","","min-height:0;max-height:none"),footer=el("div"),error=el("div","","color:var(--zs-danger);padding:0 12px");
  head.className="zs-work-head";body.className="zs-work-body";footer.className="zs-work-actions";
  error.setAttribute("role","alert");sheet.append(head,body,error,footer);
  root.querySelector(".zs-composer").before(sheet);
  const close=()=>{sheet.remove();root.querySelector(".zs-input")?.focus();};
  sheet.onkeydown=e=>{
    e.stopPropagation();
    if(e.key==="Escape" && !e.isComposing){e.preventDefault();close();}
  };
  function button(where,title,action,icon,primary){
    const b=el("button",title);b.type="button";
    if(primary)b.className="zs-work-primary";
    if(icon)b.prepend(S.icon(doc,icon,14));
    b.onclick=async()=>{
      if(b.disabled)return;
      error.textContent="";b.disabled=true;
      try{
        if(ctx.view?.state && ctx.view.state().session!==session)throw Error("会话已切换，请重新打开任务模板。");
        await action();
      }catch(e){error.textContent=e.message;}
      finally{b.disabled=false;}
    };
    where.append(b);return b;
  }
  function page(title){
    head.replaceChildren(S.icon(doc,"agent",16),el("strong",title,"min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"));
    const exit=el("button","关闭");exit.type="button";exit.onclick=close;head.append(exit);
    body.replaceChildren();footer.replaceChildren();error.textContent="";
  }
  function field(where,title,value="",choices=null){
    const box=el("label","","display:block;min-width:0;margin-bottom:6px");
    const input=el(choices?"select":"input");
    input.className="zs-choice-input";input.setAttribute("aria-label",title);
    if(choices)for(const [id,label] of choices){
      const opt=el("option",label);opt.value=id;input.append(opt);
    }
    input.value=value;box.append(el("small",title),input);where.append(box);return input;
  }
  function picker(){
    page("任务模板");
    const list=T.list();
    if(!list.length)body.append(el("p","创建自己的计划，或在任务详情中将一次计划另存为模板。"));
    for(const t of list){
      const row=el("div","","display:flex;align-items:center;gap:5px;padding-block:7px;border-bottom:1px solid var(--zs-line)");
      row.append(el("span",t.title+" · V"+t.version+" · "+t.phases.length+" 步","flex:1;min-width:0;overflow-wrap:anywhere"));
      button(row,"编辑",()=>edit(t),"edit");
      button(row,"使用",()=>prepare(t),"play",true);
      body.append(row);
    }
    button(footer,"新建模板",()=>edit({title:"",phases:[
      {id:"start",title:"查看资料",executor:"tool",tool:"ls",dependsOn:[]},
      {id:"read",title:"分析论文",executor:"agent",instruction:"阅读正文，总结主要贡献并引用证据。",dependsOn:["start"]}
    ]}),"add",true);
  }
  function extras(box,p,editing){
    if(!p.overlay?.phases?.length)return;
    const source=Object.values(S.plans.builtin).find(([name])=>name===p.tool);
    const native=new Map(source[2].map(([id,label])=>[id,label]));
    const rows=p.overlay.phases;
    const names=new Map([...native,...rows.map(row=>[row.id,row.title])]);
    const details=el("details");
    details.open=editing;
    details.append(el("summary","内置流程 · "+rows.length+" 个附加步骤"));
    for(const row of rows){
      const section=el("div","","border-left:2px solid var(--zs-line-strong);padding:4px 0 4px 9px;margin:8px 0");
      const position=row.parentId?names.get(row.parentId)+" 的子步骤":row.anchor?"在「"+native.get(row.anchor)+"」前":"流程结束后";
      section.append(el("small",position));
      if(!editing)section.append(el("div",row.title));
      else{
        const title=field(section,"附加步骤名称",row.title);
        title.oninput=()=>{row.title=title.value;};
        const executor=field(section,"执行方式",row.executor==="tool"?row.tool:row.executor,
          [["agent","Agent"],["user","等待用户确认"],...Object.entries(T.tools).filter(([key])=>!key.includes("."))]);
        executor.onchange=()=>{
          row.executor=Object.hasOwn(T.tools,executor.value)?"tool":executor.value;
          row.tool=row.executor==="tool"?executor.value:undefined;
        };
        const note=field(section,"执行要求或检索关键词",row.instruction);
        note.oninput=()=>{row.instruction=note.value;};
      }
      if(row.dependsOn?.length)section.append(el("small","依赖 · "+row.dependsOn.map(id=>names.get(id)).join("、")));
      details.append(section);
    }
    box.append(details);
  }
  function prepare(template){
    page(template.title+" · V"+template.version);
    for(const p of template.phases){
      const executor=p.executor==="tool"?T.tools[p.tool]:p.executor==="agent"?"Agent":"手动";
      body.append(el("div",p.title+" · "+executor,"padding-block:4px"));
      extras(body,p,false);
    }
    const list=ctx.libraryID?(session.papers?.length?S.papers.resolve(ctx,session):S.targets(ctx)):[ctx.parent];
    body.append(el("p",list.length?"目标 · "+list.map(p=>p.title || p.getField?.("title") || p.key).join("、"):"当前文库"));
    const target={},fields=[];
    const has=tool=>template.phases.some(p=>p.executor==="tool" && p.tool===tool);
    if(has("paper.translate") && !list.length)fields.push(["arxiv",field(body,"arXiv 编号或链接")]);
    if(has("paper.migrate")){
      const files=list.flatMap(p=>{
        const item=Zotero.Items.getByLibraryAndKey(ctx.libraryID || ctx.parent.libraryID,p.key);
        return (item.isAttachment()?[item]:Zotero.Items.get(item.getAttachments())).filter(a=>a.isPDFAttachment() && !a.deleted)
          .map(a=>[a.key,a.getField("title")+" · "+a.key]);
      });
      if(files.length<2)body.append(el("p","请先选中含两份 PDF 的条目。"));
      fields.push(["source",field(body,"来源附件",files[0]?.[0],files)],["target",field(body,"目标附件",files[1]?.[0],files)]);
    }
    if(has("library.organize")){
      fields.push(["kind",field(body,"整理方式","tag",[["tag","标记"],["folder","归类"]])],["value",field(body,"标签或分类名称")] );
    }
    const prompt=field(body,"本次要求（不写入模板）");
    const requestId=Zotero.Utilities.randomString(18);
    button(footer,"返回",picker);
    button(footer,"创建任务",async()=>{
      if(T.list().find(t=>t.id===template.id)?.version!==template.version)throw Error("模板已更新，请重新选择。");
      for(const [name,input] of fields){
        target[name]=input.value.trim();
        if(!target[name])throw Error("请填写任务参数。");
      }
      if(target.source && target.source===target.target)throw Error("请选择不同的来源和目标附件。");
      const now=ctx.libraryID?(session.papers?.length?S.papers.resolve(ctx,session):S.targets(ctx)):[ctx.parent];
      if(list.map(p=>p.key).join()!==now.map(p=>p.key).join())throw Error("所选文献已变化，请返回后重新选择。");
      const result=await S.plans.create(ctx,session,{template:template.id,version:template.version,instructions:prompt.value.trim(),target,requestId},{selected:list});
      if(result?.error)throw Error(result.error);
      close();
    },"play",true);
    prompt.focus();
  }
  function edit(draft){
    const steps=draft.phases;
    page(draft.id?"编辑模板 · V"+draft.version:"保存任务模板");
    const title=field(body,"模板名称",draft.title);
    if(message && !draft.id)body.append(el("p","模板只保存步骤和执行要求。请核对附加步骤，移除只适用于原论文的内容。"));
    const group=el("div");body.append(group);
    function draw(){
      group.replaceChildren();
      steps.forEach((p,index)=>{
        const box=el("section","","padding:8px;margin-bottom:8px;border:1px solid var(--zs-line);border-radius:9px");
        const row=el("div","","display:flex;align-items:center;gap:4px");
        row.append(el("strong","步骤 "+(index+1),"flex:1"));
        const move=n=>{steps.splice(index,1);steps.splice(index+n,0,p);draw();};
        if(index>0)button(row,"上移",()=>move(-1));
        if(index+1<steps.length)button(row,"下移",()=>move(1));
        button(row,"移除",()=>{
          steps.splice(index,1);
          for(const s of steps){
            s.dependsOn=s.dependsOn.filter(id=>id!==p.id);
            if(s.parentId===p.id)delete s.parentId;
          }
          draw();
        });
        box.append(row);
        const name=field(box,"步骤名称",p.title);
        name.oninput=()=>{p.title=name.value;};
        const executor=field(box,"执行方式",p.executor==="tool"?p.tool:p.executor,
          [["agent","Agent · 使用本会话模型"],["user","等待用户确认"],...Object.entries(T.tools)]);
        executor.onchange=()=>{
          const key=executor.value;
          p.executor=Object.hasOwn(T.tools,key)?"tool":key;
          if(key!==p.tool)delete p.overlay;
          p.tool=p.executor==="tool"?key:undefined;
          draw();
        };
        if(p.executor!=="tool" || p.tool==="grep" || p.tool?.includes(".")){
          const hint=field(box,p.tool==="grep"?"检索关键词":"执行要求",p.instruction);
          hint.oninput=()=>{p.instruction=hint.value;};
        }
        extras(box,p,true);
        if(steps.length>1){
          const dep=el("details");dep.append(el("summary","前置步骤 · "+(p.dependsOn.map(id=>steps.findIndex(q=>q.id===id)+1).join("、") || "无")));
          for(const [i,other] of steps.entries()){
            if(other===p)continue;
            const label=el("label","","display:block"),cb=el("input");cb.type="checkbox";
            cb.checked=p.dependsOn.includes(other.id);
            cb.onchange=()=>{
              p.dependsOn=cb.checked?[...p.dependsOn,other.id]:p.dependsOn.filter(id=>id!==other.id);
              dep.firstChild.textContent="已选 "+p.dependsOn.length+" 个前置步骤";
            };
            label.append(cb," "+(i+1)+" · "+other.title);dep.append(label);
          }
          box.append(dep);
        }
        group.append(box);
      });
    }
    draw();
    button(body,"添加步骤",()=>{
      const prev=steps.at(-1);
      steps.push({id:Zotero.Utilities.randomString(18),title:"",executor:"agent",dependsOn:prev?[prev.id]:[]});
      draw();group.lastChild.querySelector("input").focus();
    },"add");
    button(footer,"返回",picker);
    if(draft.id)button(footer,"删除",()=>{
      footer.replaceChildren(el("small","已创建的任务保留原计划。"));
      button(footer,"取消",()=>edit(draft));
      button(footer,"确认删除",()=>{T.remove(draft);picker();},"delete");
    },"delete");
    button(footer,"保存",()=>{T.save({...draft,title:title.value});picker();},"check",true);
    title.focus();
  }
  try{if(message)edit(T.fromTask(session,message));else picker();}
  catch(e){page("任务模板");error.textContent=e.message;button(footer,"返回",picker);}
}
S.templateUI={open};
})(Scholar);
