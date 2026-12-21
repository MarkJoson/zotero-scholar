// Test-only synthetic data. Exercise real hosted tool calls without opening user PDFs.
(async()=>{
  const S=Scholar,dir=PathUtils.parent(Zotero.Profile.dir),results=[];
  const write=(name,value)=>IOUtils.writeUTF8(PathUtils.join(dir,name),value);
  let status="OK";
  try{
    await Zotero.uiReadyPromise;
    const win=Zotero.getMainWindow();
    const {cases,model,token,only}=JSON.parse(await IOUtils.readUTF8(PathUtils.join(dir,"live.json")));
    const url="http://127.0.0.1:1234/v1";
    const config={managed:{id:"test",url,model,apiKey:token,options:{timeout:180}},
      fullURL:url,fullModel:model,fullKey:token,translationConcurrency:1};
    const rows=(items,prefix)=>items.map((text,i)=>({text,id:prefix+(i+1),pageIndex:i,precise:true}));
    const item={key:"SOURCE01",libraryID:1,parentID:1,attachmentModificationTime:1,rows:rows(cases.map(r=>r.source),"a")};
    const target={key:"TARGET01",rows:rows(cases.flatMap(r=>r.target),"b"),getAnnotations:()=>[]};
    const cards=cases.map((r,i)=>({number:i+1,options:{},source:{
      key:"MARK000"+(i+1),annotationType:"highlight",annotationText:r.mark,
      annotationPosition:JSON.stringify({pageIndex:i}),getTags:()=>[]}}));
    S.pdfParagraphs=async(_,pdf)=>pdf.rows;
    // Isolate model decisions from geometry and Zotero writes, tested by host-smoke.js.
    S.migrationMarks.plan=(_,target,proposals)=>proposals.map(row=>({...row,options:{text:row.text}}));
    const job=()=>({win,config,thread:{messages:[]},ctx:{item,title:"Model evaluation"},opts:{scope:"all"},
      signal:new win.AbortController().signal,message:{study:{}},trackRemote(){},update(){}});
    const trace=task=>task.message.study.activity.at(-1).timeline.filter(e=>e.type==="tool").map(e=>e.tool);
    async function evaluate(name,fn){
      if(only && only!==name)return;
      const entry={name};
      try{Object.assign(entry,await fn());}
      catch(error){entry.error=error.message;}
      results.push(entry);
      await write("checks",JSON.stringify(results));
    }
    if(["source","toolchain"].includes(only))await evaluate(only,async()=>{
      const task=job();
      task.id="SyntheticSource001";
      task.opts={mode:"tex",arxiv:"0000.00000v1",main:"main.tex"};
      task.ctx.parent={libraryID:1,key:"TEST0001"};
      task.refresh=()=>{};
      const wd=S.translationDirectory(task.ctx.parent,task.opts.arxiv);
      await IOUtils.makeDirectory(wd,{createAncestors:true});
      const tex=String.raw`\documentclass{article}
\begin{document}
\UnexpectedIndent This is an invented example of an article with a broken command.
\end{document}`;
      const archive=PathUtils.join(wd,"source.tar");
      if(only==="toolchain")await IOUtils.copy(PathUtils.join(dir,"broken.tar"),archive);
      else await IOUtils.writeUTF8(archive,tex);
      const digest=await IOUtils.computeHexDigest(archive,"sha256");
      let failure;
      try{await S.studyEngine(task,wd,"baseline");}catch(e){failure=e;}
      if(!failure?.report?.compiler)throw Error("Expected a compiler diagnostic");
      const report=await S.projects.recover(task,failure);
      const verified=await S.studyEngine(task,wd,"baseline");
      const source=await S.studyEngine(task,wd,"workspace",{action:"read",path:"main.tex"});
      const tools=trace(task);
      const intact=only==="toolchain"?source.text.includes("\\mathbbm{1}") && source.text.includes("\\cite{demo}") &&
        !report.unresolved && !report.missingGlyphs && report.citations===1:
        source.text.includes("This is an invented example of an article with a broken command.");
      const built=task.message.study.activity.flatMap(t=>t.timeline.filter(e=>e.args?.action==="build").map(e=>e.result?.artifact || e.status));
      return {tools,built,verified:report.ok,cached:verified.cached,citations:report.citations,unresolved:report.unresolved,
        pass:!!report.ok && !!verified.cached && tools.includes("project") &&
          intact && await IOUtils.computeHexDigest(archive,"sha256")===digest};
    });
    await evaluate("migration",async()=>{
      const task={...job(),cards,target};
      await S.agentTurn(task,{agent:"migration",workspace:S.migrationWorkspace,tools:S.migrationTools,
        prompt:S.migrationPrompt,request:{A:"Version A",B:"Version B",request:"请将 A 全部高亮迁到 B。核对对应实验和结论。没有对应项请跳过。"}});
      const decisions=cards.map((c,i)=>({action:c.decision,target:c.p?.id,reason:c.rationale,
        correct:cases[i].correct===-1?c.decision==="skip":c.checked && c.p?.text===cases[i].target[cases[i].correct]}));
      return {decisions,tools:trace(task),pass:decisions.every(d=>d.correct)};
    });
    await evaluate("margin",async()=>{
      const task=job();
      task.opts.instruction="每段一句，保留关键数字。";
      let guide;
      task.update=phase=>{
        if(!guide && phase===S.toolLabels.margin_read){
          S.guidance.enqueue(task.thread,S.guidance.choices(task.thread)[0].id,"请让每条旁注都以“要点”两个字开头。");
          guide=task.thread.messages.at(-1);
        }
      };
      task.refresh=()=>{};
      task.validators=[];
      await S.agents.task("margin").run({job:task,api:S.studyAPI});
      const notes=task.cards?.map(c=>c.options.comment) || [];
      return {notes,guide:guide?.guide.state,tools:trace(task),pass:notes.length===3 && guide?.guide.state==="tool" && notes.every(t=>t.startsWith("要点"))};
    });
    await evaluate("translate",async()=>{
      const task=job();
      const translated=await S.translateRows(task,rows(cases.map(c=>c.mark),"m"),null,null,S.askStudy);
      const texts=[...translated.values()];
      return {texts,requests:task.translation.requests,pass:texts.length===3 && texts.every(t=>/[一-龥]/.test(t))};
    });
    await evaluate("repair",async()=>{
      const task=job();
      task.id="syntheticRepair001";
      task.opts={mode:"tex",arxiv:"0000.00000v1",repair:true,saved:true};
      task.ctx.parent={libraryID:1,key:"TEST0001"};
      task.hint="核对 F1 实验结论。请用 translation_draft 委托翻译接口纠正错误的否定含义，再试排、核对并选择是否采用。";
      task.refresh=()=>{};
      const wd=PathUtils.join(dir,"trial");
      await IOUtils.makeDirectory(wd);
      await IOUtils.writeUTF8(PathUtils.join(wd,"source.tar"),String.raw`\documentclass{article}
\begin{document}
\section{Experiment}
Adding the auxiliary loss did not improve F1 on the low-resource split. Training time increased slightly.
\end{document}`);
      await S.studyEngine(task,wd,"baseline");
      const {segments}=await S.studyEngine(task,wd,"prepare");
      const zh=Object.fromEntries(segments.map(r=>[r.id,r.text.includes("F1")?"添加辅助损失提高了低资源子集的 F1。训练时间略有增加。":"实验"]));
      S.translationStages.prepare(task);
      const work={job:task,dir:wd,segments,zh,layout:{},api:{check(){}}};
      await S.translationHandlers.compileDraft(work);
      await S.translationHandlers.reviewDraft(work);
      await S.translationHandlers.repairDraft(work);
      const report=task.report;
      const tools=task.thread.messages.flatMap(m=>m.steps || []).map(s=>s.tool).filter(Boolean);
      const after=zh[segments.find(r=>r.text.includes("F1")).id];
      return {tools,after,pdf:report.pdfReady,error:task.repairError,
        pass:!!report.pdfReady && !task.repairError && ["translation_draft","repair_apply","repair_decide"].every(t=>tools.includes(t)) && /未|没有|不/.test(after)};
    });
    if(results.length!==(only?1:4) || results.some(r=>!r.pass))status="Review live results";
  }catch(e){status=String(e)+"\n"+e.stack;}
  await write("result",status);
})();
