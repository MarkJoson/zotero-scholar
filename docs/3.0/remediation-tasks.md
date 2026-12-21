# R2、R3 实施方案 · 独立任务、阶段执行与队列

[改进总表](remediation.md) · [任务身份决策](../adr/0001-task-identity.md) · [验收矩阵](acceptance.md)

本页规划下一次改动。现有 [3.0.0](release.md) 已有分行存储、跨入口恢复、跳过后重修等回归测试。下文三处复现使用现有 Node 合成夹具与内存替身，未访问个人文库或付费模型。表末其余场景为拟补的验收项。路径以 `plugin/` 为起点。

**贯通目标**　在队列提交 10 篇，关掉右栏，从原会话暂停其中一篇。删掉该对话后，从项目任务列表继续。首稿 V1 跳过修复并入库，明确要求只改第 4 页。重启后仍可从同一任务继续，V2 待采用时能打开 V1，采用后只生成一次绑定 V2 的旁注预览。用任务编号、轮次、阶段尝试、实际调用和附件回执核对全程。

## R2　任务的身份与写入权

### 1　先定接口和调用顺序

`core/task-book.ts` 目前用 `[owner, study.id]` 定位任务，通过 `WeakMap` 和 `Object.defineProperty(receipt,"study",…)` 绑定消息。即使 SQLite 有任务行，`core/records.ts` 仍靠遍历消息生成和找回这些行。先让同一任务在**没有任何消息**时也能写入、重开、继续和显示。

| 拟改代码 | 落地行为 |
|---|---|
| `core/task-book.ts` | 用稳定的 `taskId` 查询任务，保存 `projectId, kind, target, scopeId, planVersion, state, phaseId, runId?, checkpoint?, waitingReason?, seq` 和成果引用。区分所属项目与 TeX 工作工程，后者用 `workspaceId`，旧 `study.projectId` 映射到后者。运行中的控制器、Promise 与工具句柄留在执行器的 `Map<taskId, ActiveRun>`，不进任务记录。 |
| `core/operations.ts` → 任务应用接口 | `operations.submit({requestId, origin, kind, target, params})` 是写入口。内部 `tasks.create` 生成任务和初始计划，`tasks.command` 对 `target.taskId` 执行操作。重传按请求编号和输入复用回执。相同论文上的独立提交各有编号。不要用当前会话的相同标题或活跃 job 替代新请求。 |
| `core/task-book.ts` 的 `transition(task, change)` | 唯一更新状态的函数，返回任务变更、涉及的 run/attempt 及事件。单次写事务同时保存它们及适用的操作回执。提交后才通知订阅者、派工。外部调用在事务外，完成时携带发起时的 `taskId, runId, attemptId` 回报。迟到结果仍可核销原调用，不能推进后来的尝试。 |
| `tasks.get(taskId)`、`tasks.list(projectId, filter?)` | 返回只读详情或列表，包括状态码、当前阶段、可用动作、等待原因、最近可读版、待采用版、采用版和 `seq`。按调用方已有的项目及引用权限裁剪。查询不创建计划、不绑定 job、不修复旧数据。 |
| `tasks.observe(taskId, afterSeq, listener)` | 返回取消订阅函数。先登记通知，再按 `seq > afterSeq` 追到最新页，复用 `readEvents` 分页语义。新通知只唤醒补读，按序号交付一次。重挂时从快照游标接续，不重放工具或执行命令。列表由项目内任务变更通知刷新相关行。 |

按[操作约定](remediation-operations.md)，任务栏、`task_control`、队列的继续按钮都提交同一任务控制操作，参数为 `{action:"resume"}`。内部读取保存的目标和检查点，转为 `queued`，待调度器实际派发才新建 run。查询和打开历史不占执行席位。编辑计划才带 `expectedPlanVersion`，控制已知任务无需先取一次计划版本。

### 2　迁走消息和会话中的任务字段

