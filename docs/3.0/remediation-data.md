# R1 与 R4　附件归属、写入回执和增量存储

[改进方案](remediation.md) · [持久化目标](persistence.md) · [验收用例](acceptance.md) · [3.0.0 交付范围](release.md)

基线为 `c329418`。以下 D1–D6 是拟议提交。JS 文件位于 `plugin/src/`，TS 文件位于 `plugin/core/`。D1 可以先合并，D2 提供 R2 和计费请求共用的事务接口。R2 必须一起交付下文的任务迁移。D4–D6 才切换剩余存储和历史查询。

## R1　由发布记录确定附件

### D1　统一复用、找回和清理的判定

用 `tests/revisions.test.cjs` 的合成夹具，在父条目下放一份同名 PDF，库内无任务。现有 `S.translationEstimate` 报 0 次请求，`S.startStudy` 直接返回该附件，`edition` 为空。再放一份异名同内容的 PDF，给 `S.findImported` 传空的 `known` 清单，仍返回同名的第一份。原因是 `translation.js:149–151` 按标题提前返回，绕过了后面的多候选检查。

**改动位置**

1. 在 `revisions.js` 从 `preferred`、`attachment` 提取异步 `resolveDelivery(parent, revision, publication)`，复用 `translation.js` 的 `attachmentDigest`。返回 `{kind:"verified", pdf, proof}`、`{kind:"absent"}`、`{kind:"ambiguous", keys}` 或 `{kind:"unavailable", reason}`。普通复用先按文库、父键、已解析的 arXiv 版本或本地来源键与输入摘要、模式、主文件及 OCR 选采用版，再核对该版本的发布记录。保持源任务优先于复用快照。历史阅读仍按指定键和版本打开。
2. 删除 `translation.js` 的 `lookup`、`S.translatePaper` 中按标题和全会话反查的回退、`S.publishEdition` 两处同名拦截及 `revision.result` 直接成功的分支。预估和实际执行走同一验证函数。只有已验证复用才据此报零调用。同名无关文件保持原样，按正常请求翻译，展示标题可附版本号。已发布但暂时无法读取时提示同步或打开本地版本，避免自动重译。明确重新翻译仍创建新版本。
3. 将 `revisions.publish`、`restoreAdopted` 的现有附件分支接入同一校验，调用方改用 `await`。保留 `withTranslationParent` 串行写入。旧版有键无摘要的记录可人工打开，有该版私有 PDF 时可比较两份内容并补摘要。禁止拿共享的 `chinese.pdf` 补旧版。

调整 `candidates` 的顺序，先选版本再找附件。保留有发布键但尚未同步的采用版，返回 `unavailable`，不回落到旧版或新付费翻译。只有同名且没有关联记录才当作无关文件。启动装载旧记录时建一次按文库、父键和来源分组的内存索引，发布、采用和删除时增量更新，D6 改为 SQL 查询。预估只核对命中的一个文件，同一批预估共享按附件键、大小和修改时间缓存的摘要。真正复用和清理前重验。只有未决且无结果键的恢复才枚举新增附件。

| 证据 | 处理 |
|---|---|
| 有明确的发布结果键 | 按文库和键取活跃 PDF，核对父条目、版本、摘要。改名仍可用。键已移除或内容变更时保留原记录，不借别的键替代。显式重新入库从该版校验过的文件发起新操作。 |
| 发布中断，无结果键，有发布前清单 | 排除清单内的键和原稿，遍历目标父项下**全部**新增 PDF，按摘要收集命中。唯一命中自动补回执，标为 `reconciled`。两份命中时列键和打开入口，选定后复核，只补回执。 |
| 无法完整枚举、缺少清单或有新增候选读不到 | 保持待核对，恢复同步后再查。不能把读取失败算成零命中。 |
| 清单完整且零命中 | 启动只更新可继续状态。用户继续原发布时复查，确认未写入后才从原版本继续。新任务首次发布直接执行。 |

