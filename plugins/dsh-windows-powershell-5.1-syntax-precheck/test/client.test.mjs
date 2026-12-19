import test from 'node:test'
import assert from 'node:assert/strict'

test('client registers a bilingual result-only shell.overlay view', async () => {
  let definition = null
  globalThis.window = { __ModuleLoader__: { load(input) { definition = input } } }
  await import(new URL('../client.js', import.meta.url).href + '?registration-test')
  assert.equal(definition.id, '@local/dsh-windows-powershell-5.1-syntax-precheck')
  const react = { createElement() { return null }, useState: () => [null, () => {}], useEffect() {} }
  const module = definition.factory((name) => {
    assert.equal(name, 'react')
    return react
  })
  assert.deepEqual(module.inject, ['slots', 'locale'])
  const dictionaries = []
  const registrations = []
  const injectedNames = []
  const disposers = []
  const ctx = {
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); return dispose },
    locale: {
      register(namespace, dict) { dictionaries.push({ namespace, dict }); return () => {} },
      bind() { return (key) => key },
    },
    slots: {
      inject(name, callback) { injectedNames.push(name); return callback() },
      register(options, Component) { registrations.push({ options, Component }); return () => {} },
    },
  }
  module.apply(ctx)
  assert.deepEqual(injectedNames, ['shell.overlay'])
  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].options.name, 'shell.overlay')
  assert.equal(registrations[0].options.id, 'windows-powershell-5.1-syntax-precheck.result')
  assert.equal(registrations[0].options.locale, 'windowsPowerShell51SyntaxPrecheck')
  assert.equal(typeof registrations[0].Component, 'function')
  assert.equal(typeof registrations[0].options.inject().translate, 'function')
  assert.equal(dictionaries.length, 1)
  assert.equal(dictionaries[0].namespace, 'windowsPowerShell51SyntaxPrecheck')
  assert.equal(typeof dictionaries[0].dict.zh.blockedTitle, 'string')
  assert.equal(typeof dictionaries[0].dict.en.blockedTitle, 'string')
  assert.deepEqual(Object.keys(dictionaries[0].dict.zh).sort(), Object.keys(dictionaries[0].dict.en).sort())
  for (const dispose of disposers) dispose()
  delete globalThis.window
})

test('the result toast auto-fades and sits above the composer input area', async () => {
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /AUTO_HIDE_MS = 6000/)
  assert.match(source, /FADE_MS = 400/)
  assert.match(source, /dsh-wps51-wrap\.dsh-wps51-fading/)
  assert.match(source, /bottom:180px/)
})
