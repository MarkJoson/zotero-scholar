// Templates can be validated before execution assigns a state. Native phases
// may also carry workflow-specific fields, which edits preserve by copying.
type PhaseState = "pending" | "running" | "waiting" | "done" | "skipped" | "invalid"
type Executor = "agent" | "tool" | "user"

interface Node {
  id: string
  parentId?: string | null
  dependsOn?: readonly string[]
  state?: PhaseState
}

interface Phase extends Node {
  title: string
  executor: Executor
  instruction?: string
  tool?: string
  summary?: string
}

type Edit = { id: string } & (
  | ({ action: "add" | "move" | "update", after?: string | null } &
      Partial<Pick<Phase, "title" | "executor" | "instruction" | "tool" | "parentId" | "dependsOn">>)
  | { action: "remove" | "reopen" }
  | { action: "start" | "wait" | "complete" | "skip", reason?: string }
)

function dependencies(row: Node) {
  if (row.dependsOn != null && !Array.isArray(row.dependsOn)) throw Error("依赖需要阶段编号列表")
  return row.dependsOn ?? []
}

function indexed(edges: Map<string, Set<string>>, id: string) {
  const entry = edges.get(id)
  if (!entry) throw Error("依赖阶段不存在")
  return entry
}

// A parent awaits its children. Include those edges in cycle detection and
// downstream invalidation but keep them distinguishable when reopening a group.
function build(phases: readonly Node[]) {
  if (!Array.isArray(phases)) throw Error("阶段需要列表")
  const byId = new Map<string, Node>()
  const needs = new Map<string, Set<string>>()
  const consumers = new Map<string, Set<string>>()
  const children = new Map<string, Set<string>>()
  for (const p of phases) {
    if (typeof p?.id !== "string" || !p.id || byId.has(p.id)) throw Error("阶段编号缺失或重复")
    byId.set(p.id, p)
    needs.set(p.id, new Set(dependencies(p)))
    consumers.set(p.id, new Set())
    children.set(p.id, new Set())
  }
  for (const p of phases) {
    if (p.parentId == null || p.parentId === "") continue
    if (!byId.has(p.parentId)) throw Error("父阶段不存在")
    indexed(needs, p.parentId).add(p.id)
    indexed(children, p.parentId).add(p.id)
  }

  // Topological traversal avoids recursive calls even for deeply nested plans.
  const remaining = new Map<string, number>()
  const queue: string[] = []
  for (const [id, deps] of needs) {
    for (const dep of deps) indexed(consumers, dep).add(id)
    remaining.set(id, deps.size)
    if (!deps.size) queue.push(id)
  }
  for (const id of queue) {
    for (const dependent of indexed(consumers, id)) {
      const count = remaining.get(dependent)! - 1
      remaining.set(dependent, count)
      if (!count) queue.push(dependent)
    }
  }
  if (queue.length !== phases.length) throw Error("阶段存在循环依赖")

  function ready(id: string) {
    for (const dep of indexed(needs, id)) {
      const state = byId.get(dep)?.state
      if (state !== "done" && state !== "skipped") return false
    }
    return true
  }
  return {needs, ready, consumers, children}
}

function validate(phases: readonly Node[]) {
  const {needs, ready} = build(phases)
  return {needs, ready}
}

function schedule(phases: readonly Node[]) {
  const {ready} = validate(phases)
  const active: string[] = [], available: string[] = [], blocked: string[] = []
  const stats = {ready: available, active, blocked, done: 0, skipped: 0, total: phases.length}
  for (const p of phases) {
    if (p.state === "done" || p.state === "skipped") stats[p.state]++
    else if (p.state === "running") active.push(p.id)
    else if ((p.state === "pending" || p.state === undefined) && ready(p.id)) available.push(p.id)
    else blocked.push(p.id)
  }
  return stats
}

