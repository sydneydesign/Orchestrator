// Tests for stories.mjs: each builds a story folder in the temp directory, copies the validator into it and reads
// the errors and warnings that `--json` prints. Run with `node --test "skills/**/*.test.mjs"`.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "stories.mjs");
const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

// files: { "stories/account/ACC-001-x.md": "...", "decisions/DEC-001-x.md": "..." }
function run(files, args = ["--json"], config = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "stories-test-"));
  dirs.push(dir);
  copyFileSync(SCRIPT, path.join(dir, "stories.mjs"));
  writeFileSync(path.join(dir, "stories.config.json"), JSON.stringify({ root: ".", releases: ["R1", "R2"], ...config }));
  writeFileSync(path.join(dir, "activities.json"), JSON.stringify([{ code: "ACC", name: "Account", folder: "account" }]));
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    writeFileSync(path.join(dir, p), text);
  }
  const r = spawnSync(process.execPath, ["stories.mjs", ...args], { cwd: dir, encoding: "utf8" });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* not --json */ }
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, errors: json?.errors ?? [], warnings: json?.warnings ?? [], json };
}

const story = ({ front = "", criteria = "- **ACC-001.1** When the user saves, the system shows the text. [unbuilt]", title = "title: Save a text\n", id = "ACC-001" } = {}) =>
  `---\nid: ${id}\n${title}activity: Account\nrelease: R1\n${front}---\n\n## Story\nAs a user, I want x, so that y.\n\n## Acceptance criteria\n${criteria}\n\n## Out of scope\n- Nothing.\n\n## Verification\n- \`npm test\`\n`;

const FILE = "stories/account/ACC-001-save-text.md";
const one = (text, file = FILE) => run({ [file]: text });
const decision = (front) => run({
  "decisions/DEC-001-hosting.md": `---\n${front}title: Hosting\n---\n\n## Decision\nOpen.\n`,
  [FILE]: story(),
});

describe("stories.mjs: a valid story", () => {
  it("has no errors and no warnings", () => {
    const r = one(story());
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.warnings, []);
    assert.equal(r.code, 0);
  });

  it("generates the map without --json", () => {
    const plain = run({ [FILE]: story() }, []);
    assert.equal(plain.code, 0, plain.stderr);
    assert.match(plain.stdout, /map\.md written: 1 stories/);
  });
});

describe("stories.mjs: errors that existed before", () => {
  it("a story with no criteria", () => {
    const r = one(story({ criteria: "" }));
    assert.deepEqual(r.errors, [`${FILE}: has no acceptance criteria.`]);
    assert.equal(r.code, 1);
  });

  it("a criterion without an ID", () => {
    const r = one(story({ criteria: "- When the user saves, the system shows it. [unbuilt]" }));
    assert.ok(r.errors.some((e) => e.startsWith(`${FILE}: criterion "When the user saves`) && e.includes("has no valid ID (**ACC-001.N**)")), r.errors.join("\n"));
  });

  it("a manual marker without date and person", () => {
    const r = one(story({ criteria: "- **ACC-001.1** When the user saves, the system shows it. [manual]" }));
    assert.deepEqual(r.errors, [`${FILE}: criterion ACC-001.1 has [manual]. Write [manual YYYY-MM-DD, who].`]);
  });

  it("a test that has no result is a warning, not an error", () => {
    const r = run({
      [FILE]: story({ criteria: '- **ACC-001.1** When the user saves, the system shows it. [test: a.test.js › "saves"]' }),
      ".test-last.json": JSON.stringify([{ file: "other.test.js", title: "other", status: "passed" }]),
    });
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.warnings, [`${FILE}: no test result for ACC-001.1 (not run yet, or no such test).`]);
    assert.equal(r.code, 0);
  });
});

