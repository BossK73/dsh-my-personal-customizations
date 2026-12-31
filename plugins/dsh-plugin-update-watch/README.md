# 插件兼容性与个性化维护 / Plugin Compatibility and Personalization Maintenance

**仅适用于 DSH Desktop。** DSH Desktop 升级后自动重建 PTC 阈值限制快照，并检查 `dsh-review-wrap-default` 与关键 bundle 的运行时自检；每次启动检测已安装第三方插件的兼容性与可用更新，在窗口右上角提醒。**插件更新只提醒，不会自动安装。**

- Host 只在 `profileContext.name === 'desktop'` 时执行；普通 `dsh web` 下 `apply` 直接返回，不注册路由或定时器。
- Client 只在 Desktop preload 提供的 `globalThis.dshDesktop` 桥存在时注册 `shell.overlay`；普通浏览器里不渲染。

## 提醒规则

- **每次 DSH Desktop 启动**都会检查一次（Client 首次轮询 `api/plugin-update-watch.state` 时触发），`listBundles` 每次都是实时的。
- **有不兼容插件**：每次启动都提醒；此类条目没有逐项「忽略」按钮。
- **有兼容的旧版本（可更新）**：每次启动都提醒；每行的「忽略」会写入当前 runtimeVersion 的 `ignoredUpdates`，在下一次 DSH 版本变化前不再提醒该插件。未忽略的照常提醒。
- **没有不兼容、没有可更新、没有无法判断**：升级后只显示一次「已运行检查」，并把当前 runtime 写入 localStorage 的 `dsh-plugin-update-watch.clean-runtime.v7`；同版本之后的启动静默。提示**不会定时自动消失**，等用户点「关闭」。之后出现新的不兼容插件（或其它需要处理的项）会重新提醒。全部可更新项都被忽略时也保持静默。
- 自动检查（`startup` / `runtime-change` / `plugin-change` / `first-run`）都在后台静默执行，**不显示 checking 加载界面**；完成后按结果规则显示。只有用户点内置「刷新」或提示里的「重新检查」（`manual`）时才显示检测中界面和进度。
- 「关闭」只隐藏本次界面挂载；下次启动若仍有问题会再次提醒。
- **运行时变化检测**：监听 `plugin-manager/changed`（250ms 合并防抖）立即重查；另有 2s 一次的低成本指纹轮询，用来捕获不经 Plugin Manager 的改动（如手改文件被 HMR 拾取）。bundle 未运行期间的变化由下次启动的检查覆盖。
- **同版本、同插件指纹、上次检查所有网络插件都已有结论**时，只做一次实时的 listBundles 兼容性读取并复用上次 findings（`check.timings.reused === true`），不请求 npm；指纹或 runtime 变化、上次有「无法判断」项、或手动「重新检查」时做完整的新查询。

## DSH 升级后的自动维护

1. **重建 PTC 阈值限制快照**：从新版本 `installAnchor` 解析 `@deepseek-ai/dsh-web-app/presets/ptc.patch.yml`（新 DSH 自带的 `preset-ptc` 默认定义）；把 DSH 的 insertion patch 转成我们阈值 bundle 的顶层 `id: preset-ptc` 覆盖，在 `compaction-basic` 的 config 写入当前阈值（从旧快照读取，缺省 0.65）并按原文本拼接 `!!js`。随后原子写回该 bundle 自己的 `cordis.patch.yml`（仅改快照；启用/停用语义不变）。结果 `upgradeMaintenance.preset` 记录 `ok/changed/thresholdRatio/error/reload`。有 HMR 时调用 `hmr.runExclusive(() => hmr.reconcileProfile())` 让新 patch 经正常 Loader 路径生效；无 HMR 或 reload 失败会记录状态，下一次 DSH 加载仍可读到写好后的快照。
2. **检查 dsh-review-wrap-default**：确认 bundle 已启用、插件行激活；再从 `installAnchor` 解析 `@deepseek-ai/dsh-client-ui-deliverables` 的客户端构建，检查仍含 `data-changes-review` 与 `data-review-tool` = `wrap` 标记。结果有 `reviewWrap.ok` / `code` / `detail`。
3. **检查 listVersions bridge**：只读 `listVersionsHook` 是否仍安装。

**每个 runtimeVersion 只维护一次**：`upgradeMaintenance.runtimeVersion` 与 `maintenanceRevision: 2` 一起写入；同版本不重复。结果在提醒的「DSH 升级后的自动维护」区。

### 运行时自检

每次检查在 `pluginManager.listPlugins()` 可用时，把启用中的语法预检和最近轮次上下文保护 bundle 的 row `entryId` 对应到 live PluginInfo，要求 `fiberPhase === 'active'`；否则 `check.runtimeSelfCheck = { ok: false, issues: [...] }`。提醒里会显示「运行时自检失败，按不兼容处理：{功能}（fiberPhase=…）」。`listPlugins()` 不存在（测试或旧接口）时 `checked: false`；`listPlugins()` 抛错时 `ok: false` 且带 `list-plugins-failed`。

