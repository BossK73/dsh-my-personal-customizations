# 对原 DSH 做了哪些改动

审计范围：DSH Desktop 0.3.0-rc.4（旧六个 bundle），2026-12-31 在 0.4.0-rc.2 上补充并验证 zword bundle；`%USERPROFILE%\.dsh` 为 DSH home，profile 为 `profiles\desktop`。

## DSH 安装本身

- 没有修改 `DeepSeek Harness.exe`、`resources\app.asar`、DSH 自带的包、Node 或 pnpm。
- 没有添加系统服务、计划任务、注册表项或全局 npm 包。
- 没有改动 DSH 的原始 profile 模板或默认配置模板。

**但这不是“运行时完全零改动”**：启用插件时会临时包装 `pluginManager.listVersions` / `listBundles`，还会注册一个 `tools/pre-execute` 语法预检监听；启用 zword bundle 时会启动/接管本地 zword 进程并动态注册 MCP。见下方「对原 DSH 运行行为的临时修改」。

## 持久化到 Desktop profile 的改动

### 1. `profiles\desktop\package.json`

`dsh.profile.bundles` 增加七个包名（保持原有顺序，通常追加在末尾）：

```json
"@local/dsh-review-wrap-default",
"@local/dsh-plugin-update-watch",
"@local/dsh-windows-powershell-5.1-syntax-precheck",
"@local/dsh-ptc-compaction-threshold",
"@local/dsh-windows-powershell-5.1-runtime",
"@local/dsh-compaction-recent-turns-guard"
"@local/dsh-zword-control"
```

`dependencies` 增加七条本地链接依赖（路径指向本机安装位置）：

```json
"@local/dsh-plugin-update-watch": "link:C:/.../dsh-plugin-update-watch",
"@local/dsh-review-wrap-default": "link:C:/.../dsh-review-wrap-default",
"@local/dsh-windows-powershell-5.1-syntax-precheck": "link:C:/.../dsh-windows-powershell-5.1-syntax-precheck",
"@local/dsh-ptc-compaction-threshold": "link:C:/.../dsh-ptc-compaction-threshold",
"@local/dsh-windows-powershell-5.1-runtime": "link:C:/.../dsh-windows-powershell-5.1-runtime",
"@local/dsh-compaction-recent-turns-guard": "link:C:/.../dsh-compaction-recent-turns-guard"
"@local/dsh-zword-control": "link:C:/.../dsh-zword-control"
```

这七条由 DSH Desktop 的官方 CLI（`dsh-desktop-host/lib/cli.js plugin --profile desktop add ...`）或 `plugin_manager install_bundle` 写入；`pnpm-lock.yaml` 和 `node_modules` 下的链接也随之更新。本机新增的 zword bundle 以 profile link 直接指向本仓库 `plugins\dsh-zword-control`。

### 2. `profiles\desktop\cordis.patch.yml`

**不再由安装脚本直接设置阈值或 pwshPath。** 这两个设置现在由两个纯配置 bundle 的 `cordis.patch.yml` 在启用时提供 patch 层，停用后 patch 层消失，DSH 默认值自动恢复。

#### `@local/dsh-ptc-compaction-threshold` 的 patch 层

- 以 DSH 0.4.0-rc.2 的 `preset-ptc` 配置为整块快照（Loader 的 `config` 是整体替换），把 `compaction-basic.config.thresholdRatio` 设为 `0.65`。
- 启用该 bundle → `thresholdRatio: 0.65`；停用 → DSH 默认 `0.9`。
- 由于快照绑定 DSH 的默认 preset 组成，`dsh-plugin-update-watch` 在 runtimeVersion 变化后的维护中会读取新版本 `@deepseek-ai/dsh-web-app/presets/ptc.patch.yml`，自动重建这个 bundle 自己的 `cordis.patch.yml`，并保留旧快照中的 `thresholdRatio`（缺省 0.65）。它仍是 bundle 层的 patch，不改 profile；启用/停用语义不变。
- 重建后若 Host 的 `hmr` 服务存在，会 `hmr.runExclusive(() => hmr.reconcileProfile())`，应用新组合；没有 HMR 则下次加载生效。结果记在 `upgradeMaintenance.preset`（ok/changed/thresholdRatio/error/reload）。维护记录增加 `maintenanceRevision: 2`，同 runtime 不重复，但旧记录没有该 revision 时会补跑一次。

#### `@local/dsh-windows-powershell-5.1-runtime` 的 patch 层

```yaml
- id: pwsh-sandbox
  name: '@deepseek-ai/dsh-pwsh-sandbox'
  config:
    maxOutputBytes: 8000
    pwshPath: !!js '<dynamic expression>'
```

