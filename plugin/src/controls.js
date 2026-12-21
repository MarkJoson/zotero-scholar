(function (S) {
  "use strict";
  const XHTML = "http://www.w3.org/1999/xhtml";
  S.activityCSS=`
 .zs-tool-result{font-size:12px;line-height:1.5;color:var(--zs-muted);overflow-wrap:anywhere;margin:0 0 6px 19px}
@keyframes zs-turn{to{transform:rotate(360deg)}}
:is(.zs-ui,.scholar-modal) button:not(:disabled):active{filter:brightness(.9);transform:translateY(1px)}
:is(.zs-ui,.scholar-modal) button[aria-busy=true]{opacity:1;cursor:progress!important}
.zs-activity{display:inline-flex;align-items:center;gap:6px;white-space:nowrap;font-variant-numeric:tabular-nums}
.zs-activity::before{content:"";width:.86em;height:.86em;box-sizing:border-box;flex:none;border:1.6px solid currentColor;border-right-color:transparent;border-radius:50%;animation:zs-turn .85s linear infinite}
@media(prefers-reduced-motion:reduce){.zs-activity::before{animation:none}:is(.zs-ui,.scholar-modal) button:not(:disabled):active{transform:none}}
`;
  // Keep the original nodes (including icons and listeners) across a request.
  S.busyButton=(button,label)=>{
    const doc=button.ownerDocument, win=doc.defaultView;
    const children=Array.from(button.childNodes);
    const indicator=doc.createElementNS(XHTML,'span');
    indicator.className='zs-activity';
    indicator.setAttribute('role','status');
    button.disabled=true;
    button.setAttribute('aria-busy','true');
    button.replaceChildren(indicator);
    const started=Date.now();
    const tick=()=>{
      const seconds=Math.floor((Date.now()-started)/1000);
      indicator.textContent=label+(seconds>=2?' · '+seconds+' 秒':'…');
    };
    tick();
    const timer=win.setInterval(()=>{
      if(!indicator.isConnected)win.clearInterval(timer);
      else tick();
    },1000);
    return {
      phase(next){label=next;tick();},
      finish(){
        win.clearInterval(timer);
        if(indicator.parentNode!==button)return;
        button.removeAttribute('aria-busy');
        button.disabled=false;
        button.replaceChildren(...children);
      }
    };
  };
  S.buttonTask=async(button,label,run)=>{
    if(button.disabled)return;
    const busy=S.busyButton(button,label);
    try{return await run(busy.phase);}
    finally{busy.finish();}
  };

  S.el = (doc, tag, text = "", css = "") => {
    const el = doc.createElementNS(XHTML, tag);
    el.style.cssText = css;
    el.textContent = text;
    return el;
  };
  S.alert = (win, message) => Services.prompt.alert(win, "Scholar", String(message));
  S.dialog = (win, title, label, build, submit, {cancellable=false}={}) => {
    const doc = win.document;
    const el = (...args) => S.el(doc, ...args);
    const d = el("dialog", "", "color-scheme:light dark;color:CanvasText;background:Canvas;border:1px solid #8886;border-radius:14px;box-shadow:0 20px 60px #0003;padding:22px;width:min(470px,80vw);max-height:84vh;overflow:auto;font:14px/1.55 system-ui");
    d.className = "scholar-modal";
    const body = el("div");
    const error = el("p", "", "color:#d65c48");
    const bar = el("div", "", "display:flex;justify-content:flex-end;gap:8px;margin-top:16px");
    const cancel = el("button", "取消");
    const ok = el("button", label, "background:#146c64;color:white");
    for (const btn of [cancel, ok]) btn.style.cssText += ";appearance:none;border:1px solid #8885;border-radius:7px;padding:6px 14px;cursor:pointer";
    bar.append(cancel, ok);
    d.append(el("h2", title, "margin:0 0 12px;font-size:18px"), body, error, bar,el("style",S.activityCSS));
    const head=d.firstChild;
    head.prepend(S.icon(doc,"logo",25));
    head.style.cssText+=";display:flex;align-items:center;gap:9px";
    ok.className="scholar-submit";
    error.setAttribute("role","alert");
    build(body, el, error);
    doc.documentElement.append(d);
    let request;
    cancel.onclick = () => {request?.abort();d.close();};
    d.onclose = () => {request?.abort();d.remove();};
    d.oncancel = event => {
      if(cancel.disabled)event.preventDefault();
      else request?.abort();
    };
    ok.onclick = async () => {
      if (ok.disabled) return;
      cancel.disabled = !cancellable;
      if(cancellable)request=new doc.defaultView.AbortController();
      error.textContent = "";
      const busy=S.busyButton(ok,"正在保存");
      try {
        await submit(busy.phase,request?.signal);
        d.close();
      } catch (e) {
        if(!request?.signal.aborted)error.textContent = e.message || String(e);
        cancel.disabled = false;
      } finally {busy.finish();}
    };
    d.showModal();
    return d;
  };
})(Scholar);
