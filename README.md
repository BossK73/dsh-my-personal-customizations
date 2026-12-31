# DSH Desktop 个性化适配套件

七个**独立**的本地 DSH 组合包，用来在新电脑上快速恢复这套能力：

| 插件 | 包名 | 作用 |
|---|---|---|
| **插件兼容性与个性化维护** | `@local/dsh-plugin-update-watch` | DSH Desktop 启动/插件变化时检测兼容性和可用更新；DSH 升级后自动重建阈值快照、检查变更评审换行预览并做运行时自检 |
| **变更评审预览换行** | `@local/dsh-review-wrap-default` | 变更评审界面里自动开启差异预览的换行 |
| **Windows PowerShell 5.1 语法预检** | `@local/dsh-windows-powershell-5.1-syntax-precheck` | `pwsh` 工具执行前用 Windows PowerShell 5.1 自身解析器检查语法；不允许的语法会被拒绝，并在对话框上方短暂显示结果（自动淡出） |
| **PTC 上下文阈值限制** | `@local/dsh-ptc-compaction-threshold` | 启用时把 PTC 预设的 `compaction-basic.config.thresholdRatio` 设为 0.65；停用即恢复 DSH 默认值（0.9） |
| **Windows PowerShell 5.1 运行设置** | `@local/dsh-windows-powershell-5.1-runtime` | 启用时把 `pwsh-sandbox.pwshPath` 设为 Windows PowerShell 5.1（由 `SystemRoot` 动态生成）并把 `maxOutputBytes` 设为 8000 字节；停用即恢复 DSH 默认值 |
| **最近轮次上下文保护** | `@local/dsh-compaction-recent-turns-guard` | 压缩时按用户提交的 turn 保留最近 3 轮（含该轮全部工具调用）；无法保留时依次尝试 2 轮、1 轮，最后全量压缩 |
| **zword 按需启停** | `@local/dsh-zword-control` | 启用时启动/接管本地 zword，首次使用自动下载并校验 zword 0.2.7，把 MCP 按 on-demand 注册到 DSH 并放宽相关超时；停用时注销 MCP、结束 zword 进程树并恢复 DSH 默认超时 |

七个组合包保持独立开关。更新检测只提醒，不会自动安装或更新插件。两个设置 bundle 是纯配置覆盖：启用即生效，停用其 patch 层后恢复 DSH 默认值（`thresholdRatio: 0.9` / `maxOutputBytes: 64000`）。PTC 阈值 bundle 的 `preset-ptc` 配置是整块快照；DSH 升级后 `update-watch` 会用新版本自带的 `ptc.patch.yml` 自动重建该快照（保留当前阈值，默认 0.65），并尝试通过 HMR 让新 patch 生效。最近轮次保护 bundle 与 PTC 阈值完全解耦：它在 Host 内存里包住 `BasicCompactionEngine`，按 `turn/start` / `turn/end` 计算边界，不依赖也不修改 0.65 阈值。`zword 按需启停` bundle 用独立 patch 层临时把 `ptc-runtime` 的 `timeoutMs` / `maxTimeoutMs` 调到 3660000 ms，停用即恢复 DSH 默认值，并注销 MCP、结束其启动或接管的 zword 进程。升级后还会用 `listPlugins().fiberPhase` 对语法预检和最近轮次保护做运行时自检；失败会在面板中标为不兼容。

兼容性检测结果中显示当前阈值、最大输出、语法预检、最近轮次保护、zword 按需启停和换行预览的状态，顺序是：

```text
PTC 预设上下文压缩阈值是 0.65
PowerShell 命令最大输出是 8000 字节
已启用 Windows PowerShell 5.1 语法预检
已启用最近轮次上下文保护
已启用 zword
已启用变更评审换行预览
```

已在 **DSH Desktop 0.4.0-rc.2 / Windows** 上验证；旧六个 bundle 的 `engines.dsh` 要求 `>=0.3.0-rc.3`，新增的 zword bundle 要求 `^0.4.0-rc.2`。不需要构建步骤，也不需要管理员权限。

## 一键安装（新电脑）

