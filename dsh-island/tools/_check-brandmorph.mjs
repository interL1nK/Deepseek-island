import { rewriteBrand } from "./rebrand.lib.mjs";
import fs from "node:fs";

const A = "C:/Gemini island/src/electron/renderer/island/modules/brand-morph.js";
const B = "C:/DeepSeek island/dsh-island/src/src/electron/renderer/island/modules/brand-morph.js";
const a = fs.readFileSync(A, "utf8").split(/\r?\n/);
const b = fs.readFileSync(B, "utf8").split(/\r?\n/);

let diffs = [];
for (let i = 0; i < Math.max(a.length, b.length); i++) {
  const exp = rewriteBrand(a[i] ?? "");
  const act = b[i] ?? "";
  if (exp !== act) diffs.push({ line: i + 1, exp, act });
}
console.log("工具口径下的差异行数:", diffs.length);
diffs.slice(0, 10).forEach(d => {
  console.log(`\nL${d.line}`);
  console.log(`  期望: ${d.exp.trim().slice(0, 100)}`);
  console.log(`  实际: ${d.act.trim().slice(0, 100)}`);
});
if (diffs.length === 0) console.log("✅ 工具口径下完全一致");
