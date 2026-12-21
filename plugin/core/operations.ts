import type { ReadingScope } from "./scope"

// Only consume the public request, never the runtime context or provider config.
export function signature(input: unknown): string {
  return JSON.stringify(input, (_key, value) => {
    if (!value || Array.isArray(value) || typeof value !== "object") return value
    return Object.fromEntries(Object.keys(value).sort().map(k => [k,value[k]]))
  })
}

interface Target {
  paperKey?:string, arxiv?:string, source?:string, target?:string, taskId?:string,
  scope?:string, pageFrom?:number, pageTo?:number, kind?:string, value?:string, attachmentKey?:string,
  margin?:boolean, marginInstruction?:string, addOriginal?:boolean, refresh?:boolean, choice?:string, mode?:string, ocr?:boolean, repair?:boolean
}
interface Args {
  target?:Target, instructions?:string, version?:number, overlay?:unknown,
  rows?:{key:string,library:number,arxiv:string}[], skipped?:string[],
  repair?:boolean, note?:boolean, margin?:boolean, instruction?:string,
  backend?:string, effort?:string
}
type Scope = Partial<ReadingScope> & {libraryID:number, taskId?:string, customTarget?:object}

// Project public, effective inputs only. The adapter keeps live host objects out of the signature.
export function bindRequest(kind:string, scope:Scope, args:Args) {
  const raw=args.target ?? {}, library=scope.libraryID
  const params={instructions:args.instructions,version:args.version,overlay:args.overlay}
  const keys=raw.paperKey?[raw.paperKey]:scope.selected?.map(p=>p.key) ?? (scope.parentKey?[scope.parentKey]:[])
  if(kind==="batch"){
    const rows=args.rows?.map(({library,key,arxiv})=>({library,key,arxiv}))
    return {kind,target:{library,rows,skipped:[...args.skipped ?? []]},
      params:{repair:args.repair!==false,note:args.note===true,margin:args.margin===true,
        instruction:args.instruction?.trim() || "",backend:args.backend,effort:args.effort}}
  }
  if(kind==="library.organize")
    return {kind,target:{library,keys:[...new Set(keys)].sort()},params:{...params,kind:raw.kind,value:raw.value || ""}}
  if((kind==="paper.margin" || kind==="paper.migrate") && raw.scope==="resume")
    return {kind,target:{taskId:raw.taskId ?? scope.taskId},params}
  if(kind==="paper.margin"){
    const source=raw.scope==="selected"?scope.source:null
    const attachmentKey=raw.attachmentKey ?? source?.attachmentKey ?? scope.attachmentKey
    const pageIndex=source?.pageIndex ?? (raw.scope==="page" && scope.page ? scope.page-1 : undefined)
    const selection=source && {text:source.text,pageIndex,attachmentKey,paragraphId:source.paragraphId,
      start:source.start,end:source.end,rects:source.rects}
    const range=raw.scope==="range"?{pageFrom:raw.pageFrom,pageTo:raw.pageTo}:{}
    return {kind,target:{library,attachmentKey,scope:raw.scope,pageIndex,selection,...range},params:{...params,choice:raw.choice}}
  }
  if(kind==="paper.translate"){
    const after=raw.margin===true?{margin:true,marginInstruction:raw.marginInstruction}:{}
    if(raw.mode)return {kind,target:{library,paperKey:raw.paperKey,arxiv:raw.arxiv,attachmentKey:scope.attachmentKey},
      params:{...params,...after,mode:raw.mode,repair:raw.repair,ocr:raw.ocr,choice:raw.choice}}
    const paperKey=raw.paperKey || (!raw.arxiv && keys.length===1 ? keys[0] : undefined)
    return {kind,target:{library,paperKey,arxiv:raw.arxiv,attachmentKey:raw.source==="pdf"?scope.attachmentKey:undefined,
      collection:raw.arxiv || raw.addOriginal ? scope.collection?.key : undefined},
      params:{...params,...after,source:raw.source ?? "arxiv",addOriginal:!!raw.addOriginal,refresh:!!raw.refresh}}
  }
  if(kind==="paper.migrate")
    return {kind,target:{library,source:raw.source,target:raw.target,choice:raw.choice},params}
  if(kind.startsWith("custom."))return {kind,target:scope.customTarget,params}
  throw Error("未知任务模板")
}

interface Request {origin:unknown,requestId:string,kind:string,target:unknown,params:unknown}
interface Receipt {operationId:string,taskId?:string,batchId?:string,proposalId?:string}
interface Stored {value:Receipt,fingerprint:string}
interface Prepared {
  value:Receipt
  apply:()=>void
  rollback:()=>void
  dispatch?:()=>void
  release?:()=>void
}
interface Adapter {
  store:{
    operation:(id:string)=>Stored|undefined
    acceptOperation:(id:string,entry:Stored,apply:()=>void,rollback:()=>void)=>Promise<Stored|false|void>
  }
  digest:(input:string)=>Promise<string>
  prepare:(id:string)=>Prepared|Promise<Prepared>
}

const conflict=()=>Error("请求编号已用于不同的任务，请使用新编号。")
export class Operations {
  private active = new Map<string,{fingerprint:string,result:Promise<Receipt & {reused:boolean}>}>()
  private run(id:string, fingerprint:string, execute:()=>Promise<Receipt & {reused:boolean}>) {
    const current=this.active.get(id)
    if(current){
      if(current.fingerprint!==fingerprint)return Promise.reject(conflict())
      return current.result.then(value=>({...value,reused:true}))
    }
    const result=Promise.resolve().then(execute).finally(()=>this.active.delete(id))
    this.active.set(id,{fingerprint,result})
    return result
  }
  submit({origin,requestId,kind,target,params}:Request,{store,digest,prepare}:Adapter) {
    const id="operation/"+signature([origin,requestId])
    const input=signature({kind,target,params})
    return this.run(id,input,async()=>{
      const prior=store.operation(id)
      const fingerprint=await digest(input)
      if(prior){
        if(!prior.fingerprint || prior.fingerprint!==fingerprint)throw conflict()
        return {...prior.value,reused:true}
      }
      const staged=await prepare(id)
      try {
        const accepted=await store.acceptOperation(id,{fingerprint,value:staged.value},staged.apply,staged.rollback)
        if(accepted===false)return {...store.operation(id)!.value,reused:true}
        staged.dispatch?.()
        return {...staged.value,reused:false}
      } finally { staged.release?.() }
    })
  }
}

interface PlanEvent { seq:number, type:string, at:number, run:number, version:number }
interface Timeline { events:PlanEvent[], seq:number, version:number, runs:unknown[] }
export function appendEvent(plan:Timeline, type:string, fields:Record<string,unknown>, at:number) {
  const entry = {...fields, at, run:plan.runs.length, version:plan.version, type, seq:plan.seq+1}
  plan.events.push(entry)
  plan.seq = entry.seq
  return entry
}
export function readEvents(plan:Timeline,since:number) {
  let lo=0, hi=plan.events.length
  while(lo < hi) {
    const i = (lo+hi) >>> 1
    if(plan.events[i].seq <= since) lo=i+1
    else hi=i
  }
  const events:PlanEvent[]=JSON.parse(JSON.stringify(plan.events.slice(lo,lo+50)))
  return {events,next:events.at(-1)?.seq,latest:plan.seq}
}