1. 安装 DSH Desktop，启动一次到主界面，然后**完全退出**（包括托盘图标）。
2. 下载本仓库：GitHub 页面 `Code → Download ZIP` 解压；或者 `git clone` 到任意目录。
3. 在解压/克隆目录中打开 PowerShell，执行：

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
   ```

   也可以直接双击 `install.cmd`。
4. 脚本成功后会自动启动 DSH Desktop；若用了 `-NoLaunch`，请手动启动。
5. 打开 **插件 → 已安装**，应看到并已启用：
   - 插件兼容性与个性化维护
   - 变更评审预览换行
   - Windows PowerShell 5.1 语法预检
   - PTC 上下文阈值限制
   - Windows PowerShell 5.1 运行设置
   - 最近轮次上下文保护
   - zword 按需启停

### install.ps1 做了什么

- 找到当前 DSH 的 Desktop profile：`%USERPROFILE%\.dsh\profiles\desktop`（可用 `-DshHome` 指定）。
- 把七个组合包复制到稳定目录：`%USERPROFILE%\.dsh\local-bundles\dsh-desktop-compat-suite\`。
- 备份 `profiles\desktop\package.json`、`profiles\desktop\cordis.patch.yml` 为 `*.bak-时间戳`。
- 通过 DSH Desktop 自带的 CLI + 自带的 pnpm 安装并自动启用七个包：

  ```text
  ...\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js plugin --profile desktop add <七个插件目录>
  ```

  它会在 `package.json` 写入七条 `link:` 依赖、把七个包名加入 `dsh.profile.bundles`，并更新锁文件和 `node_modules` 链接。**不修改 DSH 安装文件**。
- 运行 `scripts\migrate-profile.mjs` 清理旧版写入 profile 的覆盖（旧 `preset-ptc` 阈值覆盖、旧 `pwsh-sandbox` 的 maxOutputBytes/pwshPath 覆盖），以及与本仓库安装记录完全一致的旧 `mcp-server-zword` insert 行（改由 zword bundle 动态注册）。只有与旧生成内容完全相同的块才删除；有人工修改则保留并警告。这样新的配置 bundle 才能生效并在停用时恢复默认。
- `pwshPath` 现在由 Windows PowerShell 5.1 运行设置 bundle 的 `!!js` 表达式在运行时从 `SystemRoot` 生成（回退 `windir` / 系统盘 `Windows` 探测），不含用户名；`maxOutputBytes` 8000 也在同一 bundle 的 `pwsh-sandbox.config` 中。
- 把仓库中的 `config\AGENTS.md` 安装为 `%USERPROFILE%\.dsh\AGENTS.md`。内容相同则跳过；已有且不同则先备份为 `AGENTS.md.bak-时间戳` 再替换。

可用参数：

```text
-DshHome <path>       默认 %USERPROFILE%\.dsh（或 $env:DSH_HOME）
-DshInstallDir <path> 默认自动查找 DeepSeek Harness 安装；可传 ...\resources\app.asar\dsh
-SkipAgents           不改动 %USERPROFILE%\.dsh\AGENTS.md
-NoLaunch             安装完不自动启动 DSH
-SkipProcessCheck     跳过“DSH 正在运行”的检查（一般不要用）
```

如果脚本提示找不到 DeepSeek Harness，请用 `-DshInstallDir` 指向 `…\DeepSeek Harness\resources\app.asar\dsh`。

### 手动安装（UI 路线）

若不想跑脚本：在解压目录里找到 `plugins\` 下的七个目录，在 DSH 的 **插件 → 添加插件** 里分别输入它们的绝对路径即可。手动路线不会安装 `AGENTS.md`，也不会清理旧版 profile 覆盖。zword 按需启停首次启用会自动下载约 43 MB 的 zword 0.2.7 Windows x64 压缩包并校验。

## 更新 / 卸载

- **更新**：重新下载新版仓库，完全退出 DSH 后再次运行 `install.ps1`。旧插件副本会改名为 `…old-时间戳` 保留，`package.json`、`cordis.patch.yml`、`AGENTS.md` 都有时间戳备份。
- **停用调参**：停用「PTC 上下文阈值限制」或「Windows PowerShell 5.1 运行设置」后即恢复 DSH 默认值；再启用即恢复设置。无需重启（HMR 会重新检查）。
- **卸载**：在 **插件 → 已安装** 里卸载七个项目（或关闭开关），然后可手动删除 `%USERPROFILE%\.dsh\local-bundles\dsh-desktop-compat-suite\`。
- `AGENTS.md` 不会被卸载自动还原。
- 不要复制本机的 `cordis.patch.yml` 个人设置。安装脚本会优先移除旧的自动生成覆盖。

## 上传到 GitHub

在 GitHub 新建一个空仓库（不要勾选 README）。仓库名可自取（例如 `dsh-my-personal-customizations`）。如果你要把最新快照作为唯一提交，用本地的 `github-single` 分支；`main` 保留完整开发历史：

```powershell
git remote add origin https://github.com/<你的账号>/<仓库名>.git
git push -u origin github-single:main
```

之后换电脑只需 `git clone https://github.com/<你的账号>/<仓库名>.git`（或下载 ZIP），再执行 `install.ps1`。

