import { signature } from "./operations"
import { planGraph } from "./plan-graph"
import type { Edit } from "./intents"
import type { Tables } from "./sqlite"

type Fields = Record<string,unknown>
interface Message extends Fields { study?: Fields & {id:string} }
interface Session extends Fields {id:string, draft:string, messages:Message[],historyOffset?:number}
interface Project extends Fields {sessions:Session[],composer?:Fields & {draft:string}}
interface Plan extends Fields {owner:string,id:string,events:Fields[],runs:Fields[]}
interface Snapshot extends Fields {
  projects:Record<string,Project>
  plans?: Plan[]
  tasks?: Task[]
  migration?: Migration
  research?: Fields
}

const key=(...parts:(string|number)[])=>JSON.stringify(parts)
interface Task extends Fields {id:string,projectId:string,owner:string,study:Fields & {id:string}}
interface Migration {
  issues:string[]
  aliases:[string,string,string][]
  quarantined:unknown[]
}
function clone<T>(row:T):T{return JSON.parse(JSON.stringify(row))}

// Two passes: a fork can appear before the owner, even in another project.
export function migrateTasks(input:Snapshot):Snapshot {
  if(Array.isArray(input.tasks))return input
  const state=clone(input)
  const migration:Migration={issues:[],aliases:[],quarantined:[]}
  const ids=new Set<string>(),mapped=new Map<string,string>()
  const tasks:Task[]=[]
  const sessions=Object.values(state.projects).flatMap(p=>Array.isArray(p?.sessions)?p.sessions:[])
  for(const session of sessions)for(const m of Array.isArray(session?.messages)?session.messages:[]){
    if(m?.study?.id && !m.study.forkOwner)ids.add(m.study.id)
  }
  const used=new Set<string>()
  for(const [projectId,project] of Object.entries(state.projects))for(const s of Array.isArray(project?.sessions)?project.sessions:[]){
    for(const m of Array.isArray(s?.messages)?s.messages:[]){
      if(!m?.study?.id || m.study.forkOwner)continue
      const {study,...view}=m
      const old=study.id
      let id=old
      if(used.has(id)){
        let i=2
        while(ids.has(old+"-"+i))i++
        id=old+"-"+i
        ids.add(id)
        if(!mapped.has(key(s.id,old)))migration.aliases.push([s.id,old,id])
      }
      used.add(id)
      if(!mapped.has(key(s.id,old)))mapped.set(key(s.id,old),id)
      else migration.issues.push("同一会话存在重复任务编号 "+s.id+"/"+old)
      tasks.push({id,owner:s.id,projectId,backend:s.backend,effort:s.effort,study:{...study,id},view})
      delete m.study
      m.taskRef={taskId:id}
    }
  }
  const lookup=(owner:unknown,id:unknown)=>typeof owner==="string" && typeof id==="string"
    ? mapped.get(key(owner,id)) : undefined
  for(const s of sessions)for(const m of Array.isArray(s?.messages)?s.messages:[]){
    if(!m)continue
    if(m.study?.forkOwner){
      const t=m.study,id=lookup(t.forkOwner,t.id)
      if(id){
        t.id=id
        m.taskRef={taskId:id,readOnly:true,...(t.edition?{revisionId:t.edition}:{})}
      }else migration.issues.push("无法关联历史副本 "+s.id+"/"+t.id)
    }
    for(const ref of [m.editionRef,m.revisionRef] as (Fields|undefined)[]){
      if(!ref?.id)continue
      const id=lookup(ref.forkOwner || s.id,ref.id)
      if(id)ref.id=id
    }
    for(const field of ["batchNote","parentTask"])if(m[field])m[field]=lookup(s.id,m[field]) || m[field]
  }
  for(const s of sessions){
    if(!s?.usage)continue
    for(const totals of Object.values(s.usage as Record<string,{calls?:Record<string,Fields>}>)){
      for(const call of Object.values(totals?.calls || {})){
        if(call?.task)call.task=lookup(s.id,call.task) || call.task
      }
    }
  }
  for(const t of tasks)if(t.study.batchParent)t.study.batchParent=lookup(t.owner,t.study.batchParent) || t.study.batchParent
  const groups=(state.research?.batches as {groups?:{rows?:Fields[]}[]})?.groups
  for(const group of groups || [])for(const row of group.rows || [])if(row.job)row.job=lookup(row.session,row.job) || row.job
  const plans:Plan[]=[]
  const seen=new Set<string>()
  for(const plan of Array.isArray(state.plans)?state.plans:[]){
    const id=lookup(plan?.owner,plan?.id)
    try{
      if(!id || seen.has(id))throw Error("孤立或重复计划")
      if(!Array.isArray(plan.runs) || !Array.isArray(plan.events) || !Number.isSafeInteger(plan.seq))throw Error("不完整计划")
      planGraph.validate(plan.phases as {id:string}[])
      plans.push({...plan,id})
      seen.add(id)
    }catch(e){
      migration.issues.push(String(e)+" "+plan?.owner+"/"+plan?.id)
      migration.quarantined.push(plan)
    }
  }
  state.tasks=tasks
  if(plans.length)state.plans=plans
  else delete state.plans
  if(migration.issues.length || migration.aliases.length)state.migration=migration
  return state
}