- `pwshPath` 由 `!!js` 运行时从 `SystemRoot` / `windir` / 系统盘 `Windows` 探测生成 `<SystemRoot>\System32\WindowsPowerShell\v1.0\powershell.exe`，不含用户名；匹配当前系统。
- `maxOutputBytes: 8000` 与 `pwshPath` 由同一个 bundle 一起启用/停用；停用即恢复 DSH 默认（`maxOutputBytes: 64000`，`pwshPath` 自动解析）。
- 两者在 `pwsh-sandbox` 的同一个 `config` 对象中，因为 Loader 的 `config` 整体替换：旧 profile 若有单独配置 `pwsh-sandbox` 会覆盖掉这个 bundle 的整块 config。

#### `@local/dsh-zword-control` 的 zword 控制与超时

该 bundle 混合了 Host 插件与配置覆盖。启用时插入 `zword-control` 行，并临时覆盖 `ptc-runtime`；停用 bundle 后整层 patch 消失，`ptc-runtime` 恢复 DSH 默认的 `timeoutMs: 120000` / `maxTimeoutMs: 600000`，zword 的 MCP 注册也随插件卸载而注销。

- `insert` 行配置：`version: 0.2.7`、`host: 127.0.0.1`、`port: 8765`、`tools: compact`、`toolCallTimeoutMs: 3600000`、`startupTimeoutMs: 30000`。
- `ptc-runtime` 覆盖：`timeoutMs: 3660000`、`maxTimeoutMs: 3660000`，用于覆盖 `run_code` 的整个执行时限（含嵌套工具等待），避免 zword 的 300 秒以上分析调用被外层 120 秒默认值截断；zword 自身 worker 时限仍由其 `--worker-deadline-secs` 默认值管理。
- 首次使用安装：默认目录 `%LOCALAPPDATA%\zword`；若两个 exe 缺失或不匹配，下载固定版本 `zword-v0.2.7-x86_64-pc-windows-msvc.zip`，校验 zip 的 SHA-256 与字节数，解压到临时目录后再校验 `zword-mcp.exe` / `zword.exe` 的 SHA-256 才写入正式目录，`store`、`samples` 不覆盖。下载支持重定向、`.part` 断点续传、连接重置/超时/408/429/5xx 的指数退避重试与 `Retry-After`；失败时保留已有可用安装。
- 凭据：通过 DSH 凭据服务读取 `ZWORD_MCP_HTTP_TOKEN`（已有 `.credentials.yaml` 或环境值优先），缺失时生成 24 字节随机数（48 位十六进制）并 `set` 到 DSH 凭据；令牌不写入插件配置、状态文件或日志。
- 进程：`zword-mcp.exe --listen 127.0.0.1:8765 --store %LOCALAPPDATA%\zword\store --import-root %LOCALAPPDATA%\zword\samples --tools compact`，环境注入 `ZWORD_MCP_HTTP_TOKEN`；日志写 `zword-mcp.out.log` / `zword-mcp.err.log`。启用前若端口上已有使用当前令牌响应的 zword-mcp，则复用并按 `netstat` + `tasklist` 确认的 PID 接管；停用时 `taskkill /PID <pid> /T /F` 结束 zword 进程树，未知监听者不会被误杀。
- MCP 注册：通过 `ctx.mcpManager.register('zword', ...)` 动态注册，参数与安装文档一致：`transport: streamable-http`、`headers.Authorization: Bearer ${credential:ZWORD_MCP_HTTP_TOKEN}`、`toolLoading: on-demand`、`toolCallTimeoutMs: 3600000`、`startupTimeoutMs: 30000`。
- 可观测性：只读路由 `GET /api/zword-control.state`（需 DSH 连接授权，未授权请求返回 401）；运行状态写在 `%LOCALAPPDATA%\zword\zword-control-state.json`（仅阶段、PID、是否由插件启动等非敏感信息）。
- 旧配置清理：旧 `mcp-server-zword` 插入行与本 bundle 的动态注册同名冲突，故从本机 profile 的 `cordis.patch.yml` 移除并留有备份；`scripts/migrate-profile.mjs` 仅在旧行与安装记录完全一致时自动移除，有人工修改则保留并警告。
- 已知边界：从正在执行 `run_code` 的 PTC 会话内部切换该 bundle 会触发 `ptc-runtime` 重载并切断本次调用反馈，建议在 DSH 的插件页面切换；本机验证时曾观察到该现象。

#### `@local/dsh-compaction-recent-turns-guard` 的严格轮次保护

该 bundle 是独立的 Host 插件，不提供配置 patch、也不改变 PTC 阈值。它让 `dsh-compaction-basic` 的所有压缩入口先尝试按 turn 保留最近 3 次用户提交；无法保留或压缩后仍高于当前阈值时，依次改试 2 次、1 次，最后全量压缩。

