# zword 按需启停

独立的 DSH bundle：`@local/dsh-zword-control`（适用 profile：desktop；Windows x64）。

## 使用方式

在 DSH 的 **插件 → 已安装** 中：

- **启用**：启动 zword（默认 `http://127.0.0.1:8765/mcp`）并把它的 MCP 工具按 on-demand 方式注册为 `mcp__zword__<tool>`。
- **停用**：注销 MCP 服务，结束由本插件启动或接管的 `zword-mcp.exe` 进程树，并让本 bundle 的 patch 层消失，PTC 运行时超时恢复为 DSH 默认值。

启用期间保留 zword 的 `store`、`samples` 与日志；停用不会删除这些数据。

## 首次启用与网络容错

- 安装目录默认是 `%LOCALAPPDATA%\zword`。
- 若 `zword-mcp.exe` 与 `zword.exe` 已存在且校验通过，直接启动，不再下载。
- 否则下载固定版本的 `zword-v0.2.7-x86_64-pc-windows-msvc.zip`，校验 SHA-256 与字节数，解压到临时目录并再次校验两个 exe 的 SHA-256 后，才替换正式目录中的文件；`store`、`samples` 不会被覆盖。
- 下载支持 GitHub 重定向、断点续传（利用 `.part` 文件和 `Range`，服务端不支持 Range 时自动从头下载）、连接重置/超时/408/429/5xx 的有限次指数退避重试，并遵守 `Retry-After`。
- 网络或校验失败时保留已有可用安装，不注册半成品；下次启用或重试可继续。
- 当前固定版本为 **zword 0.2.7**，不自动跟随最新版本。

## 凭据与注册

- Bearer token 由 DSH 凭据服务管理，键名 `ZWORD_MCP_HTTP_TOKEN`。已有 token（含 `%USERPROFILE%\.dsh\.credentials.yaml` 或启动环境）优先使用；不存在时生成 24 字节随机 token（48 个十六进制字符）并写入 DSH 凭据。token 不写入插件配置、状态文件或日志。
- MCP 注册走 `ctx.mcpManager.register('zword', ...)`，随插件生命周期自动注销；不再需要 profile 中固定的 `mcp-server-zword` insert 行，启用前应移除旧行，否则会出现同名注册冲突。
- 注册参数：`transport: streamable-http`、`toolLoading: on-demand`、`toolCallTimeoutMs: 3600000`、`startupTimeoutMs: 30000`（可在 bundle 的 `cordis.patch.yml` 中调整）。

## 超时调整与复原

本 bundle 的 patch 层同时覆盖：

```yaml
- id: ptc-runtime
  name: '@deepseek-ai/dsh-ptc-runtime-node'
  config:
    timeoutMs: 3660000
    maxTimeoutMs: 3660000
```

- 覆盖 PTC（`run_code`）的默认与最大执行时限，避免 300 秒以上的 zword 分析调用被外层 120 秒默认值截断。
- 停用 bundle 时整层 patch 消失，PTC 运行时恢复 DSH 默认的 `timeoutMs: 120000`、`maxTimeoutMs: 600000`；MCP 的 zword 注册也随插件注销（其 3600000 ms 调用超时随之消失）。
- zword 自身的 worker 时限由其 `--worker-deadline-secs` 默认值管理（read 300s / analysis 900s / long 3600s），插件不修改它。

## 进程与日志

- 启动：`zword-mcp.exe --listen 127.0.0.1:8765 --store %LOCALAPPDATA%\zword\store --import-root %LOCALAPPDATA%\zword\samples --tools compact`，工作目录为安装目录，窗口隐藏，`ZWORD_MCP_HTTP_TOKEN` 经环境变量注入。
- 日志：`%LOCALAPPDATA%\zword\zword-mcp.err.log`、`zword-mcp.out.log`。
- 若启动前后已有使用当前 token 响应的 zword-mcp 监听进程，插件会复用它并按监听 PID 接管，停用时一并结束以释放资源；若无法确认监听进程属于 zword-mcp，则不会结束该未知进程。
- 只读状态：`GET /api/zword-control.state` 返回当前阶段、PID、是否存活、是否由插件启动/接管与最近错误。

## 限制

- 仅支持 Windows x64 MSVC 发行包；解压使用系统自带 `System32\tar.exe`。
- 插件配置里的 `root` 等路径应使用相对路径或 Windows 约定（如 `%LOCALAPPDATA%\zword`）；默认值由运行时从 `LOCALAPPDATA` 生成，不含用户名。
- 首次下载 43,381,090 字节；网络很慢时首次启用会等待较久，当前阶段、PID 与最近错误可在只读状态路由和日志中查看（状态文件只持久化非敏感的阶段/PID 信息）。