**清理的权限更窄。** `deletion.js:attachment/resources/erase` 删除 `title.startsWith` 条件和裸 `info.result` 授权。按每个历史版本查发布回执。仅直接导入返回过键的译文、目标仍一致且摘要相同、为存储型附件、非来源且无其他引用，才进入原有的可选清理项。旧记录不能证明创建来源、找回的候选、仅复用的任务都不能授予删除权。默认不勾选。打开对话框时只查回执和引用，勾选后在 `trashTx` 前异步验内容，再复核目标和共享关系。保留 `unshared` 对归档、分叉、迁移目标和缓存的保护，补待恢复意图的引用。检查失败只跳过该附件并显示原因。

### D2　提交意图后执行外部动作

在 `sqlite.ts:openJournal` 给现有私库增加独立表，避免被 `Records.save` 的快照差集清掉。复用 `store.js:flush` 的单写队列，抽出 `S.store.commit(changes)` 立即排队并等待提交。把原 `Tables.commit` 的 SQL 循环提为事务内函数，允许同次提交写业务行、事件和回执。事务内禁止再排队等待自己。新增 `intents.ts`，经 `index.ts` 导出，由 `store.init` 装配。

```sql
CREATE TABLE IF NOT EXISTS operations (
  id TEXT PRIMARY KEY, inputDigest TEXT NOT NULL, receipt TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY, body TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS intents (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, owner TEXT NOT NULL,
  inputDigest TEXT NOT NULL, payload TEXT NOT NULL, receipt TEXT
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS intents_pending ON intents(kind) WHERE receipt IS NULL;
```

```ts
type Owner = { sessionId?: string, taskId?: string, runId?: string, attemptId?: string, phaseId?: string, purpose?: string }
type Intent = { id: string, kind: string, owner: Owner, inputDigest: string, payload: object }
interface Intents {
  begin(i: Intent): Promise<{state:"started" | "pending", intent:Intent}
                         | {state:"done", receipt:Receipt}>
  finish(id: string, receipt: Receipt, changes?: Changes): Promise<Receipt>
  pending(kind?: string): Promise<Intent[]>
}
```

`Changes` 是按主键的写入和删除集合，`Receipt` 按操作种类保存结果。示例中的对象列用 JSON 编码。把下面的逻辑键放入独立的 `operations`、`calls` 表，避免旧快照差集删除。局部操作的受理回执用 `operation/<id>`，一次外部动作有独立 ID。发布 ID 绑定原发布请求与版本，自动、手动和批次恢复沿用同一 ID。批量操作按提案、行和动作区分，撤销引用原回执。模型用 `callId`，归属取发起时的会话与轮次，载荷仅存请求引用和核对信息。OpenCode 返回的排队 ID 可用 `commit` 更新 `call/<id>`。不记录密钥或完整请求体。

- `begin` 在队列事务内按 ID 读，首次插入，提交后才返回 `started`。相同 ID 对比种类、归属和业务输入摘要，冲突报错。重入返回已存内容，不能用新读到的附件清单覆盖首次清单。只有 `started` 直接发起调用。保留 `operations.ts:Operations.run` 合并本进程并发。
- `pending` 先按种类核对外部结果。仍在执行时等待原调用。重启后能证明未发生且仍获授权时，串行继续原步骤。未知费用不自动重发，主动重试使用新调用 ID。无需让用户逐项确认可确定的结果。
- `finish` 在一个事务内先读原回执。已有结果直接返回，否则执行 `UPDATE intents SET receipt=:receipt WHERE id=:id AND receipt IS NULL` 并提交同组业务变更。找不到意图则报错。成功后才更新内存及通知。已取消轮次的迟到结果仅落回执与实际费用。事务失败后保留原意图供核对，禁止重跑外部动作。宿主事务、网络和文件读取均在私库事务之外。

### D3　让各宿主入口接入回执

