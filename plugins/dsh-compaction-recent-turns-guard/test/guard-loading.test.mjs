import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { apply } from '../index.js'

const anchor = join(process.env.DSH_INSTALL_DIR, 'package.json')
const basic = await import(pathToFileURL(createRequire(anchor).resolve('@deepseek-ai/dsh-compaction-basic')).href)
const proto = basic.BasicCompactionEngine.prototype

test('the guard loads from the installed compaction module and restores the original prototype methods on dispose', async () => {
  assert.equal(typeof proto.compactIfNeeded, 'function')
  assert.equal(typeof proto.compactPressure, 'function')
  assert.equal(typeof proto.compactNow, 'function')
  const before = { ifneeded: proto.compactIfNeeded, pressure: proto.compactPressure, now: proto.compactNow }
  const cleanups = []
  const ctx = {
    profileContext: { installAnchor: anchor },
    logger() { return { info() {} } },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') cleanups.push(dispose) },
  }
  await apply(ctx)
  assert.notEqual(proto.compactIfNeeded, before.ifneeded, 'compactIfNeeded is wrapped')
  assert.notEqual(proto.compactPressure, before.pressure, 'compactPressure catches the model-switch path')
  assert.notEqual(proto.compactNow, before.now, 'compactNow covers the /compact path')
  for (const dispose of cleanups.splice(0).reverse()) dispose()
  assert.equal(proto.compactIfNeeded, before.ifneeded, 'compactIfNeeded restored')
  assert.equal(proto.compactPressure, before.pressure, 'compactPressure restored')
  assert.equal(proto.compactNow, before.now, 'compactNow restored')
})
