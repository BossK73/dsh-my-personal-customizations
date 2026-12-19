#!/usr/bin/env node
/**
 * Remove legacy profile-level setting overrides that used to implement the
 * PTC threshold and Windows PowerShell 5.1 runtime settings. Those settings
 * now live in their own bundles; a leftover profile override would replace
 * the bundle config (Loader config is wholesale) and prevent disable-to-default.
 *
 * Only the exact legacy shapes are removed. Any customization is left alone
 * and reported so the user can review it.
 *
 * Usage: electron-node migrate-profile.mjs <cordis.patch.yml> <dsh cli.js> [expected pwsh.exe path]
 */
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const [patchFile, cliPath, expectedPwshPath] = process.argv.slice(2)
if (!patchFile || !cliPath) throw new Error('usage: migrate-profile.mjs <cordis.patch.yml> <dsh cli.js> [pwsh.exe path]')
const require = createRequire(cliPath)
const YAML = require('yaml')
const JS_TAG = 'tag:yaml.org,2002:js'
const customTags = [{ tag: JS_TAG, resolve: (value) => value }]
const text = await readFile(patchFile, 'utf8')
const document = YAML.parseDocument(text, { customTags })
if (document.errors.length > 0) throw document.errors[0]
if (document.contents === null) { console.log('No legacy profile overrides found.'); process.exit(0) }
if (!YAML.isSeq(document.contents)) throw new Error('cordis.patch.yml must be a top-level YAML sequence')

const modulesDir = dirname(dirname(dirname(cliPath)))
const defaultPresetPath = join(modulesDir, 'dsh-web-app', 'presets', 'ptc.patch.yml')
const defaultText = await readFile(defaultPresetPath, 'utf8')
const defaultDoc = YAML.parseDocument(defaultText, { customTags })
if (defaultDoc.errors.length > 0) throw defaultDoc.errors[0]
let defaultPresetConfig = null
for (const item of defaultDoc.contents.items) {
  if (!YAML.isMap(item)) continue
  const inserted = item.get('insert')
  if (!YAML.isSeq(inserted)) continue
  for (const row of inserted.items) {
    if (YAML.isMap(row) && row.get('id') === 'preset-ptc') { const config = row.get('config'); if (typeof config?.toJSON === 'function') defaultPresetConfig = config.toJSON() }
  }
}
if (defaultPresetConfig === null) { console.log('Could not read the shipped preset-ptc config; legacy preset override not removed.'); process.exit(0) }

const removed = []
const warnings = []
const items = document.contents.items
for (let index = items.length - 1; index >= 0; index--) {
  const item = items[index]
  if (!YAML.isMap(item) || item.has('insert')) continue
  const id = item.get('id')
  if (id === 'preset-ptc') {
    const config = item.get('config')
    const value = typeof config?.toJSON === 'function' ? config.toJSON() : null
    const normalized = value === null ? null : JSON.parse(JSON.stringify(value))
    if (normalized && Array.isArray(normalized.plugins)) {
      let changed = false
      const visit = (node) => {
        if (Array.isArray(node)) { for (const entry of node) visit(entry); return }
        if (!node || typeof node !== 'object') return
        if (node.id === 'compaction-basic' && node.name === '@deepseek-ai/dsh-compaction-basic' && node.config) {
          if (node.config.thresholdRatio === 0.65) {
            delete node.config.thresholdRatio
            if (Object.keys(node.config).length === 0) delete node.config
            changed = true
          }
        }
        for (const child of Object.values(node)) visit(child)
      }
      visit(normalized.plugins)
      if (changed && isDeepStrictEqual(normalized, defaultPresetConfig)) {
        items.splice(index, 1)
        removed.push('preset-ptc (legacy threshold override)')
        continue
      }
    }
    warnings.push('preset-ptc has custom content; left in place (it overrides the new PTC threshold bundle)')
    continue
  }
  if (id === 'pwsh-sandbox') {
    const config = item.get('config')
    const value = typeof config?.toJSON === 'function' ? config.toJSON() : null
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const keys = Object.keys(value)
      const allowed = keys.every(key => key === 'maxOutputBytes' || key === 'pwshPath')
      const maxOk = value.maxOutputBytes === undefined || value.maxOutputBytes === 8000
      const pathOk = value.pwshPath === undefined || (typeof value.pwshPath === 'string' && expectedPwshPath && value.pwshPath.replace(/\\/g, '/').toLowerCase() === expectedPwshPath.replace(/\\/g, '/').toLowerCase())
      if (allowed && maxOk && pathOk) {
        items.splice(index, 1)
        removed.push('pwsh-sandbox (legacy maxOutputBytes/pwshPath override)')
        continue
      }
    }
    warnings.push('pwsh-sandbox has custom content; left in place (it overrides the new Windows PowerShell 5.1 runtime bundle)')
  }
}
if (removed.length > 0) {
  const after = String(document)
  const check = YAML.parseDocument(after, { customTags })
  if (check.errors.length > 0) throw check.errors[0]
  await writeFile(patchFile, after, 'utf8')
}
for (const line of removed) console.log('Removed legacy override: ' + line)
for (const line of warnings) console.log('WARNING: ' + line)
if (removed.length === 0 && warnings.length === 0) console.log('No legacy profile overrides to remove.')
