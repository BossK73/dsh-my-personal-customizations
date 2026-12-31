# 最近轮次上下文保护

`@local/dsh-compaction-recent-turns-guard`（适用 profile：desktop）在上下文压缩时按用户提交的 **turn** 做保留边界，不用 token 比例猜。

- 每个 turn 从 `turn/start` 到 `turn/end`，包含其中的全部 step、assistant 消息、工具调用/结果、注入上下文和 steering。
- 优先逐字保留最近 **3 个** turn，只摘要更旧的范围；如果算不出/无法达到阈值，依次改试 2 个、1 个 turn；还不行最后用全量压缩。
- 自动压力、模型切换压力、provider 的 context-overflow 恢复和 `/compact` 手动压缩四条路径都套用这套策略。
- **不修改也不依赖 PTC 阈值 0.65**：判定“仍高于阈值”时读当前 `BasicCompactionEngine.config` 解析出的阈值；另一个 PTC 阈值 bundle 启用/停用、或阈值改成其它值时，本 bundle 仍独立工作。
- 压缩检查点（`<compacted-summary>` 的 `user/message`，source 为 `compact-checkpoint`）不算作最近用户提交，也不作为 turn 边界；否则上一份旧摘要会被误算成当前轮。
- DSH 升级后由 `dsh-plugin-update-watch` 用 `listPlugins()` 做运行时自检：若该 bundle 已启用但 Loader row 不是 `fiberPhase: active`（例如内部接口变更导致 apply 失败），兼容性面板会显示「运行时自检失败，按不兼容处理」。

## 如何工作

DSH 自带的 `dsh-compaction-basic` 只有按 token 预算的 `retainTokens`/`retainRatio`，并且 `/compact` 与 context-overflow 路径传入 0 会放弃近期保护。本 bundle 不修改 DSH 安装文件：它在 Host 内存中包住已安装 `BasicCompactionEngine` 的 `compactIfNeeded` / `compactPressure` / `compactNow` 原型方法，用从 DSH 安装位置加载的同一份 `selectCompactableRange`、`compactSurfaceRegion` 等实现来做区间选择和事务。停用 bundle（HMR 卸载）时恢复原方法。

边界选择：从当前 priced surface 末尾向前按 `turn/start`/`turn/end` 的 turn 标签统计连续的不同 turn；找到第 N 个完整 turn 的第一个节点（turn 内部全部 step 不拆），再通过内置 `selectCompactableRange` 的边界校验和工具配对保护确定压缩范围。若没有更旧的前缀可压，或保留 N 轮压缩后仍在阈值以上，就降级 N→N−1。最后全量压缩仍用内置选择（保留最后一个平衡单元）。

依赖：`dsh-compaction-basic` 的内部编译模块和导出结构（DSH 0.4.0-rc.2 验证）。0.4 的自动压缩改为 `compactRange(start, end, agent, options, signal)` + `routedBudgets()`（quoteTokens/quoteBeforeSummary/includeFailedToolCalls/maxSummaryOmissions/toolResultLimits），压力路径额外传 `checkpointLimitTokens`；`selectCompactableRange` 的第 4 个参数 `keepUnread` 在 pressure/`/compact` 传 `true`、overflow 传 `false`。旧版 `compactionRetries` 已被 0.4 拒绝，回退次数在缺失时按 0 次处理（仍保留一次全量回退）。若未来 DSH 改动这些私有方法或导出，本 bundle 会启动失败而不是静默失效；届时需按新版本更新。