1. **迁移与存储。** 旧 JSON 和现有 schema 3 都要读。先按旧项目定位，用会话 ID 和 `study.id` 建映射，唯一的原编号可沿用。独立任务撞号时分配不同的稳定 ID，保存映射供重复导入。第二遍解析 `forkOwner`、`editionRef`、`revisionRef`、`parentTask`、批次成员、预览、计划和调用。分叉连回原任务，固化当时版本。孤立的旧引用保留历史和待核对说明，不按论文标题猜归属。新的 `taskRef = {taskId, revisionId?, readOnly?}` 只表达链接，权限取自实际来源，工具传来的字段不能授予执行权。
2. **打通无消息保存。** 在 `core/records.ts` 改掉 `encode` 的消息循环内 `put(key("task",id,task),study)` 和 `decode` 的 `body.study=…`。任务独立列举，计划、轮次、尝试和事件按任务归属。移除 `src/store.js` 快照收集消息 `refs` 后过滤计划的逻辑、`fork` 对整份 study 的复制及按中文状态恢复任务的代码。按[存储迁移约定](remediation-data.md)，R2 即用 schema 4 独立表和 `S.store.commit(changes)`，旧快照差集只处理尚留在 records 的行。R4 再切换剩余数据。
3. **创建、重试与续跑。** 把 `src/tasks.js` 的 `S.startStudy` 拆为创建任务、按需添加会话引用和派发三个动作。`S.retryStudy / continueTask / inputs` 改为按 ID 读保存的目标、阶段和版本，预览单纯恢复不新开模型轮次。删除重建 `message.study` 时逐项抄回 costs、revisions、batchParent 等字段的分支。去掉 `createJob` 对 `book.bind`、`thread===session` 和 `session.messages.includes` 的依赖。OpenCode 绑定按任务、用途、接入点和实际远端记录恢复，缺失时可重建上下文。
4. **计划与其他任务。** 把 `src/plans.js` 的 `init` 移到创建事务，`recover` 只在升级或启动执行。`get` 去掉隐式初始化、同步状态和复制版本。`extras`、`waiting` 及 `templates.js` 的活动执行按任务 ID 跟踪。`createCustom`、`choice-cards.js` 的文库整理、旁注和迁移沿用各自模板，统一提交创建与阶段结果。去掉各自直接调用 `beginRun` 的入口。普通资料查询无需建任务。
5. **引用和删除。** `src/deletion.js` 的 `erase` 默认只移除会话和链接，删除 `retainTasks` 重写“保留任务”会话与重算费用的分支。已有保留会话按真实引用迁移。仅删除会话时不因关联后台任务繁忙而拦截。明确删除任务时保留活跃写入保护、关联对象预览及 `unshared` 共享检查。附件、缓存、远端记录仍由用户单独选择。项目任务列表可以直接打开无会话任务，主动发起对话时再链接它。
6. **移走查找和计量。** `src/plan-tools.js` 的 `existing/inspect`、`task-results.js` 的 `locate/handle`、`revisions.js` 的 `candidates/reader/preferred`、`translation-agent.js` 的 `selectedEdition/recompile` 和 `translation.js` 的估算均改查任务、调用和版本索引。保留阅读器按当前附件查指定版本的行为。`usage.js` 的 `attribution/dispatch/record` 以发起时的调用 ID、轮次和尝试记账。会话、批次和镜像汇总同一调用集，删除会话不丢费用。所有调用方迁完再删 `TaskBook.bind/drop`、消息 getter 和 `S.studyJob(message)`。

## R3　一个计划驱动真实执行

### 3　七个 TeX 阶段共用同一组 ID

把 `src/plans.js` 的 `builtin.full` 定义移入 `core/stages.ts`。保留现有七个 ID，移除第四列 `retryKey`。计划版本只保存定义、顺序、依赖、指令与附加步骤。每次派发绑定计划版本，阶段尝试记录 `attemptId, runId, phaseId, state, inputRef, outputRef?, reason?`。查询从有效尝试计算阶段进度，旧尝试保留可查。预览和采用是 `publish` 的不同结果。

