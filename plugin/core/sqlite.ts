// Only this adapter knows Gecko's Sqlite.sys.mjs row shape. All statements
// target a dedicated Scholar database, never the host library.
interface Connection {
  execute(sql: string, params?: Record<string, string>): Promise<{getResultByName(key:string):string}[]>
  executeTransaction(fn: () => Promise<void>): Promise<void>
  close(): Promise<void>
}
export interface Tables {
  read(): Promise<Map<string,string>>
  commit(put: ReadonlyMap<string,string>, remove: readonly string[]): Promise<void>
}
export async function openJournal(connect: () => Promise<Connection>) {
  const db = await connect()
  try {
    await db.execute("CREATE TABLE IF NOT EXISTS records (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID")
  } catch (e) {
    await db.close()
    throw e
  }
  return {
    async read(): Promise<Map<string,string>> {
      const rows = await db.execute("SELECT key,value FROM records")
      return new Map(rows.map(r => [r.getResultByName("key"),r.getResultByName("value")]))
    },
    async commit(put: ReadonlyMap<string,string>, remove: readonly string[]) {
      if (!put.size && !remove.length) return
      await db.executeTransaction(async () => {
        for (const key of remove) await db.execute("DELETE FROM records WHERE key=:key", {key})
        for (const [key,value] of put)
          await db.execute("INSERT OR REPLACE INTO records(key,value) VALUES (:key,:value)", {key,value})
      })
    },
    close: () => db.close()
  }
}
