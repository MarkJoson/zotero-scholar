// The conversation stores the stage ledger. Large inputs and outputs are immutable
// editions, never inferred from whichever task last wrote the shared TeX workspace.
(function(S){
"use strict";
const labels={source:"准备原稿",translate:"翻译正文",compile:"编译与核对",repair:"OpenCode 修复",publish:"中文 PDF 入库"};
const path=(dir,id)=>S.editions.file(dir,id).replace(/\.json$/,".pdf");
function create(job,prior){
  const {opts,message,thread}=job, info=message.study;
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
    if(index>keys.indexOf("translate"))info.requests=prior.requests;
    if(index>0)info.inputHash=prior.inputHash;
    if(start!=="publish"){
      // Keep user messages, unrelated tasks and the original repair session.
      for(let i=thread.messages.length-1;i>=0;i--){
        const m=thread.messages[i];
        if(m.parentTask===prior.id && m.role==="assistant" && (m.agent==="repair" || m.from==="repair"))
          thread.messages.splice(i,1);
      }
    }
    if(start==="repair" && opts.resumeStage && previous("repair")?.edition){
      current.edition=previous("repair").edition;
      current.pdf=previous("repair").pdf;
    }
    if(start==="publish")info.caption=prior.caption;
    info.edition=rows.findLast(s=>s.edition)?.edition;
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
      changed();
    },
    async load(dir){
      const id=info.edition;
      if(!id || !await IOUtils.exists(S.editions.file(dir,id)))
        throw Error("此阶段的译稿缓存已清理，请从翻译阶段重试。");
      const data=JSON.parse(await IOUtils.readUTF8(S.editions.file(dir,id)));
      if(rows.findLast(s=>s.edition===id)?.pdf){
        const file=path(dir,id);
        if(!await IOUtils.exists(file))throw Error("此阶段的 PDF 缓存已清理，请从编译阶段重试。");
        data.pdf=file;
      }
      return data;
    }
  };
}
S.translationStages={labels,create};
})(Scholar);
