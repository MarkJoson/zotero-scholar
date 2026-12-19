# 模块设计 · 一个问题怎样变成可核验的操作

[重构总览](README.md) · [分工与交付](delivery.md) · [工具契约](research-tools.md) · [传输验证](protocol.md)

## 1. 运行位置与依赖

从已运行的 XPI 开始分段替换。保留同一个插件 ID。计划用 TypeScript 定义新模块与跨进程数据，构建产出 Zotero 能加载的 JS，旧 JS 经窄接口逐步接入。先验证可复现打包、禁用和热重载，再扩大转换范围。禁止让日常问答依赖 Python 或额外的系统 OpenCode。

~~~mermaid
flowchart TB
  UI["右栏、选区浮窗、任务列表"] --> RUN["Runs 执行与事件"]
  UI -->|"用户审阅"| WRITE["Changes 写入与回执"]
  RUN --> CTX["Scope 范围与外发"]
  RUN --> ENGINE["直连对话 / 托管 OpenCode"]
  ENGINE <-->|"OpenCode Client MCP"| RELAY["受控中继"]
  RELAY <-->|"进程管道"| TOOLS["Tools 工具分发"]
  TOOLS --> CTX
  TOOLS --> READ["Research 文库文件与检索"]
  READ --> EV["Evidence 版本与证据"]
  TOOLS -->|"仅提案"| WRITE
  TOOLS -->|"按次申请"| WORK["Workspace 主机操作"]
  READ --> HOST["Zotero 与 Better Notes 适配器"]
  WRITE --> HOST
  RUN --> JOB["Jobs 后台任务"]
  JOB --> TRAN["Translation 文档处理与编译"]
  JOB --> REPAIR["Repair 专用会话"]
  JOB -->|"产物待确认"| WRITE
  TRAN --> EV
~~~

图中箭头表示调用或传递数据。跨进程均传版本化值，不传活的 Zotero 对象、数据库连接或可执行回调。

- **Zotero 进程**持有项目、会话、当前执行、工具分发、证据登记、授权与写入记录。界面只提交意图和订阅快照。所有原生读写使用 Zotero 客户端接口。源码、原文与模型输出均按不可信数据处理。
- **托管 OpenCode**负责模型多步推理与工具往返。只加载 Scholar 注册且明确放行的能力。阅读与修复使用不同权限、工作目录和持久化空间。复用已校验运行时。首选由插件启动专用中继，经管道接入 OpenCode Client MCP。中继只传报文，无权判断文献范围。Python 用于验证；交付版本需校验程序摘要、固定目的地、限制报文大小并随父进程退出。具体握手、异常及回退见[协议](protocol.md)。
- **认证约束。** 进程每次启动生成随机凭据。管道中继接收本实例的认证头，向固定回环目的地握手，禁止重定向。中继有接触该实例凭据的能力，必须由插件校验后启动、约束输入和退出清理。凭据不可进入 URL、命令行、持久化日志或工具报文。实验用一次性配置文件引导临时测试插件，正式实现改为宿主直接经匿名管道传递，不落盘。
- **文档任务进程**按需启动，负责耗时的解析、OCR、翻译与编译。队列、预算、产物和阶段回执独立持久化。插件提交指定文件流和版本，不开放任意路径。插件离线时仅可在已授范围内继续计算，停在待导入。宿主命令由单独执行器按次启用，不借自动编译通道执行。

## 2. 目录与接口

下列路径是目标布局。先把依赖方向写入测试，再按交付切片建立目录。对外名称代表测试可用的同一接口。模块内部不为每个工具重复建一套层级。

