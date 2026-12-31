window.__ModuleLoader__.load({
  id: '@local/dsh-plugin-update-watch',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'pluginUpdateWatch'
    const STATE_URL = 'api/plugin-update-watch.state'
    const CHECK_URL = 'api/plugin-update-watch.check'
    const IGNORE_URL = 'api/plugin-update-watch.ignore'
    const UNIGNORE_URL = 'api/plugin-update-watch.unignore'
    const CLEAN_ACK_KEY = 'dsh-plugin-update-watch.clean-runtime.v7'
    const POSITION_KEY = 'dsh-plugin-update-watch.position'
    const FRESH_OPAQUE_MS = 4000
    const TOP_SAFE = 176

    const zh = {
      titleUpdated: 'DSH 已更新到 {runtime}',
      titleCheck: '插件兼容性与个性化维护',
      onlyCheck: '只检查兼容性与可用更新，不会自动安装插件。',
      checking: '正在检查插件兼容性和可用更新…',
      checkingUpgrade: 'DSH 已更新。正在检查插件…',
      phaseListing: '正在读取已安装插件…',
      phaseMetadata: '正在并行查询 npm 元数据（{done}/{total}）…',
      phaseEvaluating: '正在评估兼容性…',
      phaseRefresh: '正在检查插件兼容性与可用更新（{done}/{total}）…',
      summaryUpdates: '{count} 个插件可更新',
      summaryBlocked: '{count} 个插件不兼容',
      summaryFailed: '{count} 个网络插件无法判断兼容性',
      summaryCheckError: '无法读取已安装插件列表：{reason}',
      allGood: '已运行检查：插件都兼容，没有可用的新版本。',
      noRegistry: '已运行检查：没有可自动检查的插件。',
      current: '{count} 个已是最新',
      skipped: '{count} 个本地插件未自动检查',
      ignoredUpdates: '{count} 个可更新插件已忽略',
      badgeUpdate: '可更新',
      badgeBlocked: '不兼容',
      badgeFailed: '无法判断',
      failureNetwork: '网络不可用',
      failureTimeout: '请求超时',
      failureHttp: 'registry 返回 HTTP {status}',
      failureNotFound: 'registry 中找不到该插件',
      failureInvalidData: 'registry 元数据格式异常',
      failureNotUpdatable: '不是 registry 安装的插件',
      failureGitSource: 'Git 来源，无法自动判断可用更新',
      failureUnknownSource: '无法自动判断插件来源',
      failureUnknown: '未知原因',
      requirementText: '当前版本不兼容：{requirements}',
      blockedOnlyDetail: '没有找到兼容当前 DSH 的新版本',
      failureDetail: '无法判断兼容性：{reason}',
      view: '查看',
      openWeb: '打开网页',
      ignoreFinding: '忽略',
      unignore: '取消忽略',
      unignoreFailed: '取消忽略失败：{reason}',
      ignoredSection: '已忽略的更新（{count}）',
      ignoredHint: '下次 DSH 升级前不再提醒',
      ignoredOnly: '已忽略 {count} 个插件的更新',
      ignoreConfirmTitle: '忽略 {name} 的更新提醒？',
      ignoreConfirmText: '本版本 DSH 内不再提示它的可用更新，直到下次 DSH 升级。',
      confirmIgnore: '确认忽略',
      cancel: '取消',
      openPlugins: '打开插件页',
      recheck: '重新检查',
      dismiss: '关闭',
      dragHint: '按住这里可拖动提醒',
      recheckFailed: '无法开始检查：{reason}',
      ignoreFailed: '忽略失败：{reason}',
      checkedAt: '检查时间：{time}',
      maintTitle: 'DSH 升级后的自动维护',
      maintThresholdIs: 'PTC 预设上下文压缩阈值是 {value}',
      maintMaxOutputIs: 'PowerShell 命令最大输出是 {value} 字节',
      maintConfigError: '无法读取当前配置：{reason}',
      maintWrapEnabled: '已启用变更评审换行预览',
      maintWrapDisabled: '未启用变更评审换行预览：{reason}',
      maintReviewMissing: '未安装变更评审换行预览插件',
      maintReviewDisabled: '变更评审换行预览已停用',
      maintReviewNotLive: '变更评审换行预览插件未激活',
      maintReviewMarkers: 'DSH 变更评审界面已不含变更评审换行预览控件',
      maintReviewError: '检查出错：{detail}',
      maintReviewUnknown: '无法读取插件列表',
      maintHookOk: '刷新检查接入正常',
      maintHookFailed: '刷新检查接入失效：{reason}',
      syntaxPrecheckEnabled: '已启用 Windows PowerShell 5.1 语法预检',
      syntaxPrecheckDisabled: '未启用 Windows PowerShell 5.1 语法预检',
      recentTurnsGuardEnabled: '已启用最近轮次上下文保护',
      recentTurnsGuardDisabled: '未启用最近轮次上下文保护',
      zwordControlEnabled: '已启用 zword',
      zwordControlDisabled: '未启用 zword',
      runtimeSelfCheckFailed: '运行时自检失败，按不兼容处理：{feature}（{detail}）',
      featureSyntaxPrecheck: 'Windows PowerShell 5.1 语法预检',
      featureRecentTurnsGuard: '最近轮次上下文保护',
      featureRuntime: '运行时',
    }

    const en = {
      titleUpdated: 'DSH updated to {runtime}',
      titleCheck: 'Plugin compatibility and personalization maintenance',
      onlyCheck: 'Checks compatibility and available updates only. It never installs a plugin automatically.',
      checking: 'Checking plugin compatibility and available updates…',
      checkingUpgrade: 'DSH updated. Checking plugins…',
      phaseListing: 'Reading installed plugins…',
      phaseMetadata: 'Querying npm metadata in parallel ({done}/{total})…',
      phaseEvaluating: 'Evaluating compatibility…',
      phaseRefresh: 'Checking plugin compatibility and updates ({done}/{total})…',
      summaryUpdates: '{count} plugin(s) can be updated',
      summaryBlocked: '{count} incompatible',
      summaryFailed: '{count} network plugin(s): compatibility unknown',
      summaryCheckError: 'Could not read the installed plugin list: {reason}',
      allGood: 'Check complete: every plugin is compatible and no newer version is available.',
      noRegistry: 'Check complete: no plugins can be checked automatically.',
      current: '{count} up to date',
      skipped: '{count} local plugin(s) were not auto-checked',
      ignoredUpdates: '{count} update-available plugin(s) ignored',
      badgeUpdate: 'Update available',
      badgeBlocked: 'Incompatible',
      badgeFailed: 'Unknown',
      failureNetwork: 'network unavailable',
      failureTimeout: 'request timed out',
      failureHttp: 'registry returned HTTP {status}',
      failureNotFound: 'plugin not found on the registry',
      failureInvalidData: 'invalid registry metadata',
      failureNotUpdatable: 'not installed from a registry',
      failureGitSource: 'Git source — update availability cannot be checked automatically',
      failureUnknownSource: 'plugin source could not be determined',
      failureUnknown: 'unknown reason',
      requirementText: 'Current version is incompatible: {requirements}',
      blockedOnlyDetail: 'No newer version compatible with this DSH was found',
      failureDetail: 'Compatibility unknown: {reason}',
      view: 'View',
      openWeb: 'Open webpage',
      ignoreFinding: 'Ignore',
      unignore: 'Stop ignoring',
      unignoreFailed: 'Could not stop ignoring: {reason}',
      ignoredSection: 'Ignored updates ({count})',
      ignoredHint: 'Not shown again until the next DSH upgrade',
      ignoredOnly: '{count} plugin update(s) ignored',
      ignoreConfirmTitle: 'Ignore update reminders for {name}?',
      ignoreConfirmText: 'Its available updates will not be shown again until the next DSH upgrade.',
      confirmIgnore: 'Confirm ignore',
      cancel: 'Cancel',
      openPlugins: 'Open Plugins page',
      recheck: 'Check again',
      dismiss: 'Close',
      dragHint: 'Drag here to move this notice',
      recheckFailed: 'Could not start a check: {reason}',
      ignoreFailed: 'Could not ignore: {reason}',
      checkedAt: 'Checked at {time}',
      maintTitle: 'Automatic post-upgrade maintenance',
      maintThresholdIs: 'PTC preset context compaction threshold is {value}',
      maintMaxOutputIs: 'PowerShell command max output is {value} bytes',
      maintConfigError: 'Could not read the current configuration: {reason}',
      maintWrapEnabled: 'Review line-wrap preview is enabled',
      maintWrapDisabled: 'Review line-wrap preview is not enabled: {reason}',
      maintReviewMissing: 'the review line-wrap preview plugin is not installed',
      maintReviewDisabled: 'review line-wrap preview is disabled',
      maintReviewNotLive: 'the review line-wrap preview plugin is not active',
      maintReviewMarkers: 'the DSH review UI no longer has the review line-wrap preview control',
      maintReviewError: 'check error: {detail}',
      maintReviewUnknown: 'the installed plugin list is unavailable',
      maintHookOk: 'Refresh check integration ok',
      maintHookFailed: 'Refresh check integration failed: {reason}',
      syntaxPrecheckEnabled: 'Windows PowerShell 5.1 syntax precheck is enabled',
      syntaxPrecheckDisabled: 'Windows PowerShell 5.1 syntax precheck is not enabled',
      recentTurnsGuardEnabled: 'Recent-turn context protection is enabled',
      recentTurnsGuardDisabled: 'Recent-turn context protection is not enabled',
      zwordControlEnabled: 'zword is enabled',
      zwordControlDisabled: 'zword is not enabled',
      runtimeSelfCheckFailed: 'Runtime self-check failed (treated as incompatible): {feature} ({detail})',
      featureSyntaxPrecheck: 'Windows PowerShell 5.1 syntax precheck',
      featureRecentTurnsGuard: 'Recent-turn context protection',
      featureRuntime: 'runtime',
    }

    const CSS = [
      ".dsh-puw-wrap{position:fixed;top:176px;right:20px;z-index:1100;width:min(440px,calc(100vw - 32px));font:inherit;color:var(--dsw-alias-label-primary,#111827);pointer-events:auto;transition:opacity .22s ease;will-change:opacity}",
      "@media (hover:hover){.dsh-puw-wrap:not(:hover):not(:focus-within):not(.dsh-puw-dragging):not(.dsh-puw-fresh){opacity:.42}}",
      ".dsh-puw-wrap.dsh-puw-fresh{opacity:1}",
      ".dsh-puw-wrap.dsh-puw-dragging{opacity:1;transition:none}",
      ".dsh-puw-card{background:var(--dsw-alias-bg-overlay,#e9ecf2);color:var(--dsw-alias-label-primary,#111827);border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:var(--dsw-radius-lg,14px);box-shadow:0 12px 32px rgba(0,0,0,.16);padding:16px 18px 14px;line-height:1.5;animation:dsh-puw-enter 180ms cubic-bezier(.2,.8,.2,1)}",
      "body[data-ds-dark-theme] .dsh-puw-card{box-shadow:0 16px 38px rgba(0,0,0,.5)}",
      "@keyframes dsh-puw-enter{from{opacity:0;transform:translateY(-6px) scale(.985)}to{opacity:1;transform:none}}",
      ".dsh-puw-head{display:flex;gap:10px;align-items:flex-start}",
      ".dsh-puw-icon{flex:none;display:grid;place-items:center;width:28px;height:28px;color:var(--dsw-alias-state-business-primary,#4176e6)}",
      ".dsh-puw-titles{flex:1;min-width:0;cursor:grab;user-select:none;touch-action:none}",
      ".dsh-puw-dragging .dsh-puw-titles{cursor:grabbing}",
      ".dsh-puw-title{font-size:14px;font-weight:600;letter-spacing:.01em}",
      ".dsh-puw-muted{font-size:12px;color:var(--dsw-alias-label-secondary,#576170);margin-top:2px}",
      ".dsh-puw-close{flex:none;display:inline-grid;place-items:center;width:24px;height:24px;margin:-3px -5px 0 0;background:transparent;border:0;border-radius:7px;color:var(--dsw-alias-label-secondary,#576170);font-size:18px;line-height:1;cursor:pointer;transition:background-color .14s ease,color .14s ease,transform .1s ease}",
      ".dsh-puw-close:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,.06));color:var(--dsw-alias-label-primary,#111827)}",
      ".dsh-puw-close:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active,rgba(38,49,72,.1));transform:scale(.92)}",
      ".dsh-puw-summary{margin:12px 0 0;font-size:13px;font-weight:600}",
      ".dsh-puw-sub{font-size:12px;color:var(--dsw-alias-label-secondary,#576170);margin-top:2px}",
      ".dsh-puw-maint{margin:10px 0 0;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));font-size:12px}",
      ".dsh-puw-maint-title{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,#576170);margin-bottom:3px}",
      ".dsh-puw-maint-line{color:var(--dsw-alias-label-secondary,#576170);line-height:1.55;word-break:break-word}",
      ".dsh-puw-list{list-style:none;margin:10px 0 0;padding:0;display:flex;flex-direction:column;gap:8px;max-height:42vh;overflow:auto}",
      ".dsh-puw-item{border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));background:var(--dsw-alias-bg-layer-1,#fff);border-radius:10px;padding:8px 10px;animation:dsh-puw-rise 180ms ease both}",
      "@keyframes dsh-puw-rise{from{opacity:0;transform:translateY(3px)}to{opacity:1;transform:none}}",
      ".dsh-puw-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}",
      ".dsh-puw-name{font-size:13px;font-weight:600;word-break:break-word}",
      ".dsh-puw-versions{font-size:12px;color:var(--dsw-alias-label-secondary,#576170);font-family:var(--dsw-font-family-mono,ui-monospace,SFMono-Regular,Consolas,monospace)}",
      ".dsh-puw-badge{font-size:11px;border-radius:999px;padding:1px 7px;background:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,.06));white-space:nowrap;font-weight:600}",
      ".dsh-puw-badge-update{color:var(--dsw-alias-state-business-primary,#4176e6);background:var(--dsw-alias-state-business-tertiary,#e4edfd)}",
      ".dsh-puw-badge-blocked{color:var(--dsw-alias-state-error-primary,#ec1313);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ec1313) 13%,transparent)}",
      ".dsh-puw-badge-failed{color:var(--dsw-alias-state-warn-label,#dd8629);background:var(--dsw-alias-state-warn-tertiary,#fef5e7)}",
      ".dsh-puw-detail{font-size:12px;color:var(--dsw-alias-label-secondary,#576170);margin-top:2px;word-break:break-word}",
      ".dsh-puw-rowactions{display:flex;gap:8px;align-items:center;margin-left:auto}",
      ".dsh-puw-view{background:transparent;border:1px solid transparent;color:var(--dsw-alias-state-business-primary,#4176e6);font:inherit;font-size:12px;cursor:pointer;padding:2px 6px;border-radius:6px;transition:background-color .14s ease,color .14s ease,transform .1s easetext-decoration:none}",
      ".dsh-puw-view:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,.06));color:var(--dsw-alias-label-primary,#111827)}",
      ".dsh-puw-view:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active,rgba(38,49,72,.1));transform:scale(.96)}",
      ".dsh-puw-ignore{color:var(--dsw-alias-label-secondary,#576170)}",
      ".dsh-puw-ignore:hover:not(:disabled){color:var(--dsw-alias-state-warn-label,#dd8629)}",
      ".dsh-puw-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:12px}",
      ".dsh-puw-btn{font:inherit;font-size:12px;padding:5px 10px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));background:transparent;color:var(--dsw-alias-label-primary,#111827);cursor:pointer;transition:background-color .14s ease,border-color .14s ease,color .14s ease,transform .1s ease,box-shadow .14s ease}",
      ".dsh-puw-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,.06));border-color:var(--dsw-alias-border-l3,rgba(0,0,0,.2))}",
      ".dsh-puw-btn:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active,rgba(38,49,72,.1));transform:translateY(1px)}",
      ".dsh-puw-btn:disabled{opacity:.4;cursor:not-allowed}",
      ".dsh-puw-btn-primary{border-color:transparent;background:var(--dsw-alias-button-info-fill,#4176e6);color:var(--dsw-alias-label-on-color,#fff);font-weight:600}",
      ".dsh-puw-btn-primary:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-button-info-fill,#4176e6) 82%,#000);border-color:transparent;box-shadow:0 4px 12px color-mix(in srgb,var(--dsw-alias-button-info-fill,#4176e6) 28%,transparent)}",
      ".dsh-puw-btn-primary:active:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-button-info-fill,#4176e6) 70%,#000);transform:translateY(1px);box-shadow:none}",
      "body[data-ds-dark-theme] .dsh-puw-btn-primary{color:var(--dsw-static-neutral-bluish-1000,#0f1115)}",
      "body[data-ds-dark-theme] .dsh-puw-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-info-hover,#4176e6)}",
      "body[data-ds-dark-theme] .dsh-puw-btn-primary:active:not(:disabled){background:var(--dsw-alias-button-info-fill,#7aaaff)}",
      ".dsh-puw-confirm{margin-top:8px;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-state-warn-tertiary,#fef5e7);border:1px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary,#f59e0b) 55%,transparent);box-shadow:inset 3px 0 0 var(--dsw-alias-state-warn-primary,#f59e0b);animation:dsh-puw-rise 150ms ease both}",
      ".dsh-puw-confirm-text{font-size:12px;font-weight:600;line-height:1.45}",
      ".dsh-puw-confirm-sub{font-size:12px;color:var(--dsw-alias-label-secondary,#576170);margin-top:2px}",
      ".dsh-puw-confirm-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}",
      ".dsh-puw-btn-warn{border-color:transparent;background:var(--dsw-alias-state-warn-primary,#f59e0b);color:var(--dsw-static-neutral-bluish-1000,#0f1115);font-weight:600}",
      ".dsh-puw-btn-warn:hover:not(:disabled){background:var(--dsw-alias-state-warn-label,#dd8629);border-color:transparent;box-shadow:0 3px 10px color-mix(in srgb,var(--dsw-alias-state-warn-primary,#f59e0b) 35%,transparent)}",
      ".dsh-puw-btn-warn:active:not(:disabled){background:var(--dsw-alias-state-warn-primary,#f59e0b);transform:translateY(1px)}",
      ".dsh-puw-ignored{margin-top:10px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));font-size:12px}",
      ".dsh-puw-ignored summary{cursor:pointer;font-weight:600;color:var(--dsw-alias-label-secondary,#576170);border-radius:6px;padding:2px 4px;margin-left:-4px;list-style-position:inside;transition:background-color .14s ease,color .14s ease}",
      ".dsh-puw-ignored summary:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,.06));color:var(--dsw-alias-label-primary,#111827)}",
      ".dsh-puw-ignored summary:active{background:var(--dsw-alias-interactive-bg-active,rgba(38,49,72,.1))}",
      ".dsh-puw-ignored-hint{font-size:11px;color:var(--dsw-alias-label-secondary,#576170);margin:2px 0 4px}",
      ".dsh-puw-ignored .dsh-puw-list{max-height:26vh;margin-top:6px}",
      ".dsh-puw-error{font-size:12px;color:var(--dsw-alias-state-error-primary,#ec1313);margin-top:8px}",
      ".dsh-puw-spin{display:inline-block;width:14px;height:14px;border:2px solid var(--dsw-alias-border-l2,rgba(0,0,0,.15));border-top-color:var(--dsw-alias-state-business-primary,#4176e6);border-radius:50%;animation:dsh-puw-spin 900ms linear infinite;vertical-align:-2px;margin-right:8px}",
      "@keyframes dsh-puw-spin{to{transform:rotate(360deg)}}",
      ".dsh-puw-progress{height:3px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,.06));overflow:hidden;margin-top:10px}",
      ".dsh-puw-progress>span{display:block;width:30%;height:100%;border-radius:inherit;background:linear-gradient(90deg,transparent,var(--dsw-alias-state-business-primary,#4176e6),transparent);animation:dsh-puw-sweep 1.1s ease-in-out infinite}",
      "@keyframes dsh-puw-sweep{0%{transform:translateX(-120%)}100%{transform:translateX(420%)}}",
      ".dsh-puw-wrap :is(button,summary):focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#4176e6);outline-offset:2px}",
      "@media (max-width:600px){.dsh-puw-wrap{top:96px;right:12px;left:12px;width:auto}}",
      "@media (prefers-reduced-motion:reduce){.dsh-puw-card,.dsh-puw-item,.dsh-puw-progress>span,.dsh-puw-spin,.dsh-puw-confirm{animation:none!important}.dsh-puw-wrap{transition:none}.dsh-puw-wrap *{transition:none!important}}",
    ].join('\n')

    function readCleanRuntime() {
      try { return window.localStorage.getItem(CLEAN_ACK_KEY) || '' } catch { return '' }
    }
    function writeCleanRuntime(runtime) {
      try { window.localStorage.setItem(CLEAN_ACK_KEY, runtime) } catch { /* storage unavailable */ }
    }
    function readPosition() {
      try {
        const parsed = JSON.parse(window.localStorage.getItem(POSITION_KEY) || 'null')
        if (parsed && Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
          const width = Number.isFinite(window.innerWidth) ? window.innerWidth : 1200
          const height = Number.isFinite(window.innerHeight) ? window.innerHeight : 800
          return { x: Math.max(0, Math.min(parsed.x, Math.max(0, width - 80))), y: Math.max(TOP_SAFE, Math.min(parsed.y, Math.max(TOP_SAFE, height - 40))) }
        }
      } catch { /* no saved position */ }
      return null
    }
    function writePosition(position) {
      try { window.localStorage.setItem(POSITION_KEY, JSON.stringify(position)) } catch { /* storage unavailable */ }
    }

    function statusOf(finding) {
      if (finding.candidate) return 'update'
      if (finding.blocked) return 'blocked'
      if (finding.failure) return 'failed'
      if (finding.kind === 'local') return 'skipped'
      if (finding.kind === 'registry') return 'current'
      /* git/remote/other without a failure is still undetermined, not up to date */
      return 'failed'
    }

    function failureReasonText(t, failure) {
      if (!failure) return t('failureUnknown')
      switch (failure.problem) {
        case 'network': return t('failureNetwork')
        case 'timeout': return t('failureTimeout')
        case 'http': return typeof failure.status === 'number' ? t('failureHttp', { status: failure.status }) : t('failureUnknown')
        case 'not-found': return t('failureNotFound')
        case 'invalid-data': return t('failureInvalidData')
        case 'not-updatable': return t('failureNotUpdatable')
        case 'git-source': return t('failureGitSource')
        case 'unknown-source': return t('failureUnknownSource')
        default: return t('failureUnknown')
      }
    }

    function requirementsText(requirements) {
      return Object.entries(requirements || {})
        .map(([name, range]) => name === 'engines.dsh' ? 'engines.dsh ' + range : name + ' ' + range)
        .join(', ')
    }

    function ShieldIcon() {
      return h('svg', { viewBox: '0 0 24 24', width: 24, height: 24, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M12 3 5 6v5c0 4.4 2.9 8.2 7 10 4.1-1.8 7-5.6 7-10V6l-7-3Z' }),
        h('path', { d: 'm8.8 12 2.2 2.2 4.4-4.5' }))
    }

    function Notice(props) {
      const translate = props.translate
      const t = typeof props.t === 'function' ? props.t : translate
      const openBundle = props.openBundle
      const openList = props.openList
      const [snapshot, setSnapshot] = React.useState(null)
      const [hiddenId, setHiddenId] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [actionError, setActionError] = React.useState(null)
      const [confirmIgnore, setConfirmIgnore] = React.useState(null)
      const [ignoredPeek, setIgnoredPeek] = React.useState(false)
      const [reload, setReload] = React.useState(0)
      const [cleanShownId, setCleanShownId] = React.useState(null)
      const [freshNotice, setFreshNotice] = React.useState(true)
      const [position, setPosition] = React.useState(readPosition)
      const [dragging, setDragging] = React.useState(false)
      const wrapRef = React.useRef(null)
      const dragRef = React.useRef(null)
      const positionRef = React.useRef(position)
      positionRef.current = position

      React.useEffect(() => {
        let cancelled = false
        let timer = 0
        const tick = async () => {
          try {
            const response = await fetch(STATE_URL, { cache: 'no-store' })
            if (!response.ok) throw new Error('HTTP ' + response.status)
            const body = await response.json()
            if (cancelled) return
            setSnapshot(body)
            const hasCheck = body && body.state && body.state.check
            const stale = !!(body && body.state && body.state.runtimeVersion !== body.currentRuntime)
            timer = window.setTimeout(tick, body.checking ? 250 : stale ? 700 : hasCheck ? 250 : 800)
          } catch (_error) {
            if (cancelled) return
            timer = window.setTimeout(tick, 10000)
          }
        }
        void tick()
        return () => { cancelled = true; window.clearTimeout(timer) }
      }, [reload])

      /* Drag persistence uses window listeners; the latest position lives in a ref. */
      React.useEffect(() => {
        const move = (event) => {
          const drag = dragRef.current
          if (!drag) return
          const rect = wrapRef.current ? wrapRef.current.getBoundingClientRect() : { width: 440, height: 200 }
          const maxX = Math.max(0, (window.innerWidth || 1200) - rect.width)
          const maxY = Math.max(0, (window.innerHeight || 800) - rect.height)
          const next = { x: Math.max(0, Math.min(event.clientX - drag.dx, maxX)), y: Math.max(TOP_SAFE, Math.min(event.clientY - drag.dy, maxY)) }
          positionRef.current = next
          setPosition(next)
        }
        const end = () => {
          if (!dragRef.current) return
          dragRef.current = null
          setDragging(false)
          writePosition(positionRef.current)
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', end)
        window.addEventListener('pointercancel', end)
        return () => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', end)
          window.removeEventListener('pointercancel', end)
        }
      }, [])

      /* A clean upgrade result is an acknowledgement, not a standing warning. */
      React.useEffect(() => {
        if (!snapshot || snapshot.checking === true) return
        const state0 = snapshot.state
        const check0 = state0 && state0.check
        const rt = snapshot.currentRuntime
        if (!check0 || state0.runtimeVersion !== rt || check0.runtimeVersion !== rt) return
        const ignored0 = new Set(state0.ignoredUpdates && state0.ignoredUpdates.runtimeVersion === rt ? state0.ignoredUpdates.names : [])
        let active = 0
        let ignored = 0
        for (const finding of check0.findings || []) {
          const status = statusOf(finding)
          if (status === 'update' && ignored0.has(finding.name)) { ignored += 1; continue }
          if (status === 'update' || status === 'blocked' || status === 'failed') active += 1
        }
        if (check0.error) active += 1 /* an inventory failure is never a clean acknowledgement */
        if (check0.trigger === 'manual') {
          /* An explicit check (our button or the built-in Refresh hook) always shows its result. */
          if (readCleanRuntime() !== rt) writeCleanRuntime(rt)
          setCleanShownId(check0.id)
          return
        }
        if (active !== 0 || ignored > 0) return
        if (readCleanRuntime() === rt) return
        writeCleanRuntime(rt)
        setCleanShownId(check0.id)
      }, [snapshot])

      /* Keep an acknowledged clean notice until the user closes it or a fresher result arrives. */

      /* A newly shown notice stays fully opaque for a grace period before idle translucency can apply. */
      const noticeKey = snapshot === null ? null
        : snapshot.checking === true ? 'checking:' + (snapshot.checkingStartedAt || snapshot.checkingTrigger || '')
          : 'result:' + (snapshot.state && snapshot.state.check ? snapshot.state.check.id : '')
      React.useEffect(() => {
        if (noticeKey === null) return
        setFreshNotice(true)
        const timer = window.setTimeout(() => setFreshNotice(false), FRESH_OPAQUE_MS)
        return () => window.clearTimeout(timer)
      }, [noticeKey])

      if (snapshot === null) return null

      /* The progress view is only for an explicit action (the injected Refresh or our recheck).
       * Automatic startup / upgrade / plugin-change checks run without a checking UI. */
      if (snapshot.checking === true && snapshot.checkingTrigger !== 'manual') return null

      if (snapshot.checking === true) {
        const upgrading = snapshot.checkingTrigger === 'runtime-change'
        let phaseText = null
        if (snapshot.checkingPhase === 'refresh') {
          if (snapshot.checkingTotal > 0) phaseText = t('phaseRefresh', { done: snapshot.checkingDone || 0, total: snapshot.checkingTotal })
        } else if (snapshot.checkingPhase === 'metadata' && snapshot.checkingTotal > 0) {
          phaseText = t('phaseMetadata', { done: snapshot.checkingDone || 0, total: snapshot.checkingTotal })
        } else if (snapshot.checkingPhase === 'evaluating') {
          phaseText = t('phaseEvaluating')
        } else if (snapshot.checkingPhase === 'listing') {
          phaseText = t('phaseListing')
        }
        return h('div', { ref: wrapRef, className: 'dsh-puw-wrap' + (dragging ? ' dsh-puw-dragging' : '') + (freshNotice ? ' dsh-puw-fresh' : ''), role: 'status', style: position ? { left: position.x + 'px', top: position.y + 'px', right: 'auto' } : undefined },
          h('style', null, CSS),
          h('div', { className: 'dsh-puw-card' },
            h('div', { className: 'dsh-puw-head' },
              h('span', { className: 'dsh-puw-icon' }, h(ShieldIcon)),
              h('div', { className: 'dsh-puw-titles', onPointerDown: startDrag, title: t('dragHint') },
                h('div', { className: 'dsh-puw-title' }, upgrading ? t('titleUpdated', { runtime: snapshot.currentRuntime }) : t('titleCheck')),
                h('div', { className: 'dsh-puw-muted' }, h('span', { className: 'dsh-puw-spin', 'aria-hidden': true }), t(upgrading ? 'checkingUpgrade' : 'checking')),
                phaseText ? h('div', { className: 'dsh-puw-muted' }, phaseText) : null)),
            h('div', { className: 'dsh-puw-progress', 'aria-hidden': true }, h('span'))))
      }

      const state = snapshot.state
      const check = state && state.check
      const runtime = snapshot.currentRuntime
      if (!check || state.runtimeVersion !== runtime || check.runtimeVersion !== runtime) return null
      if (hiddenId === check.id) return null

      const findings = Array.isArray(check.findings) ? check.findings : []
      const ignoredNames = new Set(state.ignoredUpdates && state.ignoredUpdates.runtimeVersion === runtime ? state.ignoredUpdates.names : [])
      const visibleFindings = findings.filter(finding => !(statusOf(finding) === 'update' && ignoredNames.has(finding.name)))
      const ignoredFindings = findings.filter(finding => statusOf(finding) === 'update' && ignoredNames.has(finding.name))
      const ignoredCount = ignoredFindings.length
      const summary = { updates: 0, blocked: 0, failed: 0, current: 0, skipped: 0 }
      for (const finding of visibleFindings) {
        const status = statusOf(finding)
        if (status === 'update') summary.updates += 1
        else if (status === 'blocked') summary.blocked += 1
        else if (status === 'failed') summary.failed += 1
        else if (status === 'current') summary.current += 1
        else summary.skipped += 1
      }
      const quiet = !check.error && summary.updates === 0 && summary.blocked === 0 && summary.failed === 0
      const showIgnoredOnly = quiet && ignoredCount > 0 && (check.trigger === 'manual' || ignoredPeek)
      if (quiet && cleanShownId !== check.id && !showIgnoredOnly) return null
      if (quiet && ignoredCount > 0 && check.trigger !== 'manual' && !ignoredPeek) return null

      const actionable = visibleFindings.filter(finding => {
        const status = statusOf(finding)
        return status === 'update' || status === 'blocked' || status === 'failed'
      })

      const bits = []
      if (check.error) bits.push(t('summaryCheckError', { reason: String(check.error) }))
      if (summary.updates > 0) bits.push(t('summaryUpdates', { count: summary.updates }))
      if (summary.blocked > 0) bits.push(t('summaryBlocked', { count: summary.blocked }))
      if (summary.failed > 0) bits.push(t('summaryFailed', { count: summary.failed }))
      const ignoredOnly = quiet && ignoredCount > 0
      if (bits.length === 0) bits.push(ignoredOnly ? t('ignoredOnly', { count: ignoredCount }) : summary.current > 0 ? t('allGood') : t('noRegistry'))
      const quieter = []
      if (summary.current > 0 && (summary.updates + summary.blocked + summary.failed) > 0) quieter.push(t('current', { count: summary.current }))
      if (summary.skipped > 0) quieter.push(t('skipped', { count: summary.skipped }))
      if (ignoredCount > 0 && !ignoredOnly) quieter.push(t('ignoredUpdates', { count: ignoredCount }))

      const maintenance = state.upgradeMaintenance && state.upgradeMaintenance.runtimeVersion === runtime
        ? state.upgradeMaintenance : null
      const settings = check.settings
      const maintenanceLines = []
      if (settings) {
        if (settings.error) {
          maintenanceLines.push(t('maintConfigError', { reason: settings.error }))
        } else {
          maintenanceLines.push(t('maintThresholdIs', { value: settings.thresholdRatio }))
          maintenanceLines.push(t('maintMaxOutputIs', { value: settings.maxOutputBytes }))
        }
      }
      maintenanceLines.push(check.syntaxPrecheckEnabled === true ? t('syntaxPrecheckEnabled') : t('syntaxPrecheckDisabled'))
      maintenanceLines.push(check.recentTurnsGuardEnabled === true ? t('recentTurnsGuardEnabled') : t('recentTurnsGuardDisabled'))
      maintenanceLines.push(check.zwordControlEnabled === true ? t('zwordControlEnabled') : t('zwordControlDisabled'))
      if (maintenance) {
        const selfCheckIssues = Array.isArray(check.runtimeSelfCheck?.issues) ? check.runtimeSelfCheck.issues : []
        for (const issue of selfCheckIssues) {
          const feature = issue.feature === 'syntax-precheck' ? t('featureSyntaxPrecheck')
            : issue.feature === 'recent-turns-guard' ? t('featureRecentTurnsGuard') : t('featureRuntime')
          maintenanceLines.push(t('runtimeSelfCheckFailed', { feature, detail: issue.detail || issue.code }))
        }
        const wrap = maintenance.reviewWrap || {}
        if (wrap.ok) {
          maintenanceLines.push(t('maintWrapEnabled'))
        } else {
          let reason
          if (wrap.code === 'not-installed') reason = t('maintReviewMissing')
          else if (wrap.code === 'disabled') reason = t('maintReviewDisabled')
          else if (wrap.code === 'not-live') reason = t('maintReviewNotLive')
          else if (wrap.code === 'markers-missing') reason = t('maintReviewMarkers')
          else if (wrap.code === 'unknown') reason = t('maintReviewUnknown')
          else reason = t('maintReviewError', { detail: wrap.detail || 'unknown' })
          maintenanceLines.push(t('maintWrapDisabled', { reason }))
        }
        if (maintenance.listVersionsHook) {
          if (maintenance.listVersionsHook.ok) maintenanceLines.push(t('maintHookOk'))
          else maintenanceLines.push(t('maintHookFailed', { reason: maintenance.listVersionsHook.detail || 'unknown' }))
        }
      }

      function dismiss() { setHiddenId(check.id) }

      function startDrag(event) {
        if (event.button !== undefined && event.button !== 0) return
        if (event.target && typeof event.target.closest === 'function' && event.target.closest('button')) return
        const node = wrapRef.current
        if (!node) return
        const rect = node.getBoundingClientRect()
        dragRef.current = { dx: event.clientX - rect.left, dy: event.clientY - rect.top }
        setDragging(true)
        if (typeof event.preventDefault === 'function') event.preventDefault()
      }

      async function recheck() {
        if (busy) return
        setBusy(true)
        setActionError(null)
        try {
          const response = await fetch(CHECK_URL, { method: 'POST' })
          if (!response.ok) throw new Error('HTTP ' + response.status)
          setReload(value => value + 1)
        } catch (error) {
          setActionError(t('recheckFailed', { reason: error instanceof Error ? error.message : String(error) }))
        } finally {
          setBusy(false)
        }
      }

      async function ignoreFinding(name) {
        if (busy) return
        setBusy(true)
        setActionError(null)
        try {
          const response = await fetch(IGNORE_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name }),
          })
          if (!response.ok) {
            let detail = 'HTTP ' + response.status
            try { const body = await response.json(); if (body && body.error) detail = body.error } catch { /* keep HTTP status */ }
            throw new Error(detail)
          }
          setConfirmIgnore(null)
          setIgnoredPeek(true)
          setReload(value => value + 1)
        } catch (error) {
          setActionError(t('ignoreFailed', { reason: error instanceof Error ? error.message : String(error) }))
        } finally {
          setBusy(false)
        }
      }

      async function unignoreFinding(name) {
        if (busy) return
        setBusy(true)
        setActionError(null)
        try {
          const response = await fetch(UNIGNORE_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name }),
          })
          if (!response.ok) {
            let detail = 'HTTP ' + response.status
            try { const body = await response.json(); if (body && body.error) detail = body.error } catch { /* keep HTTP status */ }
            throw new Error(detail)
          }
          setIgnoredPeek(false)
          setReload(value => value + 1)
        } catch (error) {
          setActionError(t('unignoreFailed', { reason: error instanceof Error ? error.message : String(error) }))
        } finally {
          setBusy(false)
        }
      }

      let checkedAt = null
      if (check.finishedAt) {
        try { checkedAt = new Date(check.finishedAt).toLocaleString() } catch { checkedAt = null }
      }

      return h('div', {
          ref: wrapRef,
          className: 'dsh-puw-wrap' + (dragging ? ' dsh-puw-dragging' : '') + (freshNotice ? ' dsh-puw-fresh' : ''),
          role: 'dialog',
          'aria-label': t('titleCheck'),
          style: position ? { left: position.x + 'px', top: position.y + 'px', right: 'auto' } : undefined,
          onKeyDown: (event) => { if (event.key === 'Escape') dismiss() },
        },
        h('style', null, CSS),
        h('div', { className: 'dsh-puw-card' },
          h('div', { className: 'dsh-puw-head' },
            h('span', { className: 'dsh-puw-icon' }, h(ShieldIcon)),
            h('div', { className: 'dsh-puw-titles', onPointerDown: startDrag, title: t('dragHint') },
              h('div', { className: 'dsh-puw-title' },
                check.trigger === 'runtime-change' ? t('titleUpdated', { runtime: runtime }) : t('titleCheck')),
              h('div', { className: 'dsh-puw-muted' }, t('onlyCheck'))),
            h('button', { type: 'button', className: 'dsh-puw-close', 'aria-label': t('dismiss'), onClick: dismiss }, '×')),
          h('div', { className: 'dsh-puw-summary' }, bits.join(' · ')),
          quieter.length > 0 ? h('div', { className: 'dsh-puw-sub' }, quieter.join(' · ')) : null,
          maintenanceLines.length > 0 ? h('div', { className: 'dsh-puw-maint' },
            h('div', { className: 'dsh-puw-maint-title' }, t('maintTitle')),
            maintenanceLines.map((line, index) => h('div', { key: 'maint-' + index, className: 'dsh-puw-maint-line' }, line))) : null,
          actionable.length > 0 ? h('ul', { className: 'dsh-puw-list' },
            actionable.map((finding, index) => {
              const status = statusOf(finding)
              const badge = status === 'update' ? t('badgeUpdate') : status === 'blocked' ? t('badgeBlocked') : t('badgeFailed')
              const versions = finding.candidate
                ? finding.version + ' → ' + finding.candidate
                : finding.version || ''
              const notes = []
              if (finding.blocked) notes.push(t('requirementText', { requirements: requirementsText(finding.requirements) }))
              if (status === 'blocked') notes.push(t('blockedOnlyDetail'))
              if (finding.failure) notes.push(t('failureDetail', { reason: failureReasonText(t, finding.failure) }))
              const detail = notes.length > 0 ? notes.join(' · ') : null
              const confirming = confirmIgnore === finding.name
              return h('li', { key: finding.name, className: 'dsh-puw-item', style: { animationDelay: (index * 25) + 'ms' } },
                h('div', { className: 'dsh-puw-row' },
                  h('span', { className: 'dsh-puw-name' }, finding.name),
                  h('span', { className: 'dsh-puw-versions' }, versions),
                  h('span', { className: 'dsh-puw-badge dsh-puw-badge-' + status }, badge),
                  h('span', { className: 'dsh-puw-rowactions' },
                    h('button', { type: 'button', className: 'dsh-puw-view', onClick: () => openBundle(finding.name) }, t('view')),
                    finding.webUrl ? h('a', { className: 'dsh-puw-view', href: finding.webUrl, target: '_blank', rel: 'noopener noreferrer', onClick: (event) => { if (typeof window.open === 'function') { event.preventDefault(); window.open(finding.webUrl, '_blank', 'noopener,noreferrer') } } }, t('openWeb')) : null,
                    status === 'update' ? h('button', { type: 'button', className: 'dsh-puw-view dsh-puw-ignore', disabled: busy, 'aria-expanded': confirming, onClick: () => setConfirmIgnore(confirming ? null : finding.name) }, t('ignoreFinding')) : null)),
                detail ? h('div', { className: 'dsh-puw-detail' }, detail) : null,
                confirming ? h('div', { className: 'dsh-puw-confirm', role: 'group', 'aria-label': t('ignoreConfirmTitle', { name: finding.name }) },
                  h('div', { className: 'dsh-puw-confirm-text' }, t('ignoreConfirmTitle', { name: finding.name })),
                  h('div', { className: 'dsh-puw-confirm-sub' }, t('ignoreConfirmText')),
                  h('div', { className: 'dsh-puw-confirm-actions' },
                    h('button', { type: 'button', className: 'dsh-puw-btn dsh-puw-btn-warn', disabled: busy, onClick: () => { void ignoreFinding(finding.name) } }, t('confirmIgnore')),
                    h('button', { type: 'button', className: 'dsh-puw-btn', disabled: busy, onClick: () => setConfirmIgnore(null) }, t('cancel')))) : null)            })) : null,
          ignoredFindings.length > 0 ? h('details', { className: 'dsh-puw-ignored' },
            h('summary', null, t('ignoredSection', { count: ignoredFindings.length })),
            h('div', { className: 'dsh-puw-ignored-hint' }, t('ignoredHint')),
            h('ul', { className: 'dsh-puw-list' },
              ignoredFindings.map((finding, index) => h('li', { key: 'ignored-' + finding.name, className: 'dsh-puw-item', style: { animationDelay: (index * 25) + 'ms' } },
                h('div', { className: 'dsh-puw-row' },
                  h('span', { className: 'dsh-puw-name' }, finding.name),
                  h('span', { className: 'dsh-puw-versions' }, finding.version + ' → ' + finding.candidate),
                  h('span', { className: 'dsh-puw-rowactions' },
                    h('button', { type: 'button', className: 'dsh-puw-view', onClick: () => openBundle(finding.name) }, t('view')),
                    h('button', { type: 'button', className: 'dsh-puw-view dsh-puw-unignore', disabled: busy, onClick: () => { void unignoreFinding(finding.name) } }, t('unignore')))
                )
              ))
            )
          ) : null,
          actionError ? h('div', { className: 'dsh-puw-error', role: 'alert' }, actionError) : null,
          checkedAt ? h('div', { className: 'dsh-puw-sub' }, t('checkedAt', { time: checkedAt })) : null,
          h('div', { className: 'dsh-puw-actions' },
            h('button', { type: 'button', className: 'dsh-puw-btn dsh-puw-btn-primary', onClick: () => openList() }, t('openPlugins')),
            h('button', { type: 'button', className: 'dsh-puw-btn', disabled: busy, onClick: () => { void recheck() } }, busy ? t('checking') : t('recheck'))))
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        /* The Desktop preload exposes this bridge; a plain Web renderer never has it. */
        if (!('dshDesktop' in globalThis)) return
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'plugin-update-watch: dictionaries')
        const translate = ctx.locale.bind(NS)
        const openBundle = (name) => {
          const navigation = ctx.get('pluginNavigation')
          if (navigation && typeof navigation.openBundle === 'function') { navigation.openBundle(name); return }
          const layout = ctx.get('layout')
          if (layout && typeof layout.selectPanel === 'function') layout.selectPanel('plugins')
        }
        const openList = () => {
          const navigation = ctx.get('pluginNavigation')
          if (navigation && typeof navigation.openList === 'function') { navigation.openList(); return }
          const layout = ctx.get('layout')
          if (layout && typeof layout.selectPanel === 'function') layout.selectPanel('plugins')
        }
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'plugin-update-watch.notice',
          order: 40,
          locale: NS,
          inject: () => ({ translate, openBundle, openList }),
        }, Notice))
      },
    }
  },
})
