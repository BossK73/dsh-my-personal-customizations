# PTC 上下文阈值限制

独立的配置 bundle：`@local/dsh-ptc-compaction-threshold`（适用 profile：desktop、web）。

- 启用时在 `cordis.patch.yml` 的 `preset-ptc` 覆盖中把 `compaction-basic.config.thresholdRatio` 设为 `0.65`。
- 停用后该 bundle 的 patch 层不生效，自动恢复 DSH 默认的 `preset-ptc` 配置。
- 这是一个纯配置 bundle：没有 Host/Client 逻辑，也没有运行时服务。
- 这是整块 `preset-ptc` 快照（DSH 的 Loader `config` 是整体替换，不深度合并）。DSH 升级后，`dsh-plugin-update-watch` 的 runtime-change 一次性维护会从新包自带的 `@deepseek-ai/dsh-web-app/presets/ptc.patch.yml` 自动重建本文件，并保留当前 `thresholdRatio`（缺省 0.65）；结果记录在 `upgradeMaintenance.preset`，有 HMR 时用 `reconcileProfile()` 让新 patch 生效。