| 切入点 | 在现有写入两侧增补的内容 |
|---|---|
| `translation.js:S.publishEdition`、`revisions.js:publish/published`、`batches.js:recover` | 导入前保存文库、父键、版本、输出摘要、原附件键清单。导入后写实际键、摘要、`proof=imported` 和版本关联。启动从 `intents.pending` 查，兼容旧任务顶层和各版 `publication`，覆盖非批次任务。R2 前通过原任务入口投影已提交的回执，重启可重建。切换时删除批次直接设 `row.state="done"` 的恢复分支，由 R2 的 `transition` 产生同批任务与事件变更。修复未完时发布草稿仍保留修复检查点。 |
| `changes.js:decideChange/commit/recover`、`research-notes.js:decide` | 保存原提案归属、目标键、修改前版本、预期差异和所需逆操作。新笔记保存原有子笔记的键清单和期望内容摘要。写后保存键与实际版本，分节编辑把 `journal()[slot]` 变化同批提交。旧 `noteReceipts` 仅作导入来源。删除仅新建成功后才尝试写撤销记录的分支。 |
| `anchors.js:writeMark/eraseMark`、`study.js`、`migration-marks.js:apply`、`migration-notes.js:apply/undo` | 将已有 `generateObjectKey()` 提至批注意图生成时，恢复按键和内容查找。迁移副本核对源、目标及重定向后的引用，图片使用内容引用。逐项保留写后版本，`own`、`written` 只作运行时缓存。 |
| `catalog.js:createFolder/commitItem`、`library.js:importRecord`、`deletion.js:erase` | 分类创建、逐条成员变化、题录、原文附件、移入回收站分别记结果。已有成员记为未改动，撤销只作用于本次新增项。原文附件复用 D1 对账逻辑，类型与译文分开。部分成功时只续未完成项。 |

保留已有预览、授权、编辑器检测和业务校验。恢复时若目标符合预期就补结果，仍是原状才允许续写，其他状态保留手改。无法证明归属的同内容新建对象只关联，不开放撤销。撤销须匹配原归属和写后版本，历史镜像无写权限。旧记录没有逆操作时沿用原撤销范围。

## R4　从整库比较切换到按键读写

现有 `store.js:snapshot → records.ts:encode → Records.save` 在普通保存时构造所有行。用 `tests/records.test.cjs` 的双会话夹具给第二个会话消息加可枚举 getter，只改第一个会话标题，实测只写一行却访问了该 getter。另加一条孤立计划，首次导入有提示，第二次打开提示消失。两项都需覆盖。

### 随 R2 交付的最小迁移

保留 `scholar-v3.sqlite` 路径。由 `Records.open` 先读 `manifest`，区分 JSON 的 `version:1` 和私库的 `schema:3`。已有库优先，禁止用陈旧 JSON 回填新库。R2 在同一事务中建独立的任务、计划、轮次、尝试、事件和版本表，改写旧消息行，更新 `manifest.schema=4`。任务主键为全局 `taskId`，消息仅保留 `taskRef={taskId,revisionId?,readOnly?}`。原 `edition` 映射到 `revisionId`，采用指针单列。任务生命周期脱离会话。保留旧版读取器用于升级。

迁移先遍历所有原任务，保存 `(session.id, study.id) → taskId`，唯一 ID 沿用，重复独立任务另分配。再按 `forkOwner`、历史版本和镜像来源解析只读引用，重写批次成员、依赖和费用归属。无法定位的历史保留可读内容并列入异常。同步移除 `snapshot` 按消息引用过滤计划和 `encode/decode` 内嵌任务的逻辑。过渡期快照只管理尚在 `records` 内的旧数据，绝不差集删除新表。下面的对账和回滚约定从此提交开始生效。

### D4　对账通过后切换剩余数据

在 `records.ts` 分离仅升级时调用的 `importLegacy` 与 `verifyImport`。在 `store.init` 的 `normalizeLoaded`、计划过滤及 `S.plans.recover` 之前盘点来源。新安装直接建目标库，旧 JSON 和 schema 3 顺序执行同一套映射。schema 4 只转换剩余数据，保留任务和未结束意图。目标 schema 5 的 `manifest` 仅存版本、旧文件摘要和导入报告引用，移除每次都变动的全量子键列表。

