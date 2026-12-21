// A historical edition is selected without opening the current attachment,
// inspecting a session, or changing the workflow's resume checkpoint.
type Delivery = {edition?:string, result?:string, candidates?:string[]}
interface Snapshot {
  edition?:string
  main?:string
  projectId?:string
  result?:string
  publication?:Delivery
  summary?:string
  untranslated?:number
}
interface Revision extends Snapshot {
  number:number
  adopted?:boolean
  legacy?:boolean
}
interface History extends Snapshot {
  id:string
  revisions?:Revision[]
  stages?:{edition?:string,pdf?:boolean}[]
}

function list(info:History):Revision[]{
  if(info.revisions?.length)return info.revisions
  // The last mutable working PDF is not evidence of a legacy publication.
  if(!info.edition || !(info.result || info.stages?.some(s=>s.edition===info.edition && s.pdf)))return []
  return [{number:1,edition:info.edition,main:info.main,projectId:info.projectId || info.id,
    result:info.result,adopted:!!info.result,publication:info.publication,summary:info.summary,
    untranslated:info.untranslated,legacy:true}]
}
function publication(info:History,r:Revision){
  return r.publication || (info.publication?.edition===r.edition?info.publication:null)
}
function version(info:History,number:number){
  const r=list(info).find(v=>v.number===number)
  if(!r)throw Error("请选择有效的译稿版本。")
  return r
}
export const revisionHistory={
  list,publication,version,
  latest:(info:History)=>list(info).at(-1),
  adopted:(info:History)=>list(info).find(r=>r.adopted)
}
