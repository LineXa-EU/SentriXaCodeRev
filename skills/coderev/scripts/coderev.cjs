#!/usr/bin/env node
"use strict";
/* CodeRev: plans an audit and says what to do next. It only reads the audited repository.
 *   coderev.cjs plan --repo DIR [--out DIR] [--quick] [--since REF] [--baseline FILE]
 *   coderev.cjs save --out DIR --name PROMPT (--agent ID | --from FILE)
 *   coderev.cjs next --out DIR [--accept-gaps]
 *   coderev.cjs history --out DIR   (updates "Previous audits" and "This audit" in the report of DIR)
 * Exit: 0 ok, 2 bad input, 3 agents still have to run. */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

const SKILL = path.join(__dirname, "..");
// The same as in .claude-plugin/plugin.json, which a copied skill does not have. A test compares them.
const VERSION = "0.2.0", PAGE = "https://github.com/LineXa-EU/SentriXaCodeRev";
const MARK = "=== DATA ===";
const SEV = ["critical", "high", "medium", "low"];
const VERDICTS = ["confirmed", "unclear", "refuted"];
const MAX_FILES = 12, MAX_BYTES = 120000, MAX_FILE = 400000, MAX_DIFF = 200000, BATCH = 8;
const SKIP_DIR = /(^|\/)(node_modules|vendor|dist|build|\.next|coverage)\//;
const SKIP_FILE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|composer\.lock|Cargo\.lock|go\.sum)$|\.(min\.js|min\.css|map)$/;

class Bad extends Error {}
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const write = (f, text) => fs.writeFileSync(f, text, { mode: 0o600 });
const writeJson = (f, v) => write(f, JSON.stringify(v, null, 2) + "\n");
const prompt = (name) => fs.readFileSync(path.join(SKILL, "prompts", name + ".md"), "utf8").trim();
const data = (v) => (typeof v === "string" ? v : JSON.stringify(v, null, 2)).split(MARK).join("=== data ===");
const pad = (n) => String(n).padStart(3, "0");
const sorted = (dir, re) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => re.test(f)).sort() : []);

// Control characters and direction marks would change how a line of output looks.
const CTRL = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/g;
const esc = (s) => String(s).replace(CTRL, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));

// No hooks, monitors, external diffs, converters or fetches configured by a repository may run.
function git(repo, args) {
  return execFileSync("git", ["-C", repo, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + os.devNull, ...args],
    { maxBuffer: 256 << 20, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_EXTERNAL_DIFF: "", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "none" } }).toString("utf8");
}
// Options that switch off every configured filter: git diff would run them on changed files.
function noFilters(repo) {
  let keys = "";
  try { keys = git(repo, ["config", "--includes", "--name-only", "-z", "--get-regexp", "^filter\\."]); } catch (e) { if (e.status !== 1) throw e; }
  const names = new Set(keys.split("\0").filter(Boolean).map((k) => k.slice(0, k.lastIndexOf("."))));
  for (const n of names) if (n.includes("=")) throw new Bad("cannot switch off the git filter " + n + "; use a full audit");
  return [...names].flatMap((n) => ["clean=", "smudge=", "process=", "required=false"].flatMap((v) => ["-c", n + "." + v]));
}

function inside(child, parent) {
  const r = path.relative(parent, child);
  return r === "" || (r !== ".." && !r.startsWith(".." + path.sep) && !path.isAbsolute(r));
}
// Resolves links in the part of the path that exists.
function real(p) {
  p = path.resolve(p);
  return fs.existsSync(p) ? fs.realpathSync(p) : path.join(real(path.dirname(p)), path.basename(p));
}

function readTarget(repo, rel) {
  const full = path.join(repo, rel);
  let st;
  try { st = fs.lstatSync(full); } catch { return { skip: "missing" }; }
  if (st.isSymbolicLink()) return { skip: "symbolic link" };
  if (!st.isFile()) return { skip: "not a regular file" };
  if (!inside(fs.realpathSync(full), repo)) return { skip: "leads outside the repository" };
  if (SKIP_DIR.test(rel) || SKIP_FILE.test(rel)) return { skip: "generated or third-party" };
  if (st.size > MAX_FILE) return { skip: "too large" };
  const buf = fs.readFileSync(full);
  if (buf.includes(0)) return { skip: "binary" };
  return { buf };
}

