// A retry keeps completed upstream checkpoints. Only a continuation may reuse
// a checkpoint inside the stage being restarted.
const labels = {
  source:"准备原稿", translate:"翻译正文", compile:"编译与核对",
  repair:"OpenCode 修复", publish:"中文 PDF 入库"
} as const

type Key = keyof typeof labels
type Mode = "tex" | "pdf" | "current"
type State = "pending" | "running" | "waiting" | "done" | "skipped" | "invalid" | "choice"

interface Step {
  key: Key
  state: State
  summary?: string
  edition?: string
  pdf?: boolean
}

interface Options {
  mode?: Mode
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
  repairBinding?: unknown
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
}

function retry({info, opts, stage, resume, skip, hint, main, repair}: Retry): {options:Options, forkProject:boolean} {
  const steps = info.stages?.length ? info.stages : undefined
  const cursor = info.stage ?? steps?.find(s=>s.state==="running" || s.state==="waiting")?.key
  const selected = stage ?? cursor ?? (info.repairError ? "repair" : "source")
  const options: Options = {
    ...opts, newRevision:undefined, projectId:info.projectId, fromProject:info.fromProject,
    sourceHint:info.sourceHint, translationHint:info.translationHint
  }
  if (selected!=="repair" && !(resume && selected===cursor && !info.result)) options.hint=undefined
  if (selected==="source") {
    if (hint) options.sourceHint=hint
    if (repair) Object.assign(options,{repair:true,localOnly:false})
  }
  if (selected==="translate" && hint) options.translationHint=hint
  if (selected==="compile" && hint) options.hint=hint
  const step = steps?.find(s=>s.key===selected)
  let forkProject=false
  if (main!==undefined || steps?.[0]?.state==="choice") {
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
    if (!step || step.state==="pending" || step.state==="invalid" || selected==="publish" && step.state==="done" ||
        selected==="repair" && info.mode!=="tex") throw Error("该阶段当前不可重试。")
    options.restart=selected
    options.resumeStage=!!resume || !stage
    options.skipRepair=skip
    options.fresh=selected==="translate" && step.state==="done" && !options.saved
    if (options.saved && !options.baseEdition) options.baseEdition=steps.find(s=>s.key==="translate")?.edition
    if (selected==="repair" && !skip) {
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

interface Workflow {
  start: Key
  readonly key: Key
  initial: Receipt & {stage:Key, stages:Step[]}
  row(key:Key): Step | undefined
  chooseMain(): string
  begin(key:Key, summary?:string, skipped?:boolean): boolean
  skip(summary:string): void
  finish(error?:string, caption?:string): void
  save(id:string, pdf:boolean): void
  restore(id:string, projectId:string | undefined, options:Options): {pdf:boolean, projectId?:string}
}

function create(opts: Options, prior?: Receipt): Workflow {
  const start=opts.restart || "source"
  const keys=(Object.keys(labels) as Key[]).filter(k=>k!=="repair" || opts.mode==="tex")
  const index=keys.indexOf(start)
  if (index<0) throw Error("该阶段当前不可重试。")
  const previous=(key:Key)=>prior?.stages?.find(s=>s.key===key)
  const rows=keys.map((key,i):Step=>{
    const old=previous(key)
    if (i<index) return old ? {...old} : {key,state:"skipped"}
    if (i===index) return {key,state:"running"}
    return {key,state:old && old.state!=="pending" ? "invalid" : "pending"}
  })
  const row=(key:Key)=>rows.find(s=>s.key===key)
  let current=rows[index]
  const initial: Workflow["initial"]={stage:start,stages:rows}
  if (prior) {
    if (opts.newRevision) initial.projectId=undefined
    if (index>0) initial.inputHash=prior.inputHash
    if (index>=keys.indexOf("compile")) {
      initial.requests=prior.requests
      initial.pdfPages=prior.pdfPages
    }
    if (prior.repairBinding) initial.repairBinding=prior.repairBinding
    const repair=previous("repair")
    if (start==="repair" && opts.resumeStage && repair?.edition) {
      current.edition=repair.edition
      current.pdf=repair.pdf
    }
    if (start==="publish") {
      initial.pageMap=prior.pageMap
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
  return {
    start, initial, row,
    get key(){return current.key},
    chooseMain(){
      current.state="choice"
      return current.summary="请选择 TeX 主文件"
    },
    begin(key, summary, skipped=false){
      if (current.key===key) return false
      const next=row(key)
      if (!next || keys.indexOf(key)<keys.indexOf(current.key)) throw Error("阶段顺序无效。")
      current.state=skipped ? "skipped" : "done"
      current.summary=summary
      current=next
      current.state="running"
      return true
    },
    skip(summary){
      current.state="skipped"
      current.summary=summary
    },
    finish(error, caption){
      if (current.state==="choice") return
      for (const step of rows) {
        if (step.state==="running") {
          step.state=error ? "waiting" : "done"
          step.summary=error || caption
        } else if (!error && (step.state==="pending" || step.state==="invalid")) step.state="skipped"
      }
    },
    save(id,pdf){
      current.edition=id
      current.pdf=pdf
    },
    restore(id,projectId,options){
      const checkpoint=rows.slice().reverse().find(s=>s.edition===id)
      // An immutable PDF can have been compiled in another workspace.
      return {pdf:!!checkpoint?.pdf,projectId:id===options.baseEdition && options.projectId || projectId}
    }
  }
}

export const stageWorkflow={labels,create,retry}