| 目标目录 | 调用方要知道的接口 | 模块独占的行为与失败处理 |
|---|---|---|
| XPI / host | mount、observeSelection、resolve、navigate | 窗口、事件清理、原生对象生命周期和版本探测。DOM 或私有字段失效时恢复宿主原界面 |
| XPI / views | render(snapshot)、dispatch(intent) | 公共项目与论文右栏、浮窗、历史、工具时间线和差异。窗口关闭只取消订阅 |
| XPI / projects | open、branch、list、archive、export | 按库、父条目或多篇集合组织会话。改名、草稿、分支祖先和历史，远端会话映射受版本约束 |
| XPI / runs | start、observe(afterSeq)、cancel | 冻结请求，决定后端，限时限量，收敛事件和终态。后台归属不取决于当前标签 |
| XPI / scope | freeze、check、narrow | 当前库、问题范围、版本快照、仅本地设置及缩小范围时隔离历史 |
| XPI / providers | capabilities、submit、interrupt | 两种会话适配器，独立快译和全文路由。托管安装、鉴权、断连、模型能力探测均在此内。禁止工具不足时静默改后端 |
| XPI / tools | describe(context)、invoke(binding,call) | 工具目录、模式校验、调用者绑定、结果裁剪与重复请求处理。未知工具一律拒绝 |
| XPI / research | describeView、ls、grep、read | 提供当前位置、问题、论文和附加文件清单。将题录、正文、批注和笔记映射为虚拟文件。按需调用文档进程，返回覆盖情况和证据。联网检索单独授权 |
| XPI / evidence | issue、verify、locate | 文档哈希、锚点、短引文、来源映射、失效与返回位置。具备定位依据才生成链接 |
| XPI / changes | propose、review、apply、reconcile、undo | 仅前者对 Agent 可见。控制 Zotero 写入、并发冲突、预览和撤销，笔记编辑委托 Better Notes 适配器 |
| XPI / workspace | propose、executeOnce、inspectDiff | 指定项目目录、文件版本、命令审批和执行回执。拒绝自动修复、直连与跨项目复用 |
| XPI / storage | transact、snapshot、since | 专用本地记录和索引、读写事务、版本迁移、异常恢复。禁止把可变对象交给视图 |
| XPI / preferences | load、validate、save | 接入点、模型索引、用途绑定和策略版本。密钥只按端点提供给受信请求，禁止放入会话、工具结果或日志 |
| worker / jobs | submit、observe、pause、resume、cancel | 独占重型任务状态、检查点、预算。产物交给宿主，未收到回执先对账 |
| worker / translation、repair | prepare、translate、verify 与 requestPatch | 分别掌管文档、编译复验和局部修复。修复不得改文献或操作其他工程。细节见[任务设计](translation-jobs.md) |

**实现取舍。** 快捷按钮、斜杠命令和模型工具走同一查询与提案逻辑。直连只可由用户或界面发起这些动作。首版复用 Zotero 的全文索引，在发现正文命中后再解析相关页。单篇邻段和定位需要的坐标单独缓存，避免重复建全库索引。使用 Zotero 本地数据库封装打开 Scholar 独立文件的可行性先做 R0 实验，若宿主不支持则验证独立的事务存储。禁止自行修改 zotero.sqlite。任何候选实现都必须通过[迁移与回退](migration.md)。

## 3. 单次执行契约

~~~text
Project = profile + library + (library | parentKey | standaloneKey | comparisonId)
Session = sessionId + projectId + backend + mode + branchOrigin?
Run     = runId + sessionId + requestId + scopeId + policyVersion + budget
Event   = runId + seq + type + payload + occurredAt
Binding = instanceEpoch + connectionEpoch + remoteSessionId + activeRun
Call    = runId + trustedCallId + toolName + validatedArgs
Source  = evidenceId + runId + docRef + contentHash + anchor + quote
Plan    = planId + runId + targetRefs + baseVersions + diffHash + expiry
Receipt = operationId + planId + targetRef + result + observedRevision
~~~