// A file that git ignores is not in the plan, but an agent may read and cite it.
function cited(p, rel) {
  if (typeof rel !== "string" || !rel || path.isAbsolute(rel) || rel !== path.posix.normalize(rel) || /^(\.\.|\.git)(\/|$)/.test(rel)) return null;
  if (Object.prototype.hasOwnProperty.call(p.files, rel)) return p.files[rel];
  if (!p.extra[rel]) {
    const { buf } = readTarget(p.repo, rel);
    if (!buf) return null;
    p.extra[rel] = { sha256: sha(buf), lines: buf.toString("utf8").split("\n").length };
  }
  return p.extra[rel];
}

function topics() {
  return fs.readFileSync(path.join(SKILL, "checks.md"), "utf8").split(/^## /m).slice(1).map((s) => {
    const signals = /^Signals: (.+)$/m.exec(s)[1].trim();
    return { signals, text: "## " + s.replace(/^Signals: .+\n/m, "").trim() };
  });
}

// Instruction files that Claude Code loads by itself when it works in the project.
function instructions(repo, names) {
  const re = /^(?:.*\/)?(?:CLAUDE(?:\.local)?\.md$|\.claude(?=\/))/i;
  const hits = names.map((n) => (re.exec(n) || [])[0]).filter(Boolean);
  for (const n of ["CLAUDE.md", "CLAUDE.local.md", ".claude"]) if (fs.existsSync(path.join(repo, n))) hits.push(n);
  return [...new Set(hits)].sort();
}

function group(files) {
  const units = [];
  let cur = null;
  for (const f of files) {
    if (!cur || cur.files.length >= MAX_FILES || cur.bytes + f.bytes > MAX_BYTES) units.push(cur = { files: [], bytes: 0 });
    cur.files.push(f.path);
    cur.bytes += f.bytes;
  }
  return units.map((u, i) => ({ id: "unit-" + pad(i + 1), files: u.files }));
}

// Audits from before the rename to CodeRev.
const renamed = (f) => ({ ...f, id: f.id.replace(/^RE-/, "CR-") });
// The finished audits of the same project that are saved next to this one, oldest first.
function audits(out, repo, before) {
  const dir = path.dirname(out), list = [];
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const d = path.join(dir, name);
    if (d === out) continue;
    try {
      const p = readJson(path.join(d, "plan.json"));
      if (p.repo !== repo || p.mode === "quick" || !(p.created < before)) continue;
      list.push(audit(d, p));
    } catch { /* not a finished audit */ }
  }
  return list.sort((a, b) => (a.created < b.created ? -1 : 1));
}
function audit(dir, p) {
  const f = readJson(path.join(dir, "findings.json"));
  return { dir, created: p.created, mode: p.mode, matches: p.matches, incomplete: Boolean(p.cut || f.gaps.length),
    live: f.findings.map(renamed), refuted: f.refuted.map(renamed), gone: f.notReportedAgain.map(renamed) };
}

