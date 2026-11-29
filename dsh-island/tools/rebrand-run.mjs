/**
 * Apply the brand rewrite to the vendored original sources, byte-faithfully.
 *
 * IMPORTANT: files are read and written as raw bytes with an explicit UTF-8
 * decode/encode. Never route the tree through PowerShell's Get-Content /
 * Set-Content — that decodes with the system ANSI code page and mangles every
 * Chinese comment (and can drop bytes, which turns valid code into a syntax
 * error). `C:\Gemini island` -> `C:\DeepSeek island\dsh-island\src` was copied
 * with Copy-Item (byte-exact); this script is the only text pass.
 *
 * Run from the bundle root: `node tools/rebrand-run.mjs`
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { rewriteBrand } from './rebrand.lib.mjs'

const EXTENSIONS = new Set([
  '.mjs', '.cjs', '.js', '.html', '.css', '.json', '.md', '.svg', '.yml', '.yaml', '.bat', '.vbs', '.txt',
])

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(process.argv[2] ?? path.join(here, '..', 'src'))

let scanned = 0
let changed = 0
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'captures') continue
      walk(full)
      continue
    }
    if (!EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue
    scanned += 1
    const before = fs.readFileSync(full).toString('utf8')
    const after = rewriteBrand(before)
    if (after !== before) {
      fs.writeFileSync(full, Buffer.from(after, 'utf8'))
      changed += 1
    }
  }
}

walk(root)
console.log(`scanned ${scanned} files, rewrote ${changed}`)
