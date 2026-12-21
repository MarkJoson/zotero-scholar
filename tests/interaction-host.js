// Isolated Zotero/Xvfb. Run with SCHOLAR_TEST_INTERACTION=1 and tests/host-smoke.py.
// No model or service calls are expected from these controls.
(async()=>{
  const S=Scholar,dir=PathUtils.parent(Zotero.Profile.dir),checks=[];
  let result="OK",restore;
  const expect=(ok,message)=>{if(!ok)throw Error(message);checks.push(message);};
  try{
    await Zotero.uiReadyPromise;
    expect(Zotero.DataDirectory.dir===PathUtils.join(dir,"data"),"isolated profile");
    const win=Zotero.getMainWindow(),sleep=ms=>new Promise(resolve=>win.setTimeout(resolve,ms));
    const ready=async(test,label)=>{
      for(let i=0;i<100;i++){if(test())return;await sleep(80);}
      throw Error(label);
    };
    const key=(node,name,opts={})=>node.dispatchEvent(new win.KeyboardEvent("keydown",
      {key:name,bubbles:true,cancelable:true,...opts}));
    const env=win.browsingContext,original={theme:env.prefersColorSchemeOverride,zoom:env.fullZoom};
    restore=()=>{env.prefersColorSchemeOverride=original.theme;env.fullZoom=original.zoom;};
    let calls=0;
    S.generate=()=>{calls++;throw Error("unexpected generation");};
    await sleep(1000);
    const paper=new Zotero.Item("journalArticle");
    paper.setField("title","A long test title "+("实验材料 Sample and reference ").repeat(6));
    await paper.saveTx();
    const pdf=await Zotero.Attachments.importFromFile({file:PathUtils.join(dir,"fixture.pdf"),parentItemID:paper.id});
    const path=await pdf.getFilePathAsync(),originalBytes=await IOUtils.read(path);
    const reader=await Zotero.Reader.open(pdf.id);
    await ready(()=>reader._iframeWindow?.document?.querySelector(".scholar-action"),"reader toolbar missing");
    const ctx=S.panel(reader),root=ctx.root,find=selector=>root.querySelector(selector);
    const session=ctx.view.state().session;
    const status=()=>S.focus.invoke(ctx,session,{action:"status"});
    find(".zs-research").click();
    find('button[data-feature="focus"]').click();
    const first=await status();
    expect(first.current && first.count>1,"focus ready");
    const passage=find(".zs-focus-text");
    passage.focus();
    key(passage,"ArrowDown");
    await ready(()=>passage.textContent!==first.current.text,"next paragraph timeout");
    expect((await status()).number===first.number+1,"arrow navigation");
    key(passage,"ArrowUp");
    await ready(()=>passage.textContent===first.current.text,"previous paragraph timeout");
    const grip=find(".zs-grip");
    root.style.width="320px";
    key(grip,"ArrowLeft");
    expect(root.clientWidth>=335,"keyboard resize");
    for(const theme of ["light","dark"]){
      env.prefersColorSchemeOverride=theme;
      const background=theme==="dark"?"#1e2125":"#fafbfb";
      await ready(()=>win.getComputedStyle(root).getPropertyValue("--zs-bg").trim()===background,
        "theme media query did not update for "+theme);
      for(const zoom of [1,1.1]){
        env.fullZoom=zoom;
        await sleep(180);
        expect(Math.abs(env.fullZoom-zoom)<0.01,"browser zoom "+zoom+" "+theme);
        for(const width of [320,420,600]){
          root.style.width=width+"px";
          await sleep(100);
          const box=root.getBoundingClientRect(),frame=reader._iframe.getBoundingClientRect();
          const pane=find(".zs-lab-body"),input=find(".zs-input").getBoundingClientRect();
          const label=theme+" × "+zoom+" × "+width;
          expect(Math.abs(box.width-width)<2 && frame.right<=box.left+2,label+" reader side by side (actual "+box.width+")");
          expect(!find(".zs-task-jump")?.clientHeight && !find(".zs-empty-title").clientHeight &&
            find(".zs-empty-hint").getBoundingClientRect().bottom<=input.top+1,label+" empty chat stays clear of composer "+JSON.stringify([find(".zs-task-jump")?.clientHeight,find(".zs-empty-title").clientHeight,find(".zs-empty-hint").getBoundingClientRect().bottom,input.top]));
          expect(pane.clientWidth>0 && pane.scrollWidth<=pane.clientWidth+2,label+" no horizontal scrolling in focus");
          expect(input.width>100 && input.height>20 && input.bottom<=box.bottom+2,label+" composer visible");
          if((theme==="light" && width===320 && zoom===1) || (theme==="dark" && width===600 && zoom>1)){
            await IOUtils.writeUTF8(PathUtils.join(dir,"capture-"+(theme==="dark"?"screen":"selection")),"ready");
            await sleep(800);
          }
        }
      }
    }
    key(passage,"Escape");
    expect(find(".zs-lab").hidden && find(".zs-research").getAttribute("aria-expanded")==="false","Escape closes focus");
    const input=find(".zs-input");
    input.focus();input.value="Draft without a paid call";
    input.dispatchEvent(new win.Event("input",{bubbles:true}));
    key(input,"Enter",{shiftKey:true});
    expect(session.draft===input.value && input.value.length && !session.messages.length,"Shift+Enter retains draft");
    expect(!calls && !session.usage,"no model calls");
    // Delete the last chat without losing access to a task, or replacing the
    // original, unsent composer draft with a task follow-up.
    const owner=S.store.createLive(ctx.key,"chat","default");
    const receipt={role:"assistant",text:"完成",local:true,study:{id:"detachedProbe",kind:"margin",
      title:"独立任务",status:"已完成",parent:paper.key,library:paper.libraryID,item:pdf.key}};
    owner.messages.push(receipt);
    S.plans.init(owner,receipt);
    expect(S.store.detach(ctx.key,owner,[receipt]),"unlink last conversation");
    ctx.view.render();
    expect(find(".zs-all").getBoundingClientRect().width>0,"task list accessible with zero chats");
    find(".zs-all").click();
    await ready(()=>find(".zs-task-row"),"detached task absent");
    find(".zs-task-row").click();
    await ready(()=>ctx.view.state().session.taskView,"task did not open");
    expect(ctx.view.state().project.sessions.length===0,"opening the task did not create a chat");
    await ctx.view.act("draft","task-only request");
    await S.store.flush();
    expect(session.draft==="Draft without a paid call" && !calls,"task draft did not replace composer");
    ctx.cleanup();
    expect(!root.isConnected && reader._iframe.isConnected,"close leaves native reader intact");
    const bytes=await IOUtils.read(path);
    expect(originalBytes.length===bytes.length && originalBytes.every((v,i)=>bytes[i]===v),"source PDF byte identical");
    expect(!pdf.getAnnotations().length,"no annotation writes");
    // A second independent attachment with the same pages gives a known page map.
    const second=await Zotero.Attachments.importFromFile({file:PathUtils.join(dir,"fixture.pdf"),parentItemID:paper.id});
    const dest=S.el(win.document,"div");
    win.document.documentElement.append(dest);
    const info={mode:"current",library:paper.libraryID,parent:paper.key,item:pdf.key,
      inputHash:await IOUtils.computeHexDigest(path,"sha256"),pageMap:[0,1,2]};
    await S.pdfSource.compare({win},info,second,dest);
    const toggle=dest.querySelector("button");
    expect(second.id!==pdf.id && toggle,"two native attachment tabs");
    const view=r=>(r?._internalReader?._lastView || r?._internalReader?._primaryView)?._iframeWindow?.PDFViewerApplication;
    const target=Zotero.Reader.getByTabID(win.Zotero_Tabs.selectedID);
    await ready(()=>view(target)?.pdfViewer?.pagesCount>2 && view(reader)?.pdfViewer?.pagesCount>2,"readers did not load");
    expect(target.itemID===second.id,"second attachment active");
    toggle.click();
    expect(toggle.textContent.includes("关闭"),"manual sync enabled");
    await reader.navigate({pageIndex:1});
    await ready(()=>view(target).pdfViewer.currentPageNumber===2,"mapped page not reached");
    toggle.click();
    await reader.navigate({pageIndex:2});
    await sleep(250);
    expect(view(target).pdfViewer.currentPageNumber===2,"manual sync disabled");
    dest.remove();
  }catch(e){result=String(e)+"\n"+e.stack;}
  finally{restore?.();}
  await IOUtils.writeUTF8(PathUtils.join(dir,"checks"),JSON.stringify(checks));
  await IOUtils.writeUTF8(PathUtils.join(dir,"result"),result);
})();
