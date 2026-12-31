import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

test('manifest exports and files include all runtime resources', async () => {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  assert.equal(pkg.name, '@local/dsh-zword-control')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.ok(pkg.engines.dsh.includes('0.4.0-rc.2'))
  for (const file of ['index.js', 'cordis.patch.yml', 'icon.svg', 'README.md', 'locale/en.json', 'locale/zh.json', 'lib/download.mjs', 'lib/install.mjs', 'lib/control.mjs', 'lib/mcp.mjs', 'lib/process.mjs']) {
    assert.ok(pkg.files.includes(file), 'files lists ' + file)
    await stat(join(root, file))
  }
  assert.equal(pkg.exports['.'], './index.js')
  assert.equal(pkg.exports['./icon'], './icon.svg')
})

test('locales define non-empty titles and descriptions', async () => {
  for (const locale of ['en', 'zh']) {
    const json = JSON.parse(await readFile(join(root, 'locale', locale + '.json'), 'utf8'))
    assert.ok(json.meta.title.length > 3)
    assert.ok(json.meta.description.length > 10)
  }
})

test('bundle patch inserts the controller and carries the PTC timeout override', async () => {
  const text = await readFile(join(root, 'cordis.patch.yml'), 'utf8')
  assert.match(text, /id: zword-control/)
  assert.match(text, /@local\/dsh-zword-control/)
  assert.match(text, /id: ptc-runtime/)
  assert.match(text, /maxTimeoutMs: 3660000/)
  assert.match(text, /toolCallTimeoutMs: 3600000/)
})
