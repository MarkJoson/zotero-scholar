// The core owns stage transitions. This adapter persists the active receipt,
// the immutable edition and its PDF and publishes progress to the host.
(function(S){
"use strict";
const workflow=S.core.stageWorkflow;
const path=(dir,id)=>S.editions.file(dir,id).replace(/\.json$/,".pdf");
function create(job,prior){
  const {opts,message}=job,info=message.study;
  const flow=workflow.create(opts,prior);
  Object.assign(info,flow.initial);
  if(prior)S.revisions?.carry(prior,info);
  function changed(){
    info.stage=flow.key;
    info.arxiv=opts.arxiv;
    S.store.touch();
    job.refresh();
  }
  return {
    start:flow.start,row:flow.row,skip:flow.skip,
    get key(){return flow.key;},
    chooseMain(paths){
      info.mainChoices=paths;
      job.phase=flow.chooseMain();
    },
    begin(key,summary,skipped){
      if(!flow.begin(key,summary,skipped))return;
      job.fraction=undefined;
      changed();
    },
    finish(){flow.finish(job.error,job.caption);},
    async save(dir,segments,zh,layout,report,hasPDF){
      const id=Zotero.Utilities.randomString(18);
      if(hasPDF)await IOUtils.copy(PathUtils.join(dir,"chinese.pdf"),path(dir,id),{noOverwrite:true});
      await S.editions.save(job,dir,segments,zh,layout,{id,report});
      flow.save(id,!!hasPDF);
      if(hasPDF)S.revisions?.record(job,report);
      changed();
    },
    async load(dir){
      const id=info.edition;
      if(!id || !await IOUtils.exists(S.editions.file(dir,id)))
        throw Error("此阶段的译稿缓存已清理，请从翻译阶段重试。");
      const data=JSON.parse(await IOUtils.readUTF8(S.editions.file(dir,id)));
      const checkpoint=flow.restore(id,data.projectId,opts);
      if(checkpoint.projectId)info.projectId=opts.projectId=checkpoint.projectId;
      if(checkpoint.pdf){
        const file=path(dir,id);
        if(!await IOUtils.exists(file))throw Error("此阶段的 PDF 缓存已清理，请从编译阶段重试。");
        data.pdf=file;
      }
      return data;
    }
  };
}
function retry(scope){
  const {options,forkProject}=workflow.retry(scope);
  // This permission applies only to this explicit retry, not later resumes.
  options.retryUnknown=!!scope.retryUnknown || scope.resume!==true && options.restart==="translate";
  if(forkProject)options.projectId=Zotero.Utilities.randomString(18);
  Object.assign(scope.opts,options);
}
S.translationStages={labels:workflow.labels,create,retry};
})(Scholar);
