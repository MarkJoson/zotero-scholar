(function(S){
  "use strict";
  // Save visible conversation content only. No wire requests, raw tool output
  // or remote resources from model-generated Markdown.
  const safe=value=>S.events.redact(String(value || "").trim())
    .replace(/!\[/g,"\\![")
    .replace(/<(?=[!/?a-zA-Z])/g,"&lt;")
    .replace(/\]\(\s*(?:javascript|data|file):/gi,"](#");
  S.sessionMarkdown=session=>{
    const lines=["# "+safe(session.title || "对话"),""];
    for(const m of session.messages){
      if(!["user","assistant"].includes(m.role) || m.partial)continue;
      const role=m.role==="user"?"用户":S.agents.label(m.agent) || "助手";
      const parts=[];
      if(m.role==="user" && m.source?.text){
        const page=Number.isInteger(m.source.pageIndex)?"第 "+(m.source.pageIndex+1)+" 页 · ":"";
        parts.push("> "+page+safe(m.source.text).replace(/\n/g,"\n> "));
      }
      if(m.study){
        parts.push(safe(m.study.status),safe(S.reportText(m)));
      }else if(m.text)parts.push(safe(m.text));
      if(parts.length)lines.push("## "+safe(role),"",parts.filter(Boolean).join("\n\n"),"");
    }
    return lines.join("\n");
  };
  S.exportSession=async(win,session)=>{
    const {FilePicker}=ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs");
    const picker=new FilePicker();
    picker.init(win,"导出会话",picker.modeSave);
    picker.appendFilter("Markdown","*.md");
    picker.defaultString=Zotero.File.getValidFileName(session.title.slice(0,60) || "Scholar")+".md";
    const markdown=S.sessionMarkdown(session);
    const result=await picker.show();
    if(result!==picker.returnOK && result!==picker.returnReplace)return;
    await IOUtils.writeUTF8(picker.file,markdown,{noOverwrite:result!==picker.returnReplace});
  };
})(Scholar);