// Migration compares each object's business fields on both sides. Digest
// pairs are retained instead of keeping another copy of the user's papers.
type Baseline=[string,string|null,string|null][]
type Difference={kind:string,key:string,change:"legacy"|"current"|"conflict"|"unknown"}
const importKey="import-baseline"
function checksum(value:unknown){
  const body=signature(value)
  let a=2166136261,b=5381
  for(let i=0;i<body.length;i++){
    const n=body.charCodeAt(i)
    a=Math.imul(a^n,16777619)
    b=Math.imul(b,33)^n
  }
  return [body.length,a>>>0,b>>>0].join(".")
}
const collections:Record<string,string>={memory:"entries",watch:"rules",evidence:"snapshots",batches:"groups"}
function inventory(snapshot:Snapshot){
  const state=migrateTasks(snapshot)
  const output=new Map<string,string>()
  function add(kind:string,id:string,value:unknown){
    output.set(key(kind,id),checksum(value))
  }
  for(const [projectId,project] of Object.entries(state.projects)){
    if(project?.composer?.draft)add("composer",projectId,project.composer.draft)
    for(const session of project?.sessions || []){
      const {id,draft,messages,...data}=session
      add("session",id,{...data,projectId})
      if(draft)add("draft",id,draft)
      if(messages?.length)add("messages",id,messages)
    }
  }
  for(const task of state.tasks || [])add("task",task.id,task)
  for(const plan of state.plans || [])add("plan",plan.id,plan)
  for(const [kind,value] of Object.entries(state.research || {})){
    const series=collections[kind]
    const entries=series && (value as Fields)?.[series]
    if(Array.isArray(entries)){
      entries.forEach((entry,i)=>add(kind,String(entry?.id || i),entry))
      const {[series]:_,...rest}=value as Fields
      if(Object.keys(rest).length)add("research",kind,rest)
    }else add("research",kind,value)
  }
  if(state.templates)add("templates","templates",state.templates)
  return output
}
function baseline(source:Map<string,string>,target:Map<string,string>):Baseline {
  return [...new Set([...source.keys(),...target.keys()])].map(k=>[k,source.get(k) ?? null,target.get(k) ?? null])
}
function differences(base:Baseline|undefined,source:Map<string,string>,target:Map<string,string>){
  const initial=new Map(base?.map(([k,a,b])=>[k,{a,b}]))
  const changes:Difference[]=[]
  for(const k of new Set([...initial.keys(),...source.keys(),...target.keys()])){
    const a=source.get(k) ?? null,b=target.get(k) ?? null
    const {a:wasA,b:wasB}=initial.get(k) || {a:null,b:null}
    if(a===b || a===wasA && b===wasB)continue
    const [kind,id]=JSON.parse(k)
    changes.push({kind,key:id,change:!base?"unknown":a===wasA?"current":b===wasB?"legacy":"conflict"})
  }
  return changes
}