| 阶段 | 从现有实现切出的处理函数与结果 | 恢复和正常放行 |
|---|---|---|
| `acquire` 获取来源 | 从 `S.translatePaper` 提取版本解析、缓存或下载、原稿摘要与目标绑定。已有采用版的精确匹配返回版本和附件引用 | 普通复用命中直接走复用交付，记录实际跳过的步骤，正文请求为零。显式修订、重译不走普通复用 |
| `source` 准备工程 | 从 `typeset` 提取主文件选择、`engine("baseline")` 和 `S.projects.recover`，输出工程、主文件及基准报告 | 多主文件等待选择，选定后从这里继续。原稿修复仍在本阶段。唯一主文件直接通过 |
| `translate` 翻译正文 | 保留 `translateRows`、缓存、结构保护和缺失清单，保存译段版本 | 继续只发缺失块，明确要求重译才按选择失效。复用已有译稿可直接进入下一阶段 |
| `compile` 编译中文版 | 从 `compileTranslated` 分出实际编译，存命令、退出结果、候选 PDF 及原始诊断 | 复编复用译稿。失败且诊断可用于修复时传给后续处理，未生成可读 PDF 不能发布 |
| `review` 本地核对 | 消费编译输出，生成报告、回退段和 `repairPlan` 判断依据。保留 Python 一次执行产出的检测结果 | 单独重看已有报告不重复编译。页数变化、轻微告警和专名本身不触发付费调用 |
| `repair` 按需修复 | 调用 `repair.js` 的查阅、试排、接受或丢弃及本地排版工具，返回实际处理结果、差异和验证后的版本 | 无修复需求正常跳过。有明确目标按下一节判定。修复内部多次试编仍属于当前尝试 |
| `publish` 发布与采用 | 由 `publishEdition` 与 `revisions.publish` 使用 D1 的 `resolveDelivery` 对账，提交版本、附件键和采用事件 | 首稿按设置交付，修订稿等选择。重试只读指定不可变 PDF 和原发布意图，不重译、不重编 |

**执行循环。** 将 `plans.boundary` 中的附加步骤执行提取为处理函数，按 `phaseId` 注册原生处理函数和 `templates.perform`。用 `planGraph.schedule` 在生产计算可执行集合，按计划顺序取首个允许执行的步骤。保留附加步骤的锚点约束，锚点前需确认的人工步骤返回 waiting 时，后续原生步骤不得越过它。父子关系及依赖仍用 `validate`。当前 `schedule` 会将依赖已满足的 `invalid` 项列为可执行，重做时只对本次选中的依赖闭包恢复为 pending，历史失效项不自动重跑。完成、跳过、等待、失败均提交具体结果，再决定下一步。手工步骤可由用户确认，内置工具完成须有对应回执。

**替换顺序。** 先从 `src/translation-stages.js` 迁出 `save/load` 到已有 `S.editions` 文件适配器，保留不可变 PDF、译稿及工程恢复。把 `core/stages.ts` 的 `retry` 改成按阶段和有效检查点选起点，沿用 `planGraph.edit(..., {action:"reopen", id})` 的下游失效计算。重做只令关联结果失效，旧版本仍可打开。旧五阶段仅在导入时转换，有原稿摘要才补来源证据，有核对报告才补核对证据。PDF 重排复用同一循环，按模板省略 TeX 修复，保留页码映射和 OCR 参数。

切换后删除 `plans.sync` 里从 `t.stages` 推导 acquire、review 的分支，删除 `flow.begin/finish/skip`、`execute` 中两次 `flow.finish()`、`translation-agent.initialize` 创建 flow 的代码和 `core/index.ts` 的旧 `stageWorkflow` 导出。迁移 `tests/live-host.js` 直接调 `S.compileTranslated` 的路径后移除无 flow 保存分支，删除 `src/translation-stages.js` 及 `bootstrap.js` 对它的装配项。保留 `plans.js` 尚在使用的模板和附加步骤适配逻辑。

### 4　I05 用本次目标判定交付

现有 `plans.beginRun` 已处理跨轮的 `overrideRound`。在 `tests/revisions.test.cjs` 的 `fixture()` 设 `state.disconnect=false`、`state.edit=false`，首轮计划跳过修复，交付后调用 `S.recompile` 要求“只改第 4 页”。实测 `repairDecision.executed=true`、`reviewOnly=true`，只有 V1，状态“已完成”。原因是 `repair.js` 把查阅或丢弃试排都标为 `reviewOnly`，`S.translatePaper` 随后可经 `restoreAdopted` 返回 V1，`tasks.taskStatus` 最后默认“已完成”。**保住 V1 与完成这次修改是两个判断。**

