type Lease = Readonly<{id:string, generation:number, resource?:string}>
type Ticket = {priority:number,resource?:string}

// Resources and paper slots are granted together. A blocked directory never
// uses a slot, and a stale completion cannot return another attempt's lease.
export class PaperScheduler {
  private readonly pending=new Map<string,Ticket>()
  private readonly seats=new Map<string,Lease>()
  private readonly resources=new Map<string,Lease>()
  private sequence=0
  private stopped=false
  private draining=false
  constructor(private readonly dispatch:(id:string,lease:Lease)=>void, private readonly limit=5){}
  get closed(){return this.stopped}
  get size(){return this.seats.size}
  owns(id:string,lease?:Lease){return !!lease && this.seats.get(id)===lease}
  queued(id:string){return this.pending.has(id)}
  start(){this.stopped=false}
  stop(){
    this.stopped=true
    this.pending.clear()
    this.seats.clear()
    this.resources.clear()
  }
  enqueue(id:string,priority=0,resource?:string) {
    if(this.stopped || this.seats.has(id))return
    this.pending.set(id,{priority,resource})
    this.drain()
  }
  prioritize(id:string,priority:number){
    const ticket=this.pending.get(id)
    if(ticket)ticket.priority=priority
  }
  withdraw(id:string){return this.pending.delete(id)}
  // A paused in-memory operation can still own uncheckpointed files.
  // Leave that directory reserved until its continuation or final release.
  suspend(id:string,lease:Lease){
    if(this.seats.get(id)!==lease)return false
    this.seats.delete(id)
    this.drain()
    return true
  }
  release(id:string,lease:Lease){
    if(lease.id!==id)return false
    const held=lease.resource && this.resources.get(lease.resource)===lease
    if(!held && this.seats.get(id)!==lease)return false
    this.seats.delete(id)
    if(held && lease.resource)this.resources.delete(lease.resource)
    this.drain()
    return true
  }
  private drain(){
    if(this.stopped || this.draining)return
    this.draining=true
    try{
      while(this.seats.size<this.limit){
        let next:string|undefined,best:Ticket|undefined
        for(const [id,ticket] of this.pending){
          const owner=ticket.resource && this.resources.get(ticket.resource)
          if(owner && owner.id!==id)continue
          if(!best || ticket.priority>best.priority){next=id;best=ticket}
        }
        if(next===undefined || !best)return
        const lease={id:next,generation:++this.sequence,resource:best.resource}
        this.pending.delete(next)
        this.seats.set(next,lease)
        if(best.resource)this.resources.set(best.resource,lease)
        try{this.dispatch(next,lease)}
        catch(error){this.release(next,lease);throw error}
      }
    }finally{this.draining=false}
  }
}