### 当前设置显示

- `check.recentTurnsGuardEnabled` 来自当前 `listBundles`：独立 bundle `@local/dsh-compaction-recent-turns-guard` 的 enabled + live rows，与语法预检同级的「已启用/未启用最近轮次上下文保护」。
- `check.zwordControlEnabled` 来自当前 `listBundles`：独立 bundle `@local/dsh-zword-control` 的 enabled + live rows，与语法预检同级的「已启用 zword / 未启用 zword」；启用/停用该 bundle 后的下一次检查立即反映，停用时只记录未启用状态，不读取 zword 进程或安装目录。
- `check.settings` 每次检查只读当前配置：`thresholdRatio`（PTC 预设 `compaction-basic.config.thresholdRatio`，缺省 0.9）和 `maxOutputBytes`（`pwsh-sandbox.config.maxOutputBytes`，缺省 64000 字节）。读不到配置时记 `{ error }`，不阻塞检查。
- 阈值与最大输出由独立配置 bundle 管理：`@local/dsh-ptc-compaction-threshold`（0.65）与 `@local/dsh-windows-powershell-5.1-runtime`（pwshPath + maxOutput 8000）。**本插件不调用 configEditor.edit，也不把 preset-ptc 写进 profile**；启用/停用 bundle 就会立即反映到下一次检查。
- 兼容性面板的顺序为：PTC 阈值 → PowerShell 命令最大输出 → Windows PowerShell 5.1 语法预检 → 最近轮次上下文保护 → zword 按需启停 → 变更评审换行预览 → 刷新检查接入状态。这几项和语法预检一样显示「已启用 / 未启用」状态。

## 快速检测

- 网络插件检测使用 DSH 自带的插件管理 API：`pluginManager.listBundles()` 提供安装清单和当前兼容状态，`pluginManager.listVersions(name)` 返回官方 `PluginVersionList`（候选版本、`incompatible`、`status: refused` 的原因），`pluginManager.registries()` / `listVersionExemptions()` 提供 profile 的 registry 与豁免。
- 两条路径刻意分开：**手动**的插件页「刷新」仍走 DSH 原版 pnpm 实现的 `listVersions`（本机约 11.7–14.6 秒，这是 DSH 默认行为；外层只观察调用来更新我们的进度，不替换结果）；**自动**的 startup / runtime-change / plugin-change / first-run（以及提示里的「重新检查」）走快速实现：从完整 npm packument 构造官方 `PluginVersionList`（semver 降序、`version > installed`、prerelease/deprecated/bundle/incompatible 等规则 + `evaluatePluginCompatibility` + 豁免）。
- 自动检查对每个 `update: registry` 目标调用 `listVersions(name, {})`，把返回的 list 交给 `buildFinding`/`pickCandidate` 取第一个可用候选。内部调用用 AsyncLocalStorage 标记，不触发“点刷新”的 checking 进度，也不会安排一次额外的 manual 检查。快速路径抛错（网络/超时/异常）时，自动检查会回退原版 `listVersions`（pnpm）；回退也失败才归为简短的「无法判断」原因。
- 实测：四个 registry 目标首次查询 `lookupMs` 约 140–215ms（整次 0.27–0.85 秒，含模块/管理器初始化）；同指纹的后续启动复用上一份 findings，仅 `listBundles` 约 **84ms**（对比 11.7–14.6 秒约 **140–170 倍**）。`check.timings` 记录 `listBundlesMs` / `lookupMs` / `totalMs` / `reused`。
- 检查期间 Client 每 250ms 轮询并显示阶段文字（读取插件 / 并行查询 npm 元数据 done/total / 评估兼容性）和一条流动进度条；卡片入场、列表逐项浮现也有 180ms 级的小动画，仍遵守 `prefers-reduced-motion`。
- 快速查询失败且原版 pnpm 回退也失败时，才记为「无法判断」而不是乱猜兼容性：错误归为 `network` / `timeout` / `not-found` / `http` / `invalid-data` 等短类别，UI 只显示一句本地化原因（如「网络不可用」），原始细节留在状态里。
- **网络插件都逐项有结论**：`update: registry` 会查；`update: git` 或 Git URL 来源作为网络插件列出「无法判断」；`link:` / `file:` 本地插件才计入 skipped。查询失败或准备阶段失败时，每个已识别的网络插件仍各有一条 finding（可点「查看」）；当前版本本身被 DSH 判为不兼容时，优先保留「不兼容」结论并附带查询原因。
- **没有网络插件就不提网络**：全是本地插件时不发 registry 请求，摘要和文案里也不会出现「网络插件／无法判断」；只显示「N 个本地插件未自动检查」。`listBundles` 整体失败的检查会显示「无法读取已安装插件列表：…」，不会被当成全兼容、也不会写入 clean 确认。

