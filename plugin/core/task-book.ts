import { readEvents } from "./operations"

type Fields=Record<string,unknown>
interface TaskRow extends Fields {
  id:string
  projectId:string
  owner:string
  study:Fields & {id:string}
}
type Plan=Parameters<typeof readEvents>[0]
type Event=Plan["events"][number]
type Listener=(event:Event)=>void
const copy=<T>(value:T):T=>JSON.parse(JSON.stringify(value))

// Persist task identity independently of all links. Only the executor owns jobs.
// A cursor tracks delivery, not execution: mounting a second view has no effects.
export class TaskBook<Job> {
  private rows=new Map<string,TaskRow>()
  private projects=new Map<string,Set<string>>()
  private listeners=new Map<string,Set<()=>void>>()
  readonly jobs=new Map<string,Job>()
  constructor(private plan:(row:TaskRow)=>Plan|undefined=()=>undefined){}
  register(row:TaskRow) {
    const old=this.rows.get(row.id)
    if(!row.id || row.id!==row.study.id || row.study.forkOwner ||
      old && (old.owner!==row.owner || old.projectId!==row.projectId))throw Error("任务归属冲突")
    if(old) {
      if(old.study!==row.study){
        for(const k of Object.keys(old.study))delete old.study[k]
        Object.assign(old.study,row.study)
      }
      return old
    }
    this.rows.set(row.id,row)
    let ids=this.projects.get(row.projectId)
    if(!ids)this.projects.set(row.projectId,ids=new Set())
    ids.add(row.id)
    return row
  }
  record(id:string){return this.rows.get(id)}
  *records(projectId?:string){
    if(projectId===undefined)yield* this.rows.values()
    else for(const id of this.projects.get(projectId) || [])yield this.rows.get(id)!
  }
  get(id:string){
    const row=this.rows.get(id)
    if(!row)return
    const plan=this.plan(row)
    return copy({...row.study,id,workspaceId:row.study.projectId,projectId:row.projectId,
      owner:row.owner,seq:plan?.seq ?? 0,planVersion:plan?.version})
  }
  list(projectId:string,filter:{kind?:string,state?:string}={}){
    return [...this.records(projectId)].filter(({study})=>
      (!filter.kind || study.kind===filter.kind) && (!filter.state || study.state===filter.state)
    ).map(row=>this.get(row.id)!)
  }
  observe(id:string,afterSeq:number,listener:Listener){
    const row=this.rows.get(id)
    if(!row)return ()=>{}
    let cursor=afterSeq,reading=false
    let set=this.listeners.get(id)
    if(!set)this.listeners.set(id,set=new Set())
    const pump=()=>{
      if(reading)return
      reading=true
      try{
        while(set.has(pump)){
          const plan=this.plan(row)
          if(!plan || plan.seq<=cursor)return
          const {events}=readEvents(plan,cursor)
          if(!events.length)return
          for(const event of events){
            if(!set.has(pump))return
            cursor=event.seq
            listener(event)
          }
        }
      }finally{reading=false}
    }
    const unsubscribe=()=>{
      set.delete(pump)
      if(!set.size && this.listeners.get(id)===set)this.listeners.delete(id)
    }
    set.add(pump)
    try{pump()}catch(error){unsubscribe();throw error}
    return unsubscribe
  }
  notify(id:string){for(const pump of [...(this.listeners.get(id) || [])])pump()}
  remove(id:string){
    const row=this.rows.get(id)
    if(!row)return
    this.listeners.get(id)?.clear()
    this.listeners.delete(id)
    this.projects.get(row.projectId)?.delete(id)
    this.rows.delete(id)
    this.jobs.delete(id)
  }
  reset(){
    for(const set of this.listeners.values())set.clear()
    this.listeners.clear()
    this.rows.clear()
    this.projects.clear()
    this.jobs.clear()
  }
}
