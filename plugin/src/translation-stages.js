// The conversation stores the stage ledger. Large inputs and outputs are immutable
// editions, never inferred from whichever task last wrote the shared TeX workspace.
(function(S){
"use strict";
const labels={source:"准备原稿",translate:"翻译正文",compile:"编译与核对",repair:"OpenCode 修复",publish:"中文 PDF 入库"};
const path=(dir,id)=>S.editions.file(dir,id).replace(/\.json$/,".pdf");
function create(job,prior){
  const {opts,message}=job, info=message.study;
  const tex=opts.mode==="tex";
  const keys=Object.keys(labels).filter(k=>k!=="repair" || tex);
  const old=prior?.stages || [];
  const start=opts.restart || "source";
  const index=keys.indexOf(start);
  const previous=k=>old.find(s=>s.key===k);
  const rows=info.stages=keys.map((key,i)=>{
    if(i<index)return {...previous(key)};
    return {key,state:i===index?"running":previous(key) && previous(key).state!=="pending"?"invalid":"pending"};
  });
  let current=rows[index];
  const row=k=>rows.find(s=>s.key===k);
  if(prior){
    if(index>=keys.indexOf("compile"))info.pdfPages=prior.pdfPages;
    if(start==="publish")info.pageMap=prior.pageMap;
    if(prior.repairBinding)info.repairBinding=prior.repairBinding;
    S.revisions?.carry(prior,info);
    if(opts.newRevision)info.projectId=undefined;
    // Keep completed evidence independently from the mutable stage cursor.
    // A retry invalidates downstream products, not the user's conversation.
    const run={stage:prior.stage,sourceRepairReason:prior.sourceRepairReason,repairUsage:prior.repairUsage,
      repairDecision:prior.repairDecision,error:prior.error || prior.repairError,diagnostic:prior.diagnostic,
      timeline:prior.timeline,activity:[...(prior.activity || [])]};
    info.previousRuns=[...(prior.previousRuns || [])];
    if(index>keys.indexOf("translate"))info.requests=prior.requests;
    if(index>0)info.inputHash=prior.inputHash;
    if(start==="repair" && opts.resumeStage && previous("repair")?.edition){
      current.edition=previous("repair").edition;
      current.pdf=previous("repair").pdf;
    }
    if(start==="publish"){
      info.repairDecision=prior.repairDecision;
      info.caption=prior.caption;
      if(prior.publication)info.publication=prior.publication;
    }
    info.edition=rows.findLast(s=>s.edition)?.edition;
    if(run.timeline?.length || run.activity.length || run.error || run.diagnostic || run.repairUsage)info.previousRuns.push(run);
  }
  function changed(){
    info.stage=current.key;
    info.arxiv=opts.arxiv;
    S.store.touch();
    job.refresh();
  }
  info.stage=start;
  return {
    start,row,
    get key(){return current.key;},
    chooseMain(paths){
      info.mainChoices=paths;
      current.state="choice";
      current.summary=job.phase="请选择 TeX 主文件";
    },
    begin(key,summary,skipped=false){
      if(current.key===key)return;
      current.state=skipped?"skipped":"done";
      current.summary=summary;
      current=row(key);
      current.state="running";
      job.fraction=undefined;
      changed();
    },
    skip(summary){
      current.state="skipped";current.summary=summary;
    },
    finish(){
      if(current.state==="choice")return;
      for(const step of rows)if(step.state==="running"){
        step.state=job.error?"waiting":"done";
        step.summary=job.error || job.caption;
      }
      if(!job.error)for(const step of rows)if(["pending","invalid"].includes(step.state))step.state="skipped";
    },
    async save(dir,segments,zh,layout,report,hasPDF){
      const id=Zotero.Utilities.randomString(18);
      if(hasPDF)await IOUtils.copy(PathUtils.join(dir,"chinese.pdf"),path(dir,id),{noOverwrite:true});
      await S.editions.save(job,dir,segments,zh,layout,{id,report});
      current.edition=id;
      current.pdf=!!hasPDF;
      if(hasPDF)S.revisions?.record(job,report);
      changed();
    },
    async load(dir){
      const id=info.edition;
      if(!id || !await IOUtils.exists(S.editions.file(dir,id)))
        throw Error("此阶段的译稿缓存已清理，请从翻译阶段重试。");
      const data=JSON.parse(await IOUtils.readUTF8(S.editions.file(dir,id)));
      // A repair can start from a prior revision's PDF in a new workspace.
      // Resuming that repair must keep the workspace, not the PDF's origin.
      if(data.projectId && !(id===opts.baseEdition && opts.projectId))info.projectId=opts.projectId=data.projectId;
      if(rows.findLast(s=>s.edition===id)?.pdf){
        const file=path(dir,id);
        if(!await IOUtils.exists(file))throw Error("此阶段的 PDF 缓存已清理，请从编译阶段重试。");
        data.pdf=file;
      }
      return data;
    }
  };
}
// Only the translation workflow knows which downstream editions a retry invalidates.
function retry({info,opts,stage,resume,skip,hint,main,repair}){
  delete opts.newRevision;
  Object.assign(opts,{projectId:info.projectId,fromProject:info.fromProject,sourceHint:info.sourceHint,translationHint:info.translationHint});
  const selected=stage || info.stage || (info.repairError?"repair":"source");
  if(selected!=="repair" && !(resume && selected===info.stage && !info.result))delete opts.hint;
  if(selected==="source"){
    if(hint)opts.sourceHint=hint;
    if(repair)Object.assign(opts,{repair:true,localOnly:false});
  }
  if(selected==="translate" && hint)opts.translationHint=hint;
  if(selected==="compile" && hint)opts.hint=hint;
  if(main!==undefined || info.stages?.[0]?.state==="choice"){
    if(selected!=="source" || !info.mainChoices?.includes(main))
      throw Error("请从原稿的候选列表中选择 TeX 主文件。");
    if(info.main && main!==info.main){
      Object.assign(opts,{saved:false,baseEdition:undefined,fromProject:undefined,projectId:Zotero.Utilities.randomString(18),
        localOnly:false,repair:!!info.repair,balance:false});
    }
    opts.main=main;
  }
  if(!info.stages && selected==="repair" && info.mode==="tex"){
    Object.assign(opts,{saved:true,repair:true,baseEdition:info.edition,hint:hint || "检查排版并修复问题"});
  }else if(info.stages){
    const step=info.stages.find(s=>s.key===selected);
    if(!step || ["pending","invalid"].includes(step.state) || selected==="publish" && step.state==="done")
      throw Error("该阶段当前不可重试。");
    opts.restart=selected;
    opts.resumeStage=resume || !stage;
    opts.skipRepair=skip;
    opts.fresh=selected==="translate" && step.state==="done" && !opts.saved;
    if(opts.saved && !opts.baseEdition)opts.baseEdition=info.stages.find(s=>s.key==="translate")?.edition;
    if(selected==="repair" && !skip){
      opts.repair=true;
      opts.hint=hint || opts.hint || "检查排版并修复问题";
    }
  }
}
S.translationStages={labels,create,retry};
})(Scholar);
