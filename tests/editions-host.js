// Replay two locally compiled AMAGO editions without the original profile,
// arXiv downloads or provider calls. Enter at the version delivery boundary.
(async()=>{
  const S=Scholar,dir=PathUtils.parent(Zotero.Profile.dir),checks=[];
  const path=name=>PathUtils.join(dir,name);
  const expect=(ok,label)=>{if(!ok)throw Error(label);checks.push(label);};
  const read=async name=>JSON.parse(await IOUtils.readUTF8(path(name)));
  let result="OK";
  try{
    await Zotero.uiReadyPromise;
    const win=Zotero.getMainWindow();
    await new Promise(resolve=>win.setTimeout(resolve,1000));
    expect(Zotero.DataDirectory.dir===path("data"),"isolated profile");
    const arxiv="2310.09971v4";
    async function stage(session,message,paper,name){
      const info=message.study,dir=S.translationDirectory(paper,arxiv);
      const edition=Zotero.Utilities.randomString(18);
      await IOUtils.makeDirectory(dir,{createAncestors:true});
      await IOUtils.copy(path(name+".json"),S.editions.file(dir,edition));
      await IOUtils.copy(path(name+".pdf"),S.editions.pdf(dir,edition));
      info.edition=edition;
      S.revisions.record({message,thread:session},(await read(name+".json")).report);
      return info.revisions.at(-1);
    }
    if(!await IOUtils.exists(path("checkpoint"))){
      const group=new Zotero.Collection();
      group.name="记忆系统";await group.saveTx();
      const paper=new Zotero.Item("preprint");
      paper.setField("title","AMAGO");
      paper.setField("url","https://arxiv.org/abs/"+arxiv);
      paper.setCollections([group.id]);await paper.saveTx();
      const library=paper.libraryID,key="library:"+library;
      const session=S.store.createLive(key,"opencode","default",false);
      const info={id:Zotero.Utilities.randomString(18),title:"AMAGO",library,parent:paper.key,kind:"full",
        mode:"tex",main:"main.tex",arxiv,startedAt:Date.now(),status:"待入库",stage:"publish"};
      const message={role:"assistant",text:"全文翻译",study:info};
      session.messages.push(message);S.store.registerTask(session,message);
      const v1=await stage(session,message,paper,"v1");
      const first=await S.revisions.publish({win,key,libraryID:library},session,message,v1);
      const pdf=Zotero.Items.getByLibraryAndKey(library,first.result);
      expect(v1.untranslated>0 && v1.adopted && pdf.parentID===paper.id,"first draft delivered with omissions");
      const mark=await Zotero.Annotations.saveFromJSON(pdf,{key:Zotero.Utilities.generateObjectKey(),type:"note",
        pageLabel:"4",color:"#ffd400",comment:"请核对指令重标记",sortIndex:"00003|000001|00000",
        position:{pageIndex:3,rects:[[60,400,80,420]]},tags:[]});
      const report=await S.editions.load(info);
      expect(report.report && info.revisions.length===1,"inspection did not create another version");
      session.messages.push({role:"user",text:"只修改第 4 页的漏译。"});
      S.store.touch();await S.store.flush();
      await IOUtils.writeUTF8(path("checkpoint"),JSON.stringify({library,key,parent:paper.key,folder:group.id,
        job:info.id,annotation:mark.key,first:pdf.key}));
    }else{
      const {library,key,parent,folder,job,annotation,first}=await read("checkpoint");
      const paper=Zotero.Items.getByLibraryAndKey(library,parent);
      const {session,message}=S.store.taskEntry(job,key),info=message.study;
      const ctx={win,key,libraryID:library};
      expect(paper.getCollections().includes(folder) && session.messages.at(-1).text.includes("第 4 页"),"recover request and collection");
      const v1=S.revisions.adopted(info);
      expect(v1.result===first && info.revisions.length===1,"restart with V1");
      info.baseEdition=v1.edition;
      const v2=await stage(session,message,paper,"v2");
      const diff=await S.revisions.compare(info,v1,v2);
      expect(v2.base===1 && !v2.untranslated && diff.changed.some(c=>c.kind==="排版采用" && c.after==="译文"),"compare fallback recovery");
      const second=await S.revisions.publish(ctx,session,message,v2);
      expect(!second.blocked && second.result!==first && info.state==="completed","adopt V2");
      await S.revisions.publish(ctx,session,message,v1,undefined,true);
      await S.revisions.publish(ctx,session,message,v2,undefined,true);
      const pdf=Zotero.Items.getByLibraryAndKey(library,first);
      const mark=Zotero.Items.getByLibraryAndKey(library,annotation);
      expect(mark.parentID===pdf.id && !mark.deleted && mark.annotationComment==="请核对指令重标记" &&
        paper.getAttachments().length===2,"V1 annotation and both attachments preserved");
      expect(S.store.detach(key,session,[message]),"delete conversation only");
      S.store.touch();await S.store.flush();
      const entry=S.store.taskEntry(job,key);
      expect(entry.session.taskView && S.store.openTask(key,entry.session,entry.message) &&
        S.revisions.adopted(entry.message.study).result===second.result,"open V2 without recreating conversation");
    }
  }catch(error){result=String(error)+"\n"+error.stack;}
  await IOUtils.writeUTF8(path("checks"),JSON.stringify(checks));
  await IOUtils.writeUTF8(path("result"),result);
})();
