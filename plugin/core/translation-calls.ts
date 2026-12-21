import type { Intent } from "./intents"

// The transport may regroup blocks after a partial write or a change of
// concurrency. Match the actual missing work, never a previous batch number.
export function translationCalls(pending:Intent[], sessionId:string, taskId:string,
  scope:string, missing:ReadonlySet<string>) {
  const byBlock=new Map<string,string[]>()
  for(const {id,owner,payload} of pending){
    if(owner.sessionId!==sessionId || owner.taskId!==taskId || owner.purpose!=="full")continue
    if(payload.translationScope !== undefined && payload.translationScope!==scope)continue
    if(!Array.isArray(payload.blocks))continue
    for(const key of payload.blocks){
      if(!missing.has(key))continue
      const calls=byBlock.get(key) ?? []
      calls.push(id)
      byBlock.set(key,calls)
    }
  }
  return byBlock
}