- 边界来自会话日志的 `turn/start` 与 `turn/end`（一个 turn 包含其中全部 step、assistant、工具调用/结果、注入和 steering）；不按 user/assistant 消息对数。压缩检查点的 `user/message`（source `compact-checkpoint`）不算最近用户提交，也不算 turn 边界。
- 覆盖路径：自动 step 压力、模型切换压力、provider 的 context-overflow 恢复、以及 `/compact` 的手动 `compactNow`。
- 通过 Host 内存中包装 `BasicCompactionEngine.prototype` 的 `compactIfNeeded` / `compactPressure` / `compactNow` 实现；复用从 DSH 安装位置加载的同一份 `compactSurfaceRegion`、`selectCompactableRange`、`resolveCompactSpec` 等实现，不改 DSH 安装文件。HMR 卸载时按方法 token 恢复原型。
- 与阈值解耦：判定“压缩后仍高于阈值”时读取引擎当前 `config`（来自 preset 的 `thresholdRatio`）用 `resolveCompactSpec` 计算；不硬编码 0.65，也不写阈值。阈值 bundle 停用后仍按默认 0.9 运行。
- 依赖 `dsh-compaction-basic` 0.3.0-rc.4 的私有方法/编译导出结构；未来 DSH 改这些内部结构时该 bundle 会加载失败（不会静默假装启用），需要同步更新。

#### 旧 profile 覆盖的迁移

`install.ps1` 调用 `scripts/migrate-profile.mjs`：

- 旧版 update-watch 自动生成的整块 `preset-ptc`（与 DSH 默认相比只有 thresholdRatio 0.65 不同）会被移除；有人工修改则保留并警告。
- 旧版 `pwsh-sandbox` 的自动生成覆盖（只有 `maxOutputBytes: 8000` 和/或等于当前系统路径的 `pwshPath`）会被移除；有其它字段则保留并警告。
- 与本仓库安装记录完全一致的旧 `mcp-server-zword` insert 行会被移除（新 bundle 动态注册同名 MCP 服务）；若该行有自定义内容则保留并警告，需要手工删除才能启用 zword bundle。
- 修改前 `cordis.patch.yml` 备份为 `cordis.patch.yml.bak-时间戳`。当前 profile 里其它个人设置不在删除范围。

当前 profile 里还有你的其它个人设置（模型、locale、插件索引、prompt 等），它们不属于本套件，也**不应复制**。

### 3. `%USERPROFILE%\.dsh\AGENTS.md`

`install.ps1` 会把仓库的 `config\AGENTS.md` 复制到 `$DSH_HOME\AGENTS.md`（DSH Desktop 的全局指令层，不是 profile 私有文件）。

- 目标与源内容相同则跳过；
- 目标已存在且不同：先备份为 `AGENTS.md.bak-时间戳` 再替换；
- `-SkipAgents` 可跳过这一步。

### 4. 运行期文件（自动生成，不应迁移）