### 「插件 → 已安装 → 刷新」按钮

- 按钮自己的 UI（转圈、`正在检查更新 current/total`、更新徽标、更新卡、详情版本列表）全部照旧。它在需要版本列表时调用 Gateway 的 `pluginManager.listVersions`。
- `apply()` 在 `pluginManager.listVersions` 外装一个 bridge：外部（非内部标记）调用——刷新按钮、详情页版本检查——直接调用并返回 DSH 原版 pnpm 实现的结果，我们只观察调用开始/完成来更新自己的进度。
- `apply()` 也保留从 packument 构造官方 `PluginVersionList` 的快速实现，但只给自动检查的 AsyncLocalStorage 内部调用使用（按官方规则排序、`versionListLimit` 限制、`publishedAt`/`tags`/`prerelease`/`deprecated`/`bundle`/`incompatible`、`omitted`）。
- 自动检查快速路径失败时回退原版 `listVersions`（pnpm）；手动刷新无需回退，因为它本来就用原版。
- 刷新完成后**不直接复用**上一轮 `listVersions` 返回的列表：会重新 `listBundles()` 读取当前安装状态，再按当前状态走自动快速路径（从当前 packument 重新得到 `PluginVersionList`；失败则回退原版 pnpm）。插件状态监听是异步的、还要受 pending check 的下一轮调度影响，不能让它来保证「刷新返回 → 结果整理」这个间隙里的改动一定被应用；所以这里显式重新读状态。
- 有回归测试：在手动 `listVersions` 返回后把插件版本改掉，最终提示不会沿用旧列表的候选，而是按新版本显示（旧候选 1.1.0 不会在 2.0.0 上被当成可更新）。
- **升级维护**：`apply()` 每次重新运行都会重新安装包装，并在赋值后用 Symbol 标记验证可读回；`upgradeMaintenance.listVersionsHook`、`check.listVersionsHook` 记录 `{ ok, detail }`。如果未来 DSH 版本改变了方法/调用路径而注入失效，升级结果会显示失败原因并退回原行为。
- 实测（rc.4）：原版 `listVersions` 刷新 14.46 秒；现在手动刷新刻意保持这个 DSH 默认行为。自动检查的快速路径在成功时约 0.27–0.85 秒。
- 内置「刷新」第一次调用 `listVersions` 时，就立即把 `checking=true, checkingTrigger='manual', checkingPhase='refresh', checkingDone/Total` 发布给 Client 显示进度（每完成一个包 done+1）；等待原版 pnpm 的这十余秒中计时器不会提前结束进度。全部完成后重新读取当前插件状态并走快速路径整理 `manual` 结果，最终提示一定显示（即使是「已运行检查」）。Client 空闲轮询 250ms，让点击后立刻看到检测界面。
- 只有 `manual`（内置「刷新」触发的进度 + 我们的「重新检查」）显示检测中界面；自动的 startup/runtime-change/plugin-change/first-run 不显示。
- 手动/显式检查（`trigger: manual`，包括内置刷新和「重新检查」）的结果**总是显示**，不受 `clean-runtime` 已确认的影响；刚显示的提示仍然保留到用户关闭。
- 已内置的 review-wrap 改名元数据（`变更评审预览换行`）遇到 DSH 运行的 Node 导出缓存不刷新时，`listBundles` 会从该 link 包的新 locale 文件补上 `meta`，让标题/简介立即生效。

## 界面

- 提醒在右上角置顶（`shell.overlay`），默认距顶 176px（在上边栏下方）；**按住标题可拖动**（过程中也适用），位置保存在 localStorage `dsh-plugin-update-watch.position`，限制在视口内并保持离顶至少 176px。
- **新弹出的提示先保持 4 秒完全不透明**（`dsh-puw-fresh`），之后才进入闲时半透明；鼠标移入、键盘聚焦或拖动时恢复不透明（`.22s` 过渡）。
- 无悬停/无键盘焦点且不在拖动、并且已过 4 秒宽限期时，卡片在支持 hover 的设备上半透明（opacity `.42`）。
- Client 空闲时每 250ms 读一次状态（检查中也是 250ms），这样刷新按钮触发的进度和结果能马上显示。
- 每行有「查看」（直接打开该插件的 DSH 详情页）；只有可更新的行还有「忽略」。底部只有「打开插件页」「重新检查」——右上角已有的 × 是唯一关闭按钮。
- 点「忽略」先显示醒目的一次性内联确认（警告色／确认忽略／取消），确认后才会 POST；忽略的项可在「已忽略的更新（N）」折叠区里查看，并可点「查看」或「取消忽略」。取消忽略仅恢复提醒，无需确认；关闭、重新检查、打开插件页、查看都不会改 DSH 数据，也不做多余确认。
- 所有按钮都有 hover / active / focus-visible 的轻量过渡；主按钮 hover 不再变灰，而是更深的主色（暗色主题用适配的文字对比度）。
- 颜色全部使用 DSH 的主题语义 token（背景、文字、边框、警告/错误、主色），支持深色/浅色/跟随系统；暗色下也有独立阴影。
- 提示在打开插件总页、进入插件详情页、切回会话时都不会被卸载（`shell.overlay` 常驻）；只有用户点右上角关闭才会隐藏。
- 界面语言跟随 DSH Desktop 设置：中文显示中文，English 及其他语言统一回退为默认英语（字典只有 `zh`/`en`）。文本来自 slot 的 `t` 与 `ctx.locale`，切换设置无需重启或重新检查，提示会即时切换语言。
- 中英双语；减少动态效果（`prefers-reduced-motion`）时停用动画与过渡。

