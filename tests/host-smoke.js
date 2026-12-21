// Appended only to the test copy. Never ship this file.
(async () => {
  const S = Scholar;
  const dir = PathUtils.parent(Zotero.Profile.dir);
  const log = [];
  const assert = (ok, what) => {
    if (!ok) throw new Error("Failed: " + what);
    log.push(what);
  };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const check = async (fn, label) => {
    for (let i = 0; i < 80; i++) {
      if (fn()) { assert(true,label); return; }
      await wait(100);
    }
    assert(false,label);
  };
  let result = "OK";
  try {
    await Zotero.uiReadyPromise;
    await wait(1800);
    const win = Zotero.getMainWindow(), doc = win.document;
    const libraryTab=win.Zotero_Tabs.selectedID;
    assert(Zotero.DataDirectory.dir === PathUtils.join(dir,"data"), "isolated library");
    assert(doc.getElementById("scholar-import"),"library toolbar");
    assert(typeof S.version==="string" && S.version.length>0,"runtime version "+S.version);
    const summaryColumns=()=>Zotero.ItemTreeManager.getCustomColumns("main").filter(c=>c.pluginID===S.id);
    assert(summaryColumns().length===1,"single native Scholar column");
    win.resizeTo(1360,860);
    S.alert = (_,text) => { log.push("alert " + text); };
    const replayPaper=await IOUtils.exists(PathUtils.join(dir,"source.tar"));
    const shot=async name=>{
      if(replayPaper)return;
      await wait(260);
      await IOUtils.writeUTF8(PathUtils.join(dir,"capture-"+name),"ready");
      await wait(750);
    };
    const modal = S.settings(win);
    assert(modal.open, "open settings");
    modal.close();
    const atom='<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>https://arxiv.org/abs/1706.03762v5</id><title>Attention Is All You Need</title><author><name>Ashish Vaswani</name></author><published>2017-06-12</published><summary>Test</summary></entry></feed>';
    const results=await S.runCatalog({win:{AbortSignal:win.AbortSignal,AbortController:win.AbortController,fetch:async(url,options)=>{
      assert(url.startsWith("https://export.arxiv.org/api/query?search_query=") && options.credentials==="omit","arXiv keyword query");
      return {ok:true,text:async()=>atom};
    }}},{kind:"online",value:"attention transformer"});
    assert(results.results[0].id==="1706.03762v5","arXiv result");
    const cachedSearch=await S.runCatalog({win:{fetch:()=>{throw Error("unexpected search request");}}},
      {kind:"online",value:"attention transformer"});
    assert(cachedSearch.results[0].id===results.results[0].id,"repeat search is local");
    let requests=0;
    const offline={AbortController:win.AbortController,AbortSignal:win.AbortSignal,fetch:async url=>{
      requests++;
      return new win.Response(url.includes("/pdf/")?"%PDF-offline":"simulated source");
    }};
    const fileJob=key=>({win:offline,ctx:{parent:{libraryID:1,key}},update(){}});
    for(const kind of ["pdf","src"]){
      const files=await Promise.all(["CACHE001","CACHE002"].map(key=>S.arxiv.file(fileJob(key),"2401.16889v3",kind)));
      const third=await S.arxiv.file(fileJob("CACHE003"),"2401.16889v3",kind);
      assert(await IOUtils.readUTF8(files[0])===await IOUtils.readUTF8(third),"cached file across parents "+kind);
    }
    assert(requests===2,"one PDF and one source download for three parents");
    {
      const configKey="extensions.zotero.scholar.config";
      const saved=Services.prefs.getStringPref(configKey,"{}");
      const ctl=new win.AbortController();
      const host=()=>S.agents.delegate("host_command",{ctx:{win},signal:ctl.signal},
        {command:"printf 'fixture only'",directory:dir,reason:"测试本机命令"});
      assert(!S.agents.hasTool("host_command","repair") && !S.agents.hasTool("host_command","source"),"no unattended host access");
      Services.prefs.setStringPref(configKey,JSON.stringify({localOnly:true}));
      const cached=await S.arxiv.file(fileJob("CACHE004"),"2401.16889v3","src");
      assert(await IOUtils.exists(cached),"local-only arXiv cache read");
      let blocked=false;
      try{await S.arxiv.file(fileJob("CACHE004"),"2401.16889v4","src");}catch(e){blocked=e.message.includes("仅本机");}
      assert(blocked && requests===2,"local-only uncached arXiv request never sent");
      assert(await host().then(()=>false,e=>e.message.includes("仅本机")),"local-only blocks host commands");
      Services.prefs.setStringPref(configKey,saved);
      const pending=host().catch(e=>e);
      const dialog=()=>doc.querySelector(".scholar-host-approval");
      assert(dialog()?.open && dialog().textContent.includes(dir) && dialog().textContent.includes("printf"),"command and working directory visible before permission");
      dialog().querySelector("button").click();
      assert((await pending).message?.includes("未授权") && !dialog(),"one-shot rejection");
      const run=host();
      dialog().querySelector("button:last-child").click();
      const reply=await run;
      assert(reply.exitCode===0 && reply.stdout==="fixture only","approved Linux host command");
      const again=host().catch(e=>e);
      assert(dialog()?.open,"approval never remembered");
      ctl.abort();
      assert((await again).code==="ABORTED" && !dialog(),"stop dismisses prompt");
    }
    const data = S.parseAtom(atom,"1706.03762");
    const pane=win.ZoteroPane;
    const topic=new Zotero.Collection();
    topic.name="强化学习";
    await topic.saveTx();
    const leaf=new Zotero.Collection();
    leaf.name="离线RL";
    leaf.parentID=topic.id;
    await leaf.saveTx();
    const importWin={document:doc,ZoteroPane:pane,AbortSignal:win.AbortSignal,AbortController:win.AbortController,
      fetch:async()=>{throw Error("unexpected second arXiv metadata query");}};
    await pane.collectionsView.selectCollection(leaf.id);
    doc.getElementById("scholar-import").click();
    const launch=S.openLibrary(win),inputArxiv=launch.root.querySelector(".zs-arxiv-id");
    const folderArxiv=launch.root.querySelector(".zs-arxiv-card select");
    assert(!doc.querySelector(".scholar-modal[open]") && doc.activeElement===inputArxiv &&
      launch.view.state().session.pending && !launch.root.querySelector(".zs-input").disabled,"arXiv opens inside chat, normal composer enabled");
    assert(+folderArxiv.value===leaf.id && folderArxiv.title==="我的文库 / 强化学习 / 离线RL","nested import destination");
    inputArxiv.value=data.id;inputArxiv.dispatchEvent(new win.Event("input"));
    launch.root.querySelector('.zs-arxiv-modes [value="translate"]').click();
    await shot("query");
    launch.root.querySelector('.zs-arxiv-card .zs-work-actions button').click();
    assert(!launch.root.querySelector(".zs-arxiv-card") && launch.view.state().project.sessions.length===0,"cancel creates no session");
    await launch.view.act("send","/导入 "+data.id);
    const importSession=launch.view.state().session;
    const saveRecord=launch.root.querySelector(".zs-arxiv-card .zs-work-primary");
    saveRecord.click();saveRecord.click();
    await check(()=>importSession.messages[0]?.arxiv?.state==="done","import metadata without a model");
    const savedPaper=importSession.messages[0].arxiv;
    assert(importSession.messages.length===1 && !importSession.remoteId && savedPaper.mode==="metadata","same receipt after double submit");
    await shot("querydone");
    S.store.remove(launch.key,importSession.id);
    launch.cleanup();
    const acquire=async collection=>S.agents.delegate("arxiv_import",{ctx:{win:importWin,libraryID:Zotero.Libraries.userLibraryID},
      collection,signal:new win.AbortController().signal},{arxiv:data.id});
    const parent=Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID,savedPaper.paperKey);
    assert(parent.inCollection(leaf.id) && !parent.inCollection(topic.id) && savedPaper.created,"new paper saved only to leaf");
    assert(parent.getField("title")===data.title && parent.getCreators().length===1,"record");
    assert(!(await acquire(topic)).created && parent.inCollection(topic.id) && parent.inCollection(leaf.id),"reuse and add to chosen folder without moving");
    await pane.collectionsView.selectLibrary(Zotero.Libraries.userLibraryID);
    await acquire(null);
    assert(parent.getCollections().length===2,"root preserves existing folders");
    const again = await S.importRecord(data,parent,false);
    assert(again.id === parent.id,"match");
    parent.setField("title","Shared MIME-info Database");
    parent.setCreators([Zotero.Utilities.cleanAuthor("Thomas Leonard","author")]);
    parent.setField("date","2018");
    await parent.saveTx();
    await win.ZoteroPane.selectItem(parent.id);
    doc.getElementById("scholar-library").click();
    const lib=S.openLibrary(win);
    const publicView=lib.view;
    assert(publicView.state().library && publicView.state().session.backend==="opencode","public session");
    const mode=lib.root.querySelector(".zs-backend");
    const startInput=lib.root.querySelector(".zs-input");
    assert(!startInput.disabled && publicView.state().project.sessions.length===0 &&
      !lib.root.querySelector(".zs-switch").clientHeight && mode.value==="opencode","empty library is ready");
    await shot("library");
    startInput.value="保留输入";
    startInput.dispatchEvent(new win.Event("input"));
    for(const backend of ["chat","opencode"]){
      mode.value=backend;
      mode.dispatchEvent(new win.Event("change"));
      assert(startInput.value==="保留输入" && publicView.state().session.backend===backend &&
        publicView.state().project.sessions.length===0,"switch backend before first send");
    }
    assert(lib.root.clientWidth>200 && lib.root.clientHeight>300,"library visible");
    lib.root.querySelector(".zs-attach").click();
    assert(publicView.state().session.papers?.[0].title.includes("MIME") && publicView.state().session.draft==="保留输入","attach selected without modifying input");
    const libInput=lib.root.querySelector("textarea");
    const preserved=libInput.value;
    await publicView.act("send","/搜索 attention transformer");
    lib.root.querySelector(".zs-result").click();
    assert(lib.root.querySelector(".zs-arxiv-id").value===data.id,"search result fills card");
    lib.root.querySelector(".zs-arxiv-card .zs-work-actions button").click();
    await publicView.act("draft",preserved);
    publicView.render();
    lib.root.querySelector('[aria-label="导入 arXiv ID"]').click();
    assert(libInput.value===preserved && lib.root.querySelector(".zs-arxiv-id"),"separate unsent import");
    lib.root.querySelector(".zs-arxiv-card .zs-work-actions button").click();
    assert(libInput.value===preserved,"import preserves chat draft");
    lib.root.querySelector(".zs-shortcuts button").click();
    const query=lib.root.querySelector(".zs-choice-input");
    assert(query && libInput.value===preserved,"shortcut keeps draft");
    query.value="MIME";
    query.dispatchEvent(new win.Event("input"));
    lib.root.querySelector(".zs-choice-card .zs-work-primary").click();
    await check(()=>publicView.state().session.messages.at(-1)?.choice?.status==="done","local search complete");
    assert(libInput.value===preserved,"search keeps draft");
    libInput.value="";
    libInput.dispatchEvent(new win.Event("input"));
    const pub=publicView.state().session;
    log.push(pub.messages.at(-1).text);
    assert(pub.messages.at(-1).results?.[0].key===parent.key,"search library");
    await publicView.act("archive",{id:pub.id,flag:true});
    assert(!libInput.disabled && publicView.state().session.pending &&
      lib.root.querySelector(".zs-all").clientHeight>0 && !lib.root.querySelector(".zs-more").clientHeight,"last archived keeps history and input");
    libInput.value="/统计";
    libInput.dispatchEvent(new win.Event("input"));
    libInput.dispatchEvent(new win.KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}));
    await check(()=>publicView.state().session.status==="idle" && publicView.state().session.messages.length===2,
      "send with Enter after last archive");
    const generated=publicView.state().session;
    assert(generated.backend==="opencode" && publicView.state().project.sessions.length===2,"first send creates exactly one");
    const deletion=async(root,trigger)=>{
      trigger.click();
      const pop=root.querySelector(".zs-delete-pop");
      await check(()=>pop?.open && (!pop.querySelector(".zs-delete-confirm").disabled || pop.querySelector('[role=status]').style.color.includes("danger")),"deletion popover ready");
      const inputs=[...pop.querySelectorAll("input")];
      assert(inputs.length===4+Number(!!pop.querySelector('[name=tasks]')) && inputs.every(i=>!i.checked),"cleanup starts unchecked "+pop.textContent);
      return pop;
    };
    const remove=async(pop,...options)=>{
      for(const name of options){
        const input=pop.querySelector('[name="'+name+'"]');
        assert(!input.disabled,"available cleanup "+name);
        input.click();
      }
      pop.querySelector(".zs-delete-confirm").click();
      await check(()=>!pop.open || pop.querySelector(".zs-delete-confirm").hidden,"deletion finished");
      assert(!pop.open,"record removed "+pop.textContent);
    };
    const sessionPop=async root=>{
      root.querySelector(".zs-more").click();
      return deletion(root,root.querySelector(".zs-menu-danger"));
    };
    const emptyCleanup=await sessionPop(lib.root);
    assert([...emptyCleanup.querySelectorAll("input")].every(i=>i.disabled),"local-only session has no related assets");
    await remove(emptyCleanup);
    assert(!libInput.disabled && publicView.state().session.pending && !libInput.value,"last removal keeps input ready");
    const oldReceipt={role:"assistant",local:true,text:"全文翻译",study:{id:"old",kind:"full",title:"上次任务",library:parent.libraryID,parent:parent.key,status:"未完成",failed:true}};
    pub.messages.unshift(oldReceipt);
    await publicView.act("archive",{id:pub.id,flag:false});
    const oldButton=lib.root.querySelector(".zs-delete-record");
    assert(!lib.root.querySelector(".zs-dock button"),"no duplicate library task bar");
    const oldPop=await deletion(lib.root,oldButton);
    oldPop.querySelector("button").click();
    await wait(50);
    assert(pub.messages[0]===oldReceipt && oldButton.isConnected,"cancel keeps receipt");
    await remove(await deletion(lib.root,oldButton));
    assert(!lib.root.querySelector(".zs-study-message") && !lib.root.querySelector('[data-study="full"]') &&
      pub.messages.length===3 && lib.root.querySelector(".zs-result"),"history deletion keeps following chat and clears dock");
    if(await IOUtils.exists(PathUtils.join(dir,"saved-zh.json"))){
      const paper=new Zotero.Item("preprint");
      const arxiv="2401.16889v2";
      const title="Reinforcement Learning for Versatile, Dynamic, and Robust Bipedal Locomotion Control";
      paper.setField("title",title);
      paper.setField("url","https://arxiv.org/abs/"+arxiv);
      await paper.saveTx();
      const folder=S.translationDirectory(paper,arxiv);
      await IOUtils.makeDirectory(folder,{createAncestors:true});
      for(const name of ["source.tar","zh.json","quality.json"])
        await IOUtils.copy(PathUtils.join(dir,"saved-"+name),PathUtils.join(folder,name));
      S.store.create(lib.key,"opencode","default");
      const session=publicView.state().session;
      session.title="全文翻译 · "+title;
      session.messages.push({...oldReceipt,study:{...oldReceipt.study,parent:paper.key,title,mode:"tex",arxiv}});
      publicView.render();
      await check(()=>lib.root.querySelector(".zs-translation")?.textContent.includes("同版最近一次编译"),"old report loaded");
      const launch=S.startStudy;
      let task;
      S.startStudy=(...args)=>task=launch(...args);
      lib.root.querySelector(".zs-translation .zs-work-primary").click();
      S.startStudy=launch;
      await task.done;
      assert(task.result && !task.error && task.report.pages && !task.translation && !task.repair,
        "cached paper compiled and saved offline "+task.error);
      await publicView.act("send","哪里出了问题？");
      assert(session.messages.at(-1).text.includes("中文 PDF 已入库") && !session.remoteId,"diagnose without API key");
      await shot("recovered");
      await remove(await sessionPop(lib.root),"tasks","pdf","cache");
      await Zotero.Items.trashTx(paper.id);
    }
    const standalone=new Zotero.Item("note");
    standalone.setNote("independent");
    await standalone.saveTx();
    const trashed=new Zotero.Item("book");
    trashed.setField("title","In trash");
    await trashed.saveTx();
    await Zotero.Items.trashTx(trashed.id);
    const libraryTotal=async()=> (await Zotero.Items.getAll(parent.libraryID,true,false))
      .filter(i=>i.isRegularItem() && !i.deleted).length;
    const expected=await libraryTotal();
    await publicView.act("send","文献库有多少个文献？");
    log.push(pub.messages.at(-1).text);
    assert(expected>0 && pub.messages.at(-1).local && pub.messages.at(-1).text.includes("共有 "+expected+" 条文献。") && !pub.remoteId,"count library offline without credentials");
    await shot("count");
    await publicView.act("draft","保留草稿");
    lib.root.querySelector('[aria-label="统计文库总数"]').click();
    await check(()=>pub.messages.at(-1)?.choice?.status==="done","count shortcut");
    assert(pub.draft==="保留草稿" && pub.messages.at(-1).text.includes("共有 "+expected+" 条文献。"),"count keeps draft");
    await win.ZoteroPane.selectItem(parent.id);
    await publicView.act("attach");
    await publicView.act("attach");
    assert(pub.papers.length===1 && pub.papers[0].key===parent.key && pub.draft==="保留草稿" &&
      lib.root.querySelector(".zs-pinned-badge")?.textContent==="仅题录","pin metadata without overwriting draft");
    lib.root.querySelector(".zs-pinned-remove").click();
    assert(!pub.papers.length && pub.draft==="保留草稿","remove pinned paper");
    await publicView.act("send","/标记 待读");
    assert(!parent.hasTag("待读"),"no write before review");
    await shot("results");
    assert(lib.root.querySelector(".zs-choice-input").value==="待读","tag command opens inline review");
    lib.root.querySelector(".zs-choice-card .zs-work-primary").click();
    await check(()=>pub.messages.at(-1).choice?.status==="done" && parent.hasTag("待读"),"tag written");
    const group=new Zotero.Collection();
    group.name="Documents";
    await group.saveTx();
    await win.ZoteroPane.selectItem(parent.id);
    lib.root.querySelector('[aria-label="加入已有分类"]').click();
    const folder=lib.root.querySelector(".zs-choice-card select");
    folder.value=String(group.id);
    folder.dispatchEvent(new win.Event("change"));
    await shot("foldercard");
    lib.root.querySelector(".zs-choice-card .zs-work-primary").click();
    await check(()=>pub.messages.at(-1).choice?.status==="done" && parent.inCollection(group.id),"collection written");
    await shot("folderdone");
    const counted=await S.runCatalog(lib,S.catalogCommand("/统计 当前分类"),[],null,false,group);
    assert(counted.text.includes("「Documents」共有 1 条文献。"),"collection count");
    const undoFolder=()=>[...lib.root.querySelectorAll(".zs-undo-catalog")].filter(b=>!b.hidden).at(-1);
    undoFolder().click();
    assert(parent.inCollection(group.id) && lib.root.querySelector(".zs-choice-card").textContent.includes("撤销"),"undo preview");
    lib.root.querySelector(".zs-choice-card .zs-work-primary").click();
    await check(()=>!parent.inCollection(group.id) && !pub.messages.at(-1).choice.undo?.rows?.length,"undo only selected folder addition");
    assert(parent.hasTag("待读"),"folder undo preserves prior tags");
    lib.root.querySelector(".zs-collapse").click();
    assert(!lib.root.isConnected && lib.deck.style.display!=="none","native pane restored");
    const reopened=S.openLibrary(win);
    assert(reopened.view.state().session.id===pub.id,"reopen public project");
    reopened.cleanup();
    const item = await Zotero.Attachments.importFromFile({file:PathUtils.join(dir,"fixture.pdf"),parentItemID:parent.id});
    await Zotero.Fulltext.indexItems([item.id],{complete:true});
    const afterPDF=await S.runCatalog(lib,S.catalogCommand("/统计"));
    assert(afterPDF.text.includes("共有 "+expected+" 条文献。"),"PDF attachment excluded");
    const reader = await Zotero.Reader.open(item.id);
    await check(() => reader._iframeWindow?.document?.querySelector(".scholar-action"),"reader toolbar");

    reader._iframeWindow.document.querySelector(".scholar-action").click();
    const ctx = S.panel(reader);
    await wait(500);
    const box = ctx.root.getBoundingClientRect(), frame = reader._iframe.getBoundingClientRect();
    log.push([box.toJSON(),frame.toJSON()]);
    assert(box.width > 220 && box.height > 280 && frame.right <= box.left+2,"side by side");
    const grip=ctx.root.querySelector(".zs-grip");
    grip.dispatchEvent(new win.KeyboardEvent("keydown",{key:"ArrowLeft"}));
    assert(ctx.root.clientWidth>box.width+10,"resized reader");
    grip.dispatchEvent(new win.MouseEvent("dblclick"));
    const drag=(type,x,buttons)=>win.windowUtils.sendMouseEvent(type,x,box.top+250,0,1,0,false,0,1,true,false,buttons);
    drag("mousemove",box.left+3,0);
    drag("mousedown",box.left+3,1);
    drag("mousemove",box.left-41,1);
    drag("mouseup",box.left-41,0);
    await wait(200);
    log.push([ctx.root.clientWidth,grip.getAttribute("aria-valuenow")]);
    assert(ctx.root.clientWidth>box.width+25,"mouse drag");
    grip.dispatchEvent(new win.MouseEvent("dblclick"));
    assert(ctx.view.state().project.sessions.length===0 && !ctx.root.querySelector(".zs-input").disabled &&
      ctx.root.querySelector(".zs-backend").value==="chat","empty reader is ready");
    await ctx.view.act("page");
    assert(ctx.view.state().selection?.pageIndex===0 && ctx.view.state().selection.text.length>10,"current page");
    const inner=reader._internalReader, pdfView=inner._primaryView;
    const popupArgs=Components.utils.cloneInto({rect:[325,260,625,280],annotation:{
      text:"The MIME database is used to store information about the known file types.",position:{pageIndex:0}
    }},reader._iframeWindow);
    pdfView._onSetSelectionPopup(popupArgs);
    const popup=()=>reader._iframeWindow.document.querySelector(".selection-popup .scholar-selection");
    await check(popup,"popup mounted");
    assert(reader._iframeWindow.getComputedStyle(popup().parentElement).borderTopWidth==="0px","no extra divider");
    await shot("popup");
    popup().firstChild.click();
    pdfView._onSetSelectionPopup(null);
    async function measurePopup(){
      const samples=[];
      const until=async condition=>{
        const start=win.performance.now();
        while(!condition()){
          if(win.performance.now()-start>1500)throw Error("selection popup timeout");
          await wait(4);
        }
      };
      for(let i=0;i<50;i++){
        await until(()=>!popup());
        const start=win.performance.now();
        pdfView._onSetSelectionPopup(popupArgs);
        await until(()=>popup()?.firstChild?.getBoundingClientRect().width>0);
        samples.push(win.performance.now()-start);
        pdfView._onSetSelectionPopup(null);
      }
      const p95=samples.sort((a,b)=>a-b)[47];
      assert(p95<=200,"50 warm selection popups p95 "+p95.toFixed(1)+" ms");
    }
    assert(ctx.view.state().selection?.text.startsWith("The MIME"),"selection");
    assert(ctx.root.querySelector(".zs-selection").clientHeight>0,"quote visible");
    await shot("selection");
    assert(ctx.root.querySelector(".zs-context").getBoundingClientRect().y>box.top+box.height*.5,"selection near composer");
    let config = S.settings(win);
    const field=id=>config.querySelector('[data-field="'+id+'"]');
    const change=(id,value)=>{
      const f=field(id);
      f.value=value;
      f.dispatchEvent(new win.Event("input"));
      f.dispatchEvent(new win.Event("change"));
    };
    const available=(id,m)=>Array.from(field(id).options).some(o=>o.value===m);
    assert(field("translation-concurrency").value==="16" && available("translation-concurrency","1") &&
      available("translation-concurrency","16"),"translation concurrency selector");
    change("name","本机测试服务");
    change("url","https://test.invalid/v1");
    assert(config.textContent.includes("请填写 API Key 后自动获取模型"),"wait for remote API key");
    change("url","http://127.0.0.1:1234/v1");
    await check(()=>config.textContent.includes("未发送API Key"),"missing API key");
    change("secret","invalid-test");
    await check(()=>config.textContent.includes("已发送API Key"),"rejected API key");
    change("secret","Bearer synthetic-test");
    await check(()=>available("chat-model","demo"),"auto index");
    const fetchModels=config.querySelector('[aria-label="获取模型"]');
    fetchModels.click();
    assert(fetchModels.disabled && fetchModels.textContent.includes("获取中"),"index feedback");
    await check(()=>!fetchModels.disabled && fetchModels.textContent.includes("获取模型"),"index restored");
    change("chat-model","demo");
    change("translate-endpoint","chat");
    change("translate-model","translate");
    config.querySelector('[aria-label="新增"]').click();
    const added=field("endpoint").value;
    change("name","全文翻译");
    change("url","http://127.0.0.1:1234/v1");
    change("secret","synthetic-test");
    await check(()=>config.textContent.includes("已索引 36 个模型"),"new endpoint indexed");
    for(const role of ["chat","translate","full","oc"])
      assert(available(role+"-endpoint",added),"new endpoint selectable "+role);
    change("full-endpoint",added);
    change("full-model","full");
    const env = Components.classes["@mozilla.org/process/environment;1"].getService(Components.interfaces.nsIEnvironment);
    const cached=!!env.get("SCHOLAR_TEST_CACHE");
    const testRuntime=cached || !!env.get("SCHOLAR_TEST_ARCHIVE");
    assert(!field("kind") && !available("oc-endpoint","oc"),"no service mode");
    const tab=id=>config.querySelector('[data-tab="'+id+'"]');
    const save=()=>config.querySelector(".scholar-submit").click();
    tab("privacy").click();
    assert(field("local-only").clientHeight && !field("local-only").checked &&
      field("max-translation-requests").value==="0","privacy tab and unlimited defaults");
    change("max-translation-requests","500");
    change("max-translation-chars","5000000");
    tab("models").click();
    assert(!field("oc-endpoint").getBoundingClientRect().width,"OpenCode on separate tab");
    change("name","");
    change("endpoint","chat");
    tab("oc").click();
    save();
    assert(config.open && field("endpoint").value===added && doc.activeElement===field("name") &&
      config.textContent.includes("缺少名称"),"locate incomplete hidden provider");
    await shot("validation");
    change("name","全文翻译");
    tab("oc").click();
    change("oc-endpoint",added);
    tab("models").click();
    save();
    assert(config.open && doc.activeElement===field("oc-model"),"locate missing OpenCode model");
    change("oc-model","agent");
    config.querySelector('[aria-label="管理接入点"]').click();
    assert(field("endpoint").value===added && field("url").getBoundingClientRect().width,"manage bound provider");
    config.querySelector('[aria-label="新增"]').click();
    const blank=field("endpoint").value;
    change("full-endpoint",blank);
    change("endpoint",added);
    save();
    assert(config.open && field("endpoint").value===blank && doc.activeElement===field("url"),"bound draft must have URL");
    change("full-endpoint",added);
    change("full-model","full");
    change("endpoint",added);
    tab("models").focus();
    let downloads=0;
    if(testRuntime){
      const original=win.fetch.bind(win);
      win.fetch=(url,opts)=>{
        if(typeof url==="string" && url.startsWith("https://github.com/anomalyco/opencode/")){
          downloads++;
          assert(!cached,"cached runtime must never attempt a download");
          assert(url.endsWith("/v2.6.4/opencode-linux-x64.tar.gz") && !opts.headers && opts.credentials==="omit","pinned release URL");
          return original("http://127.0.0.1:1234/runtime",opts);
        }
        return original(url,opts);
      };
    }
    if(testRuntime && !cached){
      const base=PathUtils.join(Zotero.Profile.dir,"scholar-opencode","runtime");
      await IOUtils.makeDirectory(base,{createAncestors:true,ignoreExisting:true});
      const bad=PathUtils.join(base,"opencode-linux-x64.tar.gz");
      await IOUtils.writeUTF8(bad,"damaged");
      let error="";
      try{await S.runtime.ensure(win);}catch(e){error=e.message;}
      log.push(error);
      assert(error.includes("校验失败") && !downloads,"invalid archive blocked before unpack");
      await IOUtils.remove(bad);
      await IOUtils.remove(base);
      await IOUtils.remove(PathUtils.parent(base));
      await S.runtime.inspect();
    }
    const checkModel=async(role,expected="ok")=>{
      const feedback=config.querySelector('[data-test-result="'+role+'"]');
      field(role+"-test").click();
      assert(feedback.dataset.state==="running","test instant feedback "+role);
      await check(()=>feedback.dataset.state!=="running","model test ended "+role);
      assert(feedback.dataset.state===expected && !feedback.textContent.includes("PRIVATE"),
        role+" result "+feedback.textContent);
    };
    await checkModel("chat");
    await checkModel("translate");
    await checkModel("full");
    change("chat-model","model-1");
    await checkModel("chat","error");
    assert(field("chat-model").selectedOptions[0].textContent.startsWith("! "),"failed model marked");
    change("chat-model","demo");
    assert(field("chat-model").selectedOptions[0].textContent.startsWith("✓ "),"previous result restored");
    await shot("settings");
    config.querySelector(".scholar-submit").click();
    await check(()=>!config.open,"settings and credentials saved");
    assert(!Services.prefs.getStringPref("extensions.zotero.scholar.config").includes("synthetic-test"),"no API key in preferences");
    assert(!Services.prefs.getStringPref("extensions.zotero.scholar.config").includes(blank),"discard unused blank draft");
    assert(S.config().model==="demo" && S.config().translateModel==="translate" && S.config().translateURL===S.config().baseURL,"settings saved");
    assert(S.config().fullModel==="full" && S.config().fullKey==="synthetic-test","independent full translation route");
    assert(S.config().translationConcurrency===16,"default translation concurrency");
    assert(S.config().maxTranslationRequests===500 && S.config().maxTranslationChars===5000000,"translation limits persisted");
    const v = ctx.view;
    const input = ctx.root.querySelector("textarea");
    input.value="用一个例子解释 MIME 数据库的作用。";
    input.dispatchEvent(new win.Event("input"));
    ctx.root.querySelector(".zs-send").click();
    assert(input.value === "", "composer cleared");
    const first = v.state().session;
    const ui = selector => ctx.root.querySelector(selector);
    assert(ui(".zs-progress") && !ui(".zs-progress").parentNode.querySelector(".zs-tools").getBoundingClientRect().width,"pending answer hides actions");
    ui(".zs-new").click();
    ui('[aria-label="新建会话"] button:last-child').click();
    assert(v.state().session.backend==="opencode","new dropdown");
    assert(!ui(".zs-progress"),"background progress hidden when switching");
    assert(first.status === "running" && first !== v.state().session, "background");
    await check(()=>first.status!=="running","request finished");
    assert(first.status === "idle" && first.messages[1].text.startsWith("例如"),"answer");
    assert(first.usage?.chat.total===52350 && ui(".zs-usage").hidden,"usage stays with background conversation");
      const remoteStatus=id=>S.withManaged(win,S.config().managed,new win.AbortController().signal,async local=>
        (await win.fetch(local.ocURL+"/api/session/"+id,{headers:{Authorization:"Basic "+win.btoa("opencode:"+local.ocPassword)}})).status);
    if (testRuntime) {
      const oc = v.state().session;
      const pending=v.act("send","请解释 MIME 的含义。");
      await check(()=>ui(".zs-progress-label")?.textContent==="思考中","OpenCode waiting indicator");
      await check(()=>parseInt(ui(".zs-progress .zs-elapsed")?.textContent)>0,"elapsed timer updated");
      await shot("thinking");
      await pending;
      assert(!ui(".zs-progress") && ui(".zs-role .zs-elapsed") && oc.messages.at(-1).durationMs>=1000,"elapsed time after answer");
      const id = oc.remoteId;
      log.push(oc.messages.at(-1)?.text);
      assert(id && oc.status==="idle" && oc.messages.at(-1)?.text==="agent","OpenCode first answer");
      const copy=ui(".zs-msg:last-child .zs-tools button");
      copy.click();
      await check(()=>copy.textContent.includes("已复制"),"copy confirmation");
      await v.act("send","继续讨论");
      assert(oc.remoteId === id && oc.status==="idle" && oc.messages.at(-1)?.text==="agent","OpenCode resume");
      assert(oc.usage?.opencode?.total===104700 && ui(".zs-usage-badge").textContent==="104.7K","two OpenCode turns counted once "+JSON.stringify(oc.usage));
      ui(".zs-usage-badge").focus();
      assert(ui(".zs-usage-detail").clientWidth && ui(".zs-usage-detail").textContent.includes("104,700"),"precise token detail on focus");
      await shot("usage");
      ui(".zs-usage-badge").dispatchEvent(new win.KeyboardEvent("keydown",{key:"Escape",bubbles:true}));
      assert(!ui(".zs-usage-detail").clientWidth,"Escape dismisses token detail");
      input.focus();
      const confirming=v.act("send","从文件查证");
      await check(()=>ui(".zs-msg:last-child .zs-step-text")?.textContent.includes("核对当前 PDF") &&
        ui(".zs-msg:last-child .zs-step-tool") && ui(".zs-progress-label")?.textContent.includes("思考"),"public progress before final answer");
      await shot("progress");
      await confirming;
      assert(oc.usage.opencode.total===157050 && oc.usage.opencode.missing===1 &&
        ui(".zs-usage-detail").textContent.includes("1 次未上报"),"tool step without usage stays unknown");
      log.push(oc.messages.at(-1));
      assert(oc.messages.at(-1).text.startsWith("读取成功") && oc.messages.at(-1).trace.length===1,"agent reads current PDF without discovery");
      const cite=oc.messages.at(-1).citations["["+item.key+":1]"];
      assert(cite?.pageIndex===0 && ui(".zs-source[title='Shared MIME-info Database']"),"citation link from tool response");
      await v.act("citation",cite);
      const noteHTML=await S.noteHTML(ctx,oc.messages.at(-1));
      assert(noteHTML.includes("/items/"+item.key+"?page=1"),"confirmed source carried into note");
      let stale=false;
      try{await S.resolveCitation(ctx,{...cite,modified:1});}catch{stale=true;}
      assert(stale,"ignore stale source");
      for(const trace of ctx.root.querySelectorAll(".zs-step-tool"))trace.open=true;
      await shot("tools");
      assert(ui(".zs-step-tool")?.textContent.includes("scholar_read") && ctx.root.textContent.includes("读取文件"),"visible tool trace");
      const target=new Zotero.Item("note");
      target.parentID=parent.id;
      target.setNote('<div data-schema-version="9"><h1>组会笔记</h1><h2>核心机制</h2><p>已有的研究假设</p><h2>待验证</h2><p><a href="zotero://select/library/items/'+parent.key+'">文献链接</a></p></div>');
      await target.saveTx();
      const original=target.getNote();
      const annotation=await Zotero.Annotations.saveFromJSON(item,{
        key:Zotero.Utilities.generateObjectKey(),type:"highlight",color:"#ffd400",comment:"桌面环境如何判断文件类型？",
        text:"Shared MIME-info Database",position:{pageIndex:0,rects:[[165,694,492,719]]},
        pageLabel:"1",sortIndex:"00000|000000|00070",tags:[]
      });
      const originalComment=annotation.annotationComment;
      await v.act("create","opencode");
      await v.act("send","把高亮整理到组会笔记的「核心机制」下，帮我精简原评论。");
      const response=v.state().session.messages.at(-1);
      log.push(response);
      assert(response.changes?.length===2 && response.trace.length===4,"agent proposed two changes via tools");
      const [change,comment]=response.changes;
      assert(target.getNote()===original && annotation.annotationComment===originalComment,"review does not mutate");
      const cards=()=>ctx.root.querySelectorAll(".zs-change");
      assert(cards().length===2,"two distinct review cards");
      await shot("changes");
      const apply=cards()[0].querySelector(".zs-accept");
      apply.click();apply.click();
      await check(()=>change.status!=="saving","note commit returned");
      log.push(change);
      assert(change.status==="applied" && target.getNote().split("复用文件类型").length===2,"double apply inserts once");
      assert(target.getNote().includes("zotero://open-pdf") && target.getNote().includes("zotero://select") &&
        target.getNote().indexOf("复用文件类型")<target.getNote().indexOf("待验证"),"section ordering and both links");
      cards()[1].querySelector(".zs-accept").click();
      await check(()=>comment.status!=="saving","annotation commit returned");
      log.push(comment);
      assert(comment.status==="applied" && annotation.annotationComment===comment.text,"comment applied");
      await shot("applied");
      cards()[0].querySelector(".zs-dismiss").click();
      await check(()=>change.status!=="saving","undo note returned");
      log.push(change);
      assert(target.getNote()===original && change.status==="undone","exact note rollback");
      cards()[1].querySelector(".zs-dismiss").click();
      await check(()=>comment.status!=="saving","undo comment returned");
      assert(annotation.annotationComment===originalComment && comment.status==="undone","exact annotation rollback");
      const previews=[];
      const tools=S.researchTurn(ctx,null,[],null,()=>{},data=>previews.push(data.change));
      const invoke=(name,args)=>tools.invoke(name,args,new win.AbortController().signal);
      const paperWrite=await invoke("bash",{paperKey:parent.key,command:"printf hello > check.txt"});
      assert(paperWrite.exitCode===0 && paperWrite.changes?.length===1,
        "paper workspace first write without TeX "+(paperWrite.error || paperWrite.stderr || ""));
      const env=await invoke("project",{paperKey:parent.key,action:"environment"});
      assert(env.ok && env.tools.xelatex.path && env.tools.biber.version && !env.network,"workspace executable environment "+env.sandbox);
      const paperRead=await invoke("project",{paperKey:parent.key,action:"read",path:"check.txt"});
      assert(paperRead.text==="hello","paper workspace retained across commands");
      const path="papers/"+parent.key+"/"+target.key+".note.md";
      const replace={action:"replace",path,before:"已有的研究假设",text:"新假设 <b>按文本处理</b>"};
      const decide=(card,action)=>S.decideChange(ctx,card,action,()=>{});
      assert(!(await invoke("propose_note",replace)).pending,"blind replacement refused");
      await invoke("read",{path});
      assert((await invoke("propose_note",replace)).pending,"paragraph replacement prepared");
      const edit=previews.at(-1);
      assert(!S.changeAvailable(JSON.parse(JSON.stringify(edit))),"copied proposal is inert");
      await decide(edit,"apply");
      assert(edit.status==="applied" && target.getNote().includes("&lt;b&gt;") && !target.getNote().includes("已有的研究假设"),"plain paragraph rewritten and markup escaped");
      const manual='<h1>人工编辑</h1><p>同名</p><p>同名</p><h2>方法</h2><h2>方法</h2>';
      target.setNote(manual);
      await target.saveTx();
      await decide(edit,"undo");
      assert(edit.status==="applied" && edit.error && target.getNote()===manual,"undo refuses concurrent changes");
      await invoke("read",{path});
      const insert={action:"insert",path,heading:"方法",text:"新增"};
      assert(!(await invoke("propose_note",insert)).pending,"ambiguous heading refused");
      assert(!(await invoke("propose_note",{...replace,before:"同名"})).pending,"ambiguous paragraph refused");
      await invoke("propose_note",{...insert,heading:"人工编辑"});
      const changedPlan=previews.at(-1);
      target.setNote(original);
      await target.saveTx();
      await decide(changedPlan,"apply");
      assert(changedPlan.status==="pending" && changedPlan.error && target.getNote()===original,"approval refuses concurrent changes");
      await decide(changedPlan,"dismiss");
      await decide(changedPlan,"apply");
      assert(changedPlan.status==="dismissed" && target.getNote()===original,"dismissed draft cannot write");
      const create={action:"create",path:"papers/"+parent.key+"/",text:"# 讨论提纲\n- 原理\n- 应用"};
      assert((await invoke("propose_note",create)).pending,"new note proposed");
      const addition=previews.at(-1);
      await decide(addition,"apply");
      log.push(addition);
      assert(addition.status==="applied" && parent.getNotes().length===2,"new child note confirmed");
      await decide(addition,"undo");
      assert(addition.status==="undone" && parent.getNotes().length===1,"new child note undo to trash");
      const cached=await S.pdfParagraphs(ctx,{getFilePathAsync:()=>item.getFilePathAsync()},0);
      assert(cached.some(r=>r.text.includes("Shared MIME")),"cached original readable without attachment object");
      const blocks=await S.pdfParagraphs(ctx,item,0);
      assert(blocks.length>2 && blocks.some(b=>b.text.includes("Shared MIME")),"native paragraph geometry");
      const startStudy=S.startStudy;
      let job;
      S.startStudy=(...args)=>job=startStudy(...args);
      async function perform(kind,scope){
        job=null;
        ui(".zs-create-task").click();
        const label={full:"全文翻译",margin:"段落旁注",migration:"迁移批注与笔记"}[kind];
        const option=[...ctx.root.querySelectorAll(".zs-menu-item")].find(el=>el.textContent===label && el.getClientRects().length);
        assert(option,"task menu "+kind);
        option.click();
        await wait(80);
        const picker=ui(".zs-plan select");
        if(scope)picker.value=scope;
        const realConfig=S.config;
        if(kind==="full")S.config=()=>({...realConfig(),fullKey:"expired-test"});
        ui(".zs-plan .zs-work-primary").click();
        await check(()=>job?.running,kind+" accepted and started");
        S.config=realConfig;
        assert(job?.running && ui(".zs-work-live .zs-activity") && ui(".zs-work-clock") &&
          ui(".zs-task-strip").textContent.includes(job.label),kind+" progress after acceptance");
        await job.done;
        if(kind==="full"){
          const failed=job,card=ui(".zs-chat .zs-work[data-error]");
          assert(card?.textContent.includes("认证失败") && card.textContent.includes("401") &&
            ui(".zs-composer").getBoundingClientRect().height>0,"inline 401 with composer");
          const owner=v.state().session;
          await v.act("select",first.id);
          assert(!ui(".zs-work[data-error]"),"other conversations hide this task");
          await v.act("select",owner.id);
          const restored=ui(".zs-chat .zs-work[data-error]");
          assert(restored?.textContent.includes("401"),"restore task in originating conversation");
          await shot("inline401");
          restored.querySelector(".zs-work-actions button").click();
          const dialog=doc.querySelector(".scholar-modal[open]");
          assert(dialog.querySelector('[data-field="endpoint"]').value===added &&
            doc.activeElement===dialog.querySelector('[data-field="secret"]'),"401 targets full endpoint");
          dialog.querySelector(".scholar-submit").click();
          await check(()=>!dialog.open,"saved before retry");
          const retry=restored.querySelector(".zs-work-primary");
          retry.click();retry.click();
          assert(job!==failed && job.message===failed.message && job.config.fullKey==="synthetic-test","retry with fresh settings in same message");
          await job.done;
        }
        log.push([kind,job.error,job.caption,job.phase]);
        assert(!job.error,kind+" finished "+job.error);
      }
      const leave=async()=>{ui(".zs-study-message:last-child .zs-work-head button").click();await wait(50);};
      ctx.selection=null;
      await perform("margin","page");
      assert(job.cards.length>=2 && item.getAnnotations().length===1,"margin preview only");
      const previousMargin=job,marginSession=job.remoteId;
      const marginScope={ctx,session:job.thread};
      const selectedMargin=await S.agents.delegate("task_control",marginScope,
        {job:job.id,action:"select",numbers:[job.cards[0].number],checked:false});
      assert(selectedMargin.pending && !job.cards[0].checked,"agent can revise the preview selection");
      S.forgetStudy(previousMargin.message);
      previousMargin.message.study=JSON.parse(JSON.stringify(previousMargin.message.study));
      S.conversations.publish();
      const restoredPreview=await S.agents.delegate("task_read",marginScope,{job:previousMargin.id});
      job=S.studyJob(previousMargin.message);
      assert(job && job!==previousMargin && !job.error && !job.cards[0].checked &&
        restoredPreview.rows.find(r=>r.number===job.cards[0].number)?.checked===false,"restore margin from transcript");
      const firstMargin=job.cards[0];
      const marginResult=await S.agents.delegate("task_continue",{ctx,session:job.thread},{job:job.id,instruction:"保留 MIME"});
      await job.done;
      assert(marginSession && job.remoteId===marginSession && marginResult.job===job.id && !job.error &&
        job.cards[0].options.comment==="MIME 识别文件类型" && !job.cards[0].checked,"revise same margin preview "+job.error);
      firstMargin.checked=true;
      job.refresh();
      await shot("margin");
      for(const c of job.cards.slice(3))c.checked=false;
      let resumeWrite;
      job.validators.unshift(()=>new Promise(resolve=>{resumeWrite=resolve;}));
      const writing=S.changeMarks(job,false);
      assert(ui(".zs-work-live").textContent.includes("写入批注 · 0 / ") &&
        !ui(".zs-work-primary"),"write feedback replaces submit");
      await shot("writing");
      await check(()=>typeof resumeWrite==="function","pre-write validation reached");
      resumeWrite();await writing;
      job.validators.shift();
      assert(ui(".zs-work-receipt").textContent.includes("已写入"),"writing receipt");
      assert(!job.error && job.cards[0].item?.annotationComment,"margin saved "+job.error);
      await leave();
      await wait(500);
      await shot("annotated");
      await S.changeMarks(job,true);
      assert(!job.error && item.getAnnotations().length===1,"margin undo "+job.error);
      const single=startStudy(ctx,"margin",{scope:"selected",pageIndex:0,selection:{pageIndex:0,text:blocks[0].text}});
      await single.done;
      assert(single.cards?.length===1 && single.cards[0].p.text===blocks[0].text,"selected paragraph summary");
      await perform("full","current");
      const translated=job.result,originalThread=job.thread;
      assert(originalThread!==single.thread && originalThread.messages.length===1,"new PDF translation gets its own conversation");
      assert(originalThread.usage?.full?.total>=52350,"full translation reports usage to task owner");
      assert(translated.parentID===parent.id && translated.isPDFAttachment() && await translated.fileExists(),"translated PDF imported");
      await check(()=>S.columns.summary(parent).includes("翻译已完成"),"column reflects translation receipt");
      await shot("translated");
      const strip=ui(".zs-task-strip"), composer=ui(".zs-composer"), chat=ui(".zs-chat");
      assert(strip && !chat.contains(strip) && strip.getBoundingClientRect().bottom<=composer.getBoundingClientRect().top+1,"fixed plan above composer");
      strip.querySelector("button[aria-expanded]").click();
      await check(()=>strip.querySelectorAll(".zs-stage").length>=4,"expanded translation plan");
      await shot("planexpanded");
      strip.querySelector("button[aria-expanded]").click();
      await leave();
      const reused=startStudy(ctx,"full",{mode:"current"});await reused.done;
      assert(reused.result?.id===translated.id,"same source reuses Chinese PDF "+reused.error);
      assert(reused.thread!==originalThread && reused.thread.title!==originalThread.title &&
        v.state().session===reused.thread && reused.thread.messages.length===1,"separate identical translations");
      ui(".zs-all").click();
      const filter=ui(".zs-history-search");
      filter.value="全文翻译";filter.dispatchEvent(new win.Event("input"));
      assert(ctx.root.querySelectorAll(".zs-hist-main").length===2,"both runs discoverable in history");
      await shot("threads");
      ui(".zs-filters button:nth-child(3)").click();
      assert(!ctx.root.querySelector(".zs-hist-main") && ctx.root.querySelectorAll(".zs-task-row").length===2,"search tasks across sessions");
      filter.value=originalThread.messages[0].study.id;filter.dispatchEvent(new win.Event("input"));
      ui(".zs-task-row").click();
      assert(v.state().session===originalThread && ctx.root.querySelector(".zs-study-message"),"task opens exact conversation");
      await v.act("select",reused.thread.id);
      const sharedPop=await deletion(ctx.root,ui(".zs-study-message:last-child .zs-delete-record"));
      assert(sharedPop.textContent.includes("其他任务") && sharedPop.querySelector("[name=pdf]").disabled &&
        sharedPop.querySelector("[name=cache]").disabled && sharedPop.querySelector("[name=oc]").disabled,
        "a reused translation cannot offer removal of shared resources");
      await remove(sharedPop);
      assert(!translated.deleted && await translated.fileExists() && !v.state().session.messages.includes(reused.message) &&
        originalThread.messages.some(m=>m.study?.result===translated.key) &&
        await IOUtils.exists(PathUtils.join(S.translationDirectory(parent,null,item),"chinese.pdf")),
        "deleting reused receipt keeps shared PDF and progress");
      const generated=await S.pdfParagraphs(ctx,translated);
      log.push(generated.slice(0,3).map(r=>r.text.slice(0,80)));
      assert(generated.some(p=>p.text.includes("共享文件类型数据库")),"selectable Chinese content");
      // The new PDF retains the English title but translates this passage.
      const passage=blocks.find(b=>b.text.includes("Many programs and desktops"));
      const underline=await S.writeMark(item,passage,{kind:"migration",type:"underline",text:"Many programs and desktops",
        comment:"重点段落",tags:["证据"],color:"#ff6666"});
      await perform("migration");
      assert(job.cards.filter(c=>c.source).length===2 && job.remoteId && !translated.getAnnotations().length,"OpenCode verified quote before writing");
      const previousMigration=job;
      S.forgetStudy(job.message);
      previousMigration.message.study=JSON.parse(JSON.stringify(previousMigration.message.study));
      S.conversations.publish();
      job=S.tasks.restore({ctx,session:previousMigration.thread,message:previousMigration.message});
      await job.done;
      assert(job!==previousMigration && !job.error && job.cards.length===previousMigration.cards.length,
        "restore migration from transcript "+job.error);
      await shot("migration");
      const titleCard=job.cards.find(c=>c.source===annotation);
      const passageCard=job.cards.find(c=>c.source===underline);
      assert(titleCard?.rationale==="标题相同" && passageCard?.rationale?.includes("MIME") && job.message.study.activity[0].timeline.filter(e=>e.type==="tool" && e.name).length===7,"agent recovered from search miss and quote mismatch "+job.cards.map(c=>[c.method,c.reason]));
      passageCard.checked=false;
      annotation.annotationComment="updated after preview";
      await annotation.saveTx();
      await S.changeMarks(job,false);
      assert(job.error && !translated.getAnnotations().length,"source changed blocks migration");
      annotation.annotationComment=originalComment;
      await annotation.saveTx();
      await S.changeMarks(job,false);
      const copied=titleCard.item;
      assert(!job.error && copied?.annotationText==="Shared MIME-info Database" && copied.annotationColor===annotation.annotationColor &&
        copied.annotationComment===originalComment && annotation.parentID===item.id,"migration copied text and metadata "+job.error);
      titleCard.checked=true;
      const duplicate={...job,cards:[{...titleCard,item:null}]};
      await S.changeMarks(duplicate,false);
      assert(duplicate.cards[0].duplicate && translated.getAnnotations().length===1,"no duplicate migration");
      await leave();
      const zhr=await Zotero.Reader.open(translated.id,{pageIndex:0});
      await check(()=>zhr._iframeWindow?.document?.querySelector(".scholar-action"),"Chinese reader loaded");
      await wait(900);
      await shot("zhpaper");
      win.Zotero_Tabs.select(reader.tabID);
      await S.changeMarks(job,true);
      assert(!job.error && translated.getAnnotations().length===0 && annotation.annotationComment===originalComment,"undo leaves source unchanged");
      const texDir=PathUtils.join(Zotero.Profile.dir,"scholar-translations",parent.libraryID+"-"+parent.key,data.id);
      await IOUtils.makeDirectory(texDir,{ignoreExisting:true,createAncestors:true});
      await IOUtils.copy(PathUtils.join(dir,"multi-root.tar"),PathUtils.join(texDir,"source.tar"));
      const originalReview=S.repairWithTools;
      S.repairWithTools=async()=>{throw Error("OpenCode · 当前通道不提供模型 agent。请检查模型设置。");};
      const choosing=startStudy(ctx,"full",{mode:"tex",arxiv:data.id});
      await choosing.done;
      assert(!choosing.error && !choosing.result && !choosing.translation && choosing.message.study.status==="待选择" &&
        !S.studyBusy(choosing.message),"ambiguous TeX waits for selection without a translation request");
      const mainPick=ctx.root.querySelector('.zs-main-list input[value="paper/main.tex"]');
      const mainSheet=mainPick?.closest(".zs-work");
      const submitMain=mainSheet?.querySelector(".zs-work-primary");
      assert(submitMain?.disabled && mainSheet.querySelectorAll(".zs-main-list input").length===2 &&
        !mainSheet.querySelector(":checked"),"no default selection");
      mainPick.click();
      mainSheet.scrollIntoView({block:"center"});
      await shot("main");
      S.forgetStudy(choosing.message);
      submitMain.click();
      const blocked=job;
      assert(blocked.message===choosing.message && blocked.opts.main==="paper/main.tex","same receipt continues from selected entry");
      await blocked.done;
      S.repairWithTools=originalReview;
      assert(blocked.error && !blocked.result && blocked.message.study.status==="等待处理" &&
        blocked.message.study.stages.map(t=>t.state).join()==="done,done,done,done,done,waiting,pending","failed repair pauses before publication "+blocked.error);
      const failedNode=[...ctx.root.querySelectorAll(".zs-study-message")].at(-1);
      [...failedNode.querySelectorAll("button")].find(b=>b.textContent==="更换").click();
      assert(failedNode.querySelector(".zs-main-list :checked")?.value==="paper/main.tex" &&
        failedNode.querySelector(".zs-work-primary").disabled,"change main remembers selected path");
      [...failedNode.querySelectorAll("button")].find(b=>b.textContent==="取消").click();
      failedNode.scrollIntoView({block:"center"});
      await shot("stagepause");
      const resumeButton=[...failedNode.querySelectorAll("button")].find(b=>b.textContent==="继续修复");
      assert(resumeButton && failedNode.textContent.includes("跳过修复并入库"),"phase recovery actions");
      S.forgetStudy(blocked.message);
      resumeButton.click();
      const tex=job;
      assert(tex.message===blocked.message && tex.pipeline.start==="repair" && !tex.translation,"repair resumes from disk without retranslating");
      tex.pauseRequested=true;
      await check(()=>tex.resume || !tex.running,"repair gate reached");
      assert(tex.resume && tex.repair.status==="running","paused OpenCode repair "+tex.error);
      tex.hint="保留缩写";
      let nudge;
      const unsubscribeTrial=S.tasks.subscribe(active=>{
        if(active!==tex || !active.phase.startsWith("试排第") || nudge)return;
        const lane=S.guidance.choices(tex.thread).find(l=>l.jobId===tex.id && l.agent==="repair");
        assert(lane && !S.store.allSessions().includes(tex.repair),"repair controlled only from parent");
        unsubscribeTrial();
        S.guidance.enqueue(tex.thread,lane.id,"请核实引用后再采用");
        nudge=tex.thread.messages.at(-1);
      });
      tex.resume();
      await tex.done;
      unsubscribeTrial();
      assert(nudge?.guide.state==="tool" && tex.thread.messages.includes(nudge) && !tex.repair.messages,"repair trial guided from parent");
      assert(tex.repair.status==="idle" && tex.repair.remoteId &&
        tex.thread.messages.some(m=>m.agent==="repair" && m.steps?.some(s=>s.tool==="repair_apply" && s.status==="completed")),
        "repair recompiled via OpenCode "+tex.error);
      assert(tex.result && tex.result.id!==translated.id && tex.result.parentID===parent.id,"TeX compiled and imported "+tex.error);
      assert((await S.pdfParagraphs(ctx,tex.result)).some(p=>p.text.includes("共享文件类型数据库")),"TeX PDF has Chinese text");
      assert(S.translationContext(v.state().session).includes(data.id),"report attached to chat context");
      assert(tex.thread.messages.some(m=>m.agent==="translator" && m.from==="repair" && m.text.includes("候选译文")),"repair delegated to translator");
      assert(!S.store.allSessions().some(s=>s.title?.startsWith("排版修复 · ")) &&
        tex.thread.messages.some(m=>m.parentTask===tex.id && m.repairRound===2 && m.repairSummary) &&
        tex.message.study.remoteIds.includes(tex.repair.remoteId),"task owns repair transcript and remote without a standalone chat");
      await check(()=>ctx.root.querySelector(".zs-child-log:not([hidden])"),"repair log in parent conversation");
      const toggleRepair=ctx.root.querySelector(".zs-child-log:not([hidden])");
      const bubble=toggleRepair.closest(".zs-msg");
      toggleRepair.click();
      assert(bubble.querySelector(".zs-steps").hidden && bubble.querySelector(".zs-parent-task:not([hidden])") &&
        bubble.textContent.includes("排版修复 · 第 2 轮"),"collapse the repair log and retain parent navigation");
      toggleRepair.click();
      assert(!bubble.querySelector(".zs-steps").hidden,"expand repair log");
      const actualUsage=tex.message.study.repairUsage;
      assert(actualUsage?.opencode?.reported>0 && actualUsage.full?.missing===1,"repair usage accounts for unreported targeted draft "+JSON.stringify(actualUsage));
      const texts=tex.thread.messages;
      const child=texts.findIndex(m=>m.agent==="translator" && m.from==="repair");
      assert(texts[child-1]?.steps?.some(s=>s.tool==="translation_draft") &&
        texts[child+1]?.steps?.some(s=>s.tool==="repair_apply"),"chronological delegation");
      await shot("agents");
      const reportNode=[...ctx.root.querySelectorAll(".zs-study-message")].at(-1);
      reportNode.scrollIntoView({block:"center"});
      const copyReport=reportNode.querySelector(".zs-report-copy");
      const util=Zotero.Utilities.Internal,originalCopy=util.copyTextToClipboard;
      let copiedReport;
      util.copyTextToClipboard=text=>{copiedReport=text;originalCopy.call(util,text);};
      copyReport.click();
      assert(copiedReport?.includes(data.id) && copiedReport.includes("中文 PDF 已入库"),"complete clipboard payload");
      assert(copyReport.textContent.includes("已复制"),"copy report button");
      const diagnosis=reportNode.querySelector(".zs-diagnosis"),sel=win.getSelection();
      sel.selectAllChildren(diagnosis);
      const box=diagnosis.getBoundingClientRect();
      diagnosis.dispatchEvent(new win.MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:box.x+35,clientY:box.y+3}));
      const menu=ui(".zs-actions-menu:not([hidden])");
      assert(menu?.textContent.includes("复制选中文字") && menu.textContent.includes("复制完整报告"),"copy selection menu");
      await shot("copyreport");
      const selectionValue=sel.toString();
      menu.firstChild.click();
      assert(selectionValue && copiedReport===selectionValue,"exact selection on clipboard");
      copiedReport="";
      diagnosis.dispatchEvent(new win.KeyboardEvent("keydown",{key:"c",ctrlKey:true,bubbles:true,cancelable:true}));
      assert(copiedReport===selectionValue,"ctrl c on selection");
      util.copyTextToClipboard=originalCopy;
      sel.removeAllRanges();
      ui(".zs-agent-picker").click();
      assert(ui(".zs-actions-menu").textContent.includes("补译"),"agent picker");
      await shot("picker");
      const draftBefore=tex.thread.draft;
      [...ui(".zs-actions-menu").querySelectorAll("button")].find(b=>b.textContent.includes("/补译")).click();
      const fields=ctx.root.querySelectorAll(".zs-choice-card input");
      assert(fields.length===2,"supplement fields");
      fields[0].value="3";fields[1].value="保留缩写";
      await shot("supplement");
      ui(".zs-choice-card .zs-work-primary").click();
      await check(()=>tex.thread.status!=="running","supplement complete");
      assert(tex.thread.draft===draftBefore,"supplement preserves draft");
      assert(tex.thread.messages.at(-1).text.includes("未写入"),"manual translation candidate");
      await v.act("send","/译文 MIME");
      assert(tex.thread.messages.at(-1).text.includes("MIME"),"lookup saved translation in same conversation "+tex.thread.messages.at(-1).text);
      await v.act("send","哪里出了问题？");
      assert(v.state().session.messages.at(-1).text.includes("中文 PDF 已入库"),"ask about the translation in place");
      await shot("report");
      assert(tex.report.originalPages>0 && tex.report.reference==="baseline" &&
        !await IOUtils.exists(PathUtils.join(texDir,"original.pdf")),"source-only translation audited against compiled baseline");
      let originalRequests=0;
      const explicitWin={...offline,fetch:async url=>{
        assert(url==="https://arxiv.org/pdf/"+data.id,"explicit PDF request");
        originalRequests++;
        return new win.Response(await IOUtils.read(PathUtils.join(dir,"fixture.pdf")));
      }};
      await S.importRecord({id:data.id},parent,true,null,explicitWin);
      await S.importRecord({id:data.id},parent,true,null,explicitWin);
      assert(originalRequests===1,"only explicit import downloads the original, once");
      const originals=Zotero.Items.get(parent.getAttachments()).filter(a=>a.getField("url")==="https://arxiv.org/pdf/"+data.id);
      assert(originals.length===1 && await originals[0].fileExists(),"add same-version original once");
      const repairID=tex.repair.remoteId;
      const cleanupPop=await deletion(ctx.root,[...ctx.root.querySelectorAll(".zs-study-message .zs-delete-record")].at(-1));
      await shot("delete");
      await remove(cleanupPop,"pdf","cache","oc");
      assert(tex.result.deleted && !item.deleted && !translated.deleted && !originals[0].deleted &&
        await IOUtils.exists(PathUtils.join(texDir,"source.tar")) &&
        !await IOUtils.exists(PathUtils.join(texDir,"zh.json")),"clear translation while retaining the downloaded manuscript");
      assert(!tex.repair.remoteId && await remoteStatus(repairID)===404 && await remoteStatus(id)===200 &&
        !v.state().session.messages.includes(tex.message),"only task OpenCode session deleted");
      await v.act("create","opencode");
      const requester=v.state().session;
      await v.act("send","委托全文翻译当前 PDF");
      const delegated=v.state().session;
      const taskMessage=delegated.messages.find(m=>m.study);
      assert(taskMessage && delegated!==requester && requester.messages.some(m=>m.text==="已委托翻译") &&
        !requester.messages.some(m=>m.study),"reader can start translation via MCP");
      await v.act("select",requester.id);
      await shot("threadlink");
      ui(".zs-open-translation").click();
      assert(v.state().session===delegated,"open delegated translation from reader response");
      const taskJob=S.studyJob(taskMessage);
      await taskJob.done;
      await check(()=>requester.messages.some(m=>m.delegation),"translation result reaches original chat");
      assert(requester.messages.filter(m=>m.agent==="reader" && !m.local).length===1 &&
        requester.status==="idle","one-step translation has no extra reader turn");
      assert(taskJob.result?.id===translated.id && taskMessage.study.edition,"reader delegation reuses the correct edition "+taskJob.error);
      // A separate parent, a reflowed Chinese PDF, and two types of note links.
      const revision=new Zotero.Item("preprint");
      revision.setField("title","新版共享文件类型规范");
      await revision.saveTx();
      const nextPDF=await Zotero.Attachments.importFromFile({file:await translated.getFilePathAsync(),parentItemID:revision.id});
      nextPDF.setField("title","重排中文稿");
      await nextPDF.saveTx();
      const linkData=encodeURIComponent(JSON.stringify({attachmentURI:Zotero.URI.getItemURI(item),annotationKey:annotation.key,
        position:JSON.parse(annotation.annotationPosition),pageLabel:"1"}));
      target.setNote('<div data-schema-version="9"><h1>组会笔记</h1><p><span class="highlight" data-annotation="'+linkData+'">Shared MIME-info Database</span> <a href="'+S.pdfLink(item,0)+'&amp;annotation='+annotation.key+'">跳回原文</a></p></div>');
      await target.saveTx();
      const previousHTML=target.getNote();
      await v.act("create","chat");
      const thread=v.state().session;
      await v.act("send","请把 当前文章的批注笔记等迁移到《新版共享文件类型规范》");
      const migration=S.studyJob(S.migration.latest(thread));
      assert(migration?.opts.target.id===nextPDF.id,"resolve title in a separate paper "+thread.messages.at(-1)?.text);
      await migration.done;
      assert(!migration.error && migration.cards.length===3 && migration.cards.every(c=>c.checked) &&
        !revision.getNotes().length && !nextPDF.getAnnotations().length,"cross-paper preview "+migration.error+" "+migration.cards?.map(c=>c.reason));
      assert(migration.message.study.activity[0].text.includes("按英文搜索未命中"),"public agent report");
      await shot("crosspaper");
      const boundID=migration.remoteId;
      await v.act("send","/继续迁移 仅核对清单");
      await migration.done;
      assert(!migration.error && migration.message.study.activity.length===2 &&
        migration.remoteId===boundID && migration.message.study.activity[1].text.includes("上次提交"),"same migration session "+migration.error);
      const seq=migration.cards.find(c=>c.source===underline).number;
      const move=[...ctx.root.querySelectorAll(".zs-transfer-list .zs-work-card")].find(el=>el.textContent.includes("#"+seq+" · "));
      [...move.querySelectorAll("button")].find(b=>b.textContent.includes("重定位")).click();
      const relocation=ctx.root.querySelectorAll(".zs-choice-card input");
      assert(relocation.length===3 && relocation[0].value===String(seq),"bound annotation number");
      relocation[1].value="1";relocation[2].value="许多程序和桌面环境";
      ui(".zs-choice-card .zs-work-primary").click();
      await check(()=>thread.status!=="running","relocation complete");
      assert(migration.cards[seq-1].method==="手动定位" && !nextPDF.getAnnotations().length,"manual quote override "+thread.messages.at(-1).text);
      await v.act("send","/进度");
      assert(thread.messages.at(-1).text.includes("手动定位"),"latest report is the migration");
      const transfer=S.plans.get(migration.thread,migration.message);
      S.plans.edit(migration.thread,migration.message,transfer.version,{action:"add",after:"review",id:"before-write",
        title:"核对目标",executor:"user",dependsOn:["review"]});
      const commitMigration=v.act("send","确认迁移");
      await check(()=>transfer.phases.find(p=>p.id==="before-write")?.state==="waiting","wait before migration");
      assert(!nextPDF.getAnnotations().length && !revision.getNotes().length,"no write before manual review");
      S.plans.edit(migration.thread,migration.message,transfer.version,{id:"before-write",action:"complete",reason:"已核对"});
      await commitMigration;
      const newAnnotation=nextPDF.getAnnotations().find(a=>a.annotationType==="highlight");
      const newLine=nextPDF.getAnnotations().find(a=>a.annotationType==="underline");
      assert(newLine?.annotationText==="许多程序和桌面环境" && newLine.annotationComment==="重点段落","semantic underline saved "+migration.error);
      const migratedNote=Zotero.Items.get(revision.getNotes()[0]);
      assert(migratedNote && newAnnotation && !migration.error,"copy note and mark "+migration.error);
      const html=migratedNote.getNote();
      const metadata=JSON.parse(decodeURIComponent(html.match(/data-annotation="([^"]+)"/)[1]));
      assert(metadata.attachmentURI===Zotero.URI.getItemURI(nextPDF) && metadata.annotationKey===newAnnotation.key &&
        JSON.stringify(metadata.position)===newAnnotation.annotationPosition && html.includes("annotation="+newAnnotation.key) &&
        html.includes(S.pdfLink(nextPDF,0)) && target.getNote()===previousHTML,"rewritten HTML and links "+html);
      await v.act("create","opencode");
      await v.act("send","委托迁移预览 "+item.key+" "+nextPDF.key);
      const again=S.studyJob(S.migration.latest(v.state().session));
      assert(again?.opts.target.id===nextPDF.id,"reader migration tool "+v.state().session.messages.at(-1)?.text);
      await again.done;
      assert(!again.remoteId && again.cards.every(c=>c.duplicate) && revision.getNotes().length===1 &&
        nextPDF.getAnnotations().length===2,"no repeated model call or duplicate copies "+again.error);
      await v.act("send","查一下刚才迁移的结果");
      assert(v.state().session.messages.some(m=>m.text.includes("没有新增副本")),"reader inspects migration receipt");
      const followQuery="委托迁移预览 "+item.key+" "+nextPDF.key+" 自动核对回执";
      const followSession=v.state().session;
      const usersBefore=followSession.messages.filter(m=>m.role==="user").map(m=>m.text);
      const previousDelegatedMigration=S.migration.latest(followSession);
      await v.act("send",followQuery);
      const follow=S.studyJob(S.migration.latest(followSession));
      assert(follow && S.migration.latest(followSession)!==previousDelegatedMigration && follow.opts.target.id===nextPDF.id &&
        v.state().session===followSession,"follow-up migration uses the same reader session");
      await follow.done;
      await check(()=>followSession.messages.some(m=>m.text==="后台迁移已完成，回执核对无误。"),"auto-resumed reader final answer");
      const usersAfter=followSession.messages.filter(m=>m.role==="user").map(m=>m.text);
      assert(JSON.stringify(usersAfter)===JSON.stringify([...usersBefore,followQuery]),"no fake visible user for auto resume");
      assert(follow.cards.every(c=>c.duplicate) && revision.getNotes().length===1 &&
        nextPDF.getAnnotations().length===2 && !follow.error,"follow-up does not duplicate migration "+follow.error);
      await pane.selectItems([item.id,nextPDF.id]);
      const libraryMigration=S.openLibrary(win);
      await libraryMigration.view.act("create","chat");
      const chosen=pane.getSelectedItems();
      assert(chosen.length===2 && chosen.includes(item) && chosen.includes(nextPDF),"two actual attachments selected");
      await libraryMigration.view.act("send","/迁移");
      const selectors=libraryMigration.root.querySelectorAll(".zs-plan select");
      assert(selectors.length===2 && selectors[0].value===chosen[0].key && selectors[1].value===chosen[1].key,"picker preserves selected attachments");
      await shot("pickpdf");

      const order=chosen[0]===item?["A","B"]:["B","A"];
      await libraryMigration.view.act("send","请把 "+order[0]+" 文章的批注笔记等迁移到 "+order[1]+" 文章");
      const onShelf=S.studyJob(S.migration.latest(libraryMigration.view.state().session));
      await onShelf.done;
      assert(onShelf.target===nextPDF && !libraryMigration.root.querySelector(".zs-plan") && onShelf.cards.every(c=>c.duplicate),"library A/B conversation");
      await libraryMigration.view.act("select",pub.id);
      libraryMigration.cleanup();
      win.Zotero_Tabs.select(reader.tabID);
      await v.act("select",thread.id);
      await v.act("send","撤销迁移");
      assert(!migration.error && !nextPDF.getAnnotations().length && !revision.getNotes().length &&
        item.getAnnotations().length===2 && target.getNote()===previousHTML,"undo destination only "+migration.error);
      await S.eraseMark(underline);
      await v.act("create","opencode");
      const guiding=v.act("send","演示工具引导");
      await check(()=>ui(".zs-steer")?.getBoundingClientRect().width>0,"steering");
      const guideSession=v.state().session;
      input.value="优先核对第二页";
      input.dispatchEvent(new win.Event("input"));
      ui(".zs-steer").click();
      const guideMsg=guideSession.messages.at(-1);
      assert(guideMsg.guide?.state==="queued" && !input.value,"guide queued");
      await shot("steer");
      await guiding;
      assert(guideMsg.guide.state==="tool" && guideSession.messages.some(m=>m.text==="收到工具引导"),"guide delivered "+guideMsg.guide.state);
      await v.act("create","opencode");
      const planSession=v.state().session;
      S.templateUI.open(ctx,planSession);
      const sheet=ui(".zs-template-sheet");
      assert(sheet && !ui(".zs-chat").contains(sheet),"template editor");
      sheet.remove();
      const tmpl=S.templates.save({title:"读取题录",phases:[
        {id:"meta",executor:"tool",tool:"read",title:"题录"},
        {id:"check",executor:"user",title:"确认题录",dependsOn:["meta"]}]});
      const args={template:tmpl.id,requestId:"smoke-custom"};
      const receipt=await S.plans.create(ctx,planSession,args);
      const custom=await receipt.done;
      assert(!custom.error && custom.message.study.status==="待确认","custom plan preview "+custom.error);
      const planScope={ctx,session:planSession};
      const same=await S.agents.delegate("task_create",planScope,args);
      assert(same.job===receipt.job && same.reused && !same.done,"same plan via tool and UI");
      const currentPlan=await S.agents.delegate("plan",planScope,{action:"get",job:receipt.job});
      const logPage=await S.agents.delegate("plan",planScope,{action:"events",job:receipt.job});
      const trace=logPage.events.find(e=>e.type==="tool.started");
      assert(trace && logPage.events.some(e=>e.type==="tool.finished" && e.ref===trace.ref),"tool events visible to both callers");
      assert(currentPlan.phases[0].state==="done" && currentPlan.phases[1].state==="waiting","real template result");
      S.plans.edit(planSession,custom.message,currentPlan.version,{id:currentPlan.phases[1].id,action:"complete",reason:"已核对"});
      await S.plans.control(ctx,planSession,custom.message,"resume").done;
      assert(custom.message.study.status==="已完成","template completed");
      await S.store.flush();
      const state=await S.store.readPersisted();
      assert(state.plans.find(p=>p.id===receipt.job)?.runs.length===2,"independent task persisted");
      await Zotero.Items.trashTx(revision.id);
      await Zotero.Items.trashTx([translated.id,originals[0].id]);
      if(replayPaper){
        const arxiv="2401.16889v2";
        const paper=new Zotero.Item("preprint");
        paper.setField("title","Reinforcement Learning for Versatile, Dynamic, and Robust Bipedal Locomotion Control");
        paper.setField("url","https://arxiv.org/abs/"+arxiv);
        await paper.saveTx();
        const folder=S.translationDirectory(paper,arxiv);
        await IOUtils.makeDirectory(folder,{createAncestors:true});
        await IOUtils.copy(PathUtils.join(dir,"source.tar"),PathUtils.join(folder,"source.tar"));
        await IOUtils.writeUTF8(PathUtils.join(dir,"paper-replay"),arxiv);
        const real=startStudy({win,parent:paper,key:paper.libraryID+":"+paper.key,title:paper.getField("title")},
          "full",{mode:"tex",arxiv});
        real.hint="核对双栏";
        await measurePopup();
        await real.done;
        const usage=real.message.study.requests;
        assert(usage.initial>0 && usage.initial<150 && usage.supplements===0 && usage.retries===0 && usage.requests===usage.initial &&
          !usage.causes["缺少对应编号"],"2401 batched responses without supplements or retries");
        assert(real.repair?.remoteId && real.repair.status==="idle","2401.16889v2 repair "+real.error);
        assert(real.result?.parentID===paper.id && paper.getAttachments().length===1,"only Chinese PDF attached");
        assert(real.report.labels===210 && real.report.citations===110 && real.report.captions===43 &&
          real.report.images===458 && !real.report.overfull && !real.report.unresolved,"2401.16889v2 layout verified");
        if(await IOUtils.exists(PathUtils.join(dir,"check-omissions"))){
          const versions=real.message.study.revisions;
          assert(versions.at(-1).untranslated===0 && !S.untranslatedIds(real.report).length &&
            !real.message.study.untranslated,"no untranslated spans after repair");
          assert(versions[0].untranslated>0 && versions.at(-1).result===real.result.key,
            "repair retained incomplete draft and delivered corrected edition");
          await IOUtils.writeUTF8(PathUtils.join(dir,"coverage"),JSON.stringify(versions.map(r=>[r.number,r.untranslated])));
        }
        await IOUtils.copy(await real.result.getFilePathAsync(),PathUtils.join(dir,"verified.pdf"));
        const savedRepair=S.repairWithTools;
        S.repairWithTools=async()=>{throw Error("OpenCode 工具调用失败 · HTTP 400");};
        await Zotero.Items.trashTx(real.result.id);
        await IOUtils.writeUTF8(PathUtils.join(folder,"layout.json"),"{}");
        const restored=startStudy({win,parent:paper,key:paper.libraryID+":"+paper.key,title:paper.getField("title")},
          "full",{mode:"tex",arxiv,repair:true,saved:true});
        await restored.done;
        S.repairWithTools=savedRepair;
        assert(!restored.result && restored.error && !restored.translation && restored.balanceAvailable && !restored.layoutNote &&
          restored.repairError?.includes("400") && restored.report.overfull,"cached translation unchanged after tool failure "+restored.error);
        const skipped=S.retryStudy({win,key:restored.ctx.key},restored.thread,restored.message,"repair",{resume:true,skip:true});
        await skipped.done;
        assert(skipped.result && !skipped.repair && !skipped.translation,"explicitly publish without repair "+skipped.error);
        const trial=startStudy({win,parent:paper,key:paper.libraryID+":"+paper.key,title:paper.getField("title")},
          "full",{mode:"tex",arxiv,repair:true,saved:true,localOnly:true,balance:true});
        await trial.done;
        assert(trial.result && trial.layoutChanged && !trial.report.overfull && !trial.repair && !trial.translation &&
          trial.result.id!==skipped.result.id && !skipped.result.deleted,"manual trial preserved original attachment "+trial.error);
        assert(!await IOUtils.exists(PathUtils.join(folder,"original.pdf")) && trial.report.reference==="baseline" &&
          trial.report.originalPages>0,"2401 source-only replay and local recompile");
        await Zotero.Items.trashTx(paper.id);
      }
      S.startStudy=startStudy;
      await Zotero.Items.trashTx(target.id);
      await Zotero.Items.trashTx(annotation.id);
    }
    if(testRuntime)assert(downloads===(cached?0:1),cached?"use existing cache":"first use auto-install");
    await v.act("select", first.id);
    const regenerate=ui(".zs-msg:last-child .zs-retry");
    assert(regenerate.textContent==="重新回答" && !regenerate.hidden,"regenerate answer in transcript");
    regenerate.click();
    assert(first.status==="running" && ui(".zs-progress"),"immediate regenerate progress");
    await check(()=>first.status==="idle" && first.messages[1].past?.length===1,"previous answer retained");
    assert(first.messages.length===2 && !ui(".zs-msg:last-child .zs-past").hidden,"no duplicate prompt");
    await v.act("source", first.messages[1].source);
    assert(!ctx.root.querySelector("script") && ctx.root.textContent.includes("例如"),"plain text");
    await wait(900);
    assert(ui(".zs-send").getBoundingClientRect().right <= box.right, "send button");
    await shot("screen");
    if(testRuntime){
      const library=S.openLibrary(win);
      await library.view.act("send","查找文库里的 MIME 文献");
      log.push(pub.messages.at(-1).text);
      assert(pub.messages.at(-1).results?.[0].key===parent.key && pub.remoteId && pub.remoteId!==first.remoteId,"OpenCode catalog action");
      await library.view.act("send","请帮忙清点藏书");
      assert(pub.messages.at(-1).trace?.length===1 && pub.messages.at(-1).text.includes("共有 "+expected+" 条文献。"),"OpenCode count action");
      await library.view.act("send","在全库查证");
      log.push(pub.messages.at(-1));
      assert(pub.messages.at(-1).text==="文库查证成功" && pub.messages.at(-1).trace.length===3,"agent ls grep read");
      const traces=library.root.querySelectorAll(".zs-trace");
      traces[traces.length-1].open=true;
      if(!replayPaper){
        // Real controller, OpenCode, Zotero attachments and TeX. Fixture replaces arXiv transport.
        const saved=S.arxiv;
        let metadata=0,failed=false;
        S.arxiv={...saved,record:async(_win,id)=>{
          assert(id==="2401.00010v1","version requested");
          metadata++;
          return {id,title:"Tool smoke fixture",authors:["Example Author"],date:"2024-01-01",summary:"Fixture"};
        },file:async(job,id,kind)=>{
          const folder=S.translationDirectory(job.ctx.parent,id);
          if(kind==="src" && !failed){failed=true;throw Error("模拟源码传输中断");}
          const file=PathUtils.join(folder,kind==="pdf"?"original.pdf":"source.tar");
          if(!await IOUtils.exists(file)){
            await IOUtils.makeDirectory(folder,{createAncestors:true,ignoreExisting:true});
            await IOUtils.writeUTF8(PathUtils.join(folder,"source.tar"),String.raw`\documentclass{article}
\begin{document}
\UnexpectedIndent
Test MIME Title
\end{document}`);
            if(kind==="pdf")await IOUtils.copy(PathUtils.join(dir,"fixture.pdf"),file);
          }
          return file;
        }};
        try{
          doc.getElementById("scholar-import").click();
          const dest=library.root.querySelector(".zs-arxiv-card select");
          dest.value=leaf.id;dest.dispatchEvent(new win.Event("change"));
          const input=library.root.querySelector(".zs-arxiv-id");
          input.value="2401.00010v1";input.dispatchEvent(new win.Event("input"));
          library.root.querySelector('.zs-arxiv-modes [value="translate"]').click();
          library.root.querySelector('.zs-arxiv-card input[type="checkbox"]').click();
          const originalGenerate=S.generate;
          let decisions=0;
          S.generate=async req=>{decisions++;return originalGenerate(req);};
          const submit=library.root.querySelector(".zs-arxiv-card .zs-work-primary");
          submit.click();submit.click();
          const importedThread=library.view.state().session;
          assert(importedThread!==pub && !pub.arxivPlan && importedThread.remoteId===null,"new arXiv conversation");
          assert(importedThread.status!=="running" && !importedThread.arxivPlan && importedThread.messages.at(-1).arxiv?.state==="running","immediate local submission, chat stays available");
          await check(()=>importedThread.messages.findLast(m=>m.arxiv)?.arxiv.state!=="running","arXiv tool result");
          S.generate=originalGenerate;
          assert(!decisions && importedThread.messages.filter(m=>m.arxiv).length===1,"no chat completion for deterministic choices");
          const card=importedThread.messages.findLast(m=>m.study?.arxiv==="2401.00010v1");
          assert(card,"agent returned task "+importedThread.messages.at(-1)?.text);
          const firstRun=S.studyJob(card);
          await firstRun.done;
          const imported=firstRun.ctx.parent;
          assert(imported.inCollection(leaf.id) && firstRun.error?.includes("模拟源码") && imported.id!==parent.id && imported.getAttachments().length===1,"source failure "+firstRun.error);
          assert(library.root.querySelector(".zs-arxiv-card").textContent.includes("用户选择 · 翻译成中文 + 英文原文"),"visible user selection");
          let liveOutput=false;
          const poll=win.setInterval(()=>{
            if(card.study.activity?.[0]?.timeline?.some(e=>e.tool==="bash" && e.status==="running" && e.result?.stdout==="live-check")
              && library.root.textContent.includes("live-check"))liveOutput=true;
          },40);
          await library.view.act("send","诊断这次翻译任务并帮我续跑");
          const retried=S.studyJob(card);
          await retried.done;
          win.clearInterval(poll);
          assert(liveOutput,"live command output before process exit");
          const answer=importedThread.messages.findLast(m=>m.toolEvents);
          assert(answer.toolEvents.map(e=>e.tool).join()==="task_read,task_control,task_control" &&
            answer.toolEvents.every(e=>e.status==="completed"),"diagnostic tool results "+JSON.stringify(answer));
          assert(metadata===1 && retried!==firstRun && retried.result?.parentID===imported.id &&
            imported.getAttachments().length===2 && card.study.result===retried.result.key,"retried from conversation "+retried.error);
          const repairTurn=card.study.activity?.[0];
          const events=repairTurn?.timeline || [];
          assert(events.some(e=>e.type==="request" && e.text.includes("原稿修复")) &&
            events.some(e=>e.tool==="bash" && e.result.changes[0].diff.includes("UnexpectedIndent")) &&
            events.some(e=>e.tool==="project" && e.result?.ok) &&
            card.study.timeline.some(e=>e.tool==="xelatex" && e.status==="error") &&
            !card.study.diagnostic,"workspace recovery transcript "+JSON.stringify(events.map(e=>e.tool || e.type)));
          assert(library.root.querySelector(".zs-event") && library.root.textContent.includes("原稿复编成功"),"recovery in conversation");
          const at=events.findIndex(e=>e.tool==="bash");
          assert(events[at-1]?.type==="text" && events[at-1].text.includes("未定义命令"),"preamble before bash");
          win.Zotero_Tabs.select(libraryTab);
          await check(()=>library.root.getBoundingClientRect().width>0,"visible library panel");
          const command=[...library.root.querySelectorAll(".zs-step-tool")].find(e=>e.event?.tool==="bash");
          assert(command,"Bash in live transcript");
          command.open=true;
          await check(()=>command.textContent.includes("文件变更 · src/main.tex") && command.textContent.includes("UnexpectedIndent"),"expand exact command and output");
          command.querySelector("summary").scrollIntoView({block:"center"});
          await shot("sourcefixed");
          win.Zotero_Tabs.select(reader.tabID);
          await v.act("send","在阅读页导入并翻译 2401.00010v1");
          const readerThread=v.state().session;
          const readerTask=readerThread.messages.findLast(m=>m.study?.arxiv==="2401.00010v1");
          assert(readerThread!==first && readerTask,"reader launched task "+first.messages.at(-1)?.text);
          const reused=S.studyJob(readerTask);
          await reused.done;
          assert(metadata===1 && first.messages.findLast(m=>m.toolEvents)?.toolEvents.map(e=>e.tool).join()==="arxiv_import,translation_start" &&
            reused.result?.id===retried.result.id && imported.getAttachments().length===2,"reader reuses PDF without new requests "+reused.error);
          await v.act("select",first.id);
          await check(()=>ui(".zs-open-study"),"parent shows task link");
          ui(".zs-open-study").click();
          assert(v.state().session===readerThread,"receipt opens delegated task");
          await v.act("send","/诊断");
          assert(readerThread.messages.at(-1).text.includes("托管 OpenCode") && readerThread.messages.at(-1).text.includes("原文已缓存") &&
            !readerThread.messages.at(-1).text.includes("synthetic-test"),"offline report");
          await v.act("send","/重连");
          assert(S.managedStatus().state==="未启动","reconnect while idle");
          await library.view.act("select",pub.id);
          await library.view.act("send","请帮忙清点藏书");
          assert(pub.messages.at(-1).trace?.length===1 && pub.messages.at(-1).text.includes("条文献"),"tools available after reconnect");
          await Zotero.Items.trashTx(imported.id);
        }finally{S.arxiv=saved;}
      }
      library.cleanup();
      config=S.settings(win,"oc");
      assert(field("full-endpoint").value===added && field("full-model").value==="full","restored route");
      change("endpoint",added);
      change("oc-endpoint",added);
      change("oc-model","agent");
      assert(field("oc-model").getBoundingClientRect().width,"direct OpenCode tab");
      change("oc-effort","medium");
      change("oc-timeout","300");
      field("oc-auto").click();
      assert(field("oc-background").disabled,"background requires auto");
      field("oc-auto").click();
      field("oc-background").click();
      change("oc-instructions","先概括核心结论，再逐步解释推导。");
      tab("models").click();
      change("translation-concurrency","2");
      tab("oc").click();
      await shot("managed");
      config.querySelector(".scholar-submit").click();
      await check(()=>!config.open,"settings and credentials saved");
      assert(S.config().managed?.model==="agent" && !S.config().ocPassword,"managed selected");
      await v.act("create","opencode");
      const fresh=v.state().session;
      assert(fresh.effort==="medium" && S.config().managed.options.timeout===300,"OpenCode new session preferences");
      const turn=async (model,label)=>{
        await v.act("send","测试独立配置");
        log.push(fresh.messages.at(-1)?.text);
        assert(fresh.remoteId && fresh.status==="idle" && fresh.messages.at(-1).text===model,label);
      };
      await turn("agent","managed start");
      const remote=fresh.remoteId;
      const file=PathUtils.join(Zotero.Profile.dir,"scholar-opencode","opencode.json");
      const raw=await IOUtils.readUTF8(file);
      assert(!raw.includes("synthetic-test") && JSON.parse(raw).model==="scholar/agent","managed file without key");
      assert(JSON.parse(raw).compaction.background===false && JSON.parse(raw).compaction.auto && !raw.includes("核心结论"),"independent compaction config");
      await S.stopManaged();
      await turn("agent","managed restart");
      config=S.settings(win,"oc");
      change("oc-model","model-1");
      await checkModel("oc","error");
      assert(config.querySelector('[data-test-result="oc"]').textContent.includes("不可用"),"unavailable OpenCode model");
      await shot("modelerror");
      change("oc-model","agent");
      assert(config.querySelector('[data-test-result="oc"]').hidden,"other model has no stale test");
      assert(field("oc-instructions").value.includes("核心结论") && !field("oc-background").checked,"restore OpenCode preferences");
      assert(field("translation-concurrency").value==="2" && S.config().translationConcurrency===2,"restore translation concurrency");
      change("oc-model",":custom");
      change("oc-custom","{env:INVALID}");
      save();
      assert(config.open && doc.activeElement===field("oc-custom"),"reject invalid manual model");
      change("oc-model","agent2");
      config.querySelector(".scholar-submit").click();
      await check(()=>!config.open,"settings and credentials saved");
      await turn("agent2","managed model switch");
      for(const protocol of ["responses","anthropic","chat"]){
        config=S.settings(win,"oc");
        change("endpoint",added);
        change("oc-protocol",protocol);
        assert(field("endpoint-protocol").value===protocol,"protocol mirrors selected endpoint");
        if(protocol!=="responses")await check(()=>available("oc-model","demo"),"protocol index");
        const original=await IOUtils.readUTF8(file);
        await checkModel("oc");
        assert(await IOUtils.readUTF8(file)===original && !(await IOUtils.getChildren(Zotero.Profile.dir))
          .some(p=>PathUtils.filename(p).startsWith("scholar-test-")),"isolated draft probe cleaned up "+protocol);
        if(protocol==="responses")await shot("responses");
        save();
        await check(()=>!config.open,"protocol saved");
        const cfg=S.config();
        assert(cfg.managed.protocol===protocol && cfg.fullModel==="full" && cfg.managed.apiKey==="synthetic-test","protocol restored independently");
        if(protocol==="chat"){
          await turn("agent2","switch back to chat");
          break;
        }
        const session={backend:"opencode",title:"协议测试"};
        let count=0;
        const answer=await S.generate({win,config:cfg,session,signal:new win.AbortController().signal,
          messages:[{role:"user",content:"读取排版报告"}],onRemote:id=>{session.remoteId=id;},
          research:{tools:S.repairTools,invoke:async(name,args)=>{
            assert(name==="repair_report" && args.offset===0 && ++count===1,"protocol repair tool "+protocol);
            return {result:"report-from-mcp"};
          }}});
        assert(count===1 && answer===protocol+"-ok","tool response round trip "+protocol+" "+answer);
      }
      assert(fresh.remoteId===remote && S.config().fullModel==="full","stable session and independent full model");
      if(cached){
        await remove(await sessionPop(ctx.root),"oc");
        assert(!v.state().project.sessions.includes(fresh) && await remoteStatus(remote)===404,"remove local and managed session");
      }
      await S.stopManaged();
      assert(downloads===(cached?0:1),"runtime cache reused");
      if(!cached){
        const binary=PathUtils.join(Zotero.Profile.dir,"scholar-opencode","runtime","2.6.4-linux-x64","opencode");
        await IOUtils.writeUTF8(binary,"corrupted");
        const [a,b]=await Promise.all([S.runtime.ensure(win),S.runtime.ensure(win)]);
        assert(a===binary && a===b && downloads===2,"binary repaired once for two callers");
        await turn("agent2","restored binary resumes session");
        assert(fresh.remoteId===remote && downloads===2,"stable after repair");
        await S.stopManaged();
      }
      await v.act("select",first.id);
    }
    await v.act("fork",1);
    assert(v.state().session !== first && v.state().session.messages.length===2,"branch");
    const branch = v.state().session;
    ui(".zs-more").click();
    ui('[aria-label="会话管理"] button').click();
    ui(".zs-rename-input").value="重命名测试";
    ui(".zs-rename-ok").click();
    assert(branch.title==="重命名测试","rename");
    await v.act("archive",{id:branch.id,flag:true});
    ui(".zs-all").click();
    ui(".zs-filters button:last-child").click();
    assert(ui(".zs-hist-title").textContent===branch.title, "archived list");
    ui(".zs-hist-main").click();
    assert(v.state().session === branch && !branch.archived,"restore");
    await S.store.flush();
    await S.store.init(PathUtils.join(Zotero.Profile.dir,"scholar-sessions.json"));
    assert(v.state().session.title === branch.title && v.state().session.messages.length===2, "recovered");
    assert(await IOUtils.exists(PathUtils.join(Zotero.Profile.dir,"scholar-v3.sqlite")),"saved");
    const choiceSession=v.state().session;
    choiceSession.messages[1]={...first.messages[1],text:"MIME 数据库记录文件类型，应用程序可以据此选择打开文件的方式。"};
    await v.act("note",1);
    assert(parent.getNotes().length===0,"note waits for confirmation");
    await shot("notechoice");
    ui(".zs-change .zs-dismiss").click();
    assert(!parent.getNotes().length,"cancel leaves notes intact");
    choiceSession.messages[1].text="<script>test</script>";
    await v.act("note",1);
    ui(".zs-apply-open").click();
    await check(() => parent.getNotes().length === 1,"note");
    const note = Zotero.Items.get(parent.getNotes()[0]);
    assert(note.getNote().includes("zotero://open-pdf") && !note.getNote().includes("<script>"),"safe link");
    const mark=await Zotero.Annotations.saveFromJSON(item,{
      key:Zotero.Utilities.generateObjectKey(),type:"highlight",color:"#ffd400",comment:"核对批注 abc",
      text:"Shared MIME-info Database",position:{pageIndex:0,rects:[[165,694,492,719]]},
      pageLabel:"1",sortIndex:"00000|000000|00070",tags:[]
    });
    const research=S.researchTurn(ctx,null,[],null,()=>{},()=>{});
    const read=async path=>(await research.invoke("read",{path},new win.AbortController().signal)).text;
    const dirName="papers/"+parent.key+"/";
    const highlights=await read(dirName+item.key+".annotations.md");
    assert(highlights.includes("核对批注 abc") && highlights.includes("Shared MIME"),"agent reads highlight and comment");
    const str=await read(dirName+note.key+".note.md");
    assert(str.includes("zotero://open-pdf") && str.includes("<script>"),"agent reads saved note and link");
    assert((await read("notes/"+standalone.key+".md")).includes("independent"),"agent reads independent note");
    assert((await read(dirName+"meta.json")).includes("Thomas"),"agent metadata");
    if (Zotero.BetterNotes) await check(() => win.Zotero_Tabs.selectedType === "note","Better Notes");
    assert(!log.some(l => String(l).startsWith("alert ")), "no errors");
    const markdown=S.sessionMarkdown({title:"导出测试",messages:[
      {role:"user",text:"问题",source:{text:"quoted",pageIndex:3}},
      {role:"assistant",text:"answer",timeline:[{type:"request",text:"secret-instruction"}]}]});
    assert(markdown.includes("第 4 页") && markdown.includes("answer") && !markdown.includes("secret-instruction"),"export visible conversation only");
    S.stop();
    assert(!summaryColumns().length,"unregister native column");
    assert(!ctx.root.isConnected && !doc.getElementById("scholar-import"),"unload");
    S.start();
    assert(summaryColumns().length===1,"register column exactly once after reload");
    assert(doc.querySelectorAll("#scholar-import").length === 1,"reload");
  } catch (e) { result = String(e) + "\n" + e.stack; }
  await IOUtils.writeUTF8(PathUtils.join(dir,"checks"),JSON.stringify(log));
  await IOUtils.writeUTF8(PathUtils.join(dir,"result"),result);
})();
