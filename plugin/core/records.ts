import type { Edit } from "./intents"
import type { Tables } from "./sqlite"

type Fields = Record<string,unknown>
interface Message extends Fields { study?: Fields & {id:string} }
interface Session extends Fields {id:string, draft:string, messages:Message[]}
interface Project extends Fields {sessions:Session[],composer?:Fields & {draft:string}}
interface Plan extends Fields {owner:string,id:string,events:Fields[],runs:Fields[]}
interface Snapshot extends Fields {
  projects:Record<string,Project>
  plans?: Plan[]
  research?: Fields
}

const key=(...parts:(string|number)[])=>JSON.stringify(parts)
const draftKey=(project:string,id:string|null)=>id===null?key("composer",project):key("draft",project,id)
const manifest="manifest"
interface Manifest {
  schema:3
  legacy:string|null
  fields:Fields
  projects:string[]
  research:string[]
  plans:[string,string][]
}
type Rows=Map<string,string>
function get<T>(rows:Rows,k:string):T {
  const value=rows.get(k)
  if(value===undefined)throw Error("Scholar 数据不完整，缺失记录 "+k)
  return JSON.parse(value)
}
function metadata(rows:Rows) {
  const data=get<Manifest>(rows,manifest)
  if(data.schema!==3)throw Error("无法识别 Scholar 数据库版本，已停止写入。")
  return data
}

// Store links rather than nested mutable task copies. A project lists only
// its children, so an edited draft or appended event need not replace it.
function encode(state:Snapshot,legacy:string|null):Rows {
  const rows:Rows=new Map()
  const put=(k:string,value:unknown)=>{
    if(rows.has(k))throw Error("重复的 Scholar 记录 "+k)
    rows.set(k,JSON.stringify(value))
  }
  const {projects,plans=[],research={},...fields}=state
  const meta:Manifest={schema:3,legacy,fields,projects:Object.keys(projects),
    research:Object.keys(research),plans:plans.map(p=>[p.owner,p.id])}
  put(manifest,meta)
  for(const [name,data] of Object.entries(research))put(key("research",name),data)
  for(const [project,{sessions,composer,...attrs}] of Object.entries(projects)){
    put(key("project",project),{attrs,sessions:sessions.map(s=>s.id),composer:!!composer})
    if(composer)put(draftKey(project,null),composer)
    for(const {messages,draft,id,...info} of sessions){
      put(key("session",id),{info,count:messages.length})
      put(draftKey(project,id),draft)
      messages.forEach((message,i)=>{
        let body=message,task:string|undefined
        if(message.study?.id){
          const {study,...rest}=message
          body=rest
          task=study.id
          put(key("task",id,task),study)
        }
        put(key("message",id,i),{body,task})
      })
    }
  }
  for(const {events,runs,...plan} of plans){
    const {owner,id}=plan
    put(key("plan",owner,id),{plan,events:events.length,runs:runs.length})
    events.forEach((e,i)=>put(key("event",owner,id,i),e))
    runs.forEach((run,i)=>put(key("run",owner,id,i),run))
  }
  return rows
}

function decode(rows:Rows):Snapshot {
  const m=metadata(rows)
  const projects:Record<string,Project>=Object.create(null)
  for(const project of m.projects){
    const p=get<{attrs:Fields,sessions:string[],composer:boolean}>(rows,key("project",project))
    const sessions=p.sessions.map(id=>{
      const {info,count}=get<{info:Fields,count:number}>(rows,key("session",id))
      const messages=Array.from({length:count},(_,i)=>{
        const {body,task}=get<{body:Message,task?:string}>(rows,key("message",id,i))
        if(task)body.study=get(rows,key("task",id,task))
        return body
      })
      return {...info,id,messages,draft:get<string>(rows,draftKey(project,id))}
    })
    projects[project]={...p.attrs,sessions}
    if(p.composer)projects[project].composer=get(rows,draftKey(project,null))
  }
  const plans=m.plans.map(([owner,id])=>{
    const row=get<{plan:Omit<Plan,"runs"|"events">,events:number,runs:number}>(rows,key("plan",owner,id))
    return {...row.plan,owner,id,
      events:Array.from({length:row.events},(_,i)=>get<Fields>(rows,key("event",owner,id,i))),
      runs:Array.from({length:row.runs},(_,i)=>get<Fields>(rows,key("run",owner,id,i)))}
  })
  const research=Object.fromEntries(m.research.map(name=>[name,get(rows,key("research",name))]))
  return {...m.fields,projects,...(plans.length?{plans}:{}),...(m.research.length?{research}:{})}
}

interface Draft {project:string,id:string|null,text:string}
// One serialized writer per profile. Install the next baseline only on COMMIT.
export class Records {
  private rows:Rows=new Map()
  private legacy:string|null=null
  constructor(private db:Tables){}
  async open(digest:string|null){
    this.rows=await this.db.read()
    if(!this.rows.size){
      this.legacy=digest
      return {changed:false}
    }
    const state=decode(this.rows)
    this.legacy=metadata(this.rows).legacy
    return {state,changed:this.legacy!==digest}
  }
  async read(){return decode(await this.db.read())}
  async save(state:Snapshot,edits:readonly Edit[]=[]){
    const next=encode(state,this.legacy)
    const remove=[...this.rows.keys()].filter(k=>!next.has(k))
    const changed=new Map([...next].filter(([k,v])=>this.rows.get(k)!==v))
    await this.db.commit(changed,remove,edits)
    this.rows=next
    return changed.size+remove.length
  }
  hasOwner(sessionId:string, taskId?:string){
    return this.rows.has(key("session",sessionId)) && (!taskId || this.rows.has(key("task",sessionId,taskId)))
  }
  // Parallel completions only update the two accounting projections. Do
  // not encode unrelated messages or change a newer task's active phase.
  async saveUsage(sessionId:string, usage:unknown, task:Fields|undefined, edit:Edit){
    const changed:Rows=new Map()
    const sessionKey=key("session",sessionId)
    const row=get<{info:Fields}>(this.rows,sessionKey)
    row.info.usage=usage
    changed.set(sessionKey,JSON.stringify(row))
    if(task && typeof task.id==="string"){
      const k=key("task",sessionId,task.id)
      const data=get<Fields>(this.rows,k)
      data.costs=task.costs
      data.repairUsage=task.repairUsage
      changed.set(k,JSON.stringify(data))
    }
    await this.db.commit(changed,[],[edit])
    for(const [k,v] of changed)this.rows.set(k,v)
  }
  async drafts(updates:Draft[]){
    const changed:Rows=new Map()
    for(const {project,id,text} of updates){
      const k=draftKey(project,id)
      if(!this.rows.has(k))return false // a newly opened composer also needs its parent link
      const value=JSON.stringify(id===null?{...get<Fields>(this.rows,k),draft:text}:text)
      if(this.rows.get(k)!==value)changed.set(k,value)
    }
    await this.db.commit(changed,[])
    for(const [k,v] of changed)this.rows.set(k,v)
    return true
  }
}