const draftKey=(project:string,id:string|null)=>id===null?key("composer",project):key("draft",project,id)
const manifest="manifest"
interface Manifest {
  schema:3|4
  tasks?:string[]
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
  if(data.schema!==3 && data.schema!==4)throw Error("无法识别 Scholar 数据库版本，已停止写入。")
  return data
}

type Put=(k:string,value:unknown)=>void
function writer(rows:Rows):Put {
  return (k,value)=>{
    if(rows.has(k))throw Error("重复的 Scholar 记录 "+k)
    rows.set(k,JSON.stringify(value))
  }
}
// The collection keeps order and singleton settings. Individual rules,
// memories and evidence can then change without rewriting sibling payloads.
type CollectionHeader={series:string,ids:string[]}
const headerKey=(name:string)=>key("series",name)
const itemKey=(name:string,id:string)=>key("item",name,id)
function putResearch(put:Put,name:string,value:unknown):CollectionHeader|undefined{
  const series=collections[name],list=series && (value as Fields)?.[series]
  if(Array.isArray(list)){
    const ids=list.map(entry=>entry?.id)
    if(ids.every(id=>typeof id==="string") && new Set(ids).size===ids.length){
      const {[series]:_,...attrs}=value as Fields
      put(key("research",name),attrs)
      put(headerKey(name),{series,ids})
      list.forEach((row,i)=>put(itemKey(name,ids[i]),row))
      return {series,ids}
    }
  }
  put(key("research",name),value)
}
function researchValue(rows:Rows,name:string){
  const data=get<Fields>(rows,key("research",name))
  if(rows.has(headerKey(name))){
    const {series,ids}=get<CollectionHeader>(rows,headerKey(name))
    data[series]=ids.map(id=>get(rows,itemKey(name,id)))
  }
  return data
}

function putTask(put:Put,task:Task){
  const {study,...attrs}=task
  const {revisions,...data}=study
  if(study.id!==task.id || study.forkOwner)throw Error("任务归属无效 "+task.id)
  put(key("task",task.id),{...attrs,study:data,revisionCount:Array.isArray(revisions)?revisions.length:undefined})
  if(Array.isArray(revisions))revisions.forEach((r,i)=>put(key("revision",task.id,i),r))
}
function putPlan(put:Put,{events,runs,attempts,...plan}:Plan,from=0){
  const {owner,id}=plan
  put(key("plan",owner,id),{plan,events:events.length,runs:runs.length,
    attempts:Array.isArray(attempts)?attempts.length:undefined})
  for(let i=from;i<events.length;i++)put(key("event",owner,id,i),events[i])
  runs.forEach((run,i)=>put(key("run",owner,id,i),run))
  if(Array.isArray(attempts))attempts.forEach((a,i)=>put(key("attempt",owner,id,i),a))
}
function putMessage(put:Put,id:string,i:number,message:Message){
  let body=message
  // A fork retains the edition as it was seen. A live message points only
  // to the independent task, even if its view attached a runtime study.
  if(message.study?.id && !message.study.forkOwner){
    const {study,...rest}=message
    body={...rest,taskRef:message.taskRef || {taskId:study.id}}
  }
  put(key("message",id,i),{body})
}
function encode(snapshot:Snapshot,legacy:string|null):Rows {
  const rows:Rows=new Map(),put=writer(rows)
  const {projects,plans=[],tasks=[],research={},...fields}=migrateTasks(snapshot)
  const meta:Manifest={schema:4,legacy,fields,projects:Object.keys(projects),tasks:tasks.map(t=>t.id),
    research:Object.keys(research),plans:plans.map(p=>[p.owner,p.id])}
  put(manifest,meta)
  for(const [name,data] of Object.entries(research))putResearch(put,name,data)
  for(const [project,{sessions,composer,...attrs}] of Object.entries(projects)){
    put(key("project",project),{attrs,sessions:sessions.map(s=>s.id),composer:!!composer})
    if(composer)put(draftKey(project,null),composer)
    for(const {messages,draft,id,historyOffset=0,...info} of sessions){
      put(key("session",id),{info,count:historyOffset+messages.length,project})
      put(draftKey(project,id),draft)
      messages.forEach((message,i)=>putMessage(put,id,historyOffset+i,message))
    }
  }
  for(const task of tasks)putTask(put,task)
  for(const plan of plans)putPlan(put,plan)
  return rows
}

