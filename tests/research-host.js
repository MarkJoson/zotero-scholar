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
   await S.store.flush();
   const raw=JSON.parse(await IOUtils.readUTF8(PathUtils.join(Zotero.Profile.dir,"scholar-sessions.json")));
   expect(Object.values(raw.research.focus.marks)[0].question===saved.question,"position persisted");
 }catch(e){result=String(e)+"\n"+e.stack;}
 await IOUtils.writeUTF8(PathUtils.join(dir,"checks"),JSON.stringify(checks));
 await IOUtils.writeUTF8(PathUtils.join(dir,"result"),result);
})();
