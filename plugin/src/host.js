(function (S) {
  "use strict";
  const panels = new Map(), windows = new Map();
  const libraries=new Map();
  function resize(root) {
    const doc=root.ownerDocument;
    const grip=S.el(doc,"div","","position:absolute;inset:0 auto 0 0;width:6px;cursor:ew-resize;z-index:50;touch-action:none");
    grip.className="zs-grip";
    grip.setAttribute("role","separator");
    grip.setAttribute("aria-orientation","vertical");
    grip.setAttribute("aria-label","调整 Scholar 宽度");
    grip.tabIndex=0;
    grip.title="拖动调整宽度 · 双击重置";
    const pref="extensions.zotero.scholar.readerWidth";
    let drag=null;
    function setWidth(n,save=true) {
      const max=Math.max(284,Math.min(880,root.parentNode.clientWidth-310));
      const width=Math.max(284,Math.min(max,Math.round(n)));
      root.style.width=width+"px";
      grip.setAttribute("aria-valuenow",width);
      if(save) Services.prefs.setIntPref(pref,width);
    }
    const initial=()=>Math.max(320,Math.min(420,doc.defaultView.innerWidth*.28));
    setWidth(Services.prefs.getIntPref(pref,Math.round(initial())),false);
    grip.onpointerdown=e=>{
      if(e.button!==0)return;
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      drag={x:e.clientX,width:root.getBoundingClientRect().width};
    };
    grip.onpointermove=e=>{if(drag)setWidth(drag.width+drag.x-e.clientX,false);};
    const finish=()=>{if(drag)setWidth(root.getBoundingClientRect().width);drag=null;};
    grip.onpointerup=grip.onlostpointercapture=grip.onpointercancel=finish;
    grip.ondblclick=()=>setWidth(initial());
    grip.onkeydown=e=>{
      if(e.key==="ArrowLeft" || e.key==="ArrowRight"){
        e.preventDefault();e.stopPropagation();
        setWidth(root.getBoundingClientRect().width+(e.key==="ArrowLeft"?20:-20));
      }
    };
    root.append(grip);
  }
  function hideLibrary(win) {
    const ctx=libraries.get(win);
    if(!ctx)return;
    libraries.delete(win);
    win.clearInterval(ctx.watch);
    ctx.view?.destroy();
    ctx.root.remove();
    ctx.deck.style.display=ctx.display;
    ctx.trigger?.setAttribute("aria-pressed","false");
    ctx.nav?.removeEventListener("click",ctx.cleanup,true);
  }
  S.openLibrary = win=>{
    if(libraries.has(win))return libraries.get(win);
    const doc=win.document;
    const deck=doc.getElementById("zotero-item-pane-content");
    const host=deck?.parentNode;
    if(!host)throw new Error("未找到 Zotero 文库详情栏。");
    const library=()=>win.ZoteroPane.getSelectedLibraryIDs()[0] || Zotero.Libraries.userLibraryID;
    const libraryID=library();
    if (host.collapsed) win.ZoteroPane.toggleItemPane();
    const root=S.el(doc,"aside","","flex:1 1 0%;align-self:stretch;min-height:0;min-width:0;position:relative");
    root.className="scholar-panel zs-library";
    const ctx={
      win,root,libraryID,deck,display:deck.style.display,key:"library:"+libraryID,
      title:"公共项目 · "+Zotero.Libraries.get(libraryID).name,cleanup:()=>hideLibrary(win),
      trigger:doc.getElementById("scholar-library"),nav:doc.getElementById("zotero-view-item-sidenav")
    };
    libraries.set(win,ctx);
    deck.style.display="none";
    deck.after(root);
    ctx.nav?.addEventListener("click",ctx.cleanup,true);
    ctx.trigger?.setAttribute("aria-pressed","true");
    try{
      ctx.view=S.connect(ctx,root);
      ctx.view.render();
      ctx.watch=win.setInterval(()=>{
        if(!root.isConnected){hideLibrary(win);return;}
        if(win.Zotero_Tabs.selectedType==="library" && library()!==libraryID){
          hideLibrary(win);S.openLibrary(win);
        }
      },400);
    } catch(e){hideLibrary(win);throw e;}
    return ctx;
  };
  function toggleLibrary(win) {
    if(libraries.has(win))hideLibrary(win);else S.openLibrary(win).root.querySelector("textarea")?.focus();
  }

  const css = "font:500 12px system-ui;color:inherit;cursor:pointer;white-space:nowrap;padding:4px 7px;margin:1px 2px;border:0;appearance:none;display:inline-flex;align-items:center;gap:5px;border-radius:6px;background:transparent;width:auto;min-width:max-content;height:auto;";
  const button = (doc, label, fn, icon="logo") => {
    const b = S.el(doc, "button", label, css);
    b.type = "button";
    b.prepend(S.icon(doc,icon,icon==="logo"?19:15));
    b.onmouseenter=()=>{b.style.background="rgba(20,150,130,.12)";};
    b.onmouseleave=()=>{b.style.background="transparent";};
    b.className = "scholar-action";
    b.onclick = event => {
      event.stopPropagation();
      try { fn(); } catch (e) { Zotero.logError(e); S.alert(Zotero.getMainWindow(), e.message); }
    };
    return b;
  };
  function close(reader) {
    const ctx = panels.get(reader);
    if (!ctx) return;
    panels.delete(reader);
    ctx.observer.disconnect();
    ctx.win.removeEventListener("unload",ctx.cleanup);
    ctx.view?.destroy();
    ctx.root.remove();
  }
  S.panel = reader => {
    if (panels.has(reader)) return panels.get(reader);
    const item = Zotero.Items.get(reader.itemID);
    const parent = item.parentItem || item;
    const frame = reader._iframe;
    const doc = frame.ownerDocument, win = doc.defaultView;
    const host = reader.tabID ? frame.parentNode : doc.getElementById("zotero-reader")?.parentNode;
    if (!host || !frame.isConnected) throw new Error("请在完整 PDF 阅读器中打开 Scholar。");
    const root = S.el(doc, "aside", "", "flex:0 0 auto;align-self:stretch;max-width:min(72vw,max(280px,100% - 290px));min-width:0;min-height:0;border-inline-start:1px solid #8884;position:relative");
    root.className = "scholar-panel";
    const ctx = {
      win,reader,item,parent,root,key:parent.libraryID + ":" + parent.key,
      title:parent.getField("title") || parent.key,selection:null,cleanup:() => close(reader)
    };
    host.append(root);
    resize(root);
    panels.set(reader,ctx);
    ctx.observer = new win.MutationObserver(() => {
      if (!frame.isConnected || !root.isConnected) close(reader);
    });
    ctx.observer.observe(host.parentNode,{childList:true,subtree:true});
    win.addEventListener("unload",ctx.cleanup);
    try {
      ctx.view = S.connect(ctx,root);
      ctx.view.render();
    } catch (e) { close(reader); throw e; }
    return ctx;
  };
  function toggle(reader) {
    if (panels.has(reader)) close(reader);
    else S.panel(reader).root.querySelector("textarea")?.focus();
  }
  function toolbar({reader,doc,append}) {
    if (!reader.itemID || !Zotero.Items.get(reader.itemID)?.isPDFAttachment()) return;
    const b = button(doc,"",() => toggle(reader));
    b.title = "打开或收起 Scholar";
    b.setAttribute("aria-label","Scholar");
    append(b);
  }
  function selection({reader,doc,params,append}) {
    const ann = params.annotation;
    const pageIndex = ann?.position?.pageIndex;
    if (!ann?.text?.trim() || !Number.isInteger(pageIndex)) return;
    const row = S.el(doc,"div","","display:flex;align-items:center;flex-wrap:wrap;gap:2px;padding:0 4px;justify-content:center");
    row.className = "scholar-selection";
    for (const [label,action] of [["追问",""],["翻译","translate"],["解释","explain"],["概括","summarize"],["旁注","margin"],["专注","focus"]]) {
      const entry=button(doc,label,() => {
        const ctx = S.panel(reader);
        ctx.selection = { text:ann.text.trim(), pageIndex, rects:ann.position.rects, attachmentID:ctx.item.id, attachmentKey:ctx.item.key };
        ctx.view.render();
        if(action==="focus")S.lab.open(ctx,"focus");
        else if (action) ctx.view.act(action);
        else ctx.root.querySelector("textarea")?.focus();
      },action || "chat");
      entry.style.cssText+=";margin:0;gap:3px;padding:4px 5px;flex:1;justify-content:center";
      entry.firstChild.style.color="light-dark(#087769,#82dac6)";
      row.append(entry);
    }
    append(row);
    if (row.clientWidth<246) {
      for(const entry of row.children)entry.style.flexDirection="column";
    }
    // Zotero wraps each plugin in its own bordered .section.
    if(row.parentElement?.classList.contains("section")) {
      row.parentElement.style.cssText="border-top:0;padding:0 0 3px";
    }
  }
  S.addWindow = win => {
    if (windows.has(win)) return;
    const doc = win.document, menu = doc.getElementById("menu_ToolsPopup");
    if (!menu) return;
    const nodes = [];
    const option = (label,fn) => {
      const m = doc.createXULElement("menuitem");
      m.setAttribute("label",label);
      m.addEventListener("command",fn);
      menu.append(m);
      nodes.push(m);
    };
    option("Scholar · 阅读侧栏",() => {
      if(win.Zotero_Tabs.selectedType==="library") return toggleLibrary(win);
      const reader = Zotero.Reader.getByTabID(win.Zotero_Tabs.selectedID);
      if (reader && Zotero.Items.get(reader.itemID)?.isPDFAttachment()) toggle(reader);
      else S.alert(win,"请先打开一个 PDF 标签页。");
    });
    option("Scholar · 设置",() => S.settings(win));
    const lookup = doc.getElementById("zotero-tb-lookup");
    if (lookup) {
      const b = button(doc,"arXiv",() => S.openLibrary(win).view.act("arxiv"),"import");
      const library=button(doc,"Scholar",()=>toggleLibrary(win));
      library.id="scholar-library";
      library.title="公共项目 · 打开或收起文库助手";
      library.setAttribute("aria-pressed","false");
      b.title = "交给文库 Agent · 导入或翻译 arXiv";
      b.id = "scholar-import";
      lookup.after(b,library);
      nodes.push(b,library);
    }
    windows.set(win,nodes);
  };
  S.removeWindow = win => {
    hideLibrary(win);
    for (const node of windows.get(win) || []) node.remove();
    for (const node of win.document?.querySelectorAll(".scholar-modal") || []) {
      node.querySelector("div")?.dispose?.();
      node.remove();
    }
    windows.delete(win);
    for (const [r,ctx] of panels) if (ctx.win === win) close(r);
  };
  const events = {renderToolbar:toolbar, renderTextSelectionPopup:selection};
  S.start = () => {
    S.columns.start();
    S.batches?.start();
    S.watch?.start();
    S.documentWork?.start();
    S.templates?.start();
    for (const [name,fn] of Object.entries(events)) Zotero.Reader.registerEventListener(name,fn,S.id);
    for (const win of Zotero.getMainWindows()) S.addWindow(win);
  };
  S.stop = () => {
    S.columns.stop();
    S.documentWork?.stop();
    S.batches?.stop();
    S.watch?.stop();
    S.stopStudy?.();
    S.abortAll();
    for (const [name,fn] of Object.entries(events)) Zotero.Reader.unregisterEventListener(name,fn);
    for (const r of panels.keys()) close(r);
    for (const w of windows.keys()) S.removeWindow(w);
    for (const reader of Zotero.Reader._readers || []) {
      for (const el of reader._iframeWindow?.document?.querySelectorAll(".scholar-action,.scholar-selection") || []) el.remove();
    }
  };
})(Scholar);
