// A retry keeps completed upstream checkpoints. Only a continuation may reuse
// a checkpoint inside the stage being restarted.
const labels = {
  acquire:"获取原稿", source:"准备工程", translate:"翻译正文", compile:"编译中文版", review:"本地检查",
  repair:"OpenCode 修复", publish:"中文 PDF 入库"
} as const

type Key = keyof typeof labels
type Goal = "deliver" | "inspect" | "revise" | "recompile"
type Mode = "tex" | "pdf" | "current"
type State = "pending" | "running" | "waiting" | "done" | "skipped" | "invalid" | "choice"

interface Step {
  key: Key
  attemptId?:string
  state: State
  summary?: string
  edition?: string
  pdf?: boolean
}

interface Options {
  mode?: Mode
  goal?: Goal
  restart?: Key
  newRevision?: boolean
  resumeStage?: boolean
  fresh?: boolean
  projectId?: string
  fromProject?: string
  baseEdition?: string
  saved?: boolean
  localOnly?: boolean
  balance?: boolean
  main?: string
  repair?: boolean
  skipRepair?: boolean
  sourceHint?: string
  translationHint?: string
  hint?: string
}

// Evidence is opaque here. Its lifetime follows the stage that produced it.
interface Evidence {
  stage?: Key
  sourceRepairReason?: string
  repairUsage?: unknown
  repairDecision?: unknown
  error?: string
  diagnostic?: unknown
  timeline?: readonly unknown[]
  activity?: readonly unknown[]
}

interface Receipt extends Evidence {
  queueState?: string
  goal?: Goal
  hint?: string
  waitingReason?: string
  mode?: Mode
  stages?: readonly Step[]
  edition?: string
  result?: string
  inputHash?: string
  projectId?: string
  fromProject?: string
  main?: string
  mainChoices?: readonly string[]
  sourceHint?: string
  translationHint?: string
  repairError?: string
  repair?: boolean
  repairBinding?: unknown // Ownership of pre-3.1.1 repair conversations
  repairAgent?: {id:string,owner:string,provider:string,remoteId?:string,remoteKeys?:string[],round:number}
  publication?: unknown
  caption?: string
  requests?: unknown
  pdfPages?: readonly unknown[]
  pageMap?: readonly (number | null)[]
  previousRuns?: readonly Evidence[]
}

interface Retry {
  info: Receipt
  opts: Options
  stage?: Key
  resume?: boolean
  skip?: boolean
  hint?: string
  main?: string
  repair?: boolean
  goal?: Goal
}

function retry({info, opts, stage, resume, skip, hint, main, repair, goal}: Retry): {options:Options, forkProject:boolean} {
  const steps = info.stages?.length ? info.stages : undefined
  const cursor = info.stage ?? steps?.find(s=>s.state==="running" || s.state==="waiting")?.key
  const selected = stage ?? cursor ?? (info.repairError ? "repair" : "source")
  const continuing=!!resume || !stage
  const options: Options = {
    ...opts, goal:goal || (selected==="repair" || continuing ? info.goal : undefined) || "deliver",
    newRevision:undefined,projectId:info.projectId,fromProject:info.fromProject,
    sourceHint:info.sourceHint, translationHint:info.translationHint
  }
  if (selected!=="repair" && !(resume && selected===cursor && !info.result)) options.hint=undefined
  if (selected==="source" || selected==="acquire") {
    if (hint) options.sourceHint=hint
    if (repair) Object.assign(options,{repair:true,localOnly:false})
  }
  if (selected==="translate" && hint) options.translationHint=hint
  if (selected==="compile" && hint) options.hint=hint
  const step = steps?.find(s=>s.key===selected)
  let forkProject=false
  if (main!==undefined || steps?.find(s=>s.key==="source")?.state==="choice") {
    if (selected!=="source" || !main || !info.mainChoices?.includes(main))
      throw Error("请从原稿的候选列表中选择 TeX 主文件。")
    if (info.main && main!==info.main) {
      forkProject=true
      Object.assign(options,{saved:false,baseEdition:undefined,fromProject:undefined,
        projectId:undefined,localOnly:false,repair:!!info.repair,balance:false})
    }
    options.main=main
  }
  if (steps) {
    if (!step || step.state==="pending" && !info.queueState || step.state==="invalid" || selected==="publish" && step.state==="done" ||
        selected==="repair" && info.mode!=="tex") throw Error("该阶段当前不可重试。")
    options.restart=selected
    if(selected==="review" && !continuing)options.goal="inspect"
    options.resumeStage=continuing
    options.skipRepair=skip
    if (skip)options.goal="deliver"
    options.fresh=selected==="translate" && step.state==="done" && !options.saved
    if (options.saved && !options.baseEdition) options.baseEdition=steps.find(s=>s.key==="translate")?.edition
    if (selected==="repair" && !skip) {
      if(options.goal==="inspect") options.goal="revise"
      options.repair=true
      options.hint=hint || options.hint || "检查排版并修复问题"
    }
  } else if (selected==="repair" && info.mode==="tex") {
    // Older receipts predate the ledger. Rebuild from that exact translation.
    Object.assign(options,{restart:undefined,saved:true,repair:true,baseEdition:info.edition,
      skipRepair:skip,hint:hint || "检查排版并修复问题"})
  }
  return {options,forkProject}
}