- 同一界面发送重试使用同一个 requestId。每个远端会话一次只有一个活跃轮次。宿主通过可信连接和已登记的映射补齐 Binding 与 Call 的归属。模型参数中的身份无效。旧连接、已停止或无法确定轮次的调用拒绝执行。
- 每轮固定当前库、问题范围和接入点。文库内检索命中即可查阅全文、图表、批注、评论与笔记，不弹读取确认。宿主在后台核验库归属和版本，遵守用户指定的范围和仅本地设置。收窄范围或更换服务后新建远端上下文，隔离旧摘要和缓存。
- Agent 自行选择工具、顺序和读取量。长文件返回下一行，宿主据实登记已读区间和缺页。按实际进度检测重复调用，支持停止和用户自设预算。超限时返回覆盖情况与断点。
- 可观察事件包括 accepted、phase、tool.started、tool.finished、evidence、delta、proposal、receipt、usage 和 terminal。单调序号由宿主分配，重连缺口先补快照。终态只写一次。事件持久化裁剪后的必要内容，不存原始密钥、完整工具报文或模型私有推理。侧栏展示工具实绩、耗时、缺口与可见结果。只有拿到文本增量时才逐字更新。
- 关窗保持执行，停止使后续调用与未消费批准失效。已跨越提交点的写入必须核实回执。服务失联且无法确认是否执行时，标为「待核对」，禁止自动重发。切换会话不转移批准，切回来需要重新核验未决请求。

## 4. 调用顺序与授权

~~~text
Runs.start → Scope.freeze → Research.describeView
    直连 → Research.read → 分批组织正文 → 模型回答与汇总
    OpenCode → 当前位置、问题、论文、附加文件 → 直接回答或自主调用工具
    Tools.invoke → Scope.check → Research.ls / grep / read → 返回结果与可核实的出处
    工具结果 → 同一模型调用链 → 下一次调用或最终回答
    模型提出变更 → Changes.propose → 返回提案编号，不返回成功
界面确认 → Changes.review → apply → reconcile → Receipt → 更新侧栏
~~~

工具等待与用户等待分开。耗时审阅不占据 MCP 请求。模型先拿到 pending 标识，侧栏可在本轮结束后审阅。后续显式继续时仅传允许的执行结果。撤销或停止即关闭未决授权。若某个任务明确需要等待用户，保存检查点，继续时创建新 run 并重新冻结范围。

<a id="changes"></a>
### 一次写入怎样算完成

以向「组会 / 训练框架」插入一块笔记为例。宿主接受结构化操作和来源，不接受模型生成的任意 HTML。预览执行前确定目标笔记、章节、前文锚点、编辑器当前版本和变更摘要。生成时保留引文、公式和回链。重名章节交给用户选。批准绑定所勾选的精确内容，改一项即需重新核对对应差异。

记录意图 → 立即检查目标可写和基线 → 用受支持接口提交 → 重读 → 写回执。仅在同一 Zotero 事务内能保证原子性。跨 Better Notes 编辑器、附件导入与任务队列分别保存每项结果。发生并发编辑时保留草稿，显示新旧差异；没有可靠版本检查或安全插入能力时禁止覆盖，只提供原生新建或复制。撤销仅对本次可验证的增量生效。原始附件、他人内容与用户后续手改永不回滚。

### 工具权限矩阵

| 场景 | 可读取 | 能改变什么 |
|---|---|---|
| 快译、直连、离线快捷操作 | 快译仅选段，直连自动组织论文上下文，可通读全文。离线操作只取对应本地结果 | 模型无工具。用户可单独预览并保存 |
| OpenCode · Plan | 当前库内按问题查阅全文、批注和笔记。项目文件仍按次申请 | 只生成计划，不提交写操作或宿主命令 |
| OpenCode · Build | 与 Plan 相同 | 可提出编辑和命令申请。普通写入必须审核，指定章节单次授权只匹配精确操作与版本 |
| 自动排版修复 | 当前候选副本的问题包、片段和复验结果 | 仅限定补丁。隔离执行器复编，不能访问阅读资料、主机工具和文库写入 |
| 定期批注核对 | 已配置的同版附件对及其批注 | 只交候选，逐批审核后才复制 |

**宿主命令特例。** 用户明确指定真实工作目录，逐次显示程序、参数、工作目录、输入与输出外发范围、风险及限时。直接运行宿主命令具有当前用户权限，工作目录不能限制其全部副作用。审批仅有效一次，目标或参数改变即失效。命令不能保证撤销，断线后不得自动重跑。自动翻译、修复和定期任务均不得触发。详见[逐次授权](../architecture.md#5-阅读-agent-的逐次授权)。
