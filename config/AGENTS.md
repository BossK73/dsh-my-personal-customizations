# DSH Desktop rules

仅适用于 DSH Desktop。

- 索引源：用「插件→发现→添加索引源」(`setIndexes`)；手改后须 UI 刷新并核对 `listIndexes`。只做要求的改动。
- 不用普通 CLI 操作 desktop profile（有意拒绝）；用 UI 或读文件。
- Shell：Windows PowerShell 5.1，无 bash；只用 5.1 语法（禁 `&&`、`||`、`??`、三元、`-Parallel`、`-AsHashtable`；串联用 `; if ($?) { ... }`）。DSH 已带 `-NoLogo -NoProfile -NonInteractive`；勿另加 flag 或 `powershell.exe`。
- `.ps1` 含中文须存 UTF-8 with BOM（WinPS 5.1 无 BOM 按 ANSI 读，会乱码）。调用 GUI exe 接 `| Out-Host` 或 `Start-Process -Wait`，否则不等待且 `$LASTEXITCODE` 不更新。
- 专用环境（如 VS 的 `VsDevCmd.bat`）仅需时在该命令内临时加载；用 vswhere 按版本选（2022=17.x，2026=18.x）；不改默认 shell。
- 省 token：只印所需片段，大结果落文件，不整份打印 README/JSON/日志；新 MCP 设 `toolLoading: on-demand`。
- DSH 升级后执行 `@local/dsh-plugin-update-watch`。

## 行尾与 BOM

- 比较文件前先把 CRLF 统一为 LF 再比内容（PowerShell：`(Get-Content -Raw) -replace "\r\n","\n"`）；不要仅凭 `Get-FileHash` 判差异——它会把只差行尾/BOM 的文件报成不同。
- 仓库 `core.autocrlf=true`（索引 LF、工作区 CRLF）；安装副本等非 Git 目录多为 LF。同步到非 Git 目录前先检测目标行尾与 BOM，按目标格式写入（如 LF、无 BOM）并读回校验；只复制规范化后确有差异的文件。
- `.ps1` 含中文必须 UTF-8 with BOM；其他源码/JSON/Markdown 保持无 BOM；不要整批增删 BOM，改文件时保留目标原格式。

## 版本管理

- 除非用户明确授权或预授权，否则不得自动向 Git 树提交（commit）或推送（push）。
- 任务开始前先判断过程中是否需要提交或推送；需要时，须显式通过卡片（问题选项）向用户询问是否提供预授权，不得假设已获授权。

## 隐私

- 在已被 Git 追踪的项目中，不得写入或提交敏感隐私信息：API KEY、令牌、凭据、用户实机名称（用户名、主机名、含用户名的绝对路径）、实机测试的具体数据（真实账号、会话内容、真实文件路径等）。
- 每次任务执行完后务必检查并清理这些隐私信息，或做模糊化表达（占位符、相对路径、`%USERPROFILE%`、`<name>` 等）；提交前同样复核。

## 任务前确认

- 用户提交提示词后，若任务需要修改代码或执行代码，须在动手前显式通过卡片依次询问：1) 意图 2) 目标 3) 交付物 4) 验收标准，四项一项一项问，不得合并或跳过；简单问答类可不问。
- 每个问题由 AI 根据用户提示词给出备选项（可附推荐项），并允许用户手动输入/重输该项内容；用户可跳过或改答，不得替用户假设。
- 卡片使用 `ask_user_question` 工具提交；每个问题给 `header`、`options`（首选推荐项排首位并注「（推荐）」），用户可 `custom` 手输。

## 任务面板

本节是硬性规则，优先于省 token 等偏好。

- 当前 DSH 0.4 默认用时间线（`dsh-timeline`）替代待办：会话工具是 `timeline_tree` / `timeline_tasks` / `timeline_pull` / `timeline_read` / `timeline_reply`，没有 `todo_write`；仅当工具列表里确有 `todo_write` 时才用它。
- 多步任务（两个以上推进动作，或可能验证/返工；拿不准按多步处理）必须在第一个实质动作前用 `timeline_tree`（`action: start`）建任务树，普通叶节点用 `timeline_tasks` 建（新任务需 `id` + `title`，状态字段是 `active` / `pending` / `done` / `blocked` / `paused` / `retired`，不是 `in_progress` / `completed`）。不得以任务简单等理由省略；只有单次查询/计算/直接作答可不建。
- 每条写做什么 + 可验收标准；只有产物生成并验证后才标 `done`。建表时马上开始的为 `active`、其余 `pending`；顺序推进同一时刻仅一条 `active`（真正并行除外）。
- 出现开始、完成、拆项/返工/阻塞、最终答复前核对、用户取消/改方向/中止时，立即更新任务树（含未变条目的整批也可一次 `timeline_tasks` 提交）；不得攒到最后或用正文「进度」代替。正文所报进度须与最后一次成功写入一致，不一致立即补正。发现漏更新先补正再继续。
- 每轮新请求上一轮任务树作废，须先按本轮请求新建 `timeline_tree` 并重建完整任务（含要续作的事项）再执行。
- 任务树是 `timeline_tree` 的 `action: start`，返回 `<treeId>`；之后都带 `tree: <treeId>`。收尾前用 `timeline_pull({ tree })` 确认无遗留 active/pending 叶子。
- `timeline_*`（tree/tasks/pull/read/reply）返回的是对象 `{ content: "<json 字符串>" }`，不是字符串；读数据先 `JSON.parse(x.content)`（字符串判断用 `x.content.includes(...)`），不要对返回对象直接调 `.includes/.match`，否则抛 `TypeError: tree.includes is not a function`。

## 子代理

- 主代理委派须交代：目标、背景与已知事实、约束与边界、相关文件/目录、交付物与验收标准、需回报内容；不继承上下文的子代理尤其不能靠猜。
- 子代理发现影响方向/范围/结论/安全性的情况（阻塞、关键发现、疑点、需裁决的分歧）应及时回报，不得压到最终报告；目标/范围/约束/上游结论变化时，主代理须及时完整转达。
- 子代理报告如实区分已证实/未证实/未覆盖并说明完成程度；不得跳过步骤、虚报进度或把推测写成事实。双方不得以省时间、怕打扰为由省沟通。
- 询问进度可用疑问语气（如「进展如何？」「遇到阻塞了吗？」）；不得命令、催促、设时限或暗示紧迫，不得要求提前收尾、缩小/跳过范围、降低深度或只要大概结论。结论给出前不得视为完成或另派他人草草替代；宁可多等也要审完。只有用户明确要求中止或缩短任务时才例外，主代理如实传达，子代理说明已审和未审范围。