interface StoredTask extends Task {revisionCount?:number}
interface StoredPlan {plan:Plan,events:number,runs:number,attempts?:number}
interface StoredSession {info:Fields,count:number,project:string}
function decode(rows:Rows,offsets?:Map<string,number>):Snapshot {
  const m=metadata(rows)
  const projects:Record<string,Project>=Object.create(null)
  for(const project of m.projects){
    const p=get<{attrs:Fields,sessions:string[],composer:boolean}>(rows,key("project",project))
    const sessions=p.sessions.map(id=>{
      const {info,count}=get<StoredSession>(rows,key("session",id))
      const offset=offsets?.get(id) || 0
      const messages=Array.from({length:count-offset},(_,index)=>{
        const i=index+offset
        const {body,task}=get<{body:Message,task?:string}>(rows,key("message",id,i))
        if(m.schema===3 && task)body.study=get(rows,key("task",id,task))
        return body
      })
      return {...info,id,messages,...(offset?{historyOffset:offset}:{}),draft:get<string>(rows,draftKey(project,id))}
    })
    projects[project]={...p.attrs,sessions}
    if(p.composer)projects[project].composer=get(rows,draftKey(project,null))
  }
  const tasks=m.tasks?.map(id=>{
    const {revisionCount,...task}=get<StoredTask>(rows,key("task",id))
    if(revisionCount!==undefined)
      task.study.revisions=Array.from({length:revisionCount},(_,i)=>get(rows,key("revision",id,i)))
    return task
  })
  const plans=m.plans.map(([owner,id])=>{
    const row=get<StoredPlan>(rows,key("plan",owner,id))
    return {...row.plan,owner,id,
      events:Array.from({length:row.events},(_,i)=>get<Fields>(rows,key("event",owner,id,i))),
      runs:Array.from({length:row.runs},(_,i)=>get<Fields>(rows,key("run",owner,id,i))),
      ...(row.attempts===undefined?{}:{attempts:Array.from({length:row.attempts},(_,i)=>get(rows,key("attempt",owner,id,i)))})}
  })
  const research=Object.fromEntries(m.research.map(name=>[name,researchValue(rows,name)]))
  return {...m.fields,projects,...(tasks?{tasks}:{}),...(plans.length?{plans}:{}),...(m.research.length?{research}:{})}
}

// Account for every row before replacing the old table. Unlinked data
// is kept verbatim for inspection, never attached to a guessed owner.
class LegacyRows extends Map<string,string>{
  readonly unseen=new Set(this.keys())
  override get(k:string){
    this.unseen.delete(k)
    return super.get(k)
  }
}
function fromSchema3(rows:Rows){
  const source=new LegacyRows(rows)
  const raw=decode(source)
  if(raw.version!==1)throw Error("无法识别旧会话数据版本，已停止升级。")
  const state=migrateTasks(raw)
  if(source.unseen.size){
    const migration:Migration=state.migration ||= {issues:[],aliases:[],quarantined:[]}
    for(const sourceKey of source.unseen){
      migration.issues.push("已保留未关联的旧记录 "+sourceKey)
      migration.quarantined.push({sourceKey,value:rows.get(sourceKey)})
    }
  }
  return state
}

