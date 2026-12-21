# R1　一次提交、一次计费归属与记忆失效

[改进总表](remediation.md) · [操作与范围约定](architecture.md) · [故障边界](persistence.md) · [I03、V02、V03、V07](acceptance.md)

以下是针对 `c329418` 的改动计划。TS 路径相对 `plugin/core/`，JS 路径相对 `plugin/src/`。一次用户提交用 `requestId` 找回受理结果，一项任务可有多次提交。每次实际派发模型请求另用 `callId`。任务成功、模型返回、提供商上报用量是三个独立事实。

## O1　先固定目标，再比较请求

在 `scope.ts` 扩展 `captureReadingScope`，补当前页和可用的选段定位信息。在 `operations.ts` 增加纯函数 `bindRequest(kind, scope, args)`，产出可序列化的 `target` 和 `params`。宿主在点击、命令提交、`controller.js/send` 创建本轮工具范围时同步取值。显式指定目标优先，已捕获的空选择保留为空。重传复用原输入，换目标后再次用旧编号提交才算冲突。执行器和签名读取同一份绑定结果。

| 入口与现状 | 迁移后参与比较的输入 |
|---|---|
| `plan-tools.js/create` 只签模板、显式参数和指令。`start` 稍后再读选区、当前页和分类 | 翻译取目标文库、论文键或指定 arXiv 版本，迁移取源和目标附件键及已选版本。保留模板、显式版本、指令、overlay。自定义模板用 `templates.js/capture` 固定实际目标，首次受理保存模板快照。未指定版本的原请求重传沿用该快照 |
| `library.organize` 在 `start` 中回退到 `S.targets(ctx)`，仅返回待确认 | 文库、指定论文或实际选中键集合、标签或分类操作及值。只对无序集合去重排序。保存 `proposalId`，`choice-cards.js/open` 按它展示同一份提案或处理结果，`session.choicePlan` 只保存临时编辑状态 |
| `margin-agent.js/start` 根据 `source/page` 选段或选页，`resume` 默认找最后一个旁注 | 选段取附件键、页、原句及已有定位，当前页取附件键和页，全文忽略页与选区。续改在入口解析成 `target.taskId` 和指令，不把执行后变化的轮次放进签名。找不到唯一段落时沿用候选选择 |
| `batches.js/submit` 仅按文库和 `opts.request` 查旧组 | `invoke` 在估算前固定选择，UI 用已展示的草稿。保留成员顺序、文库、条目键、arXiv 版本和跳过的键，以及归一化后的 `repair/note/margin/instruction` 和显式执行选项。排除标题、估价和缓存命中数。原组的默认配置随组保存 |

用 `signature({kind,target,params})` 规范化对象键，保留有意义的数组顺序。该函数返回 JSON 字符串，持久化时取摘要，避免把选文和指令再存一份。焦点、窗口、运行时对象、凭据不参与比较。先在现有 `Operations.run` 前完成绑定，移除 `start` 中的二次取值。

**回归**　在 `tests/operations.test.cjs` 和 `tests/batches.test.cjs` 从实际入口送同号请求。改选论文、换页、同页换句、替换批次成员或仅切换 `margin` 均应冲突，第二次启动计数为零。冻结后切窗、估价变化、同一全文翻到另一页、对象键重排均应复用。

## O2　把回执从任务上移出

`operations.ts` 新增 `operations.submit({requestId, origin, kind, target, params})`，从 `index.ts` 导出并在宿主注入存储和任务实现。返回 `{operationId, taskId?, batchId?, proposalId?, reused}`。其中 `origin` 固定发起者、来源会话或规则，`target` 引用适用的资料快照，编辑操作在 `params` 中携带预期版本。受理时尚未派发，无需预分配轮次。适配器按旧工具协议转换为 `job` 等字段。最新状态由 `tasks.get(taskId)` 读取，Promise、运行中的 job 不落库。

