# Scholar 0.5.0 · OpenCode 文库文件工具试用版

[构建当前版本](../../README.md#build) · [模型配置与旧版说明](../alpha.md) · [重构计划](../rebuild/README.md)

## 试用

在 Zotero 10 的插件管理器里选择从文件安装。已安装 Scholar 可原位升级。进入「工具 → Scholar · 设置 → OpenCode」选一个支持工具调用的模型，重新填写接入点密钥。首次启动会校验托管的 OpenCode 2.6.4，已有完好缓存则直接复用。本版面向 Linux x64，工具连接额外使用系统的 `/usr/bin/python3` 和标准库。无需安装 Python 包或另启本机 OpenCode。

0.5.1 起，打开论文或文库右栏即可输入。没有会话时直接在输入框左下角选择 OpenCode。已有会话时仍可用「＋ 新建 → OpenCode」开启另一段讨论。阅读器默认新建的普通「对话」仍然只用题名、历史和已加入的片段。快译仍只发选文。新工具适用于 OpenCode 会话。原有 0.4.x 的只读聊天记录保留，继续提问时在同一接入点新建带工具的远端会话，携带最近 24 条消息中可用的本地历史。既有远端记录保持原状。

可以尝试这些问题。

- 阅读器里问「这篇论文的假设在哪一节？把原文和我的批注分开说，给出处。」
- 文库里问「查 PDF 正文提到 centralized training 的文章，逐篇读方法段，区分实际使用和只在综述中提及。」
- 选中几篇论文后问「读这些文章的高亮、评论和笔记，按争议点整理出组会提纲。」

展开回答上方的「查阅记录」看发生过的调用。模型引用本轮返回的页码标记时可点击跳转，文件修改时间或归属变更会阻止跳转。保存为新子笔记时保留原生 PDF 链接并可交由 Better Notes 打开。页码来自 PDF 抽取文本中的分页信息，不能自动验证模型对原句的理解。

## 模型能访问什么

起始消息带当前页及选文、问题、论文信息、可用的附件与笔记目录。在文库里会带当前分类和选择。**所选模型可以自主读取当前库的其他论文、批注、评论和已保存笔记，不需要逐项确认**。选择论文用于表明研究重点。查阅时内容会发到该模型的接入点。文库本身的权限和当前库边界仍生效。原生项目文件、终端和任意宿主路径均未开放。

| 工具 | 本版行为 |
|---|---|
| `scholar_ls` | 列出 `papers/`、`selected/`、`collection/`（选中分类时）和 `notes/`。论文目录使用 Zotero 条目键 |
| `scholar_grep` | 全库或分类查找先走 Zotero 全文索引，再核对文本。指定论文目录可同时查题录、PDF、批注以及关联笔记。未索引、扫描版或不可用附件可能遗漏 |
| `scholar_read` | 直接打开 `papers/<条目键>/<附件键>.txt`、`meta.json`、`<附件键>.annotations.md`、`<笔记键>.note.md` 或 `notes/<笔记键>.md`。长文返回下一行，模型决定是否续读 |
| `scholar_catalog` | 获取统计和题录结果。文库项目还可以请求已有的标签、归类、arXiv 检索或导入预览。写入仍需用户确认 |

工具使用托管进程的实验性 Client MCP 通道。中继代码随 XPI 一起打包，只连接插件本次启动的回环端口。查阅记录表示调用尝试，不能证明全文已读完。现阶段没有 OCR、自动批注迁移、编辑已有 Better Notes、整篇翻译编译与排版修复。非 PDF 附件只提示存在。

## 验证

Linux x64 隔离配置，Zotero 10.0.11、OpenCode 2.6.4、Better Notes。使用本机模拟模型和系统自带的 19 页 PDF。模拟回复用于检验工具和界面。未用真实付费模型验证研究质量或长文续读意愿。测试不加载个人文库，不重用个人密钥。

~~~sh
python packaging/build.py
node tests/flows.test.cjs
node tests/files.test.cjs
node tests/mcp.test.mjs
SCHOLAR_TEST_CACHE="$CACHE" python tests/host-smoke.py "$ZOTERO_DIR" /usr/share/doc/shared-mime-info/shared-mime-info-spec.pdf "$BETTER_NOTES_XPI"
~~~

`CACHE` 指向包含已校验程序和 `verified.json` 的缓存目录。最后一个参数可省略。独立的旧 `tests/store.test.cjs` 存在 [0.4.2 已记录的 10 项失败](../alpha.md)，此版本沿用原存储实现。数据格式升级与回退验证仍列在[迁移清单](../rebuild/migration.md)中。