const template = (Object.keys(labels) as Key[]).map(k=>[k,labels[k],k==="repair"?"agent":"tool"])

interface Attempt {
  attemptId:string
  runId:string
  phaseId:Key
  inputRef?:string
  outputRef?:string
  state:State
  reason?:string
}

function create(opts: Options, prior?: Receipt) {
  const start=opts.restart || "acquire"
  const keys=(Object.keys(labels) as Key[]).filter(k=>k!=="repair" || opts.mode==="tex")
  const index=keys.indexOf(start)
  if (index<0) throw Error("该阶段当前不可重试。")
  const previous=(key:Key)=>prior?.stages?.find(s=>s.key===key)
  const rows=keys.map((key,i):Step=>{
    const old=previous(key)
    if (i<index) return old ? {...old} : {key,state:"skipped"}
    if (i===index) return {key,state:"pending"}
    return {key,state:old && old.state!=="pending" ? "invalid" : "pending"}
  })
  const row=(key:Key)=>rows.find(s=>s.key===key)
  let current=rows[index]
  const initial: Receipt & {stage:Key,stages:Step[]}={stage:start,stages:rows,goal:opts.goal || "deliver"}
  if (prior) {
    if (opts.newRevision) initial.projectId=undefined
    if (index>keys.indexOf("source")) initial.inputHash=prior.inputHash
    if (index>=keys.indexOf("compile")) {
      initial.requests=prior.requests
      initial.pdfPages=prior.pdfPages
    }
    if (prior.repairAgent) initial.repairAgent=prior.repairAgent
    if (prior.repairBinding) initial.repairBinding=prior.repairBinding
    const repair=previous("repair")
    if (start==="review" && opts.goal==="inspect" && prior.edition) {
      current.edition=prior.edition
      current.pdf=!!prior.stages?.some(s=>s.edition===prior.edition && s.pdf)
    }
    if (start==="repair" && opts.resumeStage && repair?.edition) {
      current.edition=repair.edition
      current.pdf=repair.pdf
    }
    if(index>=keys.indexOf("review"))initial.pageMap=prior.pageMap
    if (start==="publish") {
      initial.repairDecision=prior.repairDecision
      initial.caption=prior.caption
      if (prior.publication) initial.publication=prior.publication
    }
    initial.edition=rows.slice().reverse().find(s=>s.edition)?.edition
    const {stage,sourceRepairReason,repairUsage,repairDecision,error,repairError,diagnostic,timeline}=prior
    const activity=[...(prior.activity || [])]
    const history=[...(prior.previousRuns || [])]
    if (timeline?.length || activity.length || error || repairError || diagnostic || repairUsage)
      history.push({stage,sourceRepairReason,repairUsage,repairDecision,error:error || repairError,diagnostic,timeline,activity})
    initial.previousRuns=history
  }
  let active:Attempt|undefined
  function complete(state:State,summary?:string,outputRef?:string) {
    if (!active)return
    current.state=state
    current.summary=summary
    active.state=state
    active.reason=summary
    active.outputRef=outputRef ?? current.edition
    active=undefined
  }
  return {
    start, initial, row,
    get key(){return current.key},
    // The executor only claims a stage after scheduling its prerequisites.
    claim(key:Key,runId:string,inputRef?:string):Attempt{
      const next=row(key)
      if(active || !next || rows.slice(0,keys.indexOf(key)).some(s=>s.state!=="done" && s.state!=="skipped"))
        throw Error("阶段顺序无效。")
      current=next
      current.state="running"
      current.attemptId=runId+"/"+key
      return active={attemptId:current.attemptId,phaseId:key,runId,state:"running",inputRef}
    },
    complete,
    save(id:string,pdf:boolean){
      current.edition=id
      current.pdf=pdf
    },
    restore(id:string,projectId:string | undefined,options:Options){
      const checkpoint=rows.slice().reverse().find(s=>s.edition===id)
      return {pdf:!!checkpoint?.pdf,projectId:id===options.baseEdition && options.projectId || projectId}
    }
  }
}

// A readable earlier delivery does not prove the requested change was made.
function outcome(goal:Goal, facts:{changed:boolean,declined:boolean,inspected:boolean}) {
  if (facts.changed)return "changed"
  if (facts.declined)return "rejected"
  if (facts.inspected || goal==="inspect")return "inspected"
  return "unchanged"
}

function adopt(info:Receipt & {status:string,state?:string,waitingReason?:string,stages:Step[],failed?:boolean,untranslated?:number},
               caption:string,untranslated?:number) {
  const blocked=info.stage!=="publish" && (info.failed || info.repairError || info.state==="interrupted" || !info.state && info.status==="已中断")
  if(blocked)return false
  const stage=info.stages?.find(s=>s.key==="publish")
  if(stage)Object.assign(stage,{state:"done",summary:caption})
  delete info.waitingReason
  info.state=untranslated?"partial":"completed"
  info.status=untranslated ? untranslated+(info.pdfPages?" 页未译":" 段未译"):"已完成"
  info.failed=false
  delete info.error
  delete info.repairError
  info.caption=caption
  return true
}
export const translationPlan={labels,template,create,retry,outcome,adopt}
