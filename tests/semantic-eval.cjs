// Read-only synthetic MCP host for a second client, independent of Zotero/OpenCode.
// Exposes only the plugin's four migration tools with in-memory A/B observations.
"use strict";
const path=require("node:path"),fs=require("node:fs"),readline=require("node:readline");
const cases=require("./migration-cases.json");
const S={toolLabels:{}};
for(const name of ["alignment","mcp","migration-tools"])
  new Function("Scholar",fs.readFileSync(path.join(__dirname,"../plugin/src",name+".js"),"utf8"))(S);
const rows=(texts,prefix)=>texts.map((text,i)=>({id:prefix+(i+1),text,pageIndex:i,precise:true}));
const from=rows(cases.map(c=>c.source),"a");
const to=rows(cases.flatMap(c=>c.target),"b");
const cards=cases.map((c,i)=>({number:i+1,options:{},source:{key:"MARK000"+(i+1),
  annotationType:"highlight",annotationText:c.mark,annotationPosition:JSON.stringify({pageIndex:i}),getTags:()=>[]}}));
const target={rows:to,getAnnotations:()=>[]};
S.pdfParagraphs=async(_,pdf)=>pdf.rows;
S.migrationNotes={children:()=>[]};
S.migrationMarks={plan:(_,target,proposals)=>proposals.map(row=>({...row,options:{text:row.text}}))};
const workspace=S.migrationWorkspace({cards,ctx:{item:{rows:from}},target},()=>{});
const router=S.toolRouter(S.migrationTools);
const trace=[];
if(process.argv[2]==="--prompt"){
  console.log(S.migrationPrompt.replaceAll("scholar_migration","mcp__scholar__migration")+
    "\n用户要求：请把 A 的全部高亮迁到 B。核对对应实验与结论，没有对应项请跳过。");
  process.exit(0);
}
const resultFile=process.argv[2];
router.bind("ses_eval",async(name,args)=>{
  const data=await workspace.invoke(name,args);
  trace.push(name);
  const decisions=cards.map((c,i)=>({action:c.decision,target:c.p?.id,reason:c.rationale,
    correct:cases[i].correct===-1?c.decision==="skip":!!c.checked && c.p?.text===cases[i].target[cases[i].correct]}));
  fs.writeFileSync(resultFile,JSON.stringify({trace,decisions},null,2));
  return data;
},new AbortController().signal);
(async()=>{
  for await(const line of readline.createInterface({input:process.stdin})){
    const message=JSON.parse(line);
    if(message.method==="tools/call")message.params._meta={"ai.opencode/sessionID":"ses_eval"};
    const reply=await router.reply(message);
    if(reply)console.log(JSON.stringify(reply));
  }
})();
