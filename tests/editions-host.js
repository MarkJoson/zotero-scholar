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
      info.baseEdition=v1.edition;
      await stage(session,message,paper,"v2");
      const after=await S.plans.create({win,key,libraryID:library},session,
        {template:"paper.margin",requestId:"after",instructions:"只处理第三页",target:{scope:"range",pageFrom:3,pageTo:3,job:info.id,version:2}},{selected:[]});
      expect(after.pending && after.upstream===info.id && !after.job,"V2 queued before publication without starting margin");
      const missing=await S.plans.create({win,key,libraryID:library},session,
        {template:"paper.margin",instructions:"只看选段",target:{scope:"selected"}},{selected:[]});
      expect(missing.pending && !missing.job,"missing selection did not trigger a full PDF request");
      await S.store.flush();
      await IOUtils.writeUTF8(path("checkpoint"),JSON.stringify({library,key,parent:paper.key,folder:group.id,
        job:info.id,annotation:mark.key,first:pdf.key}));
    }else{
      const {library,key,parent,folder,job,annotation,first}=await read("checkpoint");
      const paper=Zotero.Items.getByLibraryAndKey(library,parent);
      const {session,message}=S.store.taskEntry(job,key),info=message.study;
      const ctx={win,key,libraryID:library};
      expect(paper.getCollections().includes(folder) && session.messages.at(-1).text.includes("第 4 页"),"recover request and collection");
      expect(session.documentPlan?.instructions==="只看选段","pending choice preserved through SQLite restart");
      S.documentWork.dismiss(session,session.documentPlan);
      const v1=S.revisions.adopted(info);
      expect(v1.result===first && info.revisions.length===2,"restart with V1 and unpublished V2");
      const v2=info.revisions[1];
      expect(session.documentPlan?.requestId==="after","restore queued dependency after restart");
      const diff=await S.revisions.compare(info,v1,v2);
      expect(v2.base===1 && !v2.untranslated && diff.changed.some(c=>c.kind==="排版采用" && c.after==="译文"),"compare fallback recovery");
      let second;
      // 3.1: from the library translation conversation, without opening a PDF,
      // both entry points submit one margin task for the adopted V2 while the
      // library has another article selected. Generate only two sample notes.
      const originalConfig=S.config,originalGenerate=S.agentRuntime.run;
      let generations=0,samples=0;
      try{
        S.config=()=>({baseURL:"local://mock",model:"local-margin"});
        S.agentRuntime.run=async ({messages})=>{
          generations++;
          const rows=JSON.parse(messages[1].content),notes=new Map();
          const textRows=rows.filter(r=>typeof r.text==="string" && r.text.trim().length>=8);
          for(const row of textRows.length>=2?textRows:rows){
            if(samples>=2)break;
            notes.set(row.id,"段落摘要样例"+(++samples));
          }
          return JSON.stringify(rows.map(({id})=>({id,text:notes.get(id) || ""})));
        };
        second=await S.revisions.publish(ctx,session,message,v2);
        expect(!second.blocked && second.result!==first && info.state==="completed","adopt V2");
        for(let i=0;i<100 && !session.messages.some(m=>m.study?.kind==="margin");i++)
          await new Promise(resolve=>win.setTimeout(resolve,50));
        const chained=session.messages.filter(m=>m.study?.kind==="margin");
        expect(chained.length===1,"one dependent task after delivery");
        const follow=S.studyJob(chained[0]);
        await follow.done;
        expect(!follow.error && !session.documentPlan && follow.target.key===second.result &&
          follow.margin.rows.every(r=>r.pageIndex===2),"V2 publication started exactly one page-3 preview "+(follow.error || ""));
        S.tasks.discard(session,chained[0]);
        samples=generations=0;
        await S.revisions.publish(ctx,session,message,v1,undefined,true);
        await S.revisions.publish(ctx,session,message,v2,undefined,true);
        const pdf=Zotero.Items.getByLibraryAndKey(library,first);
        const mark=Zotero.Items.getByLibraryAndKey(library,annotation);
        expect(mark.parentID===pdf.id && !mark.deleted && mark.annotationComment==="请核对指令重标记" &&
          paper.getAttachments().length===2,"V1 annotation and both attachments preserved");
        const other=new Zotero.Item("preprint");
        other.setField("title","另一篇文献");await other.saveTx();
        const selected=[{key:other.key,title:other.getField("title")}];
        const libCtx={win,key,libraryID:library,selected};
        const scope={ctx:libCtx,session,selected};
        const turn=S.agents.bindTools("reader"),request="给这篇文章每个正文段落加一句中文摘要";
        const marginReceipt=await turn.invoke("margin_start",scope,{scope:"all",instruction:request});
        const createReceipt=await turn.invoke("task_create",scope,{template:"paper.margin",target:{scope:"all"},instructions:request});
        expect(marginReceipt.job && createReceipt.job===marginReceipt.job &&
          (createReceipt.reused || createReceipt.operationId===marginReceipt.operationId),"both tools submit one margin task");
        if(marginReceipt.done)await marginReceipt.done;
        const margins=session.messages.filter(m=>m.study?.kind==="margin");
        expect(margins.length===1,"one margin task in translation session");
        const marginMessage=margins[0],marginJob=S.studyJob(marginMessage);
        expect(marginJob,"margin job available");
        await marginJob.done;
        expect(!marginJob.error && marginMessage.study.round===1 && generations>0,"margin preview generated once: "+(marginJob.error || ""));
        expect(marginJob.target?.key===second.result && marginJob.target.key!==first &&
          marginJob.target.parentID===paper.id && marginJob.target.libraryID===library,"margin bound to adopted V2");
        expect(marginJob.margin?.rows.length>0 && marginJob.margin.rows.every(r=>r.id && r.text && r.rects?.length),"real PDF paragraphs extracted");
        expect(marginJob.cards?.length>0 && marginJob.cards.length<=2 &&
          marginJob.cards.every(c=>c.options.comment),"small sample preview generated");
        const v2pdf=Zotero.Items.getByLibraryAndKey(library,second.result);
        const v1Before=pdf.getAnnotations().filter(a=>!a.deleted).length;
        const v2Before=v2pdf.getAnnotations().filter(a=>!a.deleted).length;
        const count=marginJob.cards.length;
        await S.revisions.publish(ctx,session,message,v1,undefined,true);
        await S.changeMarks(marginJob,false);
        expect(marginJob.error && !marginJob.cards.some(c=>c.item),"changing the adopted version preserves the original preview");
        S.tasks.keepVersion(marginMessage);
        await S.changeMarks(marginJob,false);
        expect(!marginJob.error && /^已写入/.test(marginJob.receipt) && marginJob.cards.every(c=>c.item),"margin notes written to V2: "+(marginJob.error || marginJob.receipt));
        expect(v2pdf.getAnnotations().filter(a=>!a.deleted).length===v2Before+count &&
          pdf.getAnnotations().filter(a=>!a.deleted).length===v1Before,"only V2 received new annotations");
        const writtenOriginal=Zotero.Items.getByLibraryAndKey(library,annotation);
        expect(writtenOriginal && !writtenOriginal.deleted && writtenOriginal.parentID===pdf.id &&
          writtenOriginal.annotationComment==="请核对指令重标记","original V1 annotation retained after write");
        await S.changeMarks(marginJob,true);
        expect(!marginJob.error && /^已撤销/.test(marginJob.receipt) && marginJob.cards.every(c=>!c.item),"margin notes undone: "+(marginJob.error || marginJob.receipt));
        expect(v2pdf.getAnnotations().filter(a=>!a.deleted).length===v2Before &&
          pdf.getAnnotations().filter(a=>!a.deleted).length===v1Before,"V2 restored after undo");
        const kept=Zotero.Items.getByLibraryAndKey(library,annotation);
        expect(kept && !kept.deleted && kept.parentID===pdf.id &&
          kept.annotationComment==="请核对指令重标记","original V1 annotation retained after undo");
        S.tasks.discard(session,marginMessage);
        samples=0;
        const range=await turn.invoke("margin_start",scope,{requestId:"pages",scope:"range",version:2,pageFrom:3,pageTo:8});
        const entry=S.store.taskEntry(range.job),preview=S.studyJob(entry.message);
        await preview.done;
        const pages=new Set(preview.margin?.rows.map(r=>r.pageIndex));
        expect(!preview.error && preview.target.key===second.result && Math.min(...pages)===2 && Math.max(...pages)===7,
          "explicit version, pages 3 to 8 only "+(preview.error || ""));
        await S.revisions.publish(ctx,session,message,v2,undefined,true);
        expect((await turn.invoke("margin_start",scope,{requestId:"pages",scope:"range",version:2,pageFrom:3,pageTo:8})).reused,
          "repeating an accepted request replays its original receipt");
        S.tasks.discard(session,entry.message);
        // Replay the translation executor's delivery. Both the operation
        // boundary and the downstream task use production dispatch.
        const translate=S.translatePaper;
        let dispatched=0;
        try{
          S.translatePaper=async task=>{
            dispatched++;
            const t=task.message.study;
            task.result=v2pdf;
            for(const step of t.stages)step.state="done";
            Object.assign(t,{edition:v2.edition,revisions:[{...v2,adopted:true}]});
            S.revisions.track(task.thread,task.message);
          };
          samples=0;
          const call={template:"paper.translate",requestId:"combo",target:{paperKey:paper.key,margin:true,marginInstruction:"每段一句"}};
          const upstream=await S.plans.create(ctx,session,call);
          expect(upstream.scheduled==="margin" && upstream.translationSession!==session.id,"chain scheduled in independent translation thread");
          await upstream.done;
          const owner=S.store.taskEntry(upstream.job).session;
          await S.store.flush();
          for(let i=0;i<100 && !owner.messages.some(m=>m.study?.kind==="margin");i++)
            await new Promise(resolve=>win.setTimeout(resolve,50));
          const linked=owner.messages.find(m=>m.study?.kind==="margin");
          expect(linked && linked.study.instruction==="每段一句","chain delivered downstream request");
          await S.studyJob(linked).done;
          await S.plans.create(ctx,session,call);
          expect(!linked.study.error && linked.study.item===second.result && !owner.documentPlan &&
            owner.messages.filter(m=>m.study?.kind==="margin").length===1 && dispatched===1,"replaying composite request has one translation and one V2 margin");
          samples=0;
          const saved=S.templates.save({title:"译后摘要",phases:[
            {id:"a",title:"翻译",executor:"tool",tool:"paper.translate"},
            {id:"b",title:"旁注",executor:"tool",tool:"paper.margin",dependsOn:["a"]}]});
          const plan=await S.plans.create(ctx,session,{template:saved.id,target:{paperKey:paper.key}});
          await plan.done;
          const t=S.store.taskEntry(plan.job).message.study;
          const last=S.store.taskEntry(t.children?.step2)?.message.study;
          expect(t.status==="已完成" && t.outputs?.step1?.attachmentKey===second.result &&
            last?.document?.taskId===t.children.step1 && last.item===second.result && dispatched===2,
            "template linked preview to its own V2 delivery "+(t.error || t.phase)+" "+(last?.error || ""));
        }finally{S.translatePaper=translate;}
        S.store.touch();await S.store.flush();
      }finally{
        S.config=originalConfig;
        S.agentRuntime.run=originalGenerate;
      }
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