1. `origin` 是稳定的发起方，普通操作沿用发起会话，批次兼容原文库编号范围，模板子步骤使用父任务和步骤编号。以 `[origin, requestId]` 编码成 `operation/<id>`，把操作种类和实际目标放在摘要中。复用 `signature` 删除 `agents.js:bindTools` 中重复的对象键排序。重传保留最初的 `origin`，切换到翻译会话或从其他入口查看不改变发起方。独立点击生成新号，传输重试沿用原号。`agents.js/bindTools` 对有显式编号的提交直接转交。没有编号的旧工具保留本轮 `once` 语义，按已绑定输入分配一次编号。
2. 复用 `Operations.run` 的在途 Map。同键同摘要共享 Promise，异摘要立即冲突。把异步查库放进受合并保护的执行函数，移除同步 `find()` 回调。持久回执存在则比较摘要并返回原引用。原结果已移除时显示已移除。旧库只导入能核实归属和目标的回执，同号但缺少可靠输入时提示换新编号，不再让空 `fingerprint` 匹配任意内容。
3. 首次本地受理用一次 `await S.store.commit(changes)` 保存操作回执、任务或批次或提案、关联事件与消息引用。成功后才发布、调度或打开卡片。失败释放在途占位和批次预留，同号可重试。此处无需额外的 `intents.begin`。纯查询、估算、翻页和订阅读取不写回执。
4. 先接 `plan-tools.js`、`template-ui.js`、`templates.js/child`、`batches.js/invoke` 和面板提交，再把 `agents.js/runCommand` 与专项工具的同类动作接到同一入口。将 `margin-agent.js/resume` 改为对已绑定任务发送继续命令。保留 `batches.js/checkPaper` 和不同请求的席位检查。删除 `plan-tools.js/existing`、委托返回后的 `Object.assign(message.study,…)`、`tasks.js` 对 `planRequest/planFingerprint` 的继承、`templates.js/create` 的 `templateRequest` 查重和批次按编号直接返回旧组的分支。旧字段仅供迁移读取。

**R1 和 R2 如何交接**　R1 先拆开 `tasks.js:startStudy/continueTask` 的准备与 `execute`。在 schema 3 下由 `Records` 同事务提交现有消息、计划、关联索引和 D2 的 `operations` 表中的 `operation/<id>` 受理回执。私库事务成功后同步 `Records.rows` 基线和内存视图，再派发。单写队列内按当前版本组装变更，不能把旧快照排在后面覆盖它。R2 将准备逻辑替换为 `tasks.create/command` 和 `taskRef`，沿用原请求编号及回执映射。待对账的模型调用和工作单元同时映射，保留原归属用于识别重传。

**同篇任务正忙时**　删掉 `tasks.js:startStudy` 直接把活动 job 当作新请求结果的分支。不同编号的独立任务分别受理。同一任务的下一条明确续改先持久保存目标与指令，返回排队回执，当前轮收尾后按顺序取出。若当前轮没有生成所需预览，保留续改并显示缺少的前置结果。用户点“引导”则仍走当轮引导队列。重传任何一条只返回它自己的回执。

**回归**　在 `tests/margin-agent.test.cjs` 联跑计划入口和旁注续改。让 A 的模型响应悬停，提交 B 后立即重传 A，再放行。断言实际发送的指令依次为 A、B，各一次，第三次提交返回 A 的受理回执。重开库、修改草稿、触发普通保存、再传 A，均不重新派发。另测 A 创建、B 续改、重传 A 不新建卡片。补 `tests/templates.test.cjs` 和批次测试，覆盖模板更新后原请求重传、并发同号等待首次提交、提交失败零派发、提交后退出再开只恢复一项。不同编号同目标依现有任务规则处理，不能只按内容合并。

## O3　把付费边界放在真实发送处

`usage.js` 拆出 `dispatchCall(meta, send)`，复用共享 `intents`。在 `models.js/generate` 的工具循环内包住单次直连 `checked` 至 `completion`，在 `v2Prompt` 包住单次 `POST …/prompt` 至匹配的 `readTurn`。权限、配置、缓存与取消检查先执行。模型测试 `testModel` 用独立测试归属，不计入对话。会话创建、轮询、等待、读取模型列表不计费。

1. 每次实际发送生成新 `callId`。`usage.attribution` 冻结会话、用途及可用的 `taskId/runId/attemptId/phaseId`，普通问答无需任务。由 `study.js/ask`（导出为 `S.askStudy`）、`agent-turn.js`、`lab.js/generate`、`templates.js` 和 `controller.js` 传入。译批还要带本次实际覆盖的块键，方便恢复时定位。等待 `intents.begin({id:callId,kind:"model",owner,inputDigest,payload})` 提交，payload 只含接入点标识、模型、工作单元引用及适用的远端会话 ID。仅 `started` 调用发送函数。写失败零发送，`done` 读回执，`pending` 只对账。
2. 直连取得提供商请求标识或 OpenCode 验证 `queued.sessionID/id` 后，将可用的对应关系写入 `call/<id>`。OpenCode 在放行 `accept(true)` 前保存队列标识。按远端会话、提示和助手消息 ID 合并预览与最终用量，缺 ID 时只处理最终快照一次。外层提示只记派发状态，账单汇总助手明细一次。远端内部模型调用只能按可见回执核对。
3. `intents.finish(callId, receipt, changes)` 同时写结果引用和已知用量。翻译结果先存可恢复的响应或块引用，避免回执完成但缓存尚未写入时再收费。替换 `usage.dispatch` 里先 `record(undefined)` 再 `touch()` 的路径。保留 `record` 的用量拆分，按原调用补齐缺失值，重复终值不累加。网络等待不占数据库事务，允许同批提交并发请求的开始记录，保留 `translator.js` 的并发池。每次发送只等待自己的意图提交，流式片段和轮询不逐条刷盘。

