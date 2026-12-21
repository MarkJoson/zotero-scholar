// Only this adapter knows Gecko's Sqlite.sys.mjs row shape. All statements
// target a dedicated Scholar database, never the host library.
import type {Edit,Entry,Ledger} from "./intents"
interface Row {getResultByName(key:string):string}
interface Connection {
  execute(sql: string, params?: Record<string, string>): Promise<Row[]>
  executeTransaction(fn: () => Promise<void>): Promise<void>
  close(): Promise<void>
}
export interface Tables {
  read(): Promise<Map<string,string>>
  commit(put: ReadonlyMap<string,string>, remove: readonly string[], edits?:readonly Edit[]): Promise<void>
}
const pairs=(rows:Row[])=>new Map(rows.map(r=>[r.getResultByName("key"),r.getResultByName("value")]))
function decode(row:Row):Entry {
  const receipt=row.getResultByName("receipt")
  return {intent:JSON.parse(row.getResultByName("body")),receipt:receipt?JSON.parse(receipt):undefined}
}
export async function openJournal(connect: () => Promise<Connection>):Promise<Tables & Ledger & {close():Promise<void>}> {
  const db = await connect()
  try {
    await db.execute("CREATE TABLE IF NOT EXISTS records (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID")
    await db.execute("CREATE TABLE IF NOT EXISTS operations (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID")
    await db.execute("CREATE TABLE IF NOT EXISTS intents (id TEXT PRIMARY KEY, kind TEXT NOT NULL, body TEXT NOT NULL, receipt TEXT) WITHOUT ROWID")
    await db.execute("CREATE INDEX IF NOT EXISTS intents_pending ON intents(kind) WHERE receipt IS NULL")
  } catch (e) {
    await db.close()
    throw e
  }
  return {
    async read(){return pairs(await db.execute("SELECT key,value FROM records"))},
    async operations(){return pairs(await db.execute("SELECT key,value FROM operations"))},
    async lookup(id){
      const [row]=await db.execute("SELECT body,receipt FROM intents WHERE id=:id",{id})
      return row?decode(row):undefined
    },
    async pending(kind){
      const rows=await db.execute("SELECT body,receipt FROM intents WHERE kind=:kind AND receipt IS NULL",{kind})
      return rows.map(r=>decode(r).intent)
    },
    async commit(put, remove, edits=[]) {
      if (!put.size && !remove.length && !edits.length) return
      await db.executeTransaction(async () => {
        for (const key of remove) await db.execute("DELETE FROM records WHERE key=:key", {key})
        for (const [key,value] of put)
          await db.execute("INSERT OR REPLACE INTO records(key,value) VALUES (:key,:value)", {key,value})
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
      })
    },
    close: () => db.close()
  }
}
