// Only a committed start may cross the boundary into a paid or host action.
// The store serializes these short writes alongside ordinary record saves.
export interface Intent {
  id:string
  kind:string
  owner:Record<string,unknown>
  inputDigest:string
  payload:Record<string,unknown>
}
export interface Entry {intent:Intent, receipt?:Record<string,unknown>}
export type IntentEdit = {entry:Entry, update?:boolean}
export type Edit = {operation:string, value:string} | IntentEdit
export interface Ledger {
  operations():Promise<Map<string,string>>
  lookup(id:string):Promise<Entry|undefined>
  pending(kind:string):Promise<Intent[]>
}

export class Intents {
  constructor(private db:Ledger, private write:(edit:IntentEdit, snapshot:boolean)=>Promise<void>) {}

  async begin(intent:Intent) {
    const prior=await this.db.lookup(intent.id)
    if(prior){
      const saved=prior.intent
      if(saved.kind!==intent.kind || saved.inputDigest!==intent.inputDigest ||
          JSON.stringify(saved.owner)!==JSON.stringify(intent.owner))
        throw Error("该操作编号已用于不同的目标。")
      return {state:prior.receipt?"done":"pending",...prior}
    }
    await this.write({entry:{intent}},false)
    return {state:"started",intent}
  }

  async update(id:string, metadata:Record<string,unknown>){
    const prior=await this.db.lookup(id)
    if(!prior)throw Error("未找到操作记录。")
    if(prior.receipt)return
    const {intent}=prior
    await this.write({update:true,entry:{intent:{...intent,payload:{...intent.payload,...metadata}}}},false)
  }

  async finish(id:string, receipt:Record<string,unknown>, {snapshot=false}={}){
    const prior=await this.db.lookup(id)
    if(!prior)throw Error("未找到操作记录。")
    if(prior.receipt)return prior.receipt
    await this.write({entry:{intent:prior.intent,receipt}},snapshot)
    return receipt
  }

  pending(kind:string){return this.db.pending(kind)}
  lookup(id:string){return this.db.lookup(id)}
}
