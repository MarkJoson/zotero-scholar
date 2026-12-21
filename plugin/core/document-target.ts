import type { ReadingScope } from "./scope"

export interface DocumentRef {
  libraryID:number
  parentKey:string
  attachmentKey:string
  title:string
  label:string
  taskId?:string
  version?:number
  edition?:string
  adopted?:boolean
  followAdopted?:boolean
  original?:boolean
}
export interface DocumentRequest {
  attachmentKey?:string
  paperKey?:string
  job?:string
  version?:number
  original?:boolean
  scope?:string
}
interface Lookup {
  kind:"lookup"
  libraryID:number
  papers:string[]
  jobs:string[]
  attachmentKey?:string
  version?:number
  original?:boolean
}
type Pending={kind:"choose"|"waiting"|"unavailable",reason:string,message:string,candidates:DocumentRef[],job?:string}
type Resolution=Pending | {kind:"ready",ref:DocumentRef,candidates:DocumentRef[]}

function pending(kind:Pending["kind"],reason:string,candidates:DocumentRef[]=[],job?:string):Pending{
  return {kind,reason,message:reason,candidates,job}
}

// Resolve the intent before enumerating files. In a translation conversation
// the current library selection is unrelated and must never become a fallback.
export function documentLookup(request:DocumentRequest,reading:ReadingScope,
                               own:string[],linked:string[],missingLink=false):Lookup|Pending{
  const {libraryID,source,page,attachmentKey:visible}=reading
  const {scope,paperKey,version,original,job}=request
  let attachmentKey=request.attachmentKey
  if(scope==="selected" || scope==="page"){
    if(scope==="selected" && (!source?.text.trim() || source.attachmentKey!==visible))
      return pending("unavailable","请在目标 PDF 选中文字，或选择全文旁注。")
    if(!visible || scope==="page" && (!page || page<1))
      return pending("unavailable","请打开目标 PDF，或直接指定页码范围。")
    if(attachmentKey && attachmentKey!==visible)
      return pending("unavailable","当前页或选段与指定的 PDF 不一致。")
    attachmentKey=visible
  }
  if(original && version!==undefined)return pending("unavailable","请指定原稿或译稿版本中的一项。")
  const papers=paperKey?[paperKey]:[]
  let jobs=job?[job]:[]
  if(!attachmentKey && !job){
    if(own.length)jobs=own
    else if(visible && (!paperKey || paperKey===reading.parentKey) && !original && version===undefined)attachmentKey=visible
    else if(missingLink && !paperKey)return pending("unavailable","关联的译稿任务已移除，请明确指定 PDF。")
    else if(linked.length)jobs=linked
    else if(!paperKey){
      if(reading.parentKey)papers.push(reading.parentKey)
      else for(const p of reading.selected)papers.push(p.key)
    }
  }
  if(!attachmentKey && !jobs.length && !papers.length)
    return pending("unavailable","请选择一篇文献，或指定 PDF 附件。")
  return {kind:"lookup",libraryID,papers:[...new Set(papers)],jobs:[...new Set(jobs)],attachmentKey,version,original}
}

interface Translation {
  id:string
  parentKey:string
  frozen?:boolean
  failed?:boolean
  // Published keys remain meaningful even after the file has been removed.
  published?:string
  originals:string[]
  versions:{number:number,published?:string}[]
}

function unique(refs:DocumentRef[]){
  const known=new Map<string,DocumentRef>()
  for(const ref of refs)if(!known.has(ref.attachmentKey))known.set(ref.attachmentKey,ref)
  return [...known.values()]
}

// All candidates come from the selected parents, including non-adopted
// editions. Narrow the candidates only when answering the specific request.
export function resolveDocument(lookup:Lookup,refs:DocumentRef[],translations:Translation[]):Resolution{
  const {libraryID,papers,jobs,attachmentKey,original,version}=lookup
  const job=jobs.length===1?jobs[0]:undefined
  const entries=translations.filter(t=>jobs.includes(t.id))
  if(entries.length!==jobs.length || papers.length && entries.some(t=>!papers.includes(t.parentKey)))return pending("unavailable","找不到指定的翻译任务，请核对任务编号。")
  const parents=entries.map(t=>t.parentKey)
  const files=refs.filter(r=>r.libraryID===libraryID && (!papers.length || papers.includes(r.parentKey)) &&
    (!parents.length || parents.includes(r.parentKey)))
  const candidates=unique(files)
  let matches=files
  if(attachmentKey)matches=matches.filter(r=>r.attachmentKey===attachmentKey)
  if(original){
    matches=matches.filter(r=>r.original && (!jobs.length || entries.some(t=>t.originals.includes(r.attachmentKey))))
    if(!matches.length){
      const choices=candidates.filter(r=>!r.taskId && !r.original)
      if(!attachmentKey && choices.length)return pending("choose","请选择作为原文的 PDF。",choices,job)
      return pending("unavailable","没有找到对应的原文附件，请先添加原文。",[],job)
    }
  }else if(jobs.length || version!==undefined){
    if(jobs.length)matches=matches.filter(r=>r.taskId && jobs.includes(r.taskId))
    if(version!==undefined)matches=matches.filter(r=>r.version===version)
    else if(!attachmentKey)matches=matches.filter(r=>r.adopted)
    if(!matches.length && !attachmentKey && jobs.length){
      const rows=entries.flatMap(t=>t.versions.filter(v=>v.number===version))
      if(version!==undefined && !rows.length)
        return pending("unavailable","找不到指定的译稿版本，请查看版本记录。",[],job)
      if(version===undefined ? entries.some(t=>t.published) : rows.some(r=>r.published))
        return pending("unavailable","指定的 PDF 已移除或移动，请查看版本记录。",[],job)
      if(entries.some(t=>t.frozen))return pending(candidates.length?"choose":"unavailable","分叉记录中没有已交付的译稿，请选择目标 PDF。",candidates)
      if(entries.some(t=>t.failed))return pending("unavailable","请先处理尚未交付的翻译任务。",[],job)
      return pending("waiting","译稿尚未入库，请查看翻译进度和版本。",[],job)
    }
  }
  const targets=unique(matches)
  if(!targets.length)return pending("unavailable","未找到指定的 PDF，请核对文献、附件或版本。",[],job)
  if(targets.length>1 || !attachmentKey && (papers.length>1 || jobs.length>1 && entries.some(t=>!t.published)))
    return pending("choose","请选择目标 PDF。",targets,job)
  const ref={...targets[0]}
  if(jobs.length && ref.adopted && !attachmentKey && version===undefined &&
     !entries.some(t=>t.frozen && t.id===ref.taskId))ref.followAdopted=true
  return {kind:"ready",ref,candidates}
}