function plan(o) {
  if (!o.repo) throw new Bad("plan needs --repo");
  if (o.since && !o.quick) throw new Bad("--since needs --quick");
  if (o.quick && o.baseline) throw new Bad("use --quick or --baseline, not both");
  if (!fs.existsSync(o.repo)) throw new Bad("no such repository: " + o.repo);
  const repo = fs.realpathSync(o.repo), stamp = new Date().toISOString().slice(0, 19).replace(/:/g, "");
  const out = real(o.out || path.join(os.homedir(), ".coderev", "reports", path.basename(repo), stamp));
  if (inside(out, repo)) throw new Bad("--out is inside the audited repository; choose a directory outside it");
  if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Bad("--out is not empty: " + out);
  if (real(git(repo, ["rev-parse", "--show-toplevel"]).trim()) !== repo) throw new Bad("--repo must be the top directory of a git repository");

  const files = {}, skipped = [], text = {};
  const names = [...new Set(git(repo, ["ls-files", "-z", "-co", "--exclude-standard"]).split("\0").filter(Boolean))].sort();
  for (const rel of names) {
    const r = readTarget(repo, rel);
    if (r.skip) { if (r.skip !== "missing") skipped.push({ path: rel, reason: r.skip }); continue; }
    text[rel] = r.buf.toString("utf8");
    files[rel] = { sha256: sha(r.buf), lines: text[rel].split("\n").length, bytes: r.buf.length };
  }

  let mode = "full", chosen = Object.keys(files), carried = [], recheck = [], diff = "", since = null, deleted = [], cut = false;
  if (o.baseline) {
    const b = readJson(o.baseline);
    if (b.tool === "redeye") { b.tool = "coderev"; b.findings = b.findings.map(renamed); }
    if (b.tool !== "coderev") throw new Bad("not a CodeRev baseline: " + o.baseline);
    mode = "incremental";
    const now = (f) => (files[f] ? files[f].sha256 : sha(readTarget(repo, f).buf || ""));
    const same = (f) => b.files[f] === now(f);
    for (const f of b.findings) (f.path.every((s) => same(s.file)) ? carried : recheck).push(f);
    // A finding to recheck needs all of its files, also those that did not change.
    const again = new Set(recheck.flatMap((f) => f.path.map((s) => s.file)));
    chosen = Object.keys(files).filter((f) => !same(f) || again.has(f));
  }
  // A full audit reads everything again, so it also says what became of the last findings.
  const created = new Date().toISOString();
  if (mode === "full" && !o.quick) recheck = (audits(out, repo, created).pop() || { live: [] }).live.map(({ carried, notRechecked, earlier, ...f }) => f);
  if (o.quick) {
    mode = "quick";
    since = o.since;
    if (!since) { try { since = git(repo, ["rev-parse", "--verify", "@{upstream}"]).trim(); } catch { since = "HEAD"; } }
    if (since.startsWith("-")) throw new Bad("bad --since");
    let base;
    try { base = git(repo, ["rev-parse", "--verify", "--end-of-options", since + "^{commit}"]).trim(); } catch { throw new Bad("unknown --since: " + since); }
    const off = noFilters(repo), safe = ["--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty", "--submodule=short", base, "--"];
    const list = (...a) => git(repo, [...off, "diff", "--name-only", "-z", ...a, ...safe]).split("\0").filter(Boolean);
    deleted = list("--no-renames", "--diff-filter=D");
    const changed = new Set([...list(), ...git(repo, ["ls-files", "-z", "-o", "--exclude-standard"]).split("\0")]);
    chosen = chosen.filter((f) => changed.has(f));
    diff = git(repo, [...off, "diff", ...safe]);
    cut = diff.length > MAX_DIFF;
    if (cut) diff = diff.slice(0, MAX_DIFF) + "\n[diff cut here: read the files]\n";
  }

  const units = group(chosen.map((p) => ({ path: p, bytes: files[p].bytes })));
  // A change that only deletes lines or files still needs a review.
  if (o.quick && !units.length && diff) units.push({ id: "unit-001", files: [] });
  for (const d of ["prompts", "replies"]) fs.mkdirSync(path.join(out, d), { recursive: true, mode: 0o700 });
  fs.chmodSync(out, 0o700);
  const all = topics();
  for (const u of units) {
    const hay = u.files.map((f) => f + "\n" + text[f]).join("\n");
    const picked = all.filter((t) => t.signals === "always" || new RegExp(t.signals, "im").test(hay));
    const old = recheck.filter((f) => f.path.some((s) => u.files.includes(s.file)));
    write(path.join(out, "prompts", u.id + ".md"), [prompt("reviewer"), "# What to check", ...picked.map((t) => t.text), MARK,
      "Repository: " + repo, "Unit: " + u.id, "Files to read completely:\n" + data(u.files.map((f) => `${f} (${files[f].lines} lines)`).join("\n") || "(none: the change only deletes)"),
      ...(old.length ? ["Earlier findings in these files. Report again each one that is still there, with its id in `earlier`:\n" + data(old)] : []),
      ...(deleted.length ? ["Deleted files. Check that no protection was lost with them:\n" + data(deleted.join("\n"))] : []),
      ...(diff ? ["The change under review:\n" + data(diff)] : [])].join("\n\n") + "\n");
  }
  const agents = units.length ? { review: units.length, challenge: "about 1 per 8 findings", connect: mode === "quick" ? 0 : 1 } : { review: 0, challenge: 0, connect: 0 };
  let commit = null;
  try { commit = git(repo, ["rev-parse", "--verify", "HEAD"]).trim(); } catch { /* no commit yet */ }
  writeJson(path.join(out, "plan.json"), { tool: "coderev", created, repo, commit, mode, since, cut, matches: true, files, skipped, units, carried, recheck });
  console.log(`CodeRev plan (${mode}) for ${repo}`);
  console.log("out: " + out);
  console.log(`files: ${Object.keys(files).length} readable, ${chosen.length} to review, ${skipped.length} skipped`);
  for (const s of skipped) console.log(`  skipped: "${esc(s.path)}" (${s.reason})`);
  if (cut) console.log("warning: the change is too large to show in full, so the report will say INCOMPLETE; a full audit reads everything");
  const loaded = instructions(repo, names);
  if (loaded.length) console.log("warning: Claude Code loads instructions from this project if you open it there: " + loaded.map((n) => `"${esc(n)}"`).join(", "));
  if (o.baseline || recheck.length) console.log(`earlier findings: ${carried.length} carried over, ${recheck.length} to recheck`);
  console.log(`agents: ${agents.review} to review, ${agents.challenge} to challenge, ${agents.connect} to connect`);
  console.log(units.length ? "next: show this to the user and wait for a yes, then run the `next` command" : "next: nothing to review; run the `next` command for the report");
  return 0;
}