- 以源摘要和版本记录导入批号。SQLite 升级用同一连接事务读取原表、写目标表并回查。旧 JSON 首次导入保留提交前再验摘要。简单升级失败回滚，重开按原来源重做。大库若需分批，在独立暂存表按项目记游标，完成核对前禁止切换活动版本。
- 按来源逐类核对原数、导入数、合并映射数及异常数。核查消息次序和正文摘要、草稿、任务引用、事件序号、版本与采用指针、发布摘要、订阅游标、研究记录、用量及远端绑定。会话合计与任务分桶分别核对，旧合计不能与调用明细重复累加。旧版缺少的调用、摘要和费用拆分留空。
- 缺行、外键悬空或未解释差额导致回滚。孤立计划、旧版非法阶段、无法绑定的副本可保存在隔离记录中，按来源键列原因，不能静默 `continue`。报告和版本原子提交，重启仍可从 `migrationNotice` 查看。升级期间不启动模型、下载或 Zotero 写入。回退 3.0.0 须先停写并恢复升级前私库备份，保留新库供导出。旧插件不识别新 schema。

**回退后逐项对账。** 导入时保存 `(kind, sourceKey, targetId, sourceDigest, targetDigest)`。两侧各自对规范化后的业务字段取摘要，忽略运行时状态。以会话、草稿、任务、版本、订阅等为单位。没有稳定消息 ID 的旧会话把有序消息列表作为一个比较单位，避免插入一行使后续消息全部错位。

再次升级时若旧 JSON 文件摘要变化，按映射和当前两侧键的并集比较，以缺失表示新增或删除。列出仅旧版变更、仅新版变更、两边改成相同内容、两边冲突（含一边删除另一边修改）。两边都变时用共同字段判断是否一致，不能映射的字段单列。未变和一致项自动略过。设置页按项目列出对象名、来源键、差异类型和导出入口。继续使用新库，保留旧文件，不自动覆盖或重放外部操作。既有 3.0 库只有文件摘要，若旧文件仍匹配可据它补建来源基线，并按旧版转换规则推导对应目标基线。无法还原初次导入状态的对象只展示当前差异并标明“来源不明”，不拿当前新库充当历史基线。

### D5　只编码变化的行

`store.js` 将无参数 `touch()` 分批替换为显式标记，如 `touchMessage(sessionId,seq)`、`touchSession(id)`、`touchResearch(kind,id)`。保留已有 `touchDraft` 的调用方式。同步修改 `controller.js:persist`、`plans.js`、`usage.js` 和研究工具的写入点。新建、删除、移动和分叉把关联变化放进同组 `Changes`。修订任务或追加事件不重写历史消息。事件与轮次按行追加，研究数据按规则、证据表或记忆项分别存储。

`flush` 仍合并 300 ms 内的普通编辑。排到队首时交换待写集合，按键读取并编码该批的最新值，再等待 I/O。失败把键放回，保留期间产生的更新或删除。必须即时提交的 `commit` 和 `finish` 返回原错误，未提交的业务结果不能通过下一次普通刷新单独落盘。相同实体只保留一个写入入口。新建 composer 和父引用一次提交。关停沿用 `bootstrap.js` 的阻塞器，排空队列再关闭。切完调用方后删除全局 `dirty`、全量基线 Map、运行时 `save(snapshot())` 和单独的 `Records.drafts` 快速分支。

### D6　分页到调用方

在 `sqlite.ts` 将绑定参数扩为字符串和数值。以下为 D4 建表及 D6 查询的关键 SQL，首屏省略游标条件。以独立的数值序号排序，历史 JSON 键的字典序不能用于翻页。

