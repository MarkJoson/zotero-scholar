# 3.0 独立复审后的改进计划

2026-12-21 · 审查基线 `c329418` · [3.0.5 集成与验收](3.0.5.md) · [原始目标](architecture.md) · [历史交付](release.md) · [验收矩阵](acceptance.md)

**先让同一件事只执行一次、只在一个地方记结果。** 3.0.0 已集成 M0–M9 的部分能力，独立复审仍能复现误认附件、重复计费请求、假完成和恢复死锁。下文保留当时的施工方案与中间构建记录。实际实现及与原计划的差异见[本轮结果](3.0.5.md)。

## 3.0.1-dev.2 实现与验证

| 范围 | 中断后如何处理 | 可复验场景 |
|---|---|---|
| 全文翻译 | `translator.js` 先缓存还原公式后的译文或已接受的 PDF 行，再写模型回执。`translation-calls.ts` 按任务、请求范围和缺失段落核对。普通续译先做其他段落，只有明确重试才重发结果未知的片段 | `intent-journal.test.cjs` 模拟缓存已写、回执提交失败，恢复时零请求。断线后只重试缺段。补齐后清除重试提示，仍保留未知用量 |
| OpenCode | 启动时只读本地记录。下次正常连接托管服务时按远端会话和消息编号查找已完成的回答，恢复到原会话并按原运行记录用量。查不到时保留未知状态，不重发提示词 | `oc-recovery.test.cjs` 覆盖并发连接、回执丢失、结果不完整和恢复中途删除任务 |
| 批注和文库 | `anchors.js` 与 `catalog.js` 在写入前记录目标，重启时核对批注、标签和分类归属。撤销只处理已核实的改动 | `mark-receipts.test.cjs`、`choice-cards.test.cjs` 覆盖部分写入、重启和手动编辑 |
| 清理和阅读器 | `deletion.js` 标出共享资源，启动核对只确认已经移入回收站的附件。`controller.js` 在没有文库选择时从阅读器取当前论文和附件 | `deletion.test.cjs` 覆盖共享保护和回收站操作中断。`flows.test.cjs` 从发送消息验证翻译和旁注工具的目标 |

本地验收通过 TypeScript 类型检查、528 个 Node 用例和 93 个 Python 用例。隔离文库使用 Zotero 10.0.11 和托管 OpenCode 2.6.4，模型服务由本机测试程序模拟。宿主验证覆盖工具委托、SQLite 落盘、附件跨重启恢复、侧栏和插件启停。断线找回用受控响应验证，未核对外部服务账单。

**剩余工作**　文件缓存和 SQLite 仍分两步提交，缓存本身写入失败时可能需要补译。笔记正文写入和 arXiv 题录导入尚未统一记录回执。题录可能早于受理创建，任务提交失败时不会撤销已有条目。R2–R5 仍待实施。

## 3.0.1-dev.1 实现与验证

| 范围 | 已接入的生产路径 | 可复验场景 |
|---|---|---|
| 附件 | `revisions.js` 按父条目、附件键和文件摘要核对译稿。`translation.js` 保存发布前清单，`batches.js` 重启时核对单篇和批次。`deletion.js` 只清理有直接导入凭证、内容未改且未共享的译文 | `research-host.js` 保留同名手工 PDF，发布并重启后找回译稿。`publish-retry.test.cjs` 覆盖导入中断、遗漏回执和候选冲突 |
| 用户和工具提交 | `operations.ts` 绑定实际目标及参数。`store.acceptOperation` 同时保存受理回执与任务，成功后才派发。新翻译线程随任务一起提交 | `margin-agent.test.cjs` 交错提交 A、B、A。`translation-stages.test.cjs` 验证回滚和焦点。`intent-journal.test.cjs` 模拟写盘失败、重开和重传 |
| 调用与用量 | 在现有 SQLite 库增加 `operations` 和 `intents`。调用记录直接保存输入摘要、归属、必要的请求标识及回执，不另建 `calls` 表。用量悬浮提示区分未上报与结果未知 | `core-host.js` 用第二个连接读取发送前的记录。`intent-journal.test.cjs` 同时挂起 16 个请求，模拟断流及部分 OpenCode 步骤完成后断线 |
| 记忆 | `memory.js` 按来源版本过滤可续接的内容。实际发送前及工具调用间重新核对，失效时解除受影响的远端绑定，保留本地历史 | `memory.test.cjs`、`flows.test.cjs`、`reader-delegation.test.cjs` 覆盖遗忘、分叉、委托和并行房间 |

## 实施顺序

每项提交用生产入口写一组失败用例和一组正常通行用例，再切换调用方、移除旧判断。跨模块变更可以分提交评审，但新旧写入方在同一切换点交接。

