interface TranscriptEntry {
  role:string
  text:string
  failed?:boolean
  partial?:boolean
  local?:boolean
  guide?:{state:string}
  to?:string
  study?:unknown
  source?:{pageIndex:number,text:string}
}
export function conversationHistory(entries:TranscriptEntry[]){
  return entries.filter(m=>!m.study).slice(-24).flatMap(m=>{
    const delivered=m.guide && m.to==="reader" && ["follow","tool"].includes(m.guide.state)
    if(!m.text || m.failed || m.partial || m.local && !delivered)return []
    const quote=m.role==="user" && m.source?
      "\n\n以下为文献选段（第 "+(m.source.pageIndex+1)+" 页）\n"+m.source.text:""
    return [{role:m.role,content:m.text+quote}]
  })
}

interface Turn {
  session:{id:string,status:string}
  controller:{abort():void,signal:{aborted:boolean}}
}
type Invalidate=()=>void

// The background turn belongs to its session. Views can come and go, and a
// late completion must not remove a newer turn or publish its progress.
export class Conversations<T extends Turn> {
  private turns=new Map<string,T>()
  private listeners=new Map<string,Set<Invalidate>>()
  get size(){return this.turns.size}
  get(id:string){return this.turns.get(id)}
  begin(turn:T){
    const session=turn.session
    if(this.turns.has(session.id))throw Error("会话正在运行")
    session.status="running"
    this.turns.set(session.id,turn)
  }
  current(turn:T){
    return this.get(turn.session.id)===turn && !turn.controller.signal.aborted
  }
  finish(turn:T){
    if(this.get(turn.session.id)!==turn)return false
    return this.turns.delete(turn.session.id)
  }
  stop(id:string){this.get(id)?.controller.abort()}
  shutdown(){
    const active=[...this.turns.values()]
    this.turns.clear()
    for(const turn of active){
      turn.session.status="stopped"
      turn.controller.abort()
    }
    return active.length
  }
  watch(project:string,notify:Invalidate){
    let set=this.listeners.get(project)
    if(!set)this.listeners.set(project,set=new Set())
    set.add(notify)
    return ()=>{
      set.delete(notify)
      if(!set.size && this.listeners.get(project)===set)this.listeners.delete(project)
    }
  }
  publish(project?:string){
    const groups=project===undefined?[...this.listeners.values()]:[this.listeners.get(project)]
    for(const group of groups)if(group)for(const render of [...group])render()
  }
}
