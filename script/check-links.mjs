// Markdown relative link check. External URLs are listed, not fetched,
// so CI stays deterministic and offline apart from package installs.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const skipDirs = new Set(['node_modules', '.next', 'artifacts', 'cache', 'dist', '.git']);
const files = [];
function walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (skipDirs.has(entry)) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path);
    else if (entry.endsWith('.md')) files.push(path);
  }
}
walk('.');

let broken = 0;
let checked = 0;
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  for (const match of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const target = match[1];
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    const path = target.split('#')[0];
    if (!path) continue;
    checked += 1;
    if (!existsSync(resolve(dirname(file), path))) {
      console.error(`Broken link in ${file}: ${target}`);
      broken += 1;
    }
  }
}
console.log(`Checked ${checked} relative markdown links in ${files.length} files. Broken: ${broken}.`);
if (broken > 0) process.exit(1);
