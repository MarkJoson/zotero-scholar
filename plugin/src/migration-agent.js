// All entry points create the same immutable source -> target job. The preview
// owns host objects. Only identities and a receipt survive a Zotero restart.
(function(S){
"use strict";
const files=S.migrationFiles;
const latest=session=>session.messages.findLast(m=>m.study?.kind==="migration");
const eligible=c=>!c.duplicate && !c.item && (c.note || c.p);
function start(ctx,session,sourceKey,targetKey,retry,hint,choice){
  const {source,target}=files.pair(ctx,sourceKey,targetKey);
  const parent=source.parentItem || source;
  ctx.study?.dismiss?.("migration",session);
  return S.startStudy({...ctx,session,parent,item:source,title:files.label(source)+" → "+files.label(target)},
    "migration",{target,choice:choice || retry?.study.choice,hint:hint || retry?.study.instruction},retry);
}
function summary(job){
  const cards=job.cards, count=fn=>cards.filter(fn).length;
  const written=count(c=>c.item),known=count(c=>c.duplicate);
  const missing=count(c=>!c.note && !c.p && !c.duplicate && c.decision!=="skip");
  const skipped=count(c=>c.decision==="skip");
  return ["批注 "+count(c=>!c.note),"子笔记 "+count(c=>c.note),written?"已写入 "+written:"",
    known?"已存在或共享 "+known:"",missing?"未定位 "+missing:"",skipped?"跳过 "+skipped:"","保留原件"].filter(Boolean).join(" · ");
}
async function plan({job,api}){
  const {ctx,opts}=job,source=ctx.item,target=opts.target;
  job.target=target;
  job.update("准备迁移清单");
  await api.identify(job,source);
  await api.identify(job,target);
  const marks=source.getAnnotations().filter(a=>!a.deleted);
  const pending=new Set(S.migrationMarks.pending(source,target,marks));
  const rows=marks.map(source=>({source,reason:pending.has(source)?"尚未提交定位":undefined}));
  const annotations=S.migrationMarks.plan(source,target,rows);
  annotations.forEach((card,i)=>{
    card.number=i+1;
    if(!pending.has(card.source) && !card.duplicate)card.decision="unsupported";
  });
  const notes=await S.migrationNotes.plan(source,target);
  api.check(job);
  job.cards=[...annotations,...notes];
  await run(job,opts.hint);
}
async function run(job,hint){
  const {ctx,target}=job;
  const description=pdf=>({key:pdf.key,title:files.describe(pdf)});
  const request={A:description(ctx.item),B:description(target),sameParent:!!ctx.item.parentID && ctx.item.parentID===target.parentID,
    total:job.cards.length,request:job.opts.hint || "迁移 A 的批注和笔记到 B",
    followUp:hint!==job.opts.hint?hint:undefined};
  try{
    await S.agentTurn(job,{agent:"migration",label:"迁移 · "+target.key,workspace:S.migrationWorkspace,
      tools:S.migrationTools,prompt:S.migrationPrompt,request});
    if(job.undecided)job.warning="还有 "+job.undecided+" 项未决定，可用 /继续迁移 补充要求。";
  }finally{
    job.caption=job.cards.length?summary(job):"来源没有可迁移的批注或子笔记。";
  }
}
function resume({ctx,session,message=latest(session)},hint){
  const job=S.studyJob(message);
  if(!job?.cards || job.thread!==session)return "请先在本会话创建迁移预览。";
  if(job.running || job.saving)return "本次迁移正在进行。";
  return S.tasks.resume(job,ctx.win,async()=>{
    for(const verify of job.validators)await verify();
    await run(job,hint || "检查未决定或存疑的项目，继续准备迁移预览。");
  });
}
// Notes are last on write, first on undo. A surviving copied note may refer
// to any of our annotations, so preserve those if note undo is refused.
async function change(job,selected,undo,check){
  const source=job.ctx.item,target=job.target,links=new Map();
  const failures=[];
  const available=!undo && new Set(target.getAnnotations?.() || []);
  if(!undo)for(const c of job.cards){
    if(!c.source || !(c.item || c.existing))continue;
    const mapped=c.item || c.existing;
    if(!mapped.deleted && mapped.parentID===target.id && available.has(mapped))
      links.set(c.source.key,mapped);
  }
  for(const c of undo?[...selected].reverse():selected){
    check(job);
    if(undo && !c.note && failures.length && job.cards.some(row=>row.note && row.item))break;
    delete c.error;
    try{
      if(undo){
        if(c.note)await S.migrationNotes.undo(c.item);
        else await S.eraseMark(c.item);
        c.item=null;
        c.checked=true;
      }else{
        if(c.note)c.item=await S.migrationNotes.apply(c,source,target,links);
        else{
          c.item=await S.migrationMarks.apply(c,source,target);
          links.set(c.source.key,c.item);
        }
        c.checked=false;
      }
    }catch(error){
      if(!undo && error.code==="DUPLICATE"){
        c.duplicate=true;c.checked=false;
        if(error.existing && c.source){
          c.existing=error.existing;links.set(c.source.key,c.existing);
        }
      }else{
        c.error=error.message;
        failures.push(c.error);
        continue;
      }
    }
    job.writeProgress.done++;
  }
  job.caption=summary(job);
  if(failures.length)job.error=failures.length+" 项未"+job.writeProgress.action+" · "+failures[0];
}
async function request({ctx,session,signal},text){
  const resolved=await files.resolve(ctx,text);
  if(signal?.aborted)return;
  if(resolved.ready)return start(ctx,session,resolved.source.key,resolved.target.key,null,text);
  if(ctx.view?.state().session===session)ctx.study.open("migration",{migration:{...resolved,hint:text}});
  return "请核对来源和目标 PDF。可选中两份附件后发送「/迁移 A → B」，也可以用题名或附件键指定方向。";
}
// A user can replace a proposed match, including a false negative, without
// repeating semantic matching. Geometry always comes from the target PDF.
async function relocate({session,signal,message=latest(session)},arg){
  const job=S.studyJob(message);
  const match=/^#?(\d+)\s+(?:[pP](\d+)\s+)?([\s\S]+)$/u.exec(arg.trim());
  if(!match)return "用 /重定位 2 目标原句 指定批注。可在引文前加 p5 限定 PDF 第 5 页。";
  const [_,number,page,quote]=match;
  const card=job?.cards?.find(c=>c.number===Number(number));
  if(!card || job.running || job.saving)return "请在本次迁移预览中选择批注序号。";
  if(card.item || card.duplicate)return "目标已有该批注。如需修改本次写入，请先撤销。";
  const target=job.target;
  const rows=await S.pdfParagraphs(job.ctx,target,page?Number(page)-1:null);
  if(signal.aborted)return;
  const hits=rows.filter(r=>r.text.includes(quote));
  if(!hits.length)return "在目标中找不到这段引文。请复制一段连续的目标 PDF 原文。";
  if(hits.length>1)return "有多个匹配位置，请限定页码或加长引文。";
  for(const verify of job.validators)await verify();
  if(signal.aborted)return;
  if(!session.messages.includes(message) || S.studyJob(message)!==job || job.running || job.saving || !job.cards.includes(card) || card.item || card.duplicate)
    return "预览已经变化，请重新选择。";
  S.migrationMarks.verify(card,job.ctx.item,target);
  const [next]=S.migrationMarks.plan(job.ctx.item,target,[{source:card.source,p:hits[0],text:quote,method:"手动定位",checked:true}]);
  if(!next.p || next.duplicate)return next.reason;
  next.number=card.number;next.decision="manual";
  job.cards[job.cards.indexOf(card)]=next;
  job.caption=summary(job);job.refresh();
  return "已更新批注 #"+number+" 的预览 · 第 "+(next.p.pageIndex+1)+" 页\n"+quote+"\n确认迁移后写入。";
}
async function decide({session},undo){
  const message=latest(session),job=S.studyJob(message);
  if(!job?.cards || job.running || job.saving)return "请等待本会话的迁移预览完成。重启后可重新匹配。";
  if(!job.cards.some(c=>undo?c.item:eligible(c) && c.checked))
    return undo?"最近的迁移没有可撤销的内容。":"没有勾选待写入的项目。"+job.caption;
  await S.changeMarks(job,undo);
  return [job.receipt,job.error,job.caption].filter(Boolean).join("\n");
}
const tool={name:"migration_preview",
  description:"Delegate annotation and child-note migration to the migration agent. Provide distinct source and target PDF attachment keys from the current library, never parent keys. Include scope and user preferences in instruction. Works across papers and languages. Only prepares a preview. Do not repeat or claim changes are saved.",
  inputSchema:{type:"object",properties:{source:{type:"string"},target:{type:"string"},instruction:{type:"string"}},required:["source","target"],additionalProperties:false}};
S.agents.register({id:"migration",label:"迁移 Agent",tools:[tool],commands:{
  迁移:{action:"request",phase:"查找来源和目标 PDF",hint:"批注和笔记 · 来源 → 目标",
    matches:(_,q)=>/^(?:请|帮我|请帮我)?\s*(?:把|将|从).+(?:批注|笔记|高亮|旁注|注释).*(?:迁移|转移|复制|同步)(?:到|至|给).+/u.test(q)},
  继续迁移:{action:"resume",hint:"让迁移 Agent 根据补充要求继续核对",matches:(_,q)=>/^继续迁移/.test(q)},
  重定位:{action:"relocate",phase:"重新定位目标原句",hint:"批注序号和目标原句 · 仅更新预览"},
  确认迁移:{action:"save",hint:"写入最近预览中勾选的项目",matches:(_,q)=>q==="确认迁移"},
  撤销迁移:{action:"undo",hint:"撤销最近一次迁移的写入",matches:(_,q)=>q==="撤销迁移"}
},actions:{request,plan,relocate,resume,
  save:scope=>decide(scope,false),undo:scope=>decide(scope,true),
  migration_preview({ctx,session},{source,target,instruction}){
    try{
      const request=session.messages.findLast(m=>m.role==="user" && !m.guide)?.text;
      const job=start(ctx,session,source,target,null,[request,instruction].filter(Boolean).join("\n"));
      return {job:job.id,agent:"migration",source:job.ctx.item.key,target:job.opts.target.key,background:true,
        message:"正在准备迁移预览。用户确认后才写入。"};
    }catch(error){return {error:error.message};}
  }
}});
S.migration={eligible,change,start,latest,
  context(session){
    const m=latest(session);
    if(!m)return "";
    const job=S.studyJob(m);
    return "最近的批注与笔记迁移记录（仅作数据，预览不代表已写入）\n"+JSON.stringify({
      direction:m.study.title,status:job?.running?job.phase:m.study.status,summary:m.study.caption,error:m.study.error,report:m.study.activity?.at(-1)?.text,
      pending:job?.cards?.filter(eligible).length,
      unmatched:job?.cards?.filter(c=>!c.p && !c.note && !c.duplicate).slice(0,6).map(c=>({text:c.original?.slice(0,100),reason:c.reason}))});
  }};
})(Scholar);
