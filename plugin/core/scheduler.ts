interface BatchRow {
  priority?: number
  state: string
}

interface Job {
  kind: string
  priority?: number
  batchRow?: BatchRow
  signal: AbortSignal
  queued?: boolean
  awaitingDecision?: boolean
  translation?: {active: number}
  pauseRequested?: boolean
  resume?: () => void
  notify(): void
}

type Paper = BatchRow | Job

// A batch keeps one seat from translation through preview. Standalone
// translations compete in the same queue. The host owns the actual work.
export class PaperScheduler {
  private readonly seats = new Set<Paper>()
  private readonly owners = new WeakMap<Job,BatchRow>()
  private readonly pending = new Map<Paper,()=>void>()
  private stopped = false

  private get available() { return !this.stopped && this.seats.size < 5 }
  get closed() { return this.stopped }
  get waiting() { return this.pending.keys() }
  queued(row: BatchRow) { return this.pending.has(row) }
  withdraw(row: BatchRow) { return this.pending.delete(row) }
  bind(job: Job, row: BatchRow) { this.owners.set(job,row) }

  start() { this.stopped = false }
  stop() {
    this.stopped = true
    this.pending.clear()
    this.seats.clear()
  }

  submit<Row extends BatchRow>(rows: Row[], launch: (row: Row)=>void) {
    for (const row of rows) {
      row.state = "queued"
      this.pending.set(row,()=>{
        row.state = "running"
        launch(row)
      })
    }
    this.drain()
  }

  private drain() {
    while (this.available && this.pending.size) {
      // Read priorities at dispatch time. Ties retain insertion order.
      let next: Paper | undefined
      for (const paper of this.pending.keys()) {
        if (!next || (paper.priority ?? 0) > (next.priority ?? 0)) next = paper
      }
      if (!next) return
      const launch = this.pending.get(next)!
      this.pending.delete(next)
      this.seats.add(next)
      launch()
    }
  }

  private enqueue(job: Job, run: ()=>void, interrupted?: ()=>void) {
    const row = this.owners.get(job)
    const paper = row ?? job
    const abort = ()=>{
      if (this.pending.get(paper) === grant) this.pending.delete(paper)
      delete job.queued
      interrupted?.()
    }
    const grant = ()=>{
      job.signal.removeEventListener("abort",abort)
      delete job.queued
      if (row) row.state = "running"
      run()
    }
    if (job.signal.aborted) return abort()
    if (row) row.state = "queued"
    job.queued = true
    this.pending.set(paper,grant)
    job.signal.addEventListener("abort",abort,{once:true})
    this.drain()
  }

  // Immediate admission must stay synchronous, so the caller starts the
  // run before exposing it to controls. A waiter starts only after waking.
  acquire(job: Job): Promise<void> | undefined {
    if (job.batchRow && this.seats.has(job.batchRow)) {
      this.bind(job,job.batchRow)
      return
    }
    if (job.kind !== "full") return
    if (this.available && !this.pending.size) {
      this.seats.add(job)
      return
    }
    return new Promise(resolve=>this.enqueue(job,resolve,resolve))
  }

  finish(paper: Paper) {
    this.pending.delete(paper)
    this.seats.delete(paper)
    this.drain()
  }

  release(job: Job) {
    if (job.kind !== "full" || this.owners.has(job)) return false
    delete job.queued
    this.finish(job)
    return true
  }

  async waitForDecision(job: Job, decision: Promise<void>) {
    const row = this.owners.get(job)
    if (!this.seats.delete(row ?? job)) return decision
    job.awaitingDecision = true
    if (row) row.state = "waiting"
    this.drain()
    try { await decision }
    finally { delete job.awaitingDecision }
    if (job.signal.aborted) return
    await new Promise<void>(resolve=>{
      this.enqueue(job,resolve,resolve)
      job.notify()
    })
  }

  paused(job: Job) {
    const row = this.owners.get(job)
    if (row) row.state = "paused"
    if (job.translation?.active || job.pauseRequested && !job.resume) return
    this.seats.delete(row ?? job)
    this.drain()
  }

  resume(job: Job, run: ()=>void) {
    const row = this.owners.get(job)
    if (job.queued || job.signal.aborted) return
    if (this.seats.has(row ?? job) || !row && job.kind !== "full") {
      if (row) row.state = "running"
      run()
    } else this.enqueue(job,run)
  }

  cancel(job: Job) {
    const row = this.owners.get(job)
    this.pending.delete(row ?? job)
    delete job.queued
    if (row) row.state = "cancelled"
  }
}
