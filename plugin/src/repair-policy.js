// Detection and paid intervention are separate decisions. Do not derive
// either from translated display strings, warning counts or page-count deltas.
(function(S){
"use strict";
const definite=new Set(["inline_fallback","compile","blank_cover","blank_page"]);
const legacyErrors=new Set(["unresolved_reference","references","glyphs","sparse_cover","page_overflow","untranslated_segment"]);
function serious(item){
  if(typeof item.confirmed==="boolean")return item.confirmed;
  return definite.has(item.kind) || legacyErrors.has(item.kind) && item.severity==="error";
}
function location(item){
  return (item.page?"第 "+item.page+" 页 · ":"")+(item.message || "检测到阅读障碍");
}
function repairPlan(report={}, {manual=false,continueRepair=false,enabled=true,source=false}={}){
  const issues=report.issues || [];
  const targets=issues.filter(i=>serious(i) && (!source || ["compile","references","glyphs"].includes(i.kind)));
  // Older source checkpoints persisted summary flags without individual findings.
  const failed=!!report.error || report.pdfReady===false;
  const references=!!report.unresolved && !issues.some(i=>i.kind==="references" && i.confirmed===false);
  const glyphs=report.missingGlyphs>0 && !issues.some(i=>i.kind==="glyphs" && i.confirmed===false);
  const first=targets.find(i=>i.page) || targets[0];
  const problem=failed?"编译未生成有效 PDF":first?location(first):references?"引用未解析":glyphs?"正文缺字":undefined;
  const reason=manual?"按本轮要求修订":continueRepair?"继续上次修复":problem ||
    (issues.some(i=>i.kind==="audit")?"页面未验证":"未发现需自动修复的问题");
  const start=!!(enabled && (manual || continueRepair || failed || references || glyphs || targets.length));
  return {start,reason,targets};
}
// Compact page-only warnings for display. The agent and the audit record
// keep every finding, including IDs and geometry for targeted edits.
S.reportRows=issues=>{
  const rows=[],groups=new Map();
  for(const issue of issues){
    const {kind,page,message,severity,confirmed}=issue;
    if(!Number.isInteger(page) || issue.id || issue.pair || issue.rect || severity!=="warning"){
      rows.push(issue);
      continue;
    }
    const key=JSON.stringify([kind,message,confirmed]);
    if(!groups.has(key)){
      const row={...issue,pages:[]};
      groups.set(key,row);
      rows.push(row);
    }
    const pages=groups.get(key).pages;
    if(!pages.includes(page))pages.push(page);
  }
  return rows;
};
S.repairPlan=repairPlan;
S.repairSummary=report=>{
  const result=repairPlan(report);
  if(result.start)return result.reason;
  if(report?.issues?.some(i=>i.kind==="audit"))return "页面未验证";
};
})(Scholar);