| 结果 | 恢复与正常放行 |
|---|---|
| 返回可用，用量未报 | 正常交付，显示用量未知。既不按零计，也不因此重发 |
| 明确拒绝 | 记录拒绝。保留可选参数不支持时去掉 `stream_options`、429 单次退避、413 拆批，各次派发分配新号。完整返回后的既有缺段补译只覆盖未完成部分 |
| 超时、断流、发送后取消、回执写失败或重启时只有开始记录 | 启动从 `intents.pending("model")` 按工作单元恢复。凭已有标识和本地结果核对，OpenCode 只接受对应会话与提示的回答。无法确认时显示“结果和费用未知”。普通继续、批次恢复与模板重入不能为同一未决单元自动换号重发。用户明确重试才分配新号并关联旧号。迟到回执只更新原调用和原轮次，不推进新轮次 |

**回归**　在 `tests/usage.test.cjs`、`tests/agent-runtime.test.cjs`、`tests/translator-adversarial.test.cjs` 及 `tests/model-test.test.cjs` 使用本机替身计数。阻塞意图提交时，`/chat/completions` 和 `/prompt` 派发数为零，创建房间与设置模型另计。放行后直连一次工具往返有两个调用编号。OpenCode 同一提示内多个工具仍只记一次提示派发，助手用量按实际明细累计。分别在发出后、远端入队后、结果落盘后中断并重开，未确认时自动补发为零。断言显式重试只多一次，旧回执不串轮次，轮询重复不增账，正常并发大于一且不突破已有上限。

## O4　让失效规则覆盖历史与远端续接

- **共用一份可发送历史。** `memory.js` 从 `transcript` 提取 `canReplay(message, activeKeys)`，偏好引用沿用 `id.version`。用户原话直接保留。已知无记忆的助手输出写 `contextUsage.keys=[]`，明确带来源的派生消息要求所有引用仍有效。旧 `memoryKeys` 归一到同一字段，来源不明的旧助手内容留在本地查看。删除依赖相邻 `guide` 猜测来源的分支。编辑、暂停、忘记、同主题覆盖或范围缩小只排除受影响的内容，不按词删用户输入。
- **先筛选再组装。** `controller.js/send` 将本轮临时委托数据单独传给 `memory.prepare`，删除 `history` 与 `prepare` 各拼一次历史再按长度切 `extra` 的做法。原消息、摘要、恢复历史、`memory.invoke(read)` 共用过滤结果并保留原序号。近期回执、`agents.js/history`、`tasks.js/translationContext`、`translation-agent.js` 的修复交接和 `task-results.js` 的 `activity.text/latestReply` 同样过滤派生文本。只需任务状态时直接读取结构化字段。引导续答、镜像、委托回执及子任务继承实际输入的来源并集。分叉与重开保留来源。
- **每次发送前校验。** 保留 `prepare` 返回的 `check/follow`，将仅在 `guidance.js/generate` 有追加引导时触发的校验移到 O3 的实际发送前（等待意图提交后），覆盖首次等待、工具循环、协议回退及 OpenCode。工具新读到的记忆也加入本轮来源。若等待期间来源失效，未发送的请求记为未派发，丢弃旧请求体。能由本地资料重建的普通问答直接重建，无法安全重放工具过程时只停该次续问。仅当活跃远端提示或其会话绑定实际使用了失效版本，才中断该提示、停止向它回传工具结果并解除该绑定。其他会话、独立全文翻译与用量核对继续。已经发出的内容无法撤回。
- **绑定记录独立保存来源。** 在 `store.js/normalizeSession`、会话序列化及 `tasks.js/createJob/trackRemote` 保存 `remoteId` 对应的来源并集。`models.js/opencode` 在决定只发末条消息前检查绑定，含失效版本或旧绑定无来源时走 `detach`，用过滤后的历史新建会话。同步清掉 `guidance.js` 的会话副本、`agent-turn.js` 的任务或镜像绑定。原 ID 仅留作历史和对账。来源有效、压缩边界未变时继续复用。忘记操作只需持久化该记忆的删除或失效版本，不遍历重写旧消息。

**回归**　在 `tests/memory.test.cjs` 给已知无记忆的 C03 样本补空数组，另建无来源旧助手样本。用 `tests/reader-delegation.test.cjs` 验证委托来源，再用 `tests/flows.test.cjs` 的直连传输及 `ocFixture` 验证实际请求体、提示和房间 ID。两个房间并行时，只有引用失效偏好的那个需要断开。让唯一偏好词分别出现在旧答复、引导、委托和修复交接中，忘记后执行压缩、恢复、按号读、分叉、重开和工具续问。自动请求不带该词，旧房间无新提示。对照组验证本地历史仍可见、用户重输同词正常发送、无关记忆修改不打断合法请求、有效房间正常续接。
