import test from 'node:test'
import assert from 'node:assert/strict'

test('client module registers a bilingual shell.overlay notice', async () => {
  let definition = null
  globalThis.window = { __ModuleLoader__: { load(input) { definition = input } } }
  globalThis.dshDesktop = {}
  await import(new URL('../client.js', import.meta.url).href + '?registration-test')
  assert.equal(definition.id, '@local/dsh-plugin-update-watch')
  const react = { createElement() { return null }, useState: () => [null, () => {}], useEffect() {} }
  const module = definition.factory(name => {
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
    get() { return undefined },
  }
  module.apply(ctx)
  assert.deepEqual(injectedNames, ['shell.overlay'])
  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].options.name, 'shell.overlay')
  assert.equal(registrations[0].options.id, 'plugin-update-watch.notice')
  assert.equal(registrations[0].options.locale, 'pluginUpdateWatch')
  assert.equal(typeof registrations[0].Component, 'function')
  const face = registrations[0].options.inject()
  assert.equal(typeof face.translate, 'function')
  assert.equal(typeof face.openBundle, 'function')
  assert.equal(typeof face.openList, 'function')
  assert.equal(dictionaries.length, 1)
  assert.equal(typeof dictionaries[0].dict.zh.titleCheck, 'string')
  assert.equal(typeof dictionaries[0].dict.en.titleCheck, 'string')
  assert.equal(Object.keys(dictionaries[0].dict.zh).length, Object.keys(dictionaries[0].dict.en).length)
  for (const dispose of disposers) dispose()

  delete globalThis.dshDesktop
  let touched = false
  module.apply(new Proxy({}, { get() { touched = true; throw new Error('plain Web must not register anything') } }))
  assert.equal(touched, false, 'the client half is inert without the Desktop preload bridge')
  globalThis.dshDesktop = {}
})