- 创建命令时在 `translation-agent.recompile`、`task-results.handle`、阶段重做入口区分交付、仅检查、明确修改和本地复编。将 `goal`、原始指令、`baseRevisionId` 存入执行请求。续跑沿用未完目标，用户明确改目标时更新。不能只凭 `!!job.hint` 断定用户要求改稿。
- 将 `plans.edit` 的原生跳过改成这次执行请求的决定，派发后记到本次尝试。暂停续跑保留已做的决定，新的重试、重做或修订不继承跳过。删掉 `override/overrideRound`、`boundary` 写 `opts.skipRepair` 和重试时复制旧 skip 的路径。人工明确放弃修改、采用旧稿，记录放弃及采用，原修改目标不得记为已执行。
- 让 `repair.js` 返回可区分的 `inspected / rejected / changed` 及依据。将 `compileTranslated.accept` 采纳的改动、`recoveredText` 等本地已验证修正同样交给判定函数。新编号、调用成功或告警数下降均不能单独证明完成。要求修改时，以相对基版的有效差异和可读产物为依据，能定位的目标记录涉及的段落或版面。语义修订即使告警数不变也能送审，无需再请模型裁判。

| 本次目标及实际结果 | 任务查询和下一步 |
|---|---|
| 正常首译无需修复，或用户跳过可选修复 | 记录跳过原因，按设置交付。已有可读稿且交付完成即可完成，保留真实警告 |
| 仅检查，有实际查阅记录与结论 | 返回检查报告，可完成，不增版本、不挂重复附件 |
| 明确要求改第 4 页，只有查阅、拒绝试排、无有效变化或缺少模型配置 | `waiting` 并给出原因，仍可读 V1。提供继续、换模型或结束修改，不自动重发 |
| 本地已修正或 Agent 采纳有效差异，生成可读 V2 | `waiting` 且 `waitingReason=adoption`，可比较。采用 V2 并得到交付回执后完成。仍有待修问题时展示明细，不声称已核实全部内容 |

移除 `revisions.publish` 通过 `info.status` 和 `stage` 直接改写任务终态的逻辑。提前发布可读稿更新交付与采用记录，未完成的修复保留自己的继续位置。失败或取消路径由 `transition` 收尾，`finally` 只清理运行资源。

### 5　调度、暂停和资源占用

**当前交叉点。** `core/scheduler.ts` 同时接收 row 与 job，`tasks.execute` 先取席位，随后 `translation.js` 的 `withParent` 包住整个翻译过程。若 A 暂停后仍持有父条目锁，B 可先领席再等 A。当所有席位都在等锁时，A 的恢复也可能排在后面。用 `tests/revisions.test.cjs` 夹具的真实 `S.withTranslationParent` 与 `PaperScheduler` 组合，让 A 在锁内暂停，五个同父条目请求领席，再调用 `resume(A)`。实测 5 个等待、0 个进入写入、A 仍排队。