// The last reply in an agent transcript: its hand-back message, or its last text.
function lastReply(raw) {
  let last = "", events = 0;
  for (const l of raw.split("\n")) {
    let e;
    try { e = JSON.parse(l); } catch { continue; }
    const m = e && e.message;
    if (!m || !Array.isArray(m.content)) continue;
    events++;
    if (m.role !== "assistant") continue;
    for (const c of m.content) {
      if (c.type === "text" && c.text.trim()) last = c.text;
      if (c.type === "tool_use" && c.name === "SubagentHandback" && c.input && typeof c.input.message === "string") last = c.input.message;
    }
  }
  return events ? last : raw;
}
function transcript(id) {
  if (!/^[\w-]+$/.test(id)) throw new Bad("bad --agent");
  const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects");
  const dirs = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(d, e.name)) : []);
  const hit = dirs(root).flatMap(dirs).map((d) => path.join(d, "subagents", `agent-${id}.jsonl`)).find((f) => fs.existsSync(f));
  if (!hit) throw new Bad("no transcript found for agent " + id + "; use --from FILE");
  return hit;
}
function save(o) {
  if (!o.out || !o.name || !o.agent === !o.from) throw new Bad("save needs --out, --name, and --agent or --from");
  if (!/^(unit-\d+|challenge-\d+|connect)$/.test(o.name) || !fs.existsSync(path.join(o.out, "prompts", o.name + ".md"))) throw new Bad("no such prompt: " + o.name);
  const from = o.agent ? transcript(o.agent) : o.from;
  if (!fs.existsSync(from)) throw new Bad("no such file: " + from);
  const text = lastReply(fs.readFileSync(from, "utf8"));
  if (!text.trim()) throw new Bad("no reply in " + from);
  write(path.join(o.out, "replies", o.name + ".json"), text);
  console.log("saved " + o.name);
  return 0;
}

const sev = (f) => (f.check ? f.check.severity : f.severity);
const str = (v) => typeof v === "string" && v.trim() !== "";
function parse(file) {
  const t = fs.readFileSync(file, "utf8").trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/, "$1");
  let v;
  try { v = JSON.parse(t); } catch { throw new Bad("not valid JSON"); }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Bad("not a JSON object");
  return v;
}
function checkFindings(v, p, source) {
  if (!Array.isArray(v.findings)) throw new Bad("no findings list");
  if (!Array.isArray(v.questions) || !v.questions.every(str)) throw new Bad("no questions list");
  const known = [...p.recheck, ...p.carried];
  return v.findings.map((f, i) => {
    const at = `finding ${i + 1}: `;
    if (!f || typeof f !== "object") throw new Bad(at + "not an object");
    for (const k of ["title", "attacker", "impact", "fix"]) if (!str(f[k])) throw new Bad(at + "missing " + k);
    if (!SEV.includes(f.severity)) throw new Bad(at + "bad severity");
    if (!Array.isArray(f.path) || !f.path.length) throw new Bad(at + "missing path");
    for (const s of f.path) {
      const known = s && cited(p, s.file);
      if (!known) throw new Bad(at + "path names a file that cannot be read in the repository: " + String(s && s.file));
      if (!Number.isInteger(s.line) || s.line < 1 || s.line > known.lines) throw new Bad(at + `no line ${s.line} in ${s.file}`);
      if (!str(s.what)) throw new Bad(at + "path step without text");
    }
    const { title, severity, attacker, impact, fix } = f, how = f.test;
    // A plan from an older version did not ask for test steps.
    const usable = how && Array.isArray(how.steps) && how.steps.length && how.steps.every(str) && str(how.exists) && str(how.fixed);
    if (!usable && p.matches) throw new Bad(at + "missing test: steps, exists and fixed");
    const test = usable ? { steps: how.steps, exists: how.exists, fixed: how.fixed } : undefined;
    const steps = f.path.map(({ file, line, what }) => ({ file, line, what }));
    // The earlier findings that this one reports again, also when the agent forgot to say so.
    const named = Array.isArray(f.earlier) ? f.earlier : [f.earlier];
    const earlier = known.filter((k) => named.includes(k.id) || (k.title === title && k.path[0].file === steps[0].file)).map((k) => k.id);
    return { id: "CR-" + sha([steps[0].file, steps[0].line, title].join("|")).slice(0, 8), title, severity, attacker, path: steps, impact, fix, test, source, earlier };
  });
}

