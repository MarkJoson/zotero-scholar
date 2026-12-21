// Convert an alignment into native PDF annotations. Only the host's SDT
// rows can supply geometry; the semantic matcher supplies text, never boxes.
(function(S){
"use strict";
const supported=new Set(["highlight","underline","text","note"]);
const stamp=a=>JSON.stringify([a.parentID,a.annotationType,a.annotationPosition,a.annotationText,
  a.annotationComment,a.annotationColor,a.annotationPageLabel,a.annotationSortIndex,a.getTags()]);
const snapshot=sources=>new Map(sources.map(a=>[a.key,stamp(a)]));
const origin=(pdf,a)=>pdf.key+":"+a.key;
function options(pdf,a,text){
  return {kind:"migration",origin:origin(pdf,a),type:a.annotationType,text,color:a.annotationColor,
    comment:a.annotationComment || "",tags:a.getTags().map(t=>t.tag)};
}
function verify(card,sourcePDF,targetPDF){
  const source=card.source;
  const current=sourcePDF.getAnnotations().find(a=>a.key===source.key);
  if(!current || current.deleted || current.parentID!==sourcePDF.id || stamp(current)!==card.sourceStamp)
    throw Error("原批注已修改或删除，请重新匹配。");
  if(sourcePDF.id===targetPDF.id || targetPDF.id!==card.targetID)
    throw Error("迁移目标与预览不一致。");
  if(card.existing && !targetPDF.getAnnotations().some(a=>!a.deleted && a.key===card.existing.key))
    throw Error("目标批注已删除，请重新匹配。");
}
function lookup(sourcePDF,targetPDF){
  const index=S.markIndex(targetPDF);
  // Reversing A → B must also recognize A's original, without writing
  // provenance to A or depending on identical geometry after a round trip.
  const originals=new Map(targetPDF.getAnnotations().filter(a=>!a.deleted).map(a=>[origin(targetPDF,a),a]));
  const existing=a=>{
    let original;
    try{original=originals.get(JSON.parse(a.annotationPosition).scholarOrigin);}catch{}
    return index.origins.get(origin(sourcePDF,a)) || original;
  };
  return {index,existing};
}
function pending(sourcePDF,targetPDF,marks){
  const {existing}=lookup(sourcePDF,targetPDF);
  return marks.filter(a=>supported.has(a.annotationType) && !existing(a));
}
function plan(sourcePDF,targetPDF,aligned,before=snapshot(aligned.map(row=>row.source))){
  const {index,existing}=lookup(sourcePDF,targetPDF);
  return aligned.map(row=>{
    const {source:a,p,text}=row;
    const card={...row,sourceStamp:before.get(a.key),targetID:targetPDF.id,options:options(sourcePDF,a,text),
      original:a.annotationText || a.annotationComment || "",checked:row.checked!==false};
    const unresolved=reason=>({...card,checked:false,p:null,reason});
    const duplicate=existing=>({...card,checked:false,duplicate:true,existing,reason:"目标已有对应批注，保留现有内容。"});
    if(!supported.has(a.annotationType))return unresolved(row.reason || "此批注类型无法按段落定位。");
    if(card.sourceStamp!==stamp(a))return unresolved("匹配期间原批注有修改，请重新匹配。");
    const mapped=existing(a);
    if(mapped)return duplicate(mapped);
    if(!p)return unresolved(row.reason || "未找到对应段落。");
    try{
      const preview=S.previewMark(targetPDF,p,card.options,index);
      if(preview.type==="note" && a.annotationType==="text")card.warning="目标页边空间不足，改用便签。";
      return card;
    }catch(error){
      if(error.code==="DUPLICATE")return duplicate(error.existing);
      return unresolved(error.message);
    }
  });
}
async function apply(card,sourcePDF,targetPDF,job){
  verify(card,sourcePDF,targetPDF);
  if(card.existing)throw Object.assign(Error(card.reason),{code:"DUPLICATE",existing:card.existing});
  if(!card.p)throw Error(card.reason || "未找到对应段落。");
  return S.writeMark(targetPDF,card.p,{...options(sourcePDF,card.source,card.text),
    source:sourcePDF.key,original:card.source.key,sourceStamp:card.sourceStamp,
    verify:()=>verify(card,sourcePDF,targetPDF)},job);
}
S.migrationMarks={stamp,snapshot,pending,plan,verify,apply};
})(Scholar);
