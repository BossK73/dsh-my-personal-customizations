import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
const root = process.argv[2]
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
for (const [k, v] of Object.entries(pkg.exports)) { if (k.includes('*')) continue; if (!existsSync(join(root, v))) throw new Error('missing export ' + k + ' -> ' + v) }
for (const f of pkg.files) { if (!existsSync(join(root, f)) && !f.includes('*')) throw new Error('missing file entry ' + f) }
for (const l of ['en', 'zh']) { const j = JSON.parse(readFileSync(join(root, 'locale', l + '.json'), 'utf8')); if (!j.meta?.title || !j.meta?.description) throw new Error('missing meta ' + l) }
if (!pkg.dsh?.bundle?.patch || !existsSync(join(root, pkg.dsh.bundle.patch))) throw new Error('missing patch')
console.log('manifest OK', pkg.name, pkg.version, pkg.engines.dsh)