1. 把 `PaperScheduler` 改成 `enqueue(taskId, priority, resourceKey?) / withdraw(taskId) / release(taskId, lease)`，派发函数由装配时注入。等待表按任务 ID 去重，优先级相同按入队顺序。每次选择首个资源可用的任务，同步占用所需资源和席位后才发起异步派发。每次领取返回本次凭据 `lease`，只在仍持有该凭据时释放，旧回调不能归还新一轮的席位。阻塞某一行时继续检查其他行。派发提交失败、工作结束和中断都归还已取得的资源。
2. **只锁真实写冲突。** 沿用共享翻译工作目录时，以目标库、父条目和对应来源目录作为写资源。尚未解析版本时先做只读解析，确定资源后再排入写阶段。独立工程无需共享目录锁。附件导入只在核对与写入期间按文库和父条目互斥，自动发布、手工采用及恢复共用这一入口。结束工程写入，保存不可变 PDF，再申请发布资源，避免持有一个资源等待另一个。R1 先保留原有写入互斥，R3 迁完 `revisions.publish` 后删 `withParent` 的整程等待和 `S.withTranslationParent`。查询、阅读历史和不同工程的计算不因同篇论文相互阻塞。
3. **一次领席，一次派发。** 从 `tasks.execute/control/continueTask`、`plans.runExtra`、`templates.js` 和批次恢复中移除散落的轮次分配。只有启动、继续、重试、修订等新执行在获准派发时创建 run。换阶段或申请发布资源不额外生成 run。普通任务不消耗翻译名额。单篇与批次翻译共用 5 席，批次关联的译后预览独立排队复用该上限，父任务不占席等待子任务。`translator.js` 的 `pump` 保留正文全局 16 路、接入点限流与轮询，额度不扩展到普通聊天。
4. **暂停收口。** `running → pausing` 时停止派发新请求。正文等在途调用保存结果，编译与工具写入等到安全边界，原稿与译稿修复沿用 `project.js`、`repair.js` 的轮间停点。持久化输入引用、已接受版本、待办和检查点后结束该轮，转 `paused` 并归还席位和写资源。等待主文件、人工确认、采用时同样保存后释放。恢复从 `queued` 重领席，按任务检查点重建工作文件，不能假定共享的 `chinese.pdf` 仍属本任务。移除 `planPause / planResume / job.resume` 挂起整条调用栈和 `translator.js` 再调一次 `batches.paused` 的分支。
5. **取消与重启。** 未领席取消直接出队，零 run、零请求。已运行转 `cancelling`，已发写入先核对再结束。重启先加载未完任务和发布意图，恢复顺序与优先级，对账再派发。暂停项和明确待选择项原地保留。已知未派发项按恢复设置继续，未知计费结果只暂停相关调用，其他论文照常运行。已知成功的块及已有回执直接复用。

### 6　I07 队列与预览读取同一事实

**补充复现。** 用 `tests/batches.test.cjs` 的 `pipeline()` 提交一篇并勾选旁注。队列 `control(...,"cancel")` 后等原 job 结束，在原会话执行 `S.retryStudy` 并让新执行成功。实测任务“已完成”、队列“已取消”、旁注调用 0 次。`status` 和 `adopted` 都先看旧的 `row.state`。取消后没有新指令就保持取消。用户明确重试同一任务时，保留原轮取消事件，当前状态切到排队，沿用已选依赖，真正采用后只触发一次。

- `src/batches.js:submit` 一次提交批次、全部子任务和成员顺序，提交成功再排队。提交失败不启动任何一篇。成员只存任务 ID、顺序、优先级及预览依赖，标题和状态从任务取。`find/status/snapshot/account` 走任务和用量查询。`control` 将成员映射成 taskId，调用与原会话一样的操作。去掉 `row.state/phase/error`、`active.get(row)?.job` 控制分支及 `scheduler.resume(live,()=>S.tasks.control(...))` 嵌套调度。
- 把 `execute` 中 `await job.done` 后串行生成预览和 `adopted` 的补调路径合并为采用后的依赖处理。以 `(上游 taskId, adoptedRevisionId, note|margin)` 关联同一预览任务。采用事务内登记选中的依赖及子任务，提交后再交调度器。重复通知、切回旧版或重启只找已有记录。已有失败预览可在原来的子任务上重试。取消尚未完成的批次成员时一并撤销未启动的预览，未采用版不派发。
- 保留 `preview / publishPreview / validate` 的版本和附件检查。提取途中换版不把旧结果写到新版本上。采用前一版后旧预览仍可核对。队列分别显示“翻译已入库”和“旁注待确认”等子任务结果，预览失败不能反写译稿失败。移除 `accepted` 对“待采用”的字符串比较、`recover` 直接写 `info.status/row.state` 的分支。核对得到的发布回执也走同一采用事务，事件重放只用于展示。
- 从 `core/scheduler.ts` 删除 `BatchRow`、`owners/bind` 和向 row、job 写状态的分支。从 `S.batches` 撤下 `acquire / paused / resume / waitForDecision / release / cancel` 调度代理，保留估算、批次操作适配与查询。

## 视图停止管理执行