| 顺序 | 先做的代码变更 | 可观察结果 | 具体施工单 |
|---|---|---|---|
| R1a 用户文件 | 先改 `translation.js` 的估算、复用和恢复，以及 `deletion.js` 的候选与删除。把“找到 PDF”和“有权清理”分成两个判断 | 同名手工 PDF 不会被认领。已有可靠回执的译文继续零请求复用 | [数据 D1](remediation-data.md) |
| R1b 请求与副作用 | 先接入 D2 的 SQLite 提交，再接模型与 D3 的 Zotero 写入。并行修正操作去重、记忆重建。按一次用户提交、一次模型调用、一次宿主写入区分编号 | 旁注 A、B、重传 A 不丢 B、不重复 A。工具间忘记偏好立即生效。实际执行前已留可核对记录 | [操作与模型](remediation-operations.md) · [数据 D2–D3](remediation-data.md) |
| R2 独立任务 | 升级旧任务及消息引用，再换掉 `TaskBook.bind`、删除会话补建逻辑和按消息扫描的任务列表。将 D4 的迁移对账随首次结构升级交付 | 无会话时仍能打开项目任务。两个链接读到同一任务，各自保留当时版本 | [任务与执行](remediation-tasks.md) · [迁移](remediation-data.md) |
| R3 执行 | 先接管计划和交付判断，再按同一执行记录调度、展示与恢复。先在单篇翻译切换，再让批次直接引用子任务 | AMAGO 只看报告不会生成 V2。暂停后同篇五个等待者不会锁死，取消再重试两处状态一致 | [任务与执行](remediation-tasks.md) |
| R4 数据访问 | 接入剩余增量写入与分页，退掉普通路径的全库编码和启动全表读取。验证旧 JSON、现有 SQLite、升级中断及回退 | 一条消息、一次草稿、一次新事件各自只影响对应记录和必要索引。能列出遗漏对象 | [数据 D4–D6](remediation-data.md) |
| R5 旧模块退场 | 按下表拆掉 UI、业务和宿主之间的反向调用，最后切换打包入口 | 新核心可在无窗口环境运行。打包物移除旧编排，真实宿主回放仍能通过 | [退场清单](#retire) |

R1 以现有 schema 3 为基础，新增独立意图表。O1 与 D1 可并行，O2、O3 和 D3 依赖 D2，O4 的发送前核对接在 O3。R1 可独立交付。R2 起涉及数据格式变化，先在复制的配置上升级。退出宿主后保留升级前数据库及其 WAL、SHM 和旧 JSON，回退时用匹配的插件与快照。回退不撤销已写入的 Zotero 条目、附件或已发生的费用。旧版不得打开新格式后重建空库。

## 统一本轮的接口

| 调用者 | 只需知道 | 模块内部负责 |
|---|---|---|
| 表单、斜杠命令、Agent 工具、到期规则 | `operations.submit(input)` 返回受理编号与任务或结果引用 | 固定实际目标和参数、处理同编号重传、发起操作。只有写入和需要恢复的操作留持久回执 |
| 对话、任务栏、队列、导出 | `tasks.get(taskId)`、`tasks.list(projectId, filter?)`、`tasks.observe(taskId, afterSeq, listener)` | 读取快照和后续事件。取消订阅不取消运行。读取不存在的对象返回未找到，不创建计划 |
| 执行器 | `taskId`、`runId`、`attemptId` 标明这次结果属于谁 | 任务模块一次提交阶段结果、状态与事件。批次和会话都不复制运行状态 |
| 模型传输、宿主写入 | `intents.begin(...)`、`finish(...)`、`pending(...)` | 只在跨系统调用前持久记录必要事实。不得把 SQLite 事务开到网络响应或用户确认之后 |

`requestId` 标识一次用户或工具提交，`callId` 标识一次实际模型请求。重传不生成新任务。一次翻译有多个合法的付费调用，不能按用户请求号把它们合并。用户明确重做时创建新请求，只有需要重新执行的阶段申请新调用。普通查询、滚动、打开文件和输入草稿不走付费意图记录。

## 哪些情况不要拦

| 情境 | 默认处理 | 何时才需要用户 |
|---|---|---|
| 已指定 arXiv 版本、目录和翻译方式 | 表单直达提交，新翻译开新会话。命中源码缓存不联网，不额外下载英文 PDF，不调用模型理解按钮 | 确实有多个无法区分的主文件或目标已消失时，在原对话列出选择 |
| PDF 手工同名，缺少交付凭据 | 从自动复用和清理候选排除。继续翻译或清理其他已勾选且归属明确的项目 | 恢复一笔未决发布且有多个合理候选时，只暂停这笔挂载，先允许打开本地成果 |
| 页数变化、轻微溢出、数字差异、术语保留 | 报告可展开，默认不补译、不追加模型请求。使用已有 `repair-policy.js` 处理可读性问题，避免增加评分模型 | 无有效产物、缺必要配置或当前明确修改确实无法继续时，提供对应动作 |
| 已有 V1，要求检查第 4 页 | 只读报告可完成检查，不要求改动文件。要求修订时若仅查看报告，显示“V1 可读 · 本轮未修改”，可接着对话 | 用户要求的操作有歧义才问。允许继续使用 V1，不能把检查回执记成修订完成 |
| 用量未上报或断线 | 已有有效结果可继续，用量单列未知。能查回原结果就直接恢复 | 结果不可核实时，仅对可能重复计费或重复写入的那一步给出重试选择 |
| 读取论文、日志、目录、诊断与工具结果 | 在已有资料范围内直接读取，显示实际工具名、参数和公开输出。不额外弹窗、不让模型验证自己 | 保留已约定的宿主命令逐次授权、笔记与批注采用、可选附件清理。隔离工程中的常规修复沿用任务设置 |

界面动作按实际结果呈现。比如修复失败时保留“打开 V1”“继续修复”和对话输入，不要求用户先新建任务。对模型请求、工具开始、阶段结果和公开进度使用真实事件。没有进度事件时显示当前在等待哪次调用，不从回答关键词编造执行过程。

<a id="retire"></a>
## R5 旧模块退场清单

下列改动在对应路径切换时就开始，R5 负责最后核销。现有 JS 位置均相对 `plugin/src/`。TS 初期沿用 `plugin/core/` 的平铺目录，避免让当前打包检查和测试加载器在中间提交失效。

| 提交 | 具体改动与删除项 | 验收入口 |
|---|---|---|
| E1 对话与事件 | 将 `controller.js:send/history/running` 中的会话调度交给 `conversation.ts`，沿用操作组的上下文构造和 `agent-turn.js:run` 的在途工具收尾。将 `events.js:recorder` 从直接改消息、查计划、调用 `refreshStudySessions` 改为把脱敏事件写给发起轮次。普通问答按会话与消息归属，任务事件按任务归属。删除业务层 `redraw()` 广播 | `guidance`、`events`、`agent-runtime`、`timeline-ui` 测试。两窗口同时看一个任务，关闭一个，另一个只收到一份结果 |
| E2 视图与入口 | `controller.js:connect`、`task-hub.js:rows`、`task-dock.js:displayLog/render`、`study-ui.js:sync` 只读快照和游标，销毁时解绑。把 `batches.js:mount` 迁出为队列视图，删去其业务状态推导。`arxiv-card.js:submit`、`choice-cards.js:run` 和 `translation-agent.js:launch` 用同一操作映射，去掉表单持有的执行控制器和重复建会话逻辑 | `arxiv-card`、`choice-cards`、`task-dock`、`task-hub`、`registry`。通过按钮与工具分别发起，每次只新建一个翻译会话。折叠、换标签、改显示语言不改变状态 |
| E3 翻译与成果 | 从 `translation.js` 迁出 `translationDirectory` 到工程文件适配器，供 `arxiv.js`、`pdf-source.js`、`project.js` 共用。把 `translationEstimate` 和 `translator.js:capacity` 的缓存判定交给同一个估算函数。分开 `revisions.js` 的版本选择、附件发布和 `revisionUI`。退掉 `translation-stages.js:create/changed` 对消息的写入，保留 `save/load` 的工程读写。将 `translation-agent.js:saveEdition/loadEdition` 移到该适配器，避免修复工具反向依赖对话入口 | `revisions`、`publish-retry`、`translation-stages`、`repair`、`translator-adversarial`。比较预估和实际调用，验证指定版本、主文件、双栏修复和旧稿回看 |
| E4 研究与宿主 | 把 `watch.js:due/check/compare` 的调度从首个窗口移到插件实例，`mount` 只订阅。将 `host.js:addWindow/removeWindow` 中的业务启动移至启动装配，保留 Reader 事件注册与卸载。将 `lab.js`、`focus.js`、`evidence.js` 的写入切到按项目记录的变更。现有依赖窗口的能力由宿主适配器在执行时取可用窗口，不把失效的窗口存入任务 | `watch`、`evidence`、`focus`、`reader-tools`、`research-host.js`。关闭右栏和首窗口后继续，双窗口仅触发一次订阅。确实需要阅读器选区时返回缺少选区 |
| E5 配置与流式传输 | 提取 `settings.js:endpoint/ocProvider` 为纯协议配置，`config/indexModels` 接偏好、凭据与网络适配器，`el/dialog/alert` 移入控件模块。让 `models.js`、`managed.js`、`runtime.js` 接收配置和回调，移除对设置视图的回调依赖。保留托管运行时缓存与模型测试，直连和全文翻译路由仍独立 | `model-test`、`credentials`、`local-only`、`agents`。不开设置页也可初始化、选择模型和调用。切换通道不修改既有计费归属 |
| E6 无调用路径 | 移除仅被测试引用的 `study.js:S.suspectTranslation` 与 `plugin/latex.py:is_blocking`，把 `tests/study.test.cjs`、`tests/latex_test.py` 的有价值样例放到实际翻译回填和修复策略上。保留 `plan-graph.ts:schedule`，按 R3 供实际执行循环调用，将依赖顺序测试扩展到真实执行入口。保留旧格式读取、宿主回调和按名注册工具 | 生产路径对数字差异仅提示，保留可读稿。实际含依赖的自定义计划只运行已就绪步骤。对照工具注册清单和安装包入口后再删文件 |
| E7 装配与打包 | 见下文，旧脚本从启动清单和安装包同步退出。删除已经失去生产调用方的兼容转发 | `tests/registry.test.cjs`、`tests/core.cjs`、独立 XPI 生命周期、研究与交互走查 |

### E7 的切换顺序

1. 先让 `tests/core.cjs` 从与构建相同的 `plugin/core/index.ts` 加载导出，替换遍历全部 TS 文件后合并导出的行为。现有依赖内部导出的测试转到实际公共调用方。测试加载和生产构建均按入口解析相对路径，覆盖嵌套目录。
2. `packaging/core.cjs` 当前要求所有模块与入口同目录。改成从入口解析项目内的静态相对导入，以解析后的真实文件检查越界和循环。保留纯核心不能读宿主全局的约束。按 [依赖方向](architecture.md) 迁入子目录时，同时调整 `tsconfig.json` 和测试加载器。宿主适配器由装配入口注入，只在适配器使用 Zotero 和 DOM。
3. `plugin/bootstrap.js` 管生命周期，实例创建由装配入口负责。过渡期 `packaging/build.py` 仍按实际启动清单打包。先将当前附加到 `src/translation.js` 的 LaTeX、发布 worker 和附加到 `src/bridge.js` 的 relay 移到打包生成的私有资源模块，再移除对应脚本。同步修改 `registry.test.cjs` 对 `host.js` 最后加载的假设。保留 SQLite 关停阻塞器、启动过程中关停和重载用例。
4. 旧业务迁移完成后，删除 `build.py` 从 `for (let name of ...)` 正则推导脚本的逻辑及全局 `Scholar.core` 注入，改用显式装配入口一次打包。宿主生命周期函数继续由 bootstrap 暴露。保留经过验证的 Python 工程和实际宿主适配器。检查最终 XPI 的实际内容和打开、停用、重启行为。

### 如何证明旧代码已经退出

在 [原依赖扫描](reproduction.md#graphcjs) 的快照列表中加入 `c329418` 和候选提交，分别导出相应的 `plugin` 再运行。基线为 67 个旧 JS 文件、18,650 行、382 条边、45 对双向依赖，最大循环群 49 个模块。`controller.js` 占 11 对，`tasks.js` 8 对，`batches.js` 7 对。各文件参与的对有重叠。脚本只识别部分全局访问，不能衡量 TS 及动态注册。

按提交记录已删除的双向边、原写入方、现写入方、仍保留的适配器和对应生产测试。重点搜 `message.study`、`Object.defineProperty(receipt`、`S.store.touch` 及其可选链写法、`S.refreshStudySessions`、中文状态比较。逐处区分旧数据读取、显示文案和业务判断。最终确认没有 UI 或旧消息直接写任务、没有旧五阶段执行器、没有按会话重建任务的生产路径。行数和依赖数量用于定位，不能通过合并文件、改全局别名或减少测试来达标。

## 最终复验

先跑 `npm run typecheck`、`node packaging/core.cjs`、`npm test`、`python3 -B -m unittest discover -s tests -p '*_test.py'` 和 `npm run build`。再按[宿主复验入口](release.md#复验入口)在隔离配置执行 V01–V14 对应场景。保留实际请求计数、写入前后对象、重启后的事件和新旧附件键。使用录制响应与合成数据，不因一次重试重新下载论文或消耗真实额度。

最终走一次 AMAGO 主流程。指定分类提交，关闭右栏，V1 可读后请求只改第 4 页。先回放只查报告，再回放实际修改。暂停、重启、继续，确认 V2 可以采用，V1 批注仍在。删除所有相关会话后从项目找回任务。另用 2401.16889v2 检查源码缓存、16 并发上限、表格和公式保留、图片与编号诊断。模拟通过、宿主通过、未验证的线上通道分别记录。失败时留下用例和入口，不能用“已接入”替代验收结果。