function next(o) {
  if (!o.out || !fs.existsSync(path.join(o.out, "plan.json"))) throw new Bad("next needs --out with a plan.json");
  const out = path.resolve(o.out), p = { ...readJson(path.join(out, "plan.json")), extra: Object.create(null) };
  const reply = (n) => path.join(out, "replies", n + ".json"), promptFile = (n) => path.join(out, "prompts", n + ".md");
  const gaps = [], todo = [], found = new Map(), questions = [];
  // Uses the reply of one agent, or queues the agent (or records the gap).
  const take = (name, use) => {
    let why = "no reply yet";
    if (fs.existsSync(reply(name))) { try { use(parse(reply(name))); return true; } catch (e) { if (!(e instanceof Bad)) throw e; why = "reply rejected: " + e.message; } }
    (o["accept-gaps"] ? gaps : todo).push({ name, why });
    return false;
  };
  const wait = () => {
    console.log("next: run one agent for each prompt, save its reply unchanged, then run `next` again");
    for (const t of todo) console.log(`  ${promptFile(t.name)}\n    -> ${reply(t.name)}  (${esc(t.why)})`);
    return 3;
  };
  const add = (v, source) => {
    for (const f of checkFindings(v, p, source)) {
      // The same finding from two agents counts once. A finding that is still there keeps its first ID.
      const twin = [...found.values()].find((x) => x.title === f.title && x.path[0].file === f.path[0].file && x.path[0].line === f.path[0].line);
      if (twin) { twin.earlier = [...new Set([...twin.earlier, ...f.earlier])]; continue; }
      const id = [f.earlier[0], f.id, "CR-" + sha(f.id + source).slice(0, 8)].find((x) => x && !found.has(x));
      found.set(id, { ...f, id });
    }
    questions.push(...v.questions);
  };

  // 1. Review
  for (const u of p.units) take(u.id, (v) => {
    const missed = u.files.filter((f) => !Array.isArray(v.read) || !v.read.includes(f));
    if (missed.length) throw new Bad("files not read: " + missed.join(", "));
    add(v, u.id);
  });
  if (todo.length) return wait();

  // 2. Challenge. A batch is fixed once written; only findings in no batch get a new one.
  const verdicts = new Map();
  const challenge = () => {
    const batches = () => sorted(path.join(out, "prompts"), /^challenge-\d+\.json$/).map((f) => ({ name: f.slice(0, -5), ids: readJson(path.join(out, "prompts", f)) }));
    let list = batches();
    const seen = new Set(list.flatMap((b) => b.ids)), fresh = [...found.values()].filter((f) => !seen.has(f.id));
    for (let i = 0, n = list.length; i < fresh.length; i += BATCH) {
      const name = "challenge-" + pad(++n), part = fresh.slice(i, i + BATCH);
      write(promptFile(name), [prompt("challenger"), MARK, "Repository: " + p.repo, "Findings:\n" + data(part)].join("\n\n") + "\n");
      writeJson(path.join(out, "prompts", name + ".json"), part.map((f) => f.id));
    }
    list = batches();
    for (const b of list) {
      const ids = b.ids.filter((id) => found.has(id));
      if (!ids.length || ids.every((id) => verdicts.has(id)) || gaps.some((g) => g.name === b.name)) continue;
      take(b.name, (v) => {
        if (!Array.isArray(v.verdicts)) throw new Bad("no verdicts list");
        const got = new Map(v.verdicts.filter(Boolean).map((x) => [x.id, x]));
        for (const id of ids) {
          const x = got.get(id);
          if (!x || !VERDICTS.includes(x.verdict) || !SEV.includes(x.severity) || !str(x.reason)) throw new Bad("no usable verdict for " + id);
        }
        for (const id of ids) verdicts.set(id, got.get(id));
      });
    }
  };
  challenge();
  if (todo.length) return wait();

  // 3. Connect, then challenge what it found
  if (p.mode !== "quick" && p.units.length) {
    if (!fs.existsSync(promptFile("connect"))) {
      const known = [...p.carried, ...[...found.values()].map((f) => ({ ...f, verdict: (verdicts.get(f.id) || {}).verdict || "not checked" }))];
      write(promptFile("connect"), [prompt("connector"), MARK, "Repository: " + p.repo, "Files:\n" + data(Object.keys(p.files).join("\n")), "Known findings:\n" + data(known), "Open questions:\n" + data(questions)].join("\n\n") + "\n");
    }
    take("connect", (v) => add(v, "connect"));
    if (todo.length) return wait();
    challenge();
    if (todo.length) return wait();
  }
  return report(out, p, [...found.values()].map((f) => ({ ...f, check: verdicts.get(f.id) || null })), questions, gaps);
}