| 迁移点 | 新调用及应删除的旧职责 |
|---|---|
| `src/task-hub.js:rows/render`、`batches.js:mount/open` | 用 `tasks.list` 和任务编号渲染、搜索、定位，保留滚动位置和键盘焦点。移除逐会话扫描及必须先选中原会话才能打开任务的条件 |
| `study-ui.js:sync/refresh/paintPanel`、`task-dock.js:mount` | 以消息链接定位展示槽，按 taskId 共享详情订阅，历史稿仍指向各自版本。状态、可用动作、费用及阶段结果取自查询。删除 slot.job、按 job 标志拼暂停状态及通过 retryKey 回查五阶段的逻辑 |
| `ui.js`、`controller.js`、`task-results.js`、`plan-tools.js` | 从旧按钮、斜杠命令和工具中删除直接控制 job、分派重试和写计划的分支。写入只用 `operations.submit`，工具读取同一查询。保留原工具名称、中文展示、表单、引导草稿和打开附件等交互 |
| `controller.js:destroy`、`host.js` | 切换任务或卸载面板只退订并清理视图定时器。执行器由插件实例持有，运行时从宿主适配器取计时器、请求和取消能力，不捕获面板 `ctx.win`。插件停用才停调度并保存未完检查点。去掉任务进度触发的 `refreshStudySessions` 全视图遍历，其他会话刷新按原职责保留 |

## 合并顺序与验收

先给下列现有测试补组合场景。每一步切换一个真实入口，旧实现可以读取同一份录制结果作对照，同一任务只允许一条路径派工。各步完成时同步移除已被替代的调用和测试替身。

| 顺序 | 测试文件（`tests/`） | 必验行为 |
|---|---|---|
| 1 · R2 存储与身份 | `records.test.cjs`、`deletion.test.cjs`、`task-lifecycle.test.cjs`、`preview-recovery.test.cjs` | 旧编号冲突和分叉重复导入结果稳定。将原来期待“保留任务”会话的 M8 用例改成零会话重开，原计划、版本、预览、费用仍可查可续。只读分叉不能接管。读取 100 次无新增计划、事件及数据库写入 |
| 2 · R2 入口与展示 | `operations.test.cjs`、`task-hub.test.cjs`、`task-dock.test.cjs`、`task-results.test.cjs`、`interaction-host.js` | 同一请求跨入口重传只建一次。不同请求允许同篇排队。快照与订阅之间插入事件，跨 50 条分页无遗漏。关栏后任务推进，重开无需额外运行。删除消息后能直接打开任务 |
| 3 · R3 阶段 | `plans.test.cjs`、`plan-graph.test.cjs`、`templates.test.cjs`、`translation-stages.test.cjs` | 断言七个阶段的真实尝试和回执。只重看报告不重编。多个主文件选择前零正文请求，人工确认前无后续写入，附加工具只执行一次。PDF 模板无 TeX 修复。迁移旧五阶段后能从原稿、译稿和发布点各自恢复 |
| 4 · I05 与版本 | `revisions.test.cjs`、`repair.test.cjs`、`publish-retry.test.cjs` | 扩展现有 I04/I05。首轮跳过后要求改第 4 页，检查只查阅、拒绝、有效修改、无须模型的本地修正四条结果。另测仅检查可完成、无异常首稿零修复。V2 待采用时 V1 可读，采用后重开不重复挂载 |
| 5 · I06/I07/I09 | `batches.test.cjs`、`translator.test.cjs`、`usage.test.cjs`、`revisions.test.cjs` | 扩展现有 pipeline，改从实际派发、释放及请求起止计峰值。10 篇双向交叉控制，五席和 16 路均不超限。A 暂停，安排五个同目录等待者和无关 C，C 可推进，A 恢复后无死锁且使用原版本。未领席取消零轮次。旧轮迟到的释放回调不影响新轮并发。队列取消后从会话重试，队列与详情一致，成功后旁注一次。采用 V1→V2→V2→V1 只生成两组预览。两轮各 50，延迟重复回执后总计 100 |

实施后在仓库根目录运行 `npm run typecheck`、`npm test` 和 `npm run build`。再按[宿主复验入口](release.md#复验入口)用独立配置执行 CORE、INTERACTION、LIFECYCLE 和完整翻译回放。记录实际调用次数、任务和阶段编号、最大并发、附件键与采用版本。模拟模型可验调用次数和状态，语义修改效果需对照修订前后的页面。
