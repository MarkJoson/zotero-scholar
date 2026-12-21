// The only adapter aware of Sqlite.sys.mjs. This is the private Scholar DB,
// independent of the host library and its transaction lifecycle.
import type {Edit,Entry,Ledger} from "./intents"
type Params=Record<string,string|number>
interface Row {getResultByName(key:string):string}
interface Connection {
  execute(sql:string,params?:Params):Promise<Row[]>
  executeTransaction(fn:()=>Promise<void>):Promise<void>
  close():Promise<void>
}
type Cursor={updatedAt:number,id:string}
type Rows=ReadonlyMap<string,string>
export interface Tables {
  read():Promise<Map<string,string>>
  window?():Promise<{rows:Map<string,string>,offsets:Map<string,number>}>
  commit(put:Rows,remove:readonly string[],edits?:readonly Edit[]):Promise<void>
  upgrade?(old:Rows,next:Rows):Promise<void>
  messages?(id:string,before:number,size:number):Promise<{seq:number,body:Record<string,unknown>}[]>
  events?(task:string,since:number,size:number):Promise<Record<string,unknown>[]>
  sessions?(project:string,before:Cursor|undefined,size:number):Promise<(Cursor & {title:string})[]>
}
const pairs=(rows:Row[])=>new Map(rows.map(r=>[r.getResultByName("key"),r.getResultByName("value")]))
function decode(row:Row):Entry {
  const receipt=row.getResultByName("receipt")
  return {intent:JSON.parse(row.getResultByName("body")),receipt:receipt?JSON.parse(receipt):undefined}
}