// One line of plain text: no HTML, links, images or code marks.
const flat = (s) => esc(String(s).replace(/\s+/g, " ")).trim();
const line = (s) => flat(s).replace(/[\\`[\]]/g, "\\$&").replace(/[<>]/g, (c) => (c === "<" ? "&lt;" : "&gt;"));
const code = (s) => "`" + flat(s).replace(/`/g, "'") + "`";

// Does this finding of a later audit report the earlier one again? Older audits did not save matches: compare the titles.
const again = (b, f, id, title) => f.id === id || (f.earlier || []).includes(id) || (!b.matches && (f.title === title || f.title.startsWith(title + " (")));
// "This audit": its findings by severity. A quick audit does not recheck earlier findings, so it has no known and new.
function summary(live, known, quick) {
  const row = (name, list) => { const old = list.filter((f) => known.has(f.id)).length; return `| ${name} | ${list.length} |` + (quick ? "" : ` ${old} | ${list.length - old} |`); };
  return ["## This audit", "", "| Severity | Findings |" + (quick ? "" : " Known | New |"), "|---|---|" + (quick ? "" : "---|---|"),
    ...SEV.map((s) => row(s, live.filter((f) => sev(f) === s))), row("**Total**", live), ""];
}
// "Previous audits": what became of the findings of each earlier audit. `now` is the audit of the report.
function history(out, p, now) {
  const past = audits(out, p.repo, p.created), later = p.mode === "quick" ? past : [...past, now], known = new Set();
  const rows = past.map((a) => {
    const n = { open: 0, solved: 0, refuted: 0 };
    for (const f of a.live) {
      let cur = [f], state = "open";
      for (const b of later.slice(past.indexOf(a) + 1)) {
        const hit = (list) => list.filter((x) => cur.some((c) => again(b, x, c.id, c.title)));
        const live = hit(b.live);
        if (live.length) { cur = live; state = "open"; }
        else if (hit(b.refuted).length) state = "refuted";
        else if (b.gone.some((x) => cur.some((c) => c.id === x.id))) state = "solved";
      }
      n[state]++;
      if (state === "open") for (const c of cur) known.add(c.id);
    }
    return { ...a, ...n };
  });
  const current = summary(now.live, known, p.mode === "quick");
  if (!rows.length) return { lines: ["## Previous audits", "", "None: there is no earlier full or incremental audit of this project next to this report.", "", ...current], last: "", solved: 0 };
  const last = rows[rows.length - 1];
  return {
    lines: ["## Previous audits", "", "| Audit (UTC) | Mode | Findings | Solved | Not solved | False alarm | Report |", "|---|---|---|---|---|---|---|",
      ...rows.map((a) => `| ${line(a.created.slice(0, 16).replace("T", " "))} | ${line(a.mode)}${a.incomplete ? ", incomplete" : ""} | ${a.live.length} | ${a.solved} | ${a.open} | ${a.refuted} | <a href="../${encodeURIComponent(path.basename(a.dir))}/REPORT.md" target="_blank" rel="noopener">Open report</a> |`), "",
      ...(p.mode === "quick" ? ["This quick audit does not change these numbers.", ""] : []),
      "Solved: a later audit checked the changed code and did not find it again. That is a strong sign, not proof. Several findings can describe one issue.", "", ...current],
    solved: last.solved,
    last: `last audit: ${last.live.length} findings, ${last.solved} solved, ${last.open} not solved, ${last.refuted} false alarm`,
  };
}
function updateHistory(o) {
  const out = o.out && real(o.out), file = out && path.join(out, "REPORT.md");
  if (!out || !fs.existsSync(file)) throw new Bad("history needs --out with a finished audit");
  const p = readJson(path.join(out, "plan.json")), h = history(out, p, audit(out, p)), md = fs.readFileSync(file, "utf8");
  const start = md.indexOf("\n## ") + 1;
  let end = start;
  for (const title of ["Previous audits", "This audit"]) if (md.startsWith(`## ${title}\n`, end)) end = md.indexOf("\n## ", end) + 1;
  if (!start || !end) throw new Bad("not a CodeRev report: " + file);
  let head = md.slice(0, start);
  if (!/\nGenerated by <a /.test(head)) head = head.replace("\n\n", () => "\n\n" + MADE_BY + "\n\n");
  write(file, head + h.lines.join("\n") + "\n" + md.slice(end).replace(/\n---\n\n[^\n]*leave a star on GitHub<\/a>[^\n]*\n$/, "") + thanks(h.solved));
  console.log(h.lines.join("\n") + "\nreport: " + file);
  return 0;
}

const MADE_BY = `Generated by <a href="${PAGE}" target="_blank" rel="noopener">SentriXa CodeRev</a> ${VERSION}`;
// The last lines of a report.
const thanks = (n) => `\n---\n\n${n ? `${n} finding${n === 1 ? "" : "s"} of your last audit ${n === 1 ? "is" : "are"} solved. ` : ""}If CodeRev helped you, <a href="${PAGE}" target="_blank" rel="noopener">leave a star on GitHub</a>: it helps others find it.\n`;
function howToTest(t) {
  if (!t) return ["- **How to test:** not written yet; a full audit adds it"];
  return ["- **How to test:**", ...t.steps.map((s, i) => `  ${i + 1}. ${line(s)}`), `- **If the problem exists:** ${line(t.exists)}`, `- **If it is fixed:** ${line(t.fixed)}`];
}
function report(out, p, fresh, questions, gaps) {
  const ids = new Set(fresh.flatMap((f) => [f.id, ...f.earlier]));
  // An earlier finding is rechecked when an agent did a group with one of its files. If all its files are gone, so is the code.
  const done = new Set(p.units.filter((u) => !gaps.some((g) => g.name === u.id)).flatMap((u) => u.files));
  const waiting = p.recheck.filter((f) => !ids.has(f.id) && !f.path.some((s) => done.has(s.file)) && f.path.some((s) => fs.existsSync(path.join(p.repo, s.file))));
  const live = [...fresh.filter((f) => !f.check || f.check.verdict !== "refuted"), ...waiting.map((f) => ({ ...f, notRechecked: true })), ...p.carried.filter((f) => !ids.has(f.id)).map((f) => ({ ...f, carried: true }))]
    .sort((a, b) => SEV.indexOf(sev(a)) - SEV.indexOf(sev(b)) || a.id.localeCompare(b.id));
  const refuted = fresh.filter((f) => f.check && f.check.verdict === "refuted");
  const unseen = p.recheck.filter((f) => !ids.has(f.id) && !waiting.includes(f));
  const moved = Object.keys(p.files).filter((f) => { const r = readTarget(p.repo, f); return !r.buf || sha(r.buf) !== p.files[f].sha256; });
  const missedUnits = new Set(gaps.map((g) => g.name));
  const missed = p.units.filter((u) => missedUnits.has(u.id)).flatMap((u) => u.files);
  const L = [`# CodeRev report: ${line(path.basename(p.repo))}`, "", MADE_BY, "", "**Private: this lists defects that may not be fixed yet.**", "",
    `- Mode: ${p.mode}${p.since ? " (changes since " + line(p.since) + ")" : ""}`, `- Commit: ${p.commit || "none"} (uncommitted changes are included)`, `- Planned: ${p.created}`,
    `- Findings: ${live.length} (${SEV.map((s) => `${live.filter((f) => sev(f) === s).length} ${s}`).join(", ")}), ${refuted.length} refuted`,
    `- Coverage: ${gaps.length ? "INCOMPLETE" : p.cut ? "INCOMPLETE: the change was too large to show in full; run a full audit" : p.mode === "quick" ? "only the changed files" : p.mode === "incremental" ? "only the files changed since the last audit, and those of findings to recheck" : "every readable file"}`,
    "- No code was run. Confirm each finding before you act on it.", ""];
  const past = history(real(out), p, { matches: true, live, refuted, gone: unseen });
  L.push(...past.lines);
  if (gaps.length) L.push("## Not done", "", ...gaps.map((g) => `- ${g.name}: ${line(g.why)}`), ...missed.map((f) => `- not reviewed: ${line(f)}`), "");
  if (moved.length) L.push("## Changed during the audit", "", "The findings may not match these files any more:", "", ...moved.map((f) => "- " + line(f)), "");
  L.push("## Findings", "", ...(live.length ? [] : ["None.", ""]));
  for (const f of live) {
    L.push(`### [${sev(f)}] ${line(f.title)}`, "", `${f.id}, second check: **${f.check ? f.check.verdict : "not done"}**${f.carried ? ", carried over from the last audit" : f.notRechecked ? ", from an earlier audit, **not rechecked**: run a full audit" : ""}`, "",
      `- **Attacker:** ${line(f.attacker)}`, "- **Path:**", ...f.path.map((s, i) => `  ${i + 1}. ${code(s.file + ":" + s.line)} ${line(s.what)}`),
      `- **Impact:** ${line(f.impact)}`, ...howToTest(f.test), `- **Fix:** ${line(f.fix)}`, ...(f.check ? [`- **Second check:** ${line(f.check.reason)}`] : []), "");
  }
  if (unseen.length) L.push("## Earlier findings not reported again", "", "Their files changed or are gone. They may be fixed: check them.", "", ...unseen.map((f) => `- ${f.id} [${sev(f)}] ${line(f.title)}`), "");
  if (questions.length) L.push("## Questions for the owner", "", ...questions.map((q) => "- " + line(q)), "");
  if (refuted.length) L.push("## Refuted", "", ...refuted.map((f) => `- ${f.id} ${line(f.title)}: ${line(f.check.reason)}`), "");
  const extra = Object.keys(p.extra);
  if (extra.length) L.push("## Cited, but ignored by git", "", "These files were read to follow a path. They were not reviewed in full:", "", ...extra.map((f) => "- " + line(f)), "");
  if (p.skipped.length) L.push("## Files not read", "", ...p.skipped.map((s) => `- ${line(s.path)} (${s.reason})`), "");
  write(path.join(out, "REPORT.md"), L.join("\n") + thanks(past.solved));
  writeJson(path.join(out, "findings.json"), { findings: live, refuted, notReportedAgain: unseen, questions, gaps });
  console.log("report: " + path.join(out, "REPORT.md"));
  if (past.last) console.log(past.last);
  if (p.mode !== "quick") {
    const drop = new Set([...missed, ...moved]);
    writeJson(path.join(out, "baseline.json"), { tool: "coderev", created: new Date().toISOString(), commit: p.commit,
      files: Object.fromEntries(Object.entries({ ...p.extra, ...p.files }).filter(([f]) => !drop.has(f)).map(([f, v]) => [f, v.sha256])),
      findings: live.map(({ carried, notRechecked, earlier, ...f }) => f) });
    console.log("baseline: " + path.join(out, "baseline.json"));
  }
  if (gaps.length) console.log(`INCOMPLETE: ${gaps.length} step(s) not done, listed in the report`);
  if (p.cut) console.log("INCOMPLETE: the change was too large to show in full");
  console.log("next: done");
  return 0;
}

function main(argv) {
  const [cmd, ...rest] = argv, o = {}, flags = ["quick", "accept-gaps"], keys = { plan: ["repo", "out", "since", "baseline", "quick"], save: ["out", "name", "agent", "from"], next: ["out", "accept-gaps"], history: ["out"] }[cmd];
  if (!keys) throw new Bad("use: coderev.cjs plan|save|next|history");
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i].replace(/^--/, "");
    if (!rest[i].startsWith("--") || !keys.includes(k)) throw new Bad("unknown option: " + rest[i]);
    if (flags.includes(k)) o[k] = true;
    else if (rest[i + 1] === undefined) throw new Bad("missing value for " + rest[i]);
    else o[k] = rest[++i];
  }
  return { plan, save, next, history: updateHistory }[cmd](o);
}
try { process.exitCode = main(process.argv.slice(2)); } catch (e) {
  console.error("coderev: " + (e instanceof Bad ? esc(e.message) : e.stderr ? String(e.stderr).trim() : e.stack));
  process.exitCode = 2;
}