describe("stories.mjs: new story checks", () => {
  it("a criterion ID repeated within a story is an error", () => {
    const r = one(story({ criteria: "- **ACC-001.1** When a, the system b. [unbuilt]\n- **ACC-001.1** When c, the system d. [unbuilt]" }));
    assert.deepEqual(r.errors, [`${FILE}: criterion ACC-001.1 is repeated.`]);
  });

  it("a status: key in the frontmatter is an error: the script computes the status", () => {
    const r = one(story({ front: "status: works\n" }));
    assert.deepEqual(r.errors, [`${FILE}: remove "status:" from the frontmatter. The script computes the status from the criteria and the decisions.`]);
  });

  it("two verification markers on one rule line is an error", () => {
    for (const markers of ["[unbuilt] [unverified]", "[test] [unbuilt]", "[manual 2026-01-01, Ana] [failing: no]"]) {
      const r = one(story({ criteria: `- **ACC-001.1** When the user saves, the system shows it. ${markers}` }));
      assert.deepEqual(r.errors, [`${FILE}: criterion ACC-001.1 has 2 verification markers. Keep exactly one.`], markers);
    }
  });

  it("one marker and other brackets in the text is not two markers", () => {
    const r = one(story({ criteria: "- **ACC-001.1** When the user presses [Save], the system shows it. [unbuilt]" }));
    assert.deepEqual(r.errors, []);
  });

  it("a story with no title is an error", () => {
    for (const title of ["", "title:\n", 'title: ""\n']) {
      const r = one(story({ title }));
      assert.deepEqual(r.errors, [`${FILE}: missing title.`], JSON.stringify(title));
    }
  });

  it("a file name that is not lowercase, digits and hyphens after the ID is a warning", () => {
    for (const name of ["ACC-001-Save_Text.md", "ACC-001-guardar-texto-ñ.md", "ACC-001--x.md"]) {
      const file = `stories/account/${name}`;
      const r = one(story(), file);
      assert.deepEqual(r.errors, [], name);
      assert.deepEqual(r.warnings, [`${file}: after ACC-001- the file name uses only lowercase letters, digits and hyphens (e.g. ACC-001-save-text.md).`], name);
    }
    assert.deepEqual(one(story(), "stories/account/ACC-001-save-2-texts.md").warnings, []);
  });
});

describe("stories.mjs: decisions", () => {
  it("a decision with no id is an error, not skipped", () => {
    const r = decision("status: Open\n");
    assert.deepEqual(r.errors, ["decisions/DEC-001-hosting.md: decision has no id."]);
  });

  it("a decision id that is not DEC-NNN is an error", () => {
    for (const id of ["DEC-1", "dec-001", "ADR-001", "DEC-0001"]) {
      const r = decision(`id: ${id}\nstatus: Open\n`);
      assert.deepEqual(r.errors, [`decisions/DEC-001-hosting.md: invalid decision id "${id}". Use DEC-NNN.`], id);
    }
  });

  it("the accepted statuses raise nothing, in any case", () => {
    for (const status of ["Open", "open", "Decided", "Closed", "done"]) {
      const r = decision(`id: DEC-001\nstatus: ${status}\n`);
      assert.deepEqual([...r.errors, ...r.warnings], [], status);
    }
  });

  it("any other status, or none, is a warning and the decision counts as open", () => {
    for (const [front, shown] of [["status: Pending\n", "Pending"], ["", ""]]) {
      const r = decision(`id: DEC-001\n${front}`);
      assert.deepEqual(r.errors, []);
      assert.deepEqual(r.warnings, [`decisions/DEC-001-hosting.md: status "${shown}" is not one the script knows. Use one of: Open, Decided, Closed, Done.`]);
      assert.equal(r.json.decisions[0].open, true);
    }
  });

  it("a project that translated decisionClosed but not decisionOpen gets no status warning", () => {
    const r = run({ "decisions/DEC-001-hosting.md": "---\nid: DEC-001\nstatus: Abierta\ntitle: Hosting\n---\n" }, ["--json"], { labels: { decisionClosed: "^(decidida|cerrada)$" } });
    assert.deepEqual(r.warnings, []);
    assert.equal(r.json.decisions[0].open, true);
  });

  it("the template's own frontmatter is valid", () => {
    const tpl = path.join(path.dirname(SCRIPT), "..", "..", "stories", "templates", "decision.md");
    const text = readFileSync(tpl, "utf8");
    const r = run({ "decisions/DEC-001-x.md": text.replace("DEC-000", "DEC-001"), [FILE]: story() });
    assert.deepEqual([...r.errors, ...r.warnings], []);
  });
});