interface Draft {project:string,id:string|null,text:string}
interface Changes {
  sessions?:Session[]
  messages?:{sessionId:string,seq:number,body:Message}[]
  tasks?:Task[]
  plans?:Plan[]
  drafts?:Draft[]
  items?:{kind:string,id:string,value:Fields}[]
  research?:Fields
}
function pageSize(size:number){return Number.isSafeInteger(size)?Math.min(Math.max(1,size),500):50}
type SessionCursor={updatedAt:number,id:string}
export class Records {
  private rows:Rows=new Map()
  private legacy:string|null=null
  private source?:Map<string,string>
  constructor(private db:Tables){}
  async open(digest:string|null,{paged=false}={}){
    this.source=undefined
    const page=paged && this.db.readWindow?await this.db.readWindow():undefined
    const rows=page?.rows || await this.db.read()
    if(!rows.size){
      this.rows=rows
      this.legacy=digest
      return {changed:false}
    }
    const m=metadata(rows)
    const state=m.schema===3?fromSchema3(rows):decode(rows,page?.offsets)
    if(m.schema===3){
      const next=encode(state,m.legacy)
      if(this.db.upgrade)await this.db.upgrade(rows,next,state.migration?.aliases)
      else await this.db.commit(next,[...rows.keys()].filter(k=>!next.has(k)))
      this.rows=next
    }else this.rows=rows
    this.legacy=m.legacy
    return {state,changed:this.legacy!==digest}
  }
  async read(){return migrateTasks(decode(await this.db.read()))}
  importLegacy(raw:Snapshot){
    if(!this.rows.size)this.source=inventory(raw)
  }
  async compareLegacy(raw:Snapshot){
    const base=this.rows.get(importKey)
    return differences(base?JSON.parse(base):undefined,inventory(raw),inventory(await this.read()))
  }
  async save(state:Snapshot,edits:readonly Edit[]=[]){
    const next=encode(state,this.legacy)
    const existing=this.rows.get(importKey)
    if(existing)next.set(importKey,existing)
    else if(this.source)next.set(importKey,JSON.stringify(baseline(this.source,inventory(state))))
    const remove=[...this.rows.keys()].filter(k=>!next.has(k))
    const changed=new Map([...next].filter(([k,v])=>this.rows.get(k)!==v))
    await this.db.commit(changed,remove,edits)
    this.rows=next
    this.source=undefined
    return changed.size+remove.length
  }
  hasOwner(sessionId:string,taskId?:string){
    if(!taskId)return this.rows.has(key("session",sessionId))
    const value=this.rows.get(key("task",taskId))
    return !!value && JSON.parse(value).owner===sessionId
  }
  private async apply(changed:Rows,remove:string[],edits:readonly Edit[]){
    for(const [k,v] of changed)if(this.rows.get(k)===v)changed.delete(k)
    await this.db.commit(changed,remove,edits)
    for(const k of remove)this.rows.delete(k)
    for(const [k,v] of changed)this.rows.set(k,v)
  }
  // On structural edits return false before touching disk. The owner can
  // atomically replace the membership lists with a full structural snapshot.
  async commit(changes:Changes,edits:readonly Edit[]=[]){
    const changed:Rows=new Map(),put=writer(changed),remove:string[]=[]
    const sessionSizes=new Map<string,number>()
    for(const {id,messages,draft:_,historyOffset=0,...info} of changes.sessions || []){
      const k=key("session",id)
      if(!this.rows.has(k))return false
      const {project,count}=get<StoredSession>(this.rows,k)
      sessionSizes.set(id,historyOffset+messages.length)
      put(k,{info,count,project})
    }
    const bySession=new Map<string,StoredSession>()
    for(const {sessionId,seq,body} of changes.messages || []){
      const k=key("session",sessionId)
      if(!this.rows.has(k) || !Number.isSafeInteger(seq) || seq<0)return false
      const row=bySession.get(sessionId) || get<StoredSession>(changed.has(k)?changed:this.rows,k)
      if(seq>row.count)return false
      if(seq===row.count)row.count++
      bySession.set(sessionId,row)
      putMessage(put,sessionId,seq,body)
    }
    for(const [id,row] of bySession)changed.set(key("session",id),JSON.stringify(row))
    for(const [id,n] of sessionSizes)if(get<StoredSession>(changed,key("session",id)).count!==n)return false
    for(const task of changes.tasks || []){
      const k=key("task",task.id)
      if(!this.hasOwner(task.owner,task.id))return false
      const old=get<StoredTask>(this.rows,k)
      const n=Array.isArray(task.study.revisions)?task.study.revisions.length:0
      for(let i=n;i<(old.revisionCount || 0);i++)remove.push(key("revision",task.id,i))
      putTask(put,task)
    }
    for(const plan of changes.plans || []){
      const k=key("plan",plan.owner,plan.id)
      if(!this.rows.has(k))return false
      const old=get<StoredPlan>(this.rows,k)
      if(plan.events.length<old.events || plan.runs.length<old.runs ||
        (Array.isArray(plan.attempts)?plan.attempts.length:0)<(old.attempts || 0))return false
      putPlan(put,plan,old.events)
    }
    for(const [name,data] of Object.entries(changes.research || {})){
      const k=key("research",name)
      if(!this.rows.has(k))return false
      const updated=putResearch(put,name,data)
      if(this.rows.has(headerKey(name))){
        const prior=get<CollectionHeader>(this.rows,headerKey(name))
        const ids=new Set(updated?.ids)
        for(const id of prior.ids)if(!ids.has(id))remove.push(itemKey(name,id))
        if(!updated)remove.push(headerKey(name))
      }
    }
    for(const {kind,id,value} of changes.items || []){
      const k=itemKey(kind,id)
      if(value.id!==id || !this.rows.has(k) || changed.has(k))return false
      put(k,value)
    }
    for(const {project,id,text} of changes.drafts || []){
      const k=draftKey(project,id)
      if(!this.rows.has(k))return false
      put(k,id===null?{...get<Fields>(this.rows,k),draft:text}:text)
    }
    await this.apply(changed,remove,edits)
    return true
  }
  async saveUsage(sessionId:string,usage:unknown,task:Fields|undefined,edit:Edit){
    const changed:Rows=new Map()
    const sessionKey=key("session",sessionId)
    if(this.rows.has(sessionKey)){
      const row=get<StoredSession>(this.rows,sessionKey)
      row.info.usage=usage
      changed.set(sessionKey,JSON.stringify(row))
    }
    if(task && typeof task.id==="string"){
      const k=key("task",task.id)
      const data=get<StoredTask>(this.rows,k)
      data.study.costs=task.costs
      data.study.repairUsage=task.repairUsage
      if(!this.rows.has(sessionKey))data.detachedUsage=usage
      changed.set(k,JSON.stringify(data))
    }
    await this.apply(changed,[],[edit])
  }
  drafts(updates:Draft[]){return this.commit({drafts:updates})}
  async messages(sessionId:string,before=Number.MAX_SAFE_INTEGER,size=50){
    if(this.db.messages)return this.db.messages(sessionId,before,pageSize(size))
    const k=key("session",sessionId)
    if(!this.rows.has(k))return []
    const end=Math.min(before,get<StoredSession>(this.rows,k).count)
    const batch=[]
    for(let seq=Math.max(0,end-pageSize(size));seq<end;seq++)
      batch.push({seq,body:get<{body:Message}>(this.rows,key("message",sessionId,seq)).body})
    return batch
  }
  async events(taskId:string,since=0,size=50){
    if(this.db.events)return this.db.events(taskId,since,pageSize(size))
    const k=key("task",taskId)
    if(!this.rows.has(k))return []
    const {owner}=get<Task>(this.rows,k),plan=key("plan",owner,taskId)
    if(!this.rows.has(plan))return []
    const {events}=get<StoredPlan>(this.rows,plan)
    const getEvent=(i:number)=>get<Fields & {seq:number}>(this.rows,key("event",owner,taskId,i))
    let lo=0,hi=events
    while(lo<hi){
      const i=(lo+hi)>>>1
      if(getEvent(i).seq<=since)lo=i+1
      else hi=i
    }
    return Array.from({length:Math.min(pageSize(size),events-lo)},(_,i)=>getEvent(lo+i))
  }
  async sessions(projectId:string,before?:SessionCursor,size=50){
    if(this.db.sessions)return this.db.sessions(projectId,before,pageSize(size))
    const k=key("project",projectId)
    if(!this.rows.has(k))return []
    return get<{sessions:string[]}>(this.rows,k).sessions.map(id=>{
      const {info}=get<StoredSession>(this.rows,key("session",id))
      return {id,title:String(info.title || ""),updatedAt:Number(info.updatedAt || 0)}
    }).filter(r=>!before || r.updatedAt<before.updatedAt || r.updatedAt===before.updatedAt && r.id<before.id)
      .sort((a,b)=>b.updatedAt-a.updatedAt || (a.id>b.id?-1:1)).slice(0,pageSize(size))
  }
}
