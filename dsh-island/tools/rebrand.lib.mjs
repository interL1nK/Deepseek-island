/**
 * Brand rewrite: the only textual edit applied to the original sources.
 *
 * The rule set is format-agnostic and case-insensitive, so an identifier, a CSS
 * class, a window title and a Chinese sentence all land in the same shape:
 *
 *   gemini-island / geminiIsland / GEMINI_ISLAND / Gemini Island  ->  dsh-island ...
 *   gemini / Gemini / GEMINI                                       ->  deepseek / DeepSeek / DEEPSEEK
 *   antigravity / Antigravity / ANTIGRAVITY / AGY                  ->  harness / Harness / HARNESS
 *
 * Compound words are listed first so they match before the generic rules can
 * split them. Nothing else in the source is touched.
 */
import fs from 'node:fs'
import path from 'node:path'

const RULES = [
  // ---- compounds: island identity ----
  [/gemini-island/gi, (m) => swapCase(m, 'dsh-island', 'DSH-ISLAND')],
  [/geminiIsland/g, 'dshIsland'],
  [/gemini_island/gi, (m) => swapCase(m, 'dsh_island', 'DSH_ISLAND')],
  // ---- compounds: AGY controller ----
  [/agy-deck/gi, (m) => swapCase(m, 'harness-deck', 'HARNESS-DECK')],
  [/agy-popover/gi, (m) => swapCase(m, 'harness-popover', 'HARNESS-POPOVER')],
  [/agy-scheme/gi, (m) => swapCase(m, 'harness-scheme', 'HARNESS-SCHEME')],
  [/\bagy(?=[A-Z_])/g, 'harness'],
  [/AGY_/g, 'HARNESS_'],
  [/agy-/g, 'harness-'],
  [/agy/gi, (m) => swapCase(m, 'harness', 'HARNESS')],
  // ---- product names ----
  [/antigravity/gi, (m) => swapCase(m, 'harness', 'HARNESS')],
  [/gemini/gi, (m) => swapCase(m, 'deepseek', 'DEEPSEEK')],
  // ---- Chinese brand words ----
  [/反重力/g, 'Harness'],
  [/双子星/g, 'DeepSeek'],
]

/**
 * @param {string} matched - the text as it appeared.
 * @param {string} lower - replacement in lower case.
 * @param {string} upper - replacement in upper case.
 */
function swapCase(matched, lower, upper) {
  if (matched === matched.toUpperCase() && matched !== matched.toLowerCase()) return upper
  if (matched[0] === matched[0].toUpperCase()) {
    return lower
      .split('-')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join('-')
  }
  return lower
}

/** @param {string} text */
export function rewriteBrand(text) {
  let out = text
  for (const [pattern, replacement] of RULES) {
    out = out.replace(pattern, replacement)
  }
  return out
}

const EXTENSIONS = new Set([
  '.mjs', '.cjs', '.js', '.html', '.css', '.json', '.md', '.svg', '.yml', '.yaml', '.bat', '.vbs', '.txt',
])

/**
 * Rewrite every source file under `root` in place.
 * @param {string} root
 * @returns {{ files: number, changed: number }}
 */
export function rewriteTree(root) {
  let files = 0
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
      files += 1
      const before = fs.readFileSync(full, 'utf8')
      const after = rewriteBrand(before)
      if (after !== before) {
        fs.writeFileSync(full, after, 'utf8')
        changed += 1
      }
    }
  }
  walk(root)
  return { files, changed }
}
