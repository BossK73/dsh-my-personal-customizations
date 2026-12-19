# Windows PowerShell 5.1 运行设置

独立的配置 bundle：`@local/dsh-windows-powershell-5.1-runtime`（适用 profile：desktop）。

- 启用时设置 `pwsh-sandbox.config.pwshPath` 为 Windows PowerShell 5.1 的 `powershell.exe`：表达式从运行时的 `SystemRoot`（缺省回退到 `windir` 或进程盘符根）动态生成路径，不含用户名。
- 同时把 `pwsh-sandbox.config.maxOutputBytes` 设为 `8000` 字节。
- 停用后整层 patch 消失，`pwshPath` 和 `maxOutputBytes` 都恢复 DSH 默认值。
- 这是纯配置 bundle：没有 Host/Client 逻辑。配置里的 `!!js` 路径表达式是该 bundle 唯一的动态部分。
- `patch` 的 `config` 是整体替换；如果 profile 的 `cordis.patch.yml` 里另有 `pwsh-sandbox` 配置覆盖（例如旧版安装脚本写的），它会覆盖本 bundle 的值。升级时请移除旧的 profile 覆盖。
