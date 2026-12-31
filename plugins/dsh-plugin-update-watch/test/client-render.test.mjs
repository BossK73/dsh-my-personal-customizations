import test from 'node:test'
import assert from 'node:assert/strict'

function makeLocalStorage() {
  const data = new Map()
  return { data, getItem(key) { return data.has(key) ? data.get(key) : null }, setItem(key, value) { data.set(key, String(value)) }, removeItem(key) { data.delete(key) } }
}

test('Notice renders the runtime-change findings in Chinese, dismisses and can switch to English', async () => {
  let definition = null
  const storage = makeLocalStorage()
  globalThis.dshDesktop = {}
  const winListeners = new Map()
  globalThis.window = {
    __ModuleLoader__: { load(input) { definition = input } },
    localStorage: storage,
    innerWidth: 1200,
    innerHeight: 800,
    setTimeout() { return 0 },
    clearTimeout() {},
    addEventListener(type, listener) { if (!winListeners.has(type)) winListeners.set(type, new Set()); winListeners.get(type).add(listener) },
    removeEventListener(type, listener) { winListeners.get(type)?.delete(listener) },
  }
  await import(new URL('../client.js', import.meta.url).href + '?render-test')

  const snapshots = {
    checking: { schema: 1, currentRuntime: '0.3.0-rc.3', checking: true, checkingTrigger: 'manual', state: null },
    done: {
      schema: 1, currentRuntime: '0.3.0-rc.3', checking: false, checkingTrigger: null,
      state: {
        schema: 1, runtimeVersion: '0.3.0-rc.3',
        check: {
          id: 'check-1', trigger: 'runtime-change', runtimeVersion: '0.3.0-rc.3',
          startedAt: '2026-12-18T12:40:47.000Z', finishedAt: '2026-12-18T12:40:54.000Z', durationMs: 7000,
          ok: false, error: null,
          syntaxPrecheckEnabled: true,
          recentTurnsGuardEnabled: true,
          zwordControlEnabled: true,
          settings: { thresholdRatio: 0.65, maxOutputBytes: 8000, error: null },
          runtimeSelfCheck: { ok: true, checked: true, issues: [] },
          summary: { updates: 1, blocked: 1, failed: 1, current: 1, skipped: 2 },
          findings: [
            { name: 'dsh-cost-meter', version: '1.9.119', enabled: true, kind: 'registry', blocked: false, requirements: null, candidate: '1.9.120', failure: null },
            { name: 'bad-plugin', version: '0.1.0', enabled: true, kind: 'registry', blocked: true, requirements: { 'engines.dsh': '^0.2.0' }, candidate: null, failure: null },
            { name: 'unknown-plugin', version: '0.1.0', enabled: true, kind: 'registry', blocked: false, requirements: null, candidate: null, failure: { problem: 'network', reason: 'offline' } },
            { name: 'archive-manager', version: '1.10.0', enabled: true, kind: 'registry', blocked: false, requirements: null, candidate: null, failure: null },
            { name: 'local-one', version: '1.0.0', enabled: true, kind: 'local', blocked: false, requirements: null, candidate: null, failure: null },
            { name: 'local-two', version: '1.0.0', enabled: true, kind: 'local', blocked: false, requirements: null, candidate: null, failure: null },
          ],
        },
        upgradeMaintenance: {
          runtimeVersion: '0.3.0-rc.3',
          ok: true,
          reviewWrap: { ok: true, code: 'ok', detail: null },
          listVersionsHook: { ok: true, detail: null },
        },
      },
    },
  }
  let currentSnapshot = snapshots.done
  let fetchCalls = []
  globalThis.fetch = async (url) => {
    fetchCalls.push(String(url))
    return { ok: true, status: 200, json: async () => currentSnapshot }
  }

  let hooks = []
  let cursor = 0
  let pendingEffects = []
  let effectMemory = new Map()
  const React = {
    createElement(type, props, ...children) { return { type, props: { ...(props || {}), children: children.length <= 1 ? children[0] : children } } },
    useState(initial) {
      const index = cursor++
      if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial
      const set = value => { hooks[index] = typeof value === 'function' ? value(hooks[index]) : value }
      return [hooks[index], set]
    },
    useEffect(fn, deps) { pendingEffects.push({ index: cursor++, fn, deps }) },
    useRef(initial) {
      const index = cursor++
      if (!(index in hooks)) hooks[index] = { current: initial }
      return hooks[index]
    },
  }
  const module = definition.factory(name => { assert.equal(name, 'react'); return React })

  const dictionaries = []
  let Registration = null
  const ctx = {
    effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {} },
    locale: {
      register(namespace, dict) { dictionaries.push(dict); return () => {} },
      bind() { return (key, params) => translate(dictionaries[0], key, params) },
    },
    slots: { inject(_name, cb) { return cb() }, register(options, Component) { Registration = { options, Component }; return () => {} } },
    get() { return undefined },
  }
  module.apply(ctx)
  assert.equal(typeof Registration.Component, 'function')

  function translate(dict, key, params) {
    const template = dict.zh[key] ?? key
    return params ? template.replace(/\{(\w+)\}/g, (m, name) => name in params ? String(params[name]) : m) : template
  }
  const face = Registration.options.inject()
  function render(language = 'zh') {
    cursor = 0
    pendingEffects = []
    const t = (key, params) => {
      /* DSH's locale fallback always ends at en; our dictionary has only zh/en. */
      const dict = dictionaries[0][language] ?? dictionaries[0].en
      const template = dict[key] ?? key
      return params ? template.replace(/\{(\w+)\}/g, (m, name) => name in params ? String(params[name]) : m) : template
    }
    const tree = Registration.Component({ ...face, t })
    for (const effect of pendingEffects) {
      const previous = effectMemory.get(effect.index)
      const changed = !previous || !effect.deps || previous.deps.some((v, i) => !Object.is(v, effect.deps[i]))
      if (changed) {
        if (previous && typeof previous.cleanup === 'function') previous.cleanup()
        const cleanup = effect.fn()
        effectMemory.set(effect.index, { deps: effect.deps, cleanup })
      }
    }
    return tree
  }
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  function textOf(node) {
    if (node === null || node === undefined || node === false || node === true) return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join(' ')
    if (typeof node === 'object') {
      if (node.type === 'style') return ''
      return textOf(node.props?.children)
    }
    return ''
  }
  function buttonsOf(node, out = []) {
    if (!node || typeof node !== 'object') return out
    if (Array.isArray(node)) { node.forEach(child => buttonsOf(child, out)); return out }
    if (node.type === 'button') out.push(node)
    buttonsOf(node.props?.children, out)
    return out
  }

  assert.equal(render(), null, 'nothing renders before the first snapshot arrives')
  await wait(20)
  assert.equal(fetchCalls[0], 'api/plugin-update-watch.state')
  const tree = render()
  const text = textOf(tree)
  for (const expected of ['DSH 已更新到 0.3.0-rc.3', '1 个插件可更新', '1 个插件不兼容', '1 个网络插件无法判断兼容性', 'dsh-cost-meter', '1.9.119 → 1.9.120', '可更新', 'bad-plugin', 'engines.dsh ^0.2.0', 'unknown-plugin', '网络不可用', '1 个已是最新', '2 个本地插件未自动检查', '打开插件页', '重新检查', '忽略', 'DSH 升级后的自动维护', 'PTC 预设上下文压缩阈值是 0.65', 'PowerShell 命令最大输出是 8000 字节', '已启用 Windows PowerShell 5.1 语法预检', '已启用最近轮次上下文保护', '已启用 zword', '已启用变更评审换行预览']) {
    assert.ok(text.includes(expected), 'expected text: ' + expected)
  }
  const thresholdText = text.indexOf('PTC 预设上下文压缩阈值是 0.65')
  const maxOutputText = text.indexOf('PowerShell 命令最大输出是 8000 字节')
  const precheckText = text.indexOf('已启用 Windows PowerShell 5.1 语法预检')
  const wrapText = text.indexOf('已启用变更评审换行预览')
  assert.ok(thresholdText < maxOutputText, 'max output follows the threshold line')
  assert.ok(maxOutputText < precheckText, 'syntax precheck follows the max-output line')
  const recentTurnsText = text.indexOf('已启用最近轮次上下文保护')
  const zwordText = text.indexOf('已启用 zword')
  assert.ok(precheckText < recentTurnsText, 'recent-turn protection has the same status level after the syntax precheck')
  assert.ok(recentTurnsText < zwordText, 'zword on-demand control follows the recent-turn protection line')
  assert.ok(zwordText < wrapText, 'review-wrap comes after the status lines')
  assert.ok(precheckText < text.indexOf('检查时间'), 'syntax precheck comes before the check-time footer')
  assert.equal((text.match(/重新检查/g) || []).length >= 1, true)
  assert.ok(text.includes('刷新检查接入正常'), 'the upgrade maintenance reports the listVersions bridge is installed')
  const english = textOf(render('en'))
  assert.ok(english.includes('DSH updated to 0.3.0-rc.3'))
  assert.ok(english.includes('1 plugin(s) can be updated'))
  assert.ok(english.includes('1 incompatible'))
  assert.ok(english.includes('1 network plugin(s): compatibility unknown'))
  assert.ok(english.includes('network unavailable'))
  assert.ok(english.includes('PTC preset context compaction threshold is 0.65'))
  assert.ok(english.includes('PowerShell command max output is 8000 bytes'))
  assert.ok(english.includes('Review line-wrap preview is enabled'))
  assert.ok(english.includes('Windows PowerShell 5.1 syntax precheck is enabled'))
  assert.ok(english.includes('Recent-turn context protection is enabled'))
  assert.ok(english.includes('zword is enabled'))
  const japanese = textOf(render('ja'))
  assert.ok(japanese.includes('DSH updated to 0.3.0-rc.3'), 'non-Chinese DSH locales fall back to English')
  assert.ok(japanese.includes('Automatic post-upgrade maintenance'))
  assert.ok(japanese.includes('Review line-wrap preview is enabled'))
  assert.ok(!japanese.includes('插件兼容性与个性化维护'))
  assert.ok(JSON.stringify(tree).includes('opacity:.42'), 'idle notice fades when the pointer is away')
  assert.ok(JSON.stringify(tree).includes(':not(.dsh-puw-fresh)'), 'the idle fade excludes a freshly shown notice')
  assert.ok(tree.props.className.includes('dsh-puw-fresh'), 'a new notice starts fully opaque during its grace period')
  assert.ok(JSON.stringify(tree).includes('dsh-puw-dragging'))

  /* Drag by the title: pointer events update position and persist it in localStorage. */
  tree.props.ref.current = { getBoundingClientRect() { return { left: 700, top: 64, width: 440, height: 300 } } }
  let titleNode = null
  ;(function findDragTarget(node) {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(findDragTarget); return }
    if (typeof node.props?.onPointerDown === 'function') { titleNode = node; return }
    findDragTarget(node.props?.children)
  })(tree)
  assert.ok(titleNode, 'title area has a pointer-down drag handle')
  let prevented = 0
  titleNode.props.onPointerDown({ button: 0, clientX: 800, clientY: 100, target: { closest: () => null }, preventDefault() { prevented += 1 } })
  for (const listener of winListeners.get('pointermove') ?? []) listener({ clientX: 600, clientY: 200 })
  for (const listener of winListeners.get('pointerup') ?? []) listener({})
  const dragged = render()
  assert.equal(prevented, 1)
  assert.equal(dragged.props.style.left, '500px')
  assert.equal(dragged.props.style.top, '176px', 'drag is clamped below the page header')
  assert.equal(storage.getItem('dsh-plugin-update-watch.position'), '{"x":500,"y":176}')

  const buttons = buttonsOf(tree)
  const ignoreButtons = buttons.filter(button => textOf(button).trim() === '忽略')
  assert.equal(ignoreButtons.length, 1, 'only the compatible update-available row has an Ignore button')
  const close = buttons.find(button => button.props['aria-label'] === '关闭')
  assert.ok(close, 'top-right close button exists')
  assert.ok(!buttons.some(button => textOf(button).trim() === '关闭'), 'there is no duplicate footer Close button')
  close.props.onClick()
  assert.equal(render(), null, 'closing hides the check for this mount')

  const failed = JSON.parse(JSON.stringify(snapshots.done))
  failed.state.check.id = 'check-2'
  failed.state.check.settings = { thresholdRatio: null, maxOutputBytes: null, error: 'configEditor unavailable' }
  failed.state.check.runtimeSelfCheck = { ok: false, checked: true, issues: [{ feature: 'recent-turns-guard', code: 'not-active', detail: 'fiberPhase=loading' }] }
  failed.state.check.zwordControlEnabled = false
  failed.state.upgradeMaintenance = {
    runtimeVersion: '0.3.0-rc.3', ok: false,
    reviewWrap: { ok: false, code: 'markers-missing', detail: 'data-changes-review=true; data-review-tool=wrap=false' },
  }
  hooks[0] = failed
  const failedText = textOf(render())
  assert.ok(failedText.includes('无法读取当前配置：configEditor unavailable'))
  assert.ok(failedText.includes('未启用变更评审换行预览：DSH 变更评审界面已不含变更评审换行预览控件'))
  assert.ok(failedText.includes('运行时自检失败，按不兼容处理：最近轮次上下文保护（fiberPhase=loading）'))
  assert.ok(failedText.includes('未启用 zword'), 'a check with zwordControlEnabled false renders the disabled status')

  hooks[0] = snapshots.checking
  const loading = render()
  assert.ok(textOf(loading).includes('正在检查插件兼容性'))

  hooks[0] = { ...snapshots.checking, checkingTrigger: 'runtime-change' }
  assert.equal(render(), null, 'automatic upgrade checks show no checking UI')
  hooks[0] = { ...snapshots.checking, checkingTrigger: 'startup' }
  assert.equal(render(), null, 'automatic startup checks show no checking UI')
  hooks[0] = { ...snapshots.checking, checkingPhase: 'refresh', checkingDone: 1, checkingTotal: 2 }
  assert.ok(textOf(render()).includes('正在检查插件兼容性与可用更新（1/2）…'), 'the injected refresh has live progress')

  hooks[0] = { ...snapshots.checking, checkingPhase: 'metadata', checkingDone: 1, checkingTotal: 2 }
  assert.ok(textOf(render()).includes('正在并行查询 npm 元数据（1/2）…'))

  /* A clean upgrade result is acknowledged once and stays silent afterwards. */
  const clean = JSON.parse(JSON.stringify(snapshots.done))
  clean.state.check.id = 'check-clean'
  clean.state.check.summary = { updates: 0, blocked: 0, failed: 0, current: 1, skipped: 2 }
  clean.state.check.findings = [{ name: 'current-plugin', version: '1.0.0', enabled: true, kind: 'registry', blocked: false, requirements: null, candidate: null, failure: null }]
  clean.state.upgradeMaintenance = null
  storage.removeItem('dsh-plugin-update-watch.clean-runtime.v7')
  hooks[0] = clean
  assert.equal(render(), null, 'the clean ack effect first marks this check as shown')
  const cleanText = textOf(render())
  assert.ok(cleanText.includes('已运行检查：插件都兼容，没有可用的新版本。'))
  assert.equal(storage.getItem('dsh-plugin-update-watch.clean-runtime.v7'), '0.3.0-rc.3')
  assert.ok(textOf(render()).includes('已运行检查：插件都兼容，没有可用的新版本。'), 'a re-render (e.g. dragging) keeps the just-shown clean notice')

  /* A quiet startup re-check after an acknowledgement must not flash its loading toast. */
  hooks[0] = { ...clean, checking: true, checkingTrigger: 'startup' }
  assert.equal(render(), null, 'an automatic startup re-check after a quiet result is silent')
  const afterSilent = JSON.parse(JSON.stringify(clean))
  afterSilent.state.check.id = 'check-clean-new'
  hooks[0] = afterSilent
  assert.equal(render(), null, 'the quiet result after the silent re-check remains hidden once acknowledged')
  hooks[0] = clean
  assert.ok(textOf(render()).includes('已运行检查：插件都兼容，没有可用的新版本。'), 'the still-open clean notice is visible again for its own check id')
  const cleanClose = buttonsOf(render()).find(button => button.props['aria-label'] === '关闭')
  assert.ok(cleanClose, 'clean notice can be closed by the user')
  cleanClose.props.onClick()
  assert.equal(render(), null, 'closing hides the persistent clean notice')

  /* With a compatible update ignored there is no reminder at all. */
  storage.removeItem('dsh-plugin-update-watch.clean-runtime.v7')
  const allIgnored = JSON.parse(JSON.stringify(snapshots.done))
  allIgnored.state.check.id = 'check-ignored'
  allIgnored.state.ignoredUpdates = { runtimeVersion: '0.3.0-rc.3', names: ['dsh-cost-meter'] }
  allIgnored.state.check.findings = [snapshots.done.state.check.findings[0], snapshots.done.state.check.findings[3]]
  allIgnored.state.upgradeMaintenance = null
  hooks[0] = allIgnored
  assert.equal(render(), null, 'ignored update-available plugins alone cause no notice')
  assert.equal(storage.getItem('dsh-plugin-update-watch.clean-runtime.v7'), null)

  /* A non-ignored update still shows; the ignored one is counted separately. */
  const oneLeft = JSON.parse(JSON.stringify(allIgnored))
  oneLeft.state.ignoredUpdates = { runtimeVersion: '0.3.0-rc.3', names: ['dsh-cost-meter'] }
  oneLeft.state.check.findings.push({ name: 'other-update', version: '1.0.0', enabled: true, kind: 'registry', blocked: false, requirements: null, candidate: '1.1.0', failure: null })
  hooks[0] = oneLeft
  const oneLeftText = textOf(render())
  assert.ok(oneLeftText.includes('1 个插件可更新'))
  assert.ok(oneLeftText.includes('1 个可更新插件已忽略'))
  assert.ok(oneLeftText.includes('other-update'))
  assert.ok(oneLeftText.includes('已忽略的更新（1）'))
  assert.ok(oneLeftText.includes('取消忽略'))
  assert.ok(oneLeftText.includes('dsh-cost-meter'), 'ignored items remain viewable inside the notice')

  /* An explicit check result must be shown even when it is clean and already acknowledged. */
  storage.setItem('dsh-plugin-update-watch.clean-runtime.v7', '0.3.0-rc.3')
  const manualClean = JSON.parse(JSON.stringify(clean))
  manualClean.state.check.id = 'check-manual'
  manualClean.state.check.trigger = 'manual'
  hooks[0] = manualClean
  assert.equal(render(), null, 'the manual flag is picked up by the clean-result effect first')
  assert.ok(textOf(render()).includes('已运行检查：插件都兼容，没有可用的新版本。'), 'an explicit clean check always shows its notice')


  /* The Ignore action requires an inline secondary confirmation and is not sent until confirmed. */
  hooks[0] = snapshots.done
  let beforeIgnoreCalls = fetchCalls.length
  let rowButtons = buttonsOf(render())
  let ignoreButton = rowButtons.find(button => textOf(button).trim() === '忽略')
  ignoreButton.props.onClick()
  const confirmText = textOf(render())
  assert.ok(confirmText.includes('忽略 dsh-cost-meter 的更新提醒？'))
  assert.ok(confirmText.includes('本版本 DSH 内不再提示它的可用更新，直到下次 DSH 升级。'))
  assert.ok(confirmText.includes('确认忽略'))
  assert.ok(!fetchCalls.slice(beforeIgnoreCalls).some(url => url.includes('plugin-update-watch.ignore')), 'ignore is not sent before confirmation')
  buttonsOf(render()).find(button => textOf(button).trim() === '取消').props.onClick()
  assert.ok(!textOf(render()).includes('忽略 dsh-cost-meter 的更新提醒？'), 'cancel closes the confirmation')
  buttonsOf(render()).find(button => textOf(button).trim() === '忽略').props.onClick()
  let confirmButton = buttonsOf(render()).find(button => textOf(button).trim() === '确认忽略')
  assert.ok(confirmButton, 'confirmation button exists')
  beforeIgnoreCalls = fetchCalls.length
  confirmButton.props.onClick()
  await wait(20)
  assert.ok(fetchCalls.slice(beforeIgnoreCalls).some(url => url.includes('plugin-update-watch.ignore')), 'confirming sends the ignore request')

  /* A view and an undo are available for an ignored item. */
  hooks[0] = oneLeft
  const ignoredViewButtons = buttonsOf(render()).filter(button => textOf(button).trim() === '取消忽略')
  assert.equal(ignoredViewButtons.length, 1)
  beforeIgnoreCalls = fetchCalls.length
  ignoredViewButtons[0].props.onClick()
  await wait(20)
  assert.ok(fetchCalls.slice(beforeIgnoreCalls).some(url => url.includes('plugin-update-watch.unignore')), 'stopping an ignore sends the unignore request')

  /* A local-only profile gets a local skip note, never network wording. */
  const localOnly = JSON.parse(JSON.stringify(snapshots.done))
  localOnly.state.check.id = 'check-local-only'
  localOnly.state.check.trigger = 'manual'
  localOnly.state.check.error = null
  localOnly.state.check.findings = [
    { name: 'local-one', version: '1.0.0', enabled: true, kind: 'local', blocked: false, requirements: null, candidate: null, failure: null },
    { name: 'local-two', version: '1.0.0', enabled: true, kind: 'local', blocked: false, requirements: null, candidate: null, failure: null },
  ]
  localOnly.state.upgradeMaintenance = null
  hooks[0] = localOnly
  let localText = textOf(render())
  if (!localText) localText = textOf(render())
  assert.ok(localText.includes('2 个本地插件未自动检查'))
  assert.ok(!localText.includes('网络'), 'no network wording when there are no network plugins')
  assert.ok(!localText.includes('检查失败'))

  /* A check-level inventory error is not a clean acknowledgement and is visible. */
  storage.removeItem('dsh-plugin-update-watch.clean-runtime.v7')
  const fatal = JSON.parse(JSON.stringify(snapshots.done))
  fatal.state.check.id = 'check-fatal'
  fatal.state.check.trigger = 'startup'
  fatal.state.check.error = 'listBundles blew up'
  fatal.state.check.findings = []
  fatal.state.check.summary = { updates: 0, blocked: 0, failed: 0, current: 0, skipped: 0 }
  fatal.state.upgradeMaintenance = null
  hooks[0] = fatal
  const fatalText = textOf(render())
  assert.ok(fatalText.includes('无法读取已安装插件列表：listBundles blew up'))
  assert.ok(!fatalText.includes('已运行检查：插件都兼容'))
  assert.equal(storage.getItem('dsh-plugin-update-watch.clean-runtime.v7'), null, 'a fatal check is never written as a clean acknowledgement')

  /* Git-sourced network plugins are listed as unknown, never as local skips. */
  const gitUnknown = JSON.parse(JSON.stringify(snapshots.done))
  gitUnknown.state.check.id = 'check-git-unknown'
  gitUnknown.state.check.trigger = 'manual'
  gitUnknown.state.check.error = null
  gitUnknown.state.check.findings = [
    { name: 'git-plugin', version: '1.0.0', enabled: true, kind: 'git', blocked: false, requirements: null, candidate: null, failure: { problem: 'git-source', reason: 'Git source: update compatibility cannot be checked automatically' }, webUrl: 'https://github.com/example/dsh-git-plugin' },
  ]
  gitUnknown.state.upgradeMaintenance = null
  hooks[0] = gitUnknown
  const gitTree = render()
  const gitText = textOf(gitTree)
  assert.ok(gitText.includes('1 个网络插件无法判断兼容性'))
  assert.ok(gitText.includes('git-plugin'))
  assert.ok(gitText.includes('无法判断兼容性：Git 来源，无法自动判断可用更新'))
  assert.ok(!gitText.includes('个本地插件未自动检查'))
  assert.ok(gitText.includes('打开网页'), 'Git unknown finding offers its repository webpage')
  let gitLink = null
  ;(function findLink(node) {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(findLink); return }
    if (node.type === 'a' && node.props?.href === 'https://github.com/example/dsh-git-plugin') gitLink = node
    findLink(node.props?.children)
  })(gitTree)
  assert.ok(gitLink, 'the repository webpage is rendered as a link')
  assert.equal(gitLink.props.target, '_blank')
  assert.equal(gitLink.props.rel, 'noopener noreferrer')
  let opened = null
  window.open = (...args) => { opened = args; return null }
  let linkPrevented = false
  gitLink.props.onClick({ preventDefault() { linkPrevented = true } })
  assert.equal(linkPrevented, true)
  assert.deepEqual(opened, ['https://github.com/example/dsh-git-plugin', '_blank', 'noopener,noreferrer'], 'clicking opens the repository page safely')
  delete window.open

  for (const entry of effectMemory.values()) if (typeof entry.cleanup === 'function') entry.cleanup()
})