## 对原 DSH 的改动

完整清单见 [docs/DSH-CHANGES.md](docs/DSH-CHANGES.md)。要点：

- 没改 DSH 的安装目录 / `app.asar`。
- 运行时并不完全零改动：`dsh-plugin-update-watch` 在 Host 内存里包装 `pluginManager.listVersions` / `listBundles`；`dsh-review-wrap-default` 用 MutationObserver 点击自带换行按钮；`dsh-windows-powershell-5.1-syntax-precheck` 注册 `tools/pre-execute`，在 `pwsh` 命令执行前用 5.1 解析器预检；`dsh-compaction-recent-turns-guard` 在 Host 内存里包装 `BasicCompactionEngine` 的压缩入口；`dsh-zword-control` 在启用时启动/接管 zword-mcp、为它注入 Bearer token 并注册 MCP，在停用时注销并释放进程。
- 持久化改动：`package.json` 的七条 `link:` 依赖和七个 `dsh.profile.bundles` 包名；`AGENTS.md`；三个配置覆盖 bundle 通过自己的 patch 层覆盖 `preset-ptc` / `pwsh-sandbox` / `ptc-runtime`。`update-watch` 只读取并显示当前设置，不再改 `preset-ptc`。zword 的首次安装与运行数据位于 `%LOCALAPPDATA%\zword`，令牌存于 DSH 凭据 `ZWORD_MCP_HTTP_TOKEN`。
- 新插件不会写进「插件兼容性与个性化维护」的代码或数据；每个能力都是独立 bundle。

## 文件

- `install.ps1` / `install.cmd` — 一键安装与启用。
- `plugins/dsh-plugin-update-watch/` — 插件兼容性与个性化维护（含 README、源码和测试）。
- `plugins/dsh-review-wrap-default/` — 变更评审预览换行。
- `plugins/dsh-windows-powershell-5.1-syntax-precheck/` — Windows PowerShell 5.1 语法预检。
- `plugins/dsh-ptc-compaction-threshold/` — PTC 上下文阈值限制（0.65）配置 bundle。
- `plugins/dsh-windows-powershell-5.1-runtime/` — Windows PowerShell 5.1 运行设置（pwshPath + maxOutputBytes 8000）bundle。
- `plugins/dsh-compaction-recent-turns-guard/` — 最近轮次上下文保护（严格 3→2→1→全量压缩）bundle。
- `plugins/dsh-zword-control/` — zword 按需启停、首次下载校验、MCP 动态注册与超时横幅 bundle。
- `scripts/migrate-profile.mjs` — 安全地移除旧版自动生成的 profile 覆盖。
- `config/AGENTS.md` — 安装到 `%USERPROFILE%\.dsh\AGENTS.md` 的指令文件。
- `docs/DSH-CHANGES.md` — 对原 DSH 的改动审计。
- 测试：83 个（update-watch 49 个、语法预检 7 个、最近轮次保护 9 个、zword 控制 18 个）。