```sql
CREATE TABLE messages (
  sessionId TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL,
  PRIMARY KEY(sessionId,seq)
) WITHOUT ROWID;
CREATE INDEX sessions_recent ON sessions(projectId,updatedAt DESC,id DESC);
CREATE UNIQUE INDEX events_order ON events(taskId,seq);
CREATE INDEX deliveries_key ON deliveries(libraryId,parentKey,attachmentKey);

SELECT seq,body FROM messages WHERE sessionId=:session AND seq<:before
ORDER BY seq DESC LIMIT :size;
SELECT seq,body FROM events WHERE taskId=:task AND seq>:since
ORDER BY seq LIMIT :size;
SELECT id,updatedAt,title FROM sessions WHERE projectId=:project
AND (updatedAt,id)<(:time,:id) ORDER BY updatedAt DESC,id DESC LIMIT :size;
```

- `Records.open` 读版本、恢复所需任务和未结意图。会话列表与当前消息按需读。`ui.js` 每次取最近 50 条，反转为正序，向上滚动取更早页。序号单调分配，删除留空，重试定位原消息，交互携带稳定标识。切会话后丢弃旧页响应。事件保留 `readEvents` 的 `next/latest` 语义。
- `controller.js:history/send` 与 `memory.js:transcript` 从存储独立取本轮所需历史，按上下文边界和预算继续翻页，保留跨页引导及记忆撤销过滤。界面滚动不改变模型输入。`task-hub.js`、`templates.js`、`plan-tools.js`、`revisions.js:candidates`、`changes.js:ownerOf` 和 `deletion.js:unshared` 改查任务、归属及引用索引，包含未加载的分叉和归档。列摘要由 `columns.js` 按受影响项目刷新。移除正常启动的 `SELECT key,value FROM records` 和运行期全会话扫描。

## 回归入口

以下用例追加到现有测试文件。前述夹具复现只验证现状，改造后执行下列断言。宿主测试传入隔离安装目录和合成 PDF。

| 提交 | 注入与断言 |
|---|---|
| D1 | `revisions.test.cjs` 放无回执同名件、未同步的采用版、已改名有回执件，分别断言不误复用、不重译、有效版零调用。`publish-retry.test.cjs` 让两份新增 PDF 摘要相同且只有一个同名，互换顺序仍需选择，零导入。去掉对随机标题后缀的硬编码。`deletion.test.cjs` 为可删项补直接导入回执，验证同名前缀、复用件、手改、对话框打开后新增引用均不进回收站。 |
| D2–D3 | `records.test.cjs` 并发 begin 两次，首写失败时宿主调用为零。宿主提交后断开、finish 回滚再重开，仅补一次结果与事件。`batches.test.cjs` 取消后找回不推进任务。`changes`、`research-notes`、`migration-*`、`catalog` 测部分成功、重试、撤销和手改冲突。 |
| R2、D4 | `records.test.cjs` 从 JSON、冻结的 schema 3 行和 schema 4 各导两次。覆盖同 ID 不同来源、分叉、无主计划、缺行、旧 JSON 分歧、核对后提交前退出。失败源不变，成功后第二次零新增，报告可重开。回退后只在旧版改草稿、只在新版增会话、两边改同一订阅，断言三类差异各一条且新库未被覆盖。 |
| D5–D6 | 用 getter 阻止读取无关会话。草稿、标题、单消息、事件分别检查编码次数与实际 SQL 键。事务中途编辑并使前批失败，重开只见最新值。放 121 条消息、相同时间的会话及跨页撤销，断言 50/50/21、无重漏、模型上下文不随滚动变化。扩展 `core-host.js` 在真实 SQLite 检查查询计划、回滚重开和 50 次落盘耗时。 |

```sh
npm run typecheck
node --test tests/{revisions,publish-retry,deletion,batches,records,store,changes,research-notes,migration-agent,migration-notes,migration-marks,catalog-undo,catalog-safety}.test.cjs
npm test
npm run build
SCHOLAR_TEST_CORE=1 /usr/bin/python3 -B tests/host-smoke.py "$ZOTERO_DIR" "$SAMPLE_PDF"
```
