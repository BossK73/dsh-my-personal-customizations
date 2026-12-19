window.__ModuleLoader__.load({
  id: '@local/dsh-windows-powershell-5.1-syntax-precheck',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'windowsPowerShell51SyntaxPrecheck'
    const STATE_URL = 'api/windows-powershell-5.1-syntax-precheck.state'
    const AUTO_HIDE_MS = 6000
    const FADE_MS = 400

    const zh = {
      blockedTitle: 'Windows PowerShell 5.1 语法预检已拦截',
      errorAt: '第 {line} 行，第 {column} 列：{message}',
      moreErrors: '另有 {count} 个语法错误。',
      blockedSub: '命令未执行。',
      close: '关闭',
    }
    const en = {
      blockedTitle: 'Blocked by Windows PowerShell 5.1 syntax precheck',
      errorAt: 'Line {line}, column {column}: {message}',
      moreErrors: '{count} more syntax error(s).',
      blockedSub: 'The command was not run.',
      close: 'Close',
    }

    const CSS = [
      '.dsh-wps51-wrap{position:fixed;right:20px;bottom:180px;z-index:1150;width:min(460px,calc(100vw - 32px));pointer-events:auto;font:inherit;color:var(--dsw-alias-label-primary,#111827);opacity:1;transform:none;transition:opacity .4s ease,transform .4s ease}',
      '.dsh-wps51-wrap.dsh-wps51-fading{opacity:0;transform:translateY(4px);pointer-events:none}',
      '.dsh-wps51-card{position:relative;background:var(--dsw-alias-bg-overlay,#e9ecf2);color:var(--dsw-alias-label-primary,#111827);border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:var(--dsw-radius-lg,14px);box-shadow:0 12px 32px rgba(0,0,0,.16);padding:14px 42px 14px 16px;line-height:1.5}',
      'body[data-ds-dark-theme] .dsh-wps51-card{box-shadow:0 16px 38px rgba(0,0,0,.5)}',
      '.dsh-wps51-title{font-size:14px;font-weight:600}',
      '.dsh-wps51-sub{margin-top:4px;font-size:12px;color:var(--dsw-alias-label-secondary,#576170)}',
      '.dsh-wps51-errors{margin:8px 0 0;padding-left:18px;font-size:12px;line-height:1.55}',
      '.dsh-wps51-close{position:absolute;top:7px;right:7px;display:inline-grid;place-items:center;width:26px;height:26px;background:transparent;border:0;border-radius:7px;color:var(--dsw-alias-label-secondary,#576170);font-size:18px;line-height:1;cursor:pointer}',
      '.dsh-wps51-close:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,.06));color:var(--dsw-alias-label-primary,#111827)}',
      '.dsh-wps51-close:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#4176e6);outline-offset:1px}',
    ].join('')

    function PrecheckNotice(props) {
      const t = props.translate
      const [snapshot, setSnapshot] = React.useState(null)
      const [hiddenId, setHiddenId] = React.useState(null)
      const [fadingId, setFadingId] = React.useState(null)

      React.useEffect(() => {
        let cancelled = false
        let timer = 0
        const tick = async () => {
          try {
            const response = await fetch(STATE_URL, { cache: 'no-store' })
            if (!response.ok) throw new Error('HTTP ' + response.status)
            const body = await response.json()
            if (!cancelled) setSnapshot(body)
            timer = window.setTimeout(tick, 800)
          } catch (_error) {
            if (!cancelled) timer = window.setTimeout(tick, 4000)
          }
        }
        void tick()
        return () => { cancelled = true; window.clearTimeout(timer) }
      }, [])

      /* The deny is also fed back to the DSH execution chain; this mirror is temporary. */
      React.useEffect(() => {
        const id = snapshot && snapshot.lastBlocked && snapshot.lastBlocked.id
        if (!id) return undefined
        const fade = window.setTimeout(() => setFadingId(id), AUTO_HIDE_MS)
        const hide = window.setTimeout(() => setHiddenId(id), AUTO_HIDE_MS + FADE_MS)
        return () => { window.clearTimeout(fade); window.clearTimeout(hide) }
      }, [snapshot && snapshot.lastBlocked && snapshot.lastBlocked.id])

      const last = snapshot && snapshot.lastBlocked
      if (!last || hiddenId === last.id) return null
      const errors = Array.isArray(last.errors) ? last.errors : []
      const shown = errors.slice(0, 3)
      return h('div', { className: 'dsh-wps51-wrap' + (fadingId === last.id ? ' dsh-wps51-fading' : ''), role: 'alert', 'aria-live': 'assertive' },
        h('style', null, CSS),
        h('div', { className: 'dsh-wps51-card' },
          h('button', { type: 'button', className: 'dsh-wps51-close', 'aria-label': t('close'), title: t('close'), onClick: () => setHiddenId(last.id) }, '×'),
          h('div', { className: 'dsh-wps51-title' }, t('blockedTitle')),
          h('div', { className: 'dsh-wps51-sub' }, t('blockedSub')),
          h('ul', { className: 'dsh-wps51-errors' }, shown.map((error, index) =>
            h('li', { key: index }, t('errorAt', { line: error.line, column: error.column, message: error.message })))),
          errors.length > shown.length ? h('div', { className: 'dsh-wps51-sub' }, t('moreErrors', { count: errors.length - shown.length })) : null))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'windows-powershell-51-syntax-precheck: dictionaries')
        const translate = ctx.locale.bind(NS)
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'windows-powershell-5.1-syntax-precheck.result',
          order: 50,
          locale: NS,
          inject: () => ({ translate }),
        }, PrecheckNotice))
      },
    }
  },
})
