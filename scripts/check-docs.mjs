// Lints the plugin's agent-facing text against the code: node scripts/check-docs.mjs
// Prose that names a file, a script flag or a config key drifts when the code changes. This catches it.
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rel = (p) => path.relative(root, p).replaceAll("\\", "/");
const walk = (d) => readdirSync(d).flatMap((n) => {
  const p = path.join(d, n);
  if (n === ".git" || n === "node_modules") return [];
  return statSync(p).isDirectory() ? walk(p) : [p];
});
const all = walk(root);
const files = all.map(rel);
const docs = all.filter((p) => p.endsWith(".md") && !/CHANGELOG\.md$/.test(p));
const sources = all.filter((p) => /\.(mjs|json)$/.test(p)).map((p) => readFileSync(p, "utf8")).join("\n");
const errors = [];
const err = (file, line, msg) => errors.push(`${rel(file)}:${line}: ${msg}`);

// Scripts by base name, for flag checks. A flag counts when its literal text appears in the script.
const scripts = new Map();
for (const p of all.filter((p) => p.endsWith(".mjs") && !p.endsWith(".test.mjs"))) {
  const b = path.basename(p);
  scripts.set(b, (scripts.get(b) ?? "") + readFileSync(p, "utf8"));
}

for (const doc of docs) {
  const lines = readFileSync(doc, "utf8").split(/\r?\n/);
  lines.forEach((line, i) => {
    const n = i + 1;
    // 1. Every plugin path in backticks exists. Paths of the target project (.orchestrator/, .claude/, specs) are not checked.
    for (const [, p] of line.matchAll(/`((?:references|scripts|hooks|templates|assets|agents|skills)\/[\w./-]+\.(?:md|mjs|json|yml))`/g)) {
      if (!files.some((f) => f === p || f.endsWith("/" + p))) err(doc, n, `names \`${p}\`, which does not exist`);
    }
    // 1b. In runtime text (skills, agents), a bare script name in backticks names a plugin script that exists.
    if (/^(skills|agents)\//.test(rel(doc))) for (const [, b] of line.matchAll(/`([\w-]+\.mjs)`/g)) {
      if (!scripts.has(b) && !b.endsWith(".test.mjs") && !b.startsWith("check-")) err(doc, n, `names \`${b}\`, which no plugin script is`);
    }
    // 2. Every --flag written right after a plugin script exists in that script.
    for (const m of line.matchAll(/([\w-]+\.mjs)((?:\s+(?:--[\w-]+|<[^>]+>|"[^"]*"|\[[^\]]*\]|[\w./<>-]+))*)/g)) {
      const src = scripts.get(m[1]);
      if (!src) continue;
      for (const [, f] of m[2].matchAll(/(--[\w-]+)/g)) {
        if (!src.includes(f)) err(doc, n, `\`${m[1]} ${f}\`: the script has no such flag`);
      }
    }
    // 3. Every `.orchestrator.json` → `key.path` names a key the code reads or the template sets.
    for (const [, k] of line.matchAll(/`\.orchestrator\.json` → `([^`]+)`/g)) {
      const last = k.split(".").filter((s) => !/^<.*>$/.test(s)).pop();
      if (last && !sources.includes(last)) err(doc, n, `config key \`${k}\` is read by no script`);
    }
  });
}

// 4. Agent and skill frontmatter: name and description; an agent's name is its file name.
const front = (p) => {
  const m = readFileSync(p, "utf8").match(/^---\r?\n([\s\S]*?)\r?\n---/);
  return m ? Object.fromEntries(m[1].split(/\r?\n/).map((l) => l.match(/^(\w+):\s*(.*)$/)).filter(Boolean).map((x) => [x[1], x[2]])) : null;
};
for (const p of all.filter((p) => /[\\/]agents[\\/][^\\/]+\.md$/.test(p) || /[\\/]SKILL\.md$/.test(p))) {
  const fm = front(p);
  if (!fm) { err(p, 1, "no frontmatter"); continue; }
  if (!fm.name) err(p, 1, "frontmatter has no name");
  if (!fm.description) err(p, 1, "frontmatter has no description");
  if (/[\\/]agents[\\/]/.test(p) && fm.name !== path.basename(p, ".md")) err(p, 1, `name "${fm.name}" differs from the file name`);
  const skillDir = path.basename(path.dirname(p));
  if (p.endsWith("SKILL.md") && fm.name !== skillDir) err(p, 1, `name "${fm.name}" differs from the folder "${skillDir}"`);
}

// 5. The version agrees in plugin.json and the newest CHANGELOG entry.
const version = JSON.parse(readFileSync(path.join(root, ".claude-plugin/plugin.json"), "utf8")).version;
const top = readFileSync(path.join(root, "CHANGELOG.md"), "utf8").match(/^## (\S+)/m)?.[1];
if (top !== version) errors.push(`CHANGELOG.md: newest entry is ${top}, plugin.json says ${version}`);

if (errors.length) { console.error(errors.join("\n")); console.error(`${errors.length} problem(s)`); process.exit(1); }
console.log(`docs ok: ${docs.length} files`);
