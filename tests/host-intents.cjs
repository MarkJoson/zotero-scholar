const {Intents}=require("./core.cjs");
const {createHash}=require("node:crypto");
const fs=require("node:fs");
module.exports=function attach(S,Zotero,f={}){
  const entries=f.entries ||= new Map();
  S.store ||= {};
  S.store.allSessions ||= ()=>[];
  S.store.intents=new Intents({
    lookup:async id=>structuredClone(entries.get(id)),
    pending:async kind=>Array.from(entries.values()).filter(e=>e.intent.kind===kind && !e.receipt).map(e=>e.intent)
  },async({entry},snapshot)=>{
    if(f.fail===(entry.receipt?"finish":"begin"))throw Error("disk full");
    entries.set(entry.intent.id,JSON.parse(JSON.stringify(entry)));
    f.committed?.(entry,snapshot);
  });
  S.studyAPI ||= {fingerprint:async(_,value)=>createHash("sha256").update(value).digest("hex")};
  Zotero.Utilities ||= {};
  Zotero.Utilities.randomString ||= ()=>"ID"+entries.size;
  Zotero.Utilities.generateObjectKey ||= ()=>"KEY"+entries.size;
  Zotero.getMainWindow ||= ()=>({});
  const library={};
  new Function("Scholar","Zotero",fs.readFileSync("plugin/src/library.js","utf8"))(library,Zotero);
  S.reservedItem=library.reservedItem;
  if(!S.noteWrites)new Function("Scholar","Zotero",fs.readFileSync("plugin/src/note-receipts.js","utf8"))(S,Zotero);
  return f;
};