function edit(phases: readonly Phase[], op: Edit, reactivate=false): Phase[] {
  const {action, id} = op
  const clone: Phase[] = phases.map(p => ({...p, dependsOn: [...dependencies(p)]}))
  let phase = clone.find(p => p.id === id)
  if (action === "add") {
    if (phase) throw Error("阶段编号重复")
    phase = {id, state: "pending", title: "", executor: "user", dependsOn: []}
    clone.push(phase)
  }
  if (!phase) throw Error("阶段不存在")

  if (action === "add" || action === "move" || action === "update") {
    if (op.dependsOn !== undefined) {
      if (!Array.isArray(op.dependsOn)) throw Error("依赖需要阶段编号列表")
      phase.dependsOn = [...op.dependsOn]
    }
    if (op.instruction !== undefined) {
      if (typeof op.instruction !== "string") throw Error("步骤要求需要文本")
      phase.instruction = op.instruction
    }
    if (op.tool !== undefined) {
      if (typeof op.tool !== "string") throw Error("工具名称需要文本")
      phase.tool = op.tool
    }
    if (op.parentId !== undefined) phase.parentId = op.parentId
    if (op.executor !== undefined) phase.executor = op.executor
    if (op.title !== undefined) phase.title = op.title
    if (typeof phase.title !== "string" || !phase.title.trim()) throw Error("请填写阶段名称")
    if (!["tool", "agent", "user"].includes(phase.executor)) throw Error("未知执行者")
    if (op.after !== undefined) {
      clone.splice(clone.indexOf(phase), 1)
      const index = clone.findIndex(p => p.id === op.after)
      if (op.after != null && op.after !== "" && index === -1) throw Error("插入位置不存在")
      clone.splice(index + 1, 0, phase)
    }
    validate(clone)
    return clone
  }

  const {ready, consumers, children} = build(clone)
  if (action === "remove") {
    if (phase.state === "running") throw Error("请先停止正在运行的阶段")
    clone.splice(clone.indexOf(phase), 1)
    for (const row of clone) {
      if (row.parentId === id) row.parentId = phase.parentId || null
      row.dependsOn = dependencies(row).filter(dep => dep !== id)
    }
    validate(clone)
    return clone
  }
  if (action === "reopen") {
    // Only the selected subtree expands downwards. Following its consumers
    // also reaches ancestors, whose other children remain valid.
    const stale = new Set([id])
    for (const parent of stale) for (const child of indexed(children, parent)) stale.add(child)
    for (const source of stale) for (const next of indexed(consumers, source)) stale.add(next)
    for (const row of clone) {
      if (!stale.has(row.id)) continue
      if (row.state === "running") throw Error("请先暂停关联的执行步骤")
      row.state = row === phase || reactivate ? "pending" : "invalid"
      delete row.summary
    }
    return clone
  }

  const next = {start: "running", wait: "waiting", complete: "done", skip: "skipped"} as const
  if (typeof action !== "string" || !Object.hasOwn(next, action)) throw Error("未知计划操作")
  if ((action === "start" || action === "complete") && !ready(id)) throw Error("请先完成依赖步骤")
  phase.state = next[action]
  if ("reason" in op && op.reason) {
    if (typeof op.reason !== "string") throw Error("步骤说明需要文本")
    phase.summary = op.reason
  }
  return clone
}

// Only an explicit redo reactivates the dependency closure. Ordinary
// scheduling never treats stale work as a fresh request.
function reopen(phases: readonly Phase[], id: string){
  return edit(phases,{action:"reopen",id},true)
}

// Only explicit predecessors supply a document. Stop on each path at
// the closest producing step, including dependencies through a group.
function inputs(phases:readonly Phase[], id:string, tool:string){
  const {needs}=build(phases)
  const byId=new Map(phases.map(p=>[p.id,p]))
  const search=new Set(indexed(needs,id)),found:string[]=[]
  for(const key of search){
    const phase=byId.get(key)
    if(phase?.tool===tool && phase.executor==="tool"){
      if(phase.state==="done")found.push(key)
      continue
    }
    for(const dep of indexed(needs,key))search.add(dep)
  }
  return found
}

export const planGraph = {edit, schedule, validate, reopen, inputs}