## 状态与网络

- 状态文件：`<profile>/.plugin-update-watch/state.json`：`runtimeVersion`、`check`（findings/summary/timings/listVersionsHook/settings/syntaxPrecheckEnabled/recentTurnsGuardEnabled/zwordControlEnabled）、`upgradeMaintenance`（`reviewWrap`、`listVersionsHook`）、`ignoredUpdates`、`fingerprint`。
- 路由：`GET /api/plugin-update-watch.state`；`POST /api/plugin-update-watch.check`；`POST /api/plugin-update-watch.ignore`（body `{name}`，只接受未阻塞且可更新的条目）；`POST /api/plugin-update-watch.unignore`（移除一个已忽略的 name）。均为 Connection 的已认证 owner 路由。
- localStorage：`dsh-plugin-update-watch.clean-runtime.v7`（同版本清静确认）、`dsh-plugin-update-watch.position`（拖动位置）。旧版的 `.dismissed-check` 已不使用。
- 网络请求只用 `fetch` 读取 npm registry 的元数据；没有遥测。
- 在「插件 → 已安装」里禁用/删除本 bundle 即可停止。

## 已知边界

- review-wrap 是静态源码检查（确认 DSH 客户端构建仍含选择器依赖的标记），不能证明实际打开变更评审页时 DOM 一定命中。
- 只覆盖 bundle 级别的兼容性；bundle 的 `engines.dsh`/DSH peer 声明被 `evaluatePluginCompatibility` 认定兼容才算可更新候选。registry 插件自动查；本地 `link:` / `file:` 不查；Git 来源目前不能像 npm 那样列出候选版本，会明确列为「无法判断」而不是静默跳过，并提供「打开网页」链接到对应仓库页面（从 `source` 推导 https 地址，去掉凭据和 commit/path 片段）。
- 直接 fetch 不经过 pnpm 的认证/代理配置；自定义私有 registry 需要自身允许匿名 GET 元数据。
- 同指纹的启动复用依赖上次的 `ok`（无任何 failure）；只要上次有无法判断项就会做完整查询重试。新的可用版本如果不是由插件变化或手动重新检查触发，不会在两次 DSH 升级之间主动被发现。
- 每版本一次维护：维护结果只含 review-wrap 兼容性与 hook 状态；阈值/输出设置由独立 bundle 的配置层决定，不由本插件改写。
- 如果没有成功安装/解析 `@deepseek-ai/dsh-app-boot` 或 semver（安装 anchor / `DSH_INSTALL_DIR` 都不可用），检查会记为失败。

## 开发

- `index.js`：Host 半（快速查询、变更监听、只读设置摘要、一次性维护、状态机、四条路由）。
- `lib/analysis.mjs`：finding/兼容性汇总纯函数。
- `lib/maintenance.mjs`：`analyzeReviewWrapMarkers`（review UI 标记）。阈值/输出配置已移到独立 bundle。
- `lib/fast-lookup.mjs`：registry URL 规划、packument 候选选择。
- `client.js`：Client 半（shell.overlay 卡片、拖动/淡入淡出/动画、逐项忽略、状态轮询）。
- 测试（49 个）：在 bundle 目录下、用 DSH 的 Electron Node 运行：

```powershell
$env:ELECTRON_RUN_AS_NODE = '1'
$env:DSH_TEST_ANCHOR = Join-Path $env:DSH_INSTALL_DIR 'package.json'
& $env:DSH_NODE_EXECUTABLE --test --test-force-exit test\analysis.test.mjs test\maintenance.test.mjs test\fast-lookup.test.mjs test\client.test.mjs test\client-render.test.mjs test\host.test.mjs
```

`--test-force-exit` 只用于规避 Electron Node 下 test runner 的 IPC socket 不退出；宿主机代码本身的 interval 由插件卸载清理。
