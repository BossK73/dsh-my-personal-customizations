# Windows PowerShell 5.1 语法预检

独立的 DSH bundle：`@local/dsh-windows-powershell-5.1-syntax-precheck`。

名字特意使用 **Windows PowerShell 5.1** 全称，不使用 `pwsh` 缩写，以免和 `pwsh.exe`（PowerShell 7）混淆。

## 做什么

- 在 DSH 的 `pwsh` 工具真正执行一条命令前，把 `exec.arguments.command` 交给 **Windows PowerShell 5.1 自己的语言解析器** `[System.Management.Automation.Language.Parser]::ParseInput`。解析进程使用 `ctx.shell.program.executable`，也就是当前 DSH shell 实际配置的 PowerShell。
- 解析器报告语法错误时，在 `tools/pre-execute` 返回 `deny`，并用 `ctx.tools.guard` 按本次执行 token 重复拒绝（monotonic，后续 waterfall 监听不能改回 allow）；命令不会执行。结果（错误所在行/列和说明）反馈给 DSH 执行链路的下一个动作，模型据此改写命令后重试。
- 语法通过时静默 `next()`，不改变命令、不改变工具结果。
- 只在解析所得版本为 **5.1** 时生效；若 `pwshPath` 改成了 PowerShell 7，不会按 5.1 语法拒绝。
- 解析进程自身启动失败、超时或返回不可读内容时 **fail-open**：记录 warning 并放行原命令，不会因为预检本身坏掉而卡住工作。
- 解析使用常驻的 Windows PowerShell 5.1 子进程（JSON 行协议）：首次检查承担约 1s 的 PowerShell 启动，之后通常只需几毫秒。插件卸载/HMR 清理时结束该进程。

## 仅做语法检查

预检只判断 **Windows PowerShell 5.1 语法是否可解析**。例如 `&&`、`||`、`??`、`??=`、三元 `? :`、未闭合字符串/括号会被拒绝。

它不是语义/参数检查：`ForEach-Object -Parallel`、`-AsHashtable` 等对 5.1 的 cmdlet 来说只是运行期不认识的参数，解析器不会报语法错误，预检不会拦截（原命令若确实不支持，仍会在执行时由 PowerShell 报错）。`Invoke-Expression` 等动态执行的内容也无法静态预检。

这条 guard 只覆盖 DSH 注册为 `pwsh` 的工具调用（每次调用前都会经过 `tools/pre-execute`，包括 PTC 程序里的嵌套调用）；不覆盖 terminal 工具、`run_code` 里的 `child_process` 或系统里其它直接启动 PowerShell 的方式。

## 检测界面

Host 在内存里保留最近一次被拦截的结果，并通过公共读取路由提供：

```text
GET /api/windows-powershell-5.1-syntax-precheck.state
```

Client 注册 `shell.overlay` 的一个组件；有新拦截结果时显示语法错误（最多 3 条，余下显示数量）和「关闭」。这是对 DSH 执行链路反馈的临时镜像：显示 6 秒后淡出（400ms），然后自动关闭；底部留 180px 以避开 DSH 底部对话框输入区。没有单独的设置或操作界面。通过检测的命令保持静默。

## 文件

- `index.js` — Host：`tools/pre-execute` 语法守卫、状态、GET 路由。
- `lib/precheck.mjs` — 常驻 Windows PowerShell 5.1 解析子进程与结果格式化。
- `client.js` — 只展示检测结果的 overlay。
- `cordis.patch.yml` — 插入本 bundle 的入口行。
- `locale/en.json`, `locale/zh.json` — 插件页的标题/描述和界面文案。
- `test/precheck.test.mjs` — 解析器与 Host 守卫的测试。

## 依赖与安装

- 需要 DSH 的 `shell` 服务（Desktop profile 的 `dsh-pwsh-sandbox` 提供）并处于 Windows。
- 安装脚本同时启用 `@local/dsh-windows-powershell-5.1-runtime` bundle；它把 `pwsh-sandbox.pwshPath` 设为 `<SystemRoot>\System32\WindowsPowerShell\v1.0\powershell.exe`，并在首次启动后自动加载本 bundle。
- 本 bundle 与「插件兼容性与个性化维护」「变更评审预览换行」相互独立，不共享入口代码，可单独停用/卸载。

## 测试

在本 bundle 目录中（使用 DSH 的 Electron Node，`ELECTRON_RUN_AS_NODE=1`）：

```powershell
& $env:DSH_NODE_EXECUTABLE --test --test-force-exit test\precheck.test.mjs
```
