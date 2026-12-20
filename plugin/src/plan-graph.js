// Immutable plan edits. Parent completion depends on its children just as a
// downstream phase depends on its inputs. Check those edges together.
(function(S){
"use strict";
function graph(phases){
  const byId=new Map(), needs=new Map();
  for(const p of phases){
    if(typeof p.id!=="string" || !p.id || byId.has(p.id))throw Error("阶段编号缺失或重复");
    if(p.dependsOn!=null && !Array.isArray(p.dependsOn))throw Error("依赖需要阶段编号列表");
    byId.set(p.id,p);
    needs.set(p.id,new Set(p.dependsOn));
  }
  for(const p of phases)if(p.parentId){
    if(!byId.has(p.parentId))throw Error("父阶段不存在");
    needs.get(p.parentId).add(p.id);
  }
  const visiting=new Set(),seen=new Set();
  function visit(id){
    if(visiting.has(id))throw Error("阶段存在循环依赖");
    if(!needs.has(id))throw Error("依赖阶段不存在");
    if(seen.has(id))return;
    visiting.add(id);
    for(const dep of needs.get(id))visit(dep);
    visiting.delete(id);
    seen.add(id);
  }
  for(const id of byId.keys())visit(id);
  function ready(id){
    return [...needs.get(id)].every(d=>["done","skipped"].includes(byId.get(d).state));
  }
  return {needs,ready};
}
function schedule(phases){
  const {ready}=graph(phases);
  const stats={ready:[],active:[],blocked:[],done:0,skipped:0,total:phases.length};
  for(const p of phases){
    if(["done","skipped"].includes(p.state))stats[p.state]++;
    else if(p.state==="running")stats.active.push(p.id);
    else if(p.state!=="waiting" && ready(p.id))stats.ready.push(p.id);
    else stats.blocked.push(p.id);
  }
  return stats;
}
function applyPlanEdit(phases,op){
  const clone=phases.map(p=>({...p,dependsOn:[...(p.dependsOn || [])]}));
  const {action,id,after}=op;
  let p=clone.find(p=>p.id===id);
  if(action==="add"){
    if(p)throw Error("阶段编号重复");
    p={id,state:"pending",title:op.title,executor:op.executor || "user",dependsOn:[]};
    clone.push(p);
  }
  if(!p)throw Error("阶段不存在");
  if(["add","move","update"].includes(action)){
    if(op.dependsOn!==undefined && !Array.isArray(op.dependsOn))throw Error("依赖需要阶段编号列表");
    if(op.instruction!==undefined && typeof op.instruction!=="string")throw Error("步骤要求需要文本");
    for(const key of ["title","instruction","executor","parentId","dependsOn","tool"])
      if(op[key]!==undefined)p[key]=key==="dependsOn"?[...op[key]]:op[key];
    if(typeof p.title!=="string" || !p.title.trim())throw Error("请填写阶段名称");
    if(!["tool","agent","user"].includes(p.executor))throw Error("未知执行者");
    if(after!==undefined){
      clone.splice(clone.indexOf(p),1);
      const index=clone.findIndex(q=>q.id===after);
      if(after && index===-1)throw Error("插入位置不存在");
      clone.splice(index+1,0,p);
    }
    graph(clone);
    return clone;
  }
  const {needs,ready}=graph(clone);
  if(action==="remove"){
    if(p.state==="running")throw Error("请先停止正在运行的阶段");
    clone.splice(clone.indexOf(p),1);
    for(const q of clone){
      if(q.parentId===id)q.parentId=p.parentId || null;
      q.dependsOn=q.dependsOn.filter(d=>d!==id);
    }
    graph(clone);
    return clone;
  }
  if(action==="reopen"){
    const stale=new Set([id]);
    // Reopening a whole group invalidates its children. Reopening one
    // child invalidates the group and consumers, never its siblings.
    const descendants=parent=>{
      for(const q of clone)if(q.parentId===parent){stale.add(q.id);descendants(q.id);}
    };
    descendants(id);
    for(const key of stale)for(const [next,deps] of needs)if(deps.has(key))stale.add(next);
    for(const q of clone)if(stale.has(q.id)){
      if(q.state==="running")throw Error("请先暂停关联的执行步骤");
      q.state=q===p?"pending":"invalid";
      delete q.summary;
    }
    return clone;
  }
  const next={start:"running",wait:"waiting",complete:"done",skip:"skipped"};
  if(!Object.hasOwn(next,action))throw Error("未知计划操作");
  if((action==="start" || action==="complete") && !ready(id))throw Error("请先完成依赖步骤");
  p.state=next[action];
  if(op.reason)p.summary=op.reason;
  return clone;
}
S.planGraph={edit:applyPlanEdit,schedule,validate:graph};
})(Scholar);
