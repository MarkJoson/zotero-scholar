// Only consume the public request, never the runtime context or provider config.
export function signature(input: unknown): string {
  return JSON.stringify(input, (_key, value) => {
    if (!value || Array.isArray(value) || typeof value !== "object") return value
    return Object.fromEntries(Object.keys(value).sort().map(k => [k,value[k]]))
  })
}

export class Operations<T> {
  private active = new Map<string,{fingerprint:string,result:Promise<T>}>()
  run(id:string, fingerprint:string, find:()=>{fingerprint?:string,value:T}|undefined, execute:()=>Promise<T>): Promise<T> {
    const current = this.active.get(id)
    const prior = current ? undefined : find()
    const expected = current?.fingerprint ?? prior?.fingerprint
    if (expected && expected !== fingerprint) return Promise.reject(Error("请求编号已用于不同的任务，请使用新编号。"))
    if (current) return current.result
    if (prior) return Promise.resolve(prior.value)
    const result = Promise.resolve().then(execute).finally(()=>this.active.delete(id))
    this.active.set(id,{fingerprint,result})
    return result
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