// Key routing is restricted to this fixed set, never a caller-provided SQL
// identifier. Keep the encoded key so schema 3 import can compare every row.
const tables=new Map([
  ["task","tasks"],["plan","plans"],["run","runs"],["attempt","attempts"],
  ["event","events"],["revision","revisions"],["session","sessions"],["message","messages"]
])
const columns=new Map([
  ["tasks","id TEXT NOT NULL UNIQUE, projectId TEXT NOT NULL"],
  ["messages","sessionId TEXT NOT NULL, seq INTEGER NOT NULL, pinned INTEGER NOT NULL DEFAULT 1"],
  ["sessions","id TEXT NOT NULL UNIQUE, projectId TEXT NOT NULL, updatedAt INTEGER NOT NULL, title TEXT NOT NULL"],
  ["events","taskId TEXT NOT NULL, seq INTEGER NOT NULL"]
])
function route(key:string){
  const parts=key.startsWith("[")?JSON.parse(key):[]
  return {table:tables.get(parts[0]) || "records",parts}
}
function indexed(table:string,parts:string[],value:string):Params {
  switch(table){
    case "tasks":return {id:parts[1],projectId:JSON.parse(value).projectId}
    case "sessions":{
      const {info,project}=JSON.parse(value)
      return {id:parts[1],projectId:project,updatedAt:Number(info.updatedAt || 0),title:String(info.title || "")}
    }
    case "messages":{
      // Keep references needed by startup recovery and outstanding actions
      // live. Older ordinary dialogue is loaded only on demand.
      const {body}=JSON.parse(value)
      const pinned=body.taskRef || body.study || body.editionRef || body.revisionRef || body.changes ||
        body.batchNote || body.choice || body.arxiv || body.running || body.pending || body.delegation
      return {sessionId:parts[1],seq:Number(parts[2]),pinned:pinned?1:0}
    }
    case "events":return {taskId:parts[2],seq:JSON.parse(value).seq}
    default:return {}
  }
}
function verify(rows:Rows,expected:Rows){
  if(rows.size!==expected.size)throw Error("迁移记录数量不一致，已回滚。")
  for(const [key,value] of expected)if(rows.get(key)!==value)throw Error("迁移记录有差异，已回滚 "+key)
}
export async function openJournal(connect:()=>Promise<Connection>):Promise<Tables & Ledger & {close():Promise<void>}> {
  const db=await connect()
  try {
    await db.executeTransaction(async()=>{
      for(const table of ["records","operations",...tables.values()]){
        const extra=columns.get(table)
        await db.execute("CREATE TABLE IF NOT EXISTS "+table+" (key TEXT PRIMARY KEY, value TEXT NOT NULL"+
          (extra?", "+extra:"")+") WITHOUT ROWID")
      }
      await db.execute("CREATE INDEX IF NOT EXISTS tasks_project ON tasks(projectId,id)")
      await db.execute("CREATE UNIQUE INDEX IF NOT EXISTS messages_order ON messages(sessionId,seq)")
      if(!(await db.execute("PRAGMA table_info(messages)")).some(row=>row.getResultByName("name")==="pinned"))
        await db.execute("ALTER TABLE messages ADD COLUMN pinned INTEGER NOT NULL DEFAULT 1")
      await db.execute("CREATE INDEX IF NOT EXISTS messages_pinned ON messages(sessionId,seq) WHERE pinned=1")
      await db.execute("CREATE INDEX IF NOT EXISTS sessions_recent ON sessions(projectId,updatedAt DESC,id DESC)")
      await db.execute("CREATE UNIQUE INDEX IF NOT EXISTS events_order ON events(taskId,seq)")
      await db.execute("CREATE TABLE IF NOT EXISTS intents (id TEXT PRIMARY KEY, kind TEXT NOT NULL, body TEXT NOT NULL, receipt TEXT) WITHOUT ROWID")
      await db.execute("CREATE INDEX IF NOT EXISTS intents_pending ON intents(kind) WHERE receipt IS NULL")
    })
  }catch(e){
    await db.close()
    throw e
  }
  const query=["records",...tables.values()].filter(t=>t!=="messages").map(table=>"SELECT key,value FROM "+table).join(" UNION ALL ")
  async function read(){return pairs(await db.execute(query+" UNION ALL SELECT key,value FROM messages"))}
  async function write(put:Rows,remove:readonly string[],edits:readonly Edit[]){
    for(const key of remove){
      const {table,parts}=route(key)
      if(table==="sessions")await db.execute("DELETE FROM messages WHERE sessionId=:id",{id:parts[1]})
      await db.execute("DELETE FROM "+table+" WHERE key=:key",{key})
    }
    for(const [key,value] of put){
      const {table,parts}=route(key)
      const params={key,value,...indexed(table,parts,value)}
      const names=Object.keys(params)
      await db.execute("INSERT INTO "+table+"("+names.join(",")+") VALUES (:"+names.join(",:")+") "+
        "ON CONFLICT(key) DO UPDATE SET "+names.slice(1).map(name=>name+"=excluded."+name).join(","),params)
    }
    for(const edit of edits){
      if("operation" in edit){
        await db.execute("INSERT INTO operations(key,value) VALUES (:key,:value)",{key:edit.operation,value:edit.value})
      }else{
        const {intent,receipt}=edit.entry
        const {id,kind}=intent
        if(receipt)await db.execute("UPDATE intents SET receipt=:receipt WHERE id=:id AND receipt IS NULL",
          {id,receipt:JSON.stringify(receipt)})
        else if(edit.update)await db.execute("UPDATE intents SET body=:body WHERE id=:id AND receipt IS NULL",
          {id,body:JSON.stringify(intent)})
        else await db.execute("INSERT INTO intents(id,kind,body) VALUES (:id,:kind,:body)",
          {id,kind,body:JSON.stringify(intent)})
      }
    }
  }
  return {
    read,
    async window(){
      // Version 3 stores messages in records. Its one-time conversion must
      // see all rows; the indexed message table is populated at commit.
      const rows=pairs(await db.execute(query))
      const offsets=new Map<string,number>()
      const scopes=await db.execute("SELECT id,value,(SELECT MIN(seq) FROM messages WHERE sessionId=s.id AND pinned=1) AS first FROM sessions s")
      for(const item of scopes){
        const id=item.getResultByName("id")
        const {count}=JSON.parse(item.getResultByName("value"))
        const first=item.getResultByName("first")
        const start=Math.max(0,Math.min(count-50,first==null?count:Number(first)))
        if(start)offsets.set(id,start)
        if(count){
          const recent=await db.execute("SELECT key,value FROM messages WHERE sessionId=:id AND seq>=:start",{id,start})
          for(const [k,v] of pairs(recent))rows.set(k,v)
        }
      }
      return {rows,offsets}
    },
    async upgrade(old,next){
      await db.executeTransaction(async()=>{
        verify(await read(),old)
        await db.execute("DELETE FROM records")
        await write(next,[],[])
        verify(await read(),next)
      })
    },
    async messages(id,before,size){
      const rows=await db.execute("SELECT seq,value FROM messages WHERE sessionId=:id AND seq<:before ORDER BY seq DESC LIMIT :size",{id,before,size})
      return rows.reverse().map(r=>({seq:Number(r.getResultByName("seq")),body:JSON.parse(r.getResultByName("value")).body}))
    },
    async sessions(project,before,size){
      const rows=await db.execute("SELECT id,updatedAt,title FROM sessions WHERE projectId=:project "+
        (before?"AND (updatedAt,id)<(:time,:id) ":"")+"ORDER BY updatedAt DESC,id DESC LIMIT :size",
        before?{project,size,time:before.updatedAt,id:before.id}:{project,size})
      return rows.map(r=>({id:r.getResultByName("id"),updatedAt:Number(r.getResultByName("updatedAt")),title:r.getResultByName("title")}))
    },
    async events(task,since,size){
      const rows=await db.execute("SELECT value FROM events WHERE taskId=:task AND seq>:since ORDER BY seq LIMIT :size",{task,since,size})
      return rows.map(r=>JSON.parse(r.getResultByName("value")))
    },
    async operations(){return pairs(await db.execute("SELECT key,value FROM operations"))},
    async lookup(id){
      const [row]=await db.execute("SELECT body,receipt FROM intents WHERE id=:id",{id})
      return row?decode(row):undefined
    },
    async pending(kind){
      const rows=await db.execute("SELECT body,receipt FROM intents WHERE kind=:kind AND receipt IS NULL",{kind})
      return rows.map(r=>decode(r).intent)
    },
    async commit(put,remove,edits=[]){
      if(put.size || remove.length || edits.length)await db.executeTransaction(()=>write(put,remove,edits))
    },
    close:()=>db.close()
  }
}