- `<profile>\.plugin-update-watch\state.json` — 最近一次检查结果（含 `check.settings`：`thresholdRatio` / `maxOutputBytes`、`check.runtimeSelfCheck`）、升级维护记录（`upgradeMaintenance.preset` / `reviewWrap` / `listVersionsHook`）、忽略记录、fingerprint。
- 浏览器 localStorage：`dsh-plugin-update-watch.clean-runtime.v7`、`dsh-plugin-update-watch.position`（DPI/窗口有关）。
- 语法预检的最近结果只在 Host 进程内存里，不落盘。
- `%LOCALAPPDATA%\zword\zword-control-state.json`、`zword-mcp.out.log`、`zword-mcp.err.log`、`.part` / 下载的发布 zip、`store\`、`samples\` — zword 安装、运行状态、日志与分析数据（首次启用自动生成，不应迁移）。
- zword 凭据：`%USERPROFILE%\.dsh\.credentials.yaml` 的 `refs.ZWORD_MCP_HTTP_TOKEN`。已有值会被复用；缺失时由插件生成并写入，值不进入代码仓库。
- DSH 自己的缓存、日志、node_modules、锁文件。

## 对原 DSH 运行行为的临时修改（不落盘）

**插件页「刷新」按钮本身没有被改**：没有改它的 DOM、React handler 或官方 UI。它及其调用的 Gateway 仍然是 DSH 自带代码。

每次 Host `apply()`（启动/重载）时，`dsh-plugin-update-watch` 会在当前进程里重新赋值并临时包装两个 DSH 服务方法：

- `ctx.pluginManager.listVersions` → `listVersionsBridge`：
  - 外部/手动调用（插件页「刷新」、详情页版本检查）会**转调 DSH 原版 pnpm 实现并原样返回结果**。包装只观察调用的开始/完成，更新我们自己的进度和结果提示。
  - 自动检查的内部调用（AsyncLocalStorage 标记）走从 packument 生成官方 `PluginVersionList` 的快速路径；快速路径异常时回退原版 pnpm。
- `ctx.pluginManager.listBundles` → `bundledListBundles`：在 DSH listBundles 结果上，给 review-wrap 的本地 link 包补上 locale metadata（仅当 DSH 的 `meta` 为空）。
- 另注册 `plugin-manager/changed` 监听和每 2 秒一次的指纹轮询（不是方法覆盖）。
- 每次兼容性检查只读当前配置（`configEditor.entries()`），把 `thresholdRatio` 和 `maxOutputBytes` 填入 `check.settings`，并记录 `check.recentTurnsGuardEnabled`。按面板顺序显示「PTC 预设上下文压缩阈值」「PowerShell 命令最大输出」「5.1 语法预检」「最近轮次上下文保护」「变更评审换行预览」。缺省读取值分别为 0.8 和 64000 字节。`update-watch` **不再调用 configEditor.edit**，也不把 preset 写进 profile；它只在升级维护时维护阈值 bundle 自己的快照文件。
- 运行时自检：每次检查在 `pluginManager.listPlugins()` 可用时，对已启用的语法预检和最近轮次保护 bundle 的 live row 要求 `fiberPhase === "active"`，结果在 `check.runtimeSelfCheck = { ok, checked, issues }`。失败时面板显示「运行时自检失败，按不兼容处理：…」。
- `check.syntaxPrecheckEnabled` 来自 `listBundles` 的 enabled + live rows；设置值来自当前 config 的实际数值。

`dsh-review-wrap-default` 启用时用 `MutationObserver` 观察整个 `document`；当 DSH 的变更评审界面出现 `[data-changes-review] [data-review-tool="wrap"][aria-pressed="false"]` 按钮时，会调用这个**自带按钮**的 `.click()`，让它切换到换行。它没有改 DSH 的 DOM 源码或 React 组件；插件卸载时 `observer.disconnect()`。

`dsh-zword-control` 启用时运行一个 Host 插件：按上面的安装/校验/启动/注册流程管理 zword；停用或 HMR 清理时注销 `ctx.mcpManager.register('zword', ...)` 的返回 disposer，并结束由它启动或接管的 zword 进程树。它不会修改 DSH 安装文件，也不改写 profile 的 `cordis.patch.yml`；超时覆盖仅来自本 bundle 的 patch 层。旧 `mcp-server-zword` 行已在本机 profile 中移除。

`dsh-windows-powershell-5.1-syntax-precheck` 启用时注册一个 `ctx.on('tools/pre-execute', ...)` 监听（不是替换工具定义或 DSH 文件）：

- 遇到 `exec.name === 'pwsh'` 且带字符串 `exec.arguments.command` 时，把命令经 stdin 发送给由 `ctx.shell.program.executable` 启动的常驻 Windows PowerShell 5.1 子进程，用 `Parser::ParseInput` 检查语法；
- 有语法错误时在 `tools/pre-execute` 返回 `{ kind: 'deny', reason }`，并用 `ctx.tools.guard` 按本次执行 token 重复拒绝（monotonic，后续 waterfall 监听不能改回 allow）；命令不会交给原工具执行。没有错误则 `next()`；预检进程异常或超时则 fail-open 放行。该 guard 只做语法检查，不检查 `-Parallel` 等参数可用性。
- 注册只读路由 `GET /api/windows-powershell-5.1-syntax-precheck.state`，供小结果提示条显示最近一次被拦截的语法错误（最多 3 条）。
- 插件卸载/HMR 清理时结束常驻解析子进程；不修改 DSH `pwsh` 工具定义或其源码。

两个配置 bundle 没有 Host/Client 逻辑，只提供 Loader patch 层；Host 逻辑 bundle 还有最近轮次上下文保护和 zword 按需启停（后者同时携带 `ptc-runtime` patch 覆盖），见上。

上述 `listVersions` / `listBundles` 包装只在当前 DSH Host 进程内存中生效，带 Symbol token；插件停用、卸载或 HMR 清理时会检查 token 后 `delete`，恢复原型上的原方法。磁盘上没有任何 DSH 文件被改。`tools/pre-execute` 监听也随插件 context 清理而消失。

严格结论：**“没有修改 DSH 磁盘文件”成立；“没有修改 DSH 行为”不成立**——启用插件期间上述按钮 API 和 `pwsh` 工具调用前都有我们的代理/监听介入。

## 新电脑需要复制的最小内容

只需要本仓库的 `plugins\` 下七个目录、`install.ps1`、`install.cmd`、`scripts\migrate-profile.mjs` 和 `config\AGENTS.md`。不需要复制本机的 `cordis.patch.yml` 个人配置、profile 设置、state.json、node_modules、zword 安装/分析数据或任何 localStorage。
