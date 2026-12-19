# DSH Desktop rules

仅适用于 DSH Desktop。

- 索引源：用「插件→发现→添加索引源」(`setIndexes`)；手改后须 UI 刷新并核对 `listIndexes`。只做要求的改动。
- 不用普通 CLI 操作 desktop profile（有意拒绝）；用 UI 或读文件。
- Shell：Windows PowerShell 5.1，无 bash；只用 5.1 语法（禁 `&&`、`||`、`??`、三元、`-Parallel`、`-AsHashtable`；串联用 `; if ($?) { ... }`）。DSH 已带 `-NoLogo -NoProfile -NonInteractive`；勿另加 flag 或 `powershell.exe`。
- `.ps1` 含中文须存 UTF-8 with BOM（WinPS 5.1 无 BOM 按 ANSI 读，会乱码）。调用 GUI exe 接 `| Out-Host` 或 `Start-Process -Wait`，否则不等待且 `$LASTEXITCODE` 不更新。
- 专用环境（如 VS 的 `VsDevCmd.bat`）仅需时在该命令内临时加载；用 vswhere 按版本选（2022=17.x，2026=18.x）；不改默认 shell。
- 省 token：只印所需片段，大结果落文件，不整份打印 README/JSON/日志；新 MCP 设 `toolLoading: on-demand`。
- DSH 升级后执行 `@local/dsh-plugin-update-watch`。
