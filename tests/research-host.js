// Appended to the isolated test profile's XPI only.
(async()=>{
 const S=Scholar,dir=PathUtils.parent(Zotero.Profile.dir),checks=[];
 const expect=(ok,label)=>{if(!ok)throw Error(label);checks.push(label);};
 let result="OK";
 try{
   await Zotero.uiReadyPromise;
   const win=Zotero.getMainWindow(),sleep=n=>new Promise(r=>win.setTimeout(r,n));
   await sleep(1200);
   expect(Zotero.DataDirectory.dir===PathUtils.join(dir,"data"),"isolated profile");
   const checkpoint=PathUtils.join(dir,"checkpoint");
   if(await IOUtils.exists(checkpoint)){
     const prior=JSON.parse(await IOUtils.readUTF8(checkpoint));
     const paper=Zotero.Items.getByLibraryAndKey(prior.libraryID,prior.parent);
     const pdf=Zotero.Items.getByLibraryAndKey(prior.libraryID,prior.pdf);
     const reader=await Zotero.Reader.open(pdf.id);
     for(let i=0;i<100 && !reader._iframeWindow?.document?.querySelector(".scholar-action");i++)await sleep(100);
     const ctx=S.panel(reader),session=ctx.view.state().session;
     const saved=await S.agents.bindTools("reader").invoke("focus",
       {ctx,session,signal:new win.AbortController().signal},{action:"resume"});
     expect(saved.current && saved.question==="依据是什么？","resume question after restart");
     await S.batches.start();
     const task=S.store.allSessions().flatMap(s=>s.messages).find(m=>m.study?.id===prior.job).study;
     expect(task.result===prior.result && paper.getAttachments().length===3,"recover receipt without duplicate");
     const rule=S.watch.list(ctx)[0];
     for(let i=0;i<100 && rule.next<Date.now();i++)await sleep(100);
     expect(rule.next>Date.now() && rule.updates.length===2 &&
       rule.updates[0].changes[0]?.key===prior.late,"coalesce overdue checks at startup");
     await S.watch.due(win);
     expect(rule.updates.length===2,"no repeat subscription result");
   }else{
     const paper=new Zotero.Item("journalArticle");
     paper.setField("title","Metadata and file types");await paper.saveTx();
     const pdf=await Zotero.Attachments.importFromFile({file:PathUtils.join(dir,"fixture.pdf"),parentItemID:paper.id});
     const reader=await Zotero.Reader.open(pdf.id);
     for(let i=0;i<100 && !reader._iframeWindow?.document?.querySelector(".scholar-action");i++)await sleep(100);
     const ctx=S.panel(reader),root=ctx.root;
     const session=ctx.view.state().session;
     const invoke=(name,args)=>S.agents.bindTools("reader").invoke(name,{ctx,session,signal:new win.AbortController().signal},args);
     root.querySelector(".zs-research").click();
     expect(root.querySelector(".zs-lab-menu"),"open research tools");
     root.querySelector('button[data-feature="focus"]').click();
     const first=await invoke("focus",{action:"status"});
     expect(first.count>5 && first.current,"focus loaded");
     const next=await invoke("focus",{action:"next"});
     expect(next.number===first.number+1,"next paragraph");
     await invoke("focus",{action:"save",text:"依据是什么？"});
     await invoke("focus",{action:"previous"});
     const saved=await invoke("focus",{action:"resume"});
     expect(saved.current.id===next.current.id && saved.question==="依据是什么？","resume paragraph and question");
     expect(!session.usage && !pdf.getAnnotations().length,"no requests or annotations");
     for(const width of [320,420,600]){
       root.style.width=width+"px";await sleep(100);
       const pane=root.querySelector(".zs-lab-body");
       expect(pane.clientWidth>0 && pane.scrollWidth<=pane.clientWidth+2,"focus width "+width);
       expect(root.querySelector(".zs-input").getBoundingClientRect().height>0,"composer visible "+width);
     }
     root.querySelector('.zs-lab [aria-label="关闭研究工具"]').click();
     expect(root.querySelector(".zs-lab").hidden,"closed cleanly");
     S.lab.open(ctx,"memory");
     const pref=S.memory.save(ctx,session,{scope:"paper",kind:"preference",topic:"MIME",text:"保留缩写 MIME"});
     expect((await invoke("memory",{action:"list"})).records.some(r=>r.id===pref.id),"paper memory visible");
     const config=S.config,generate=S.generate,requests=[];
     S.config=()=>({...config(),baseURL:"https://fixture.invalid/v1",model:"mock",chatMissingKey:false});
     S.generate=async opts=>{
       requests.push(opts.messages[0].content);
       S.usage.record(opts.usageOwner,"chat",{prompt_tokens:90,completion_tokens:10},undefined,opts.onContextInput);
       return "测试回答";
     };
     await ctx.view.act("send","概括研究动机");
     expect(requests[0]?.includes("保留缩写 MIME"),"reader sent explicit preference");
     S.memory.mutate(ctx,pref,"forget");
     S.memory.setCompression(session,true);
     await ctx.view.act("send","介绍实验");
     expect(requests.length===2 && !requests[1].includes("保留缩写 MIME"),"forgotten memory excluded");
     expect(session.messages.at(-1).contextUsage?.input===90 && session.usage.chat.total===200,"last request separate from total");
     expect(root.querySelector(".zs-usage-detail")?.textContent.includes("上限未知") || root.textContent.includes("上限未知"),"context usage panel");
     S.config=config;S.generate=generate;
     const abstract=new Zotero.Item("journalArticle");
     abstract.setField("title","A second example");
     abstract.setField("abstractNote","The alternative description uses a different collection of metadata.");
     await abstract.saveTx();
     const other=new Zotero.Item("book");
     other.setField("title","No local file");await other.saveTx();
     let analyses=0;
     S.config=()=>({...config(),baseURL:"https://fixture.invalid/v1",model:"mock",chatMissingKey:false});
     S.generate=async opts=>{
       analyses++;
       const {papers}=JSON.parse(opts.messages.at(-1).content);
       return JSON.stringify({papers:papers.map(({key,chunks})=>{
         const {id,page,text}=chunks.find(c=>c.text.length>14);
         const valid={id,page,quote:text.slice(0,22).trim(),claim:"有题录信息",condition:"本地样本"};
         return {key,findings:[valid,{...valid,page:555}]};
       }),comparison:"样本范围有限"});
     };
     const table=await invoke("evidence",{action:"compare",question:"How is metadata stored?",items:[paper,abstract,other].map(i=>({key:i.key}))});
     const [one,two,three]=table.rows;
     expect(table.rows.length===3 && one.findings.length===1 && one.findings[0].page!==555,"reject invented location");
     expect(two.findings[0].source==="abstract" && !three.findings.length,"abstract vs absent PDF");
     await S.evidence.open(ctx,table,one,one.findings[0]);
     const repeat=await S.evidence.run(ctx,session,{project:table.project});
     expect(analyses===1 && repeat.rows.length===3,"reuse unchanged evidence");
     expect(root.querySelector(".zs-lab").dataset.feature==="evidence","open evidence from tool");
     S.config=config;S.generate=generate;
     const note=new Zotero.Item("note");
     note.parentID=paper.id;
     note.setNote('<h2>实验</h2><p>旧段</p><h2>实验</h2><p><em>保留猜想</em></p><h2>来源</h2><p><a href="https://example.org/">现有链接</a></p>');
     await note.saveTx();
     const params={snapshot:table.id,note:note.key,section:2};
     const ns=S.researchNotes;
     expect(ns.sections(ctx,note.key).length===4,"duplicate headings have distinct ordinals");
     const plan=ns.preview(ctx,params);
     expect(plan.changes.length===2 && plan.location.section===2,"preview precise section "+(plan.warning || ""));
     await invoke("research_notes",{action:"preview",...params});
     await ns.apply(ctx,plan.changes[0]);
     const inserted=note.getNote();
     expect(inserted.includes("zotero://open-pdf") && inserted.indexOf("保留猜想")<inserted.indexOf("有题录信息") &&
       inserted.indexOf("有题录信息")<inserted.indexOf("来源") && inserted.includes("https://example.org/"),"insert with native link");
     expect(ns.preview(ctx,params).unchanged.length===1,"idempotent note change");
     await ns.undo(ctx,plan.changes[0]);
     expect(!note.getNote().includes("有题录信息") && note.getNote().includes("保留猜想"),"undo only generated paragraph");
     const fresh=ns.preview(ctx,params);
     note.setNote(note.getNote().replace("保留猜想","编辑器刚刚修改"));await note.saveTx();
     let blocked=false;
     try{await ns.apply(ctx,fresh.changes[0]);}catch{blocked=true;}
     expect(blocked && note.getNote().includes("编辑器刚刚修改"),"preserve concurrent editing");
     checks.push(Zotero.BetterNotes?"Better Notes installed":"native note mode");
     paper.setField("url","https://arxiv.org/abs/2401.16889v2");
     await paper.saveTx();
     const existing=await Zotero.Attachments.importFromFile({file:PathUtils.join(dir,"fixture.pdf"),parentItemID:paper.id});
     existing.setField("title","中文译文 · arXiv 2401.16889v2 · LaTeX · 源稿版");
     await existing.saveTx();
     const preflight=()=>invoke("batches",{action:"estimate",keys:[paper.key,other.key]});
     expect((await preflight()).rows[0].estimate.requests===null,"manual title alone never proves delivery");
     const source=S.store.createLive(ctx.key,"chat","default",false);
     const info={id:"directDelivery",kind:"full",library:paper.libraryID,parent:paper.key,item:pdf.key,
       arxiv:"2401.16889v2",mode:"tex",edition:"editionOne",title:"Verified translation",status:"已完成"};
     const message={role:"assistant",text:"translation",study:info};
     source.messages.push(message);
     S.store.registerTask(source,message);
     const delivered=await S.publishEdition({parent:paper,output:PathUtils.join(dir,"fixture.pdf"),
       title:existing.getField("title"),edition:info.edition,owner:info,ensure:expect,valid(){},session:source,message});
     info.result=delivered.key;
     S.revisions.track(source,message);
     expect(info.result!==existing.key && info.publication.proof==="imported","independent publication with same title");
     const estimate=await preflight();
     expect(estimate.rows[0]?.estimate.requests===0 && estimate.skipped.length===1,"no-cost preflight and skip non-arXiv");
     S.lab.open(ctx,"batches");
     const batch=await invoke("batches",{action:"submit",keys:[paper.key],note:true,repair:false,request:"test-run"});
     const latest=()=>S.batches.snapshot(ctx).find(g=>g.batch===batch.batch).rows[0];
     for(let i=0;i<100 && !latest().note && !latest().error;i++)await sleep(100);
     expect(latest().status==="已入库" && latest().note,"adopted edition drives preview "+JSON.stringify(latest()).slice(0,220));
     expect(ctx.view.state().session===session && paper.getAttachments().length===3,"no focus theft or duplicate PDF");
     expect((await invoke("batches",{action:"list"})).tasks.some(t=>t.id===latest().job),"global queue links to task");
     const repeated=await invoke("batches",{action:"submit",keys:[paper.key],note:true,repair:false,request:"test-run"});
     expect(repeated.batch===batch.batch,"batch idempotence");
     S.lab.open(ctx,"watch",{snapshot:table.id});
     const rule=await invoke("watch",{action:"create",snapshot:table.id,keywords:"TopicXYZ",frequency:"daily"});
     const added=new Zotero.Item("journalArticle");
     added.setField("title","TopicXYZ article");
     added.setField("abstractNote","A new metadata record with contradictory experimental results.");
     await added.saveTx();
     const {update}=await invoke("watch",{action:"check",id:rule.id});
     expect(update?.changes.length===1 && update.changes[0].key===added.key,"local subscription identifies one change");
     added.setField("title","TopicXYZ article, revised metadata");await added.saveTx();
     expect(!(await invoke("watch",{action:"check",id:rule.id})).update,"metadata edit did not trigger another notice");
     await invoke("watch",{action:"skip",id:rule.id,entry:update.id});
     expect(!root.querySelector(".zs-research").dataset.count,"skip clears badge");
     await invoke("watch",{action:"pause",id:rule.id});
     expect(S.watch.list(ctx)[0].paused,"subscription paused");
     await invoke("watch",{action:"resume",id:rule.id});
     const model=S.lab.generate;
     S.lab.generate=async (ctx,owner,{text})=>{
       const {papers}=JSON.parse(text);
       expect(papers.length===1 && papers[0].key===added.key,"only new material sent");
       return JSON.stringify({comparison:"新证据与上轮相反",papers:papers.map(({key,chunks:[c]})=>({
         key,findings:[{id:c.id,page:c.page,claim:"反例",quote:c.text}]}))});
     };
     const reviewed=await invoke("watch",{action:"compare",entry:update.id,id:rule.id});
     S.lab.generate=model;
     expect(reviewed.before===table.id && reviewed.after!==table.id,"latest comparison references both versions");
     const beforeNote=note.getNote();
     const preview=await invoke("watch",{action:"preview",id:rule.id,entry:update.id});
     expect(preview.pending && note.getNote()===beforeNote,"comparison creates preview only");
     const folder=new Zotero.Collection();
     folder.name="固定分类";await folder.saveTx();
     const second=await invoke("watch",{action:"create",question:"第二个测试",scope:"collection",
       collectionKey:folder.key,keywords:"TopicXYZ"});
     expect(second.baseline===0,"existing papers outside the collection are excluded");
     added.addToCollection(folder.id);await added.saveTx();
     const scoped=await invoke("watch",{action:"check",id:second.id});
     expect(scoped.update?.changes[0]?.key===added.key,"new member of the subscribed collection");
     await invoke("watch",{action:"remove",id:second.id});
     expect(S.watch.list(ctx).length===1,"remove subscription");
     const recovery=PathUtils.join(dir,"restart-research");
     if(await IOUtils.exists(recovery)){
       // Simulate a persisted write intent whose attachment was imported before
       // the final receipt reached disk. The next real launch must reconcile it.
       const retry={...info,id:"interruptedDelivery",status:"进行中",stage:"publish",edition:"editionTwo"};
       delete retry.result;
       retry.publication={library:paper.libraryID,parent:paper.key,known:[pdf.key,existing.key],
         title:existing.getField("title"),sha256:info.publication.sha256,edition:retry.edition,operation:"publish/restart"};
       source.messages.push({role:"assistant",text:"interrupted",study:retry});
       S.store.registerTask(source,source.messages.at(-1));
       await S.store.intents.begin(S.publicationIntent(source,retry,retry.publication));
       S.watch.list(ctx)[0].next=Date.now()-4*86400000;
       const late=new Zotero.Item("book");late.setField("title","TopicXYZ missed during shutdown");await late.saveTx();
       await IOUtils.writeUTF8(PathUtils.join(dir,"checkpoint"),JSON.stringify({
         libraryID:paper.libraryID,parent:paper.key,pdf:pdf.key,result:delivered.key,job:retry.id,late:late.key}));
       S.store.touch();
     }
     await S.store.flush();
     const raw=await S.store.readPersisted();
     expect(Object.values(raw.research.focus.marks)[0].question===saved.question,"position persisted");
   }
 }catch(e){result=String(e)+"\n"+e.stack;}
 await IOUtils.writeUTF8(PathUtils.join(dir,"checks"),JSON.stringify(checks));
 await IOUtils.writeUTF8(PathUtils.join(dir,"result"),result);
})();
