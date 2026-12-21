// The transcript is a view. A copied receipt has no authority over an active
// run. Session-scoped identifiers also keep historical forks independent.
interface Task { id:string, forkOwner?:string }
interface Receipt { study:Task }
export class TaskBook<Job> {
  private tasks=new Map<string,Task>()
  private links=new WeakMap<Receipt,string>()
  private jobs=new Map<string,Job>()
  bind(owner:string, receipt:Receipt) {
    const value=receipt.study
    const key=JSON.stringify([owner,value.id])
    if(this.links.get(receipt)===key)return
    if(!this.tasks.has(key))this.tasks.set(key,value)
    this.links.set(receipt,key)
    Object.defineProperty(receipt,"study",{
      enumerable:true, configurable:true,
      get:()=>this.tasks.get(key) ?? value,
      set:(next:Task)=>{
        if(next.id!==value.id || value.forkOwner)throw Error("任务引用不可替换")
        this.tasks.set(key,next)
      }
    })
  }
  get(m:Receipt) { const key=this.links.get(m); return key ? this.jobs.get(key) : undefined }
  set(m:Receipt,job:Job) {
    const key=this.links.get(m)
    if(!key || m.study.forkOwner)throw Error("任务没有可执行的归属")
    this.jobs.set(key,job)
  }
  delete(m:Receipt) { const key=this.links.get(m); if(key)this.jobs.delete(key) }
  values() {return this.jobs.values()}
  clear() {this.jobs.clear()}
  drop(m:Receipt) {
    const key=this.links.get(m)
    if(!key)return
    Object.defineProperty(m,"study",{value:m.study,writable:true,configurable:true,enumerable:true})
    this.jobs.delete(key)
    this.tasks.delete(key)
    this.links.delete(m)
  }
  reset() {
    this.clear()
    this.links=new WeakMap()
    this.tasks.clear()
  }
}
