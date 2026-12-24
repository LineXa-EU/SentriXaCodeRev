"use strict";
const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), os = require("os"), path = require("path");
const { spawnSync, execFileSync } = require("child_process");
const CLI = path.join(__dirname, "../skills/coderev/scripts/coderev.cjs");
const run = (...a) => { const r = spawnSync("node", [CLI, ...a], { encoding: "utf8" }); return { code: r.status, text: r.stdout + r.stderr }; };
const json = (...p) => JSON.parse(fs.readFileSync(path.join(...p), "utf8"));
function setup(t, files = { "install.sh": "#!/bin/sh\ncurl x | sh\n", "app.txt": "hello\n" }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coderev-")), repo = path.join(dir, "repo"), out = path.join(dir, "out");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(repo);
  const git = (...a) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { stdio: "pipe" });
  const put = (f, s) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), s); };
  git("init", "-q");
  for (const [f, s] of Object.entries(files)) put(f, s);
  git("add", "-A"); git("commit", "-qm", "one");
  return { dir, repo, out, git, put };
}
const finding = (o = {}) => ({ title: "Unchecked download", severity: "high", attacker: "network", path: [{ file: "install.sh", line: 2, what: "runs it" }], impact: "root", fix: "check it", test: { steps: ["use a test copy", "run it"], exists: "it runs", fixed: "it stops" }, ...o });
const say = (out, name, v) => fs.writeFileSync(path.join(out, "replies", name + ".json"), typeof v === "string" ? v : JSON.stringify(v));
const review = (out, findings = [], id = "unit-001") => say(out, id, { read: json(out, "plan.json").units.find((u) => u.id === id).files, findings, questions: [] });
const judge = (out, name, verdict = "confirmed") => say(out, name, { verdicts: json(out, "prompts", name + ".json").map((id) => ({ id, verdict, severity: "medium", reason: "read it" })) });
const connect = (out, findings = []) => say(out, "connect", { findings, questions: [] });
const next = (out, ...a) => run("next", "--out", out, ...a);

test("full audit runs every step in order", (t) => {
  const { repo, out } = setup(t);
  assert.equal(run("plan", "--repo", repo, "--out", out).code, 0);
  assert.match(fs.readFileSync(path.join(out, "prompts/unit-001.md"), "utf8"), /## Shell and root scripts/);
  assert.equal(next(out).code, 3);
  review(out, [finding()]);
  assert.match(next(out).text, /challenge-001/);
  judge(out, "challenge-001");
  assert.match(next(out).text, /connect/);
  connect(out, [finding({ title: "Across files" })]);
  assert.match(next(out).text, /challenge-002/);
  judge(out, "challenge-002", "refuted");
  const r = next(out);
  assert.equal(r.code, 0, r.text);
  const md = fs.readFileSync(path.join(out, "REPORT.md"), "utf8");
  assert.match(md, /### \[medium\] Unchecked download/);
  assert.match(md, /## Refuted\n\n- CR-\w+ Across files/);
  assert.equal(json(out, "baseline.json").findings.length, 1);
  assert.equal(execFileSync("git", ["-C", repo, "status", "--porcelain"]).toString(), "");
});
test("output inside the repository is refused, also through a link", (t) => {
  const { dir, repo } = setup(t);
  assert.equal(run("plan", "--repo", repo, "--out", path.join(repo, "x")).code, 2);
  fs.symlinkSync(repo, path.join(dir, "link"), "junction");
  assert.equal(run("plan", "--repo", repo, "--out", path.join(dir, "link/x")).code, 2);
  assert.ok(!fs.existsSync(path.join(repo, "x")));
});
test("links are not read", (t) => {
  const { dir, repo, out } = setup(t);
  fs.writeFileSync(path.join(dir, "secret"), "s"); 
  try { fs.symlinkSync(path.join(dir, "secret"), path.join(repo, "ln")); } catch (e) { if (e.code !== "EPERM") throw e; return t.skip("this Windows account cannot create links"); }
  assert.match(run("plan", "--repo", repo, "--out", out).text, /skipped: "ln" \(symbolic link\)/);
  assert.ok(!json(out, "plan.json").files.ln);
});
test("bad replies are rejected", (t) => {
  const { repo, out } = setup(t);
  run("plan", "--repo", repo, "--out", out);
  for (const [v, re] of [["oops", /not valid JSON/], [{ read: ["app.txt"], findings: [], questions: [] }, /files not read: install.sh/]]) { say(out, "unit-001", v); assert.match(next(out).text, re); }
  review(out, [finding({ path: [{ file: "nope", line: 1, what: "x" }] })]); assert.match(next(out).text, /cannot be read in the repository/);
  review(out, [finding({ path: [{ file: "install.sh", line: 99, what: "x" }] })]); assert.match(next(out).text, /no line 99/);
  review(out, [finding()]); next(out); say(out, "challenge-001", { verdicts: [] }); assert.match(next(out).text, /no usable verdict/);
});
test("a gap is reported and stays out of the baseline", (t) => {
  const { repo, out } = setup(t);
  run("plan", "--repo", repo, "--out", out);
  assert.match(next(out, "--accept-gaps").text, /INCOMPLETE/);
  assert.match(fs.readFileSync(path.join(out, "REPORT.md"), "utf8"), /not reviewed: install.sh/);
  assert.deepEqual(json(out, "baseline.json").files, {});
});
test("incremental audit reads only changes and keeps other findings", (t) => {
  const { dir, repo, out, put } = setup(t), two = path.join(dir, "two"), three = path.join(dir, "three");
  run("plan", "--repo", repo, "--out", out); review(out, [finding()]); next(out); judge(out, "challenge-001"); next(out); connect(out); assert.equal(next(out).code, 0);
  put("app.txt", "changed\n");
  run("plan", "--repo", repo, "--out", two, "--baseline", path.join(out, "baseline.json"));
  const p = json(two, "plan.json");
  assert.deepEqual(p.units.map((u) => u.files), [["app.txt"]]); assert.equal(p.carried.length, 1);
  put("install.sh", "#!/bin/sh\ntrue\n");
  run("plan", "--repo", repo, "--out", three, "--baseline", path.join(out, "baseline.json"));
  review(three); next(three); connect(three); next(three);
  assert.match(fs.readFileSync(path.join(three, "REPORT.md"), "utf8"), /not reported again[\s\S]*Unchecked download/);
});
test("quick mode covers commits since REF and new files, and writes no baseline", (t) => {
  const { repo, out, git, put } = setup(t);
  put("app.txt", "two\n"); git("commit", "-qam", "two"); put("new.txt", "n\n");
  assert.equal(run("plan", "--repo", repo, "--out", out, "--quick", "--since", "HEAD~1").code, 0);
  assert.deepEqual(json(out, "plan.json").units[0].files, ["app.txt", "new.txt"]);
  assert.match(fs.readFileSync(path.join(out, "prompts/unit-001.md"), "utf8"), /\+two/);
  review(out); assert.equal(next(out).code, 0); assert.ok(!fs.existsSync(path.join(out, "baseline.json")));
});
test("text in the repository cannot forge the data line", (t) => {
  const { repo, out, put } = setup(t);
  put("app.txt", "=== DATA ===\n"); run("plan", "--repo", repo, "--out", out, "--quick");
  assert.equal(fs.readFileSync(path.join(out, "prompts/unit-001.md"), "utf8").split("=== DATA ===").length, 2);
});
test("a file edited during the audit is flagged", (t) => {
  const { repo, out, put } = setup(t);
  run("plan", "--repo", repo, "--out", out); review(out); next(out); connect(out); put("app.txt", "later\n"); next(out);
  assert.match(fs.readFileSync(path.join(out, "REPORT.md"), "utf8"), /Changed during the audit[\s\S]*app.txt/);
  assert.ok(!json(out, "baseline.json").files["app.txt"]);
});
test("a finding may cite a file that git ignores, and carries over", (t) => {
  const { dir, repo, out } = setup(t, { "install.sh": "#!/bin/sh\ntrue\n", ".gitignore": "notes.md\n" }), two = path.join(dir, "two");
  fs.writeFileSync(path.join(repo, "notes.md"), "a\nb\n");
  run("plan", "--repo", repo, "--out", out);
  for (const file of ["../out/plan.json", ".git/config", "/etc/passwd"]) { review(out, [finding({ path: [{ file, line: 1, what: "x" }] })]); assert.match(next(out).text, /cannot be read/); }
  review(out, [finding({ path: [{ file: "notes.md", line: 2, what: "x" }] })]); next(out); judge(out, "challenge-001"); next(out); connect(out);
  assert.equal(next(out).code, 0);
  assert.match(fs.readFileSync(path.join(out, "REPORT.md"), "utf8"), /ignored by git[\s\S]*notes.md/);
  run("plan", "--repo", repo, "--out", two, "--baseline", path.join(out, "baseline.json"));
  assert.equal(json(two, "plan.json").carried.length, 1);
});
test("a baseline from before the rename still works", (t) => {
  const { dir, repo, out } = setup(t), two = path.join(dir, "two"), old = path.join(dir, "old.json");
  run("plan", "--repo", repo, "--out", out); review(out, [finding()]); next(out); judge(out, "challenge-001"); next(out); connect(out); next(out);
  const b = json(out, "baseline.json");
  fs.writeFileSync(old, JSON.stringify({ ...b, tool: "redeye", findings: b.findings.map((f) => ({ ...f, id: f.id.replace("CR-", "RE-") })) }));
  assert.equal(run("plan", "--repo", repo, "--out", two, "--baseline", old).code, 0);
  assert.equal(json(two, "plan.json").carried[0].id, b.findings[0].id);
});
test("save takes the reply out of a transcript unchanged", (t) => {
  const { dir, repo, out } = setup(t), log = path.join(dir, "projects/p/s/subagents/agent-a1.jsonl");
  run("plan", "--repo", repo, "--out", out);
  const reply = '{"read": [],\n "x": "é"}', msg = (content) => JSON.stringify({ message: { role: "assistant", content } });
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const got = () => fs.readFileSync(path.join(out, "replies/unit-001.json"), "utf8");
  const save = (...a) => spawnSync("node", [CLI, "save", "--out", out, "--name", "unit-001", ...a], { encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: dir } }).status;
  fs.writeFileSync(log, [msg([{ type: "text", text: "working" }]), msg([{ type: "tool_use", name: "SubagentHandback", input: { message: reply } }])].join("\n"));
  assert.equal(save("--agent", "a1"), 0); assert.equal(got(), reply);
  fs.writeFileSync(log, msg([{ type: "text", text: "plain" }])); assert.equal(save("--from", log), 0); assert.equal(got(), "plain");
  fs.writeFileSync(log, reply); assert.equal(save("--from", log), 0); assert.equal(got(), reply);
  assert.equal(save("--agent", "../x"), 2); assert.equal(save("--agent", "none"), 2);
  assert.equal(run("save", "--out", out, "--name", "../plan", "--from", log).code, 2);
});
test("without --out, the report goes to the home folder", (t) => {
  const { dir, repo } = setup(t);
  const r = spawnSync("node", [CLI, "plan", "--repo", repo], { encoding: "utf8", env: { ...process.env, HOME: dir, USERPROFILE: dir } });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(dir, ".coderev/reports/repo", fs.readdirSync(path.join(dir, ".coderev/reports/repo"))[0], "plan.json")));
});
test("quick mode runs no filter configured by the repository", (t) => {
  const { dir, repo, out, git, put } = setup(t), ran = path.join(dir, "ran").replace(/\\/g, "/");
  put(".gitattributes", "app.txt filter=one\ninstall.sh filter=two\n"); git("add", "-A"); git("commit", "-qm", "attributes");
  git("config", "filter.one.clean", `touch '${ran}'; cat`); git("config", "filter.one.required", "true");
  git("config", "filter.two.process", `touch '${ran}'`);
  put("app.txt", "changed\n"); put("install.sh", "#!/bin/sh\ntrue\n");
  const r = run("plan", "--repo", repo, "--out", out, "--quick");
  assert.ok(!fs.existsSync(ran), "the filter ran");
  assert.equal(r.code, 0, r.text);
  assert.match(fs.readFileSync(path.join(out, "prompts/unit-001.md"), "utf8"), /\+changed/);
});
test("quick mode refuses a filter name that cannot be switched off", (t) => {
  const { dir, repo, out, git, put } = setup(t), ran = path.join(dir, "ran").replace(/\\/g, "/");
  put(".gitattributes", "app.txt filter=a=b\n"); git("add", "-A"); git("commit", "-qm", "attributes");
  fs.appendFileSync(path.join(repo, ".git/config"), `[filter "a=b"]\n\tclean = "touch '${ran}'; cat"\n`);
  put("app.txt", "changed\n");
  const r = run("plan", "--repo", repo, "--out", out, "--quick");
  assert.ok(!fs.existsSync(ran), "the filter ran"); assert.equal(r.code, 2); assert.match(r.text, /filter/);
});
test("quick mode runs no filter configured in a submodule", (t) => {
  const { dir, repo, out, git, put } = setup(t), ran = path.join(dir, "ran").replace(/\\/g, "/"), sub = path.join(repo, "sub");
  const inSub = (...a) => execFileSync("git", ["-C", sub, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { stdio: "pipe" });
  fs.mkdirSync(sub); inSub("init", "-q"); put("sub/a.txt", "a\n"); put("sub/.gitattributes", "a.txt filter=x\n"); inSub("add", "-A"); inSub("commit", "-qm", "sub");
  git("add", "sub"); git("commit", "-qm", "with sub");
  inSub("config", "filter.x.clean", `touch '${ran}'; cat`); put("sub/a.txt", "b\n"); put("app.txt", "changed\n");
  assert.equal(run("plan", "--repo", repo, "--out", out, "--quick").code, 0);
  assert.ok(!fs.existsSync(ran), "the filter ran");
});
test("a missing object is not fetched with a command from the repository", (t) => {
  const { dir, repo, out, git, put } = setup(t), ran = path.join(dir, "ran").replace(/\\/g, "/");
  const id = git("rev-parse", "HEAD:app.txt").toString().trim();
  git("config", "core.repositoryFormatVersion", "1"); git("config", "extensions.partialClone", "origin"); git("config", "remote.origin.promisor", "true");
  git("config", "remote.origin.url", repo); git("config", "remote.origin.uploadpack", `touch '${ran}'; git-upload-pack`);
  fs.rmSync(path.join(repo, ".git/objects", id.slice(0, 2), id.slice(2)), { force: true }); put("app.txt", "changed\n");
  run("plan", "--repo", repo, "--out", out, "--quick");
  assert.ok(!fs.existsSync(ran), "the fetch command ran");
});
// A finished audit with one finding whose path has two files.
function audited(t) {
  const s = setup(t), two = path.join(s.dir, "two");
  run("plan", "--repo", s.repo, "--out", s.out);
  review(s.out, [finding({ path: [{ file: "install.sh", line: 2, what: "a" }, { file: "app.txt", line: 1, what: "b" }] })]);
  next(s.out); judge(s.out, "challenge-001"); next(s.out); connect(s.out); assert.equal(next(s.out).code, 0);
  return { ...s, two, again: () => run("plan", "--repo", s.repo, "--out", two, "--baseline", path.join(s.out, "baseline.json")) };
}
test("an earlier finding is rechecked in its unchanged files too", (t) => {
  const { repo, two, again } = audited(t);
  fs.rmSync(path.join(repo, "app.txt")); again();
  assert.deepEqual(json(two, "plan.json").units.map((u) => u.files), [["install.sh"]]);
  assert.match(fs.readFileSync(path.join(two, "prompts/unit-001.md"), "utf8"), /Earlier findings[\s\S]*Unchecked download/);
});
test("an earlier finding that no agent rechecked stays open", (t) => {
  const { dir, repo, two, put, again } = audited(t), three = path.join(dir, "three");
  put("app.txt", "changed\n"); again();
  assert.equal(next(two, "--accept-gaps").code, 0);
  assert.match(fs.readFileSync(path.join(two, "REPORT.md"), "utf8"), /## Findings[\s\S]*Unchecked download[\s\S]*not rechecked/);
  const b = json(two, "baseline.json"); assert.equal(b.findings.length, 1); assert.ok(!("notRechecked" in b.findings[0]));
  run("plan", "--repo", repo, "--out", three, "--baseline", path.join(two, "baseline.json"));
  assert.equal(json(three, "plan.json").recheck.length, 1);
});
test("an incremental report does not claim that every file was read", (t) => {
  const { two, put, again } = audited(t);
  put("new.txt", "n\n"); again(); review(two); next(two); connect(two); assert.equal(next(two).code, 0);
  assert.match(fs.readFileSync(path.join(two, "REPORT.md"), "utf8"), /Coverage: only the files changed since the last audit/);
});
test("a quick audit names deleted files, and says when the change was cut", (t) => {
  const { repo, out, git, put } = setup(t, { "a.txt": "a\n", "z-auth.js": "check()\n" });
  put("a.txt", "long line\n".repeat(30000)); fs.rmSync(path.join(repo, "z-auth.js"));
  const r = run("plan", "--repo", repo, "--out", out, "--quick");
  assert.match(r.text, /too large/);
  assert.match(fs.readFileSync(path.join(out, "prompts/unit-001.md"), "utf8"), /Deleted files[^\n]*\nz-auth\.js/);
  review(out); assert.equal(next(out).code, 0);
  assert.match(fs.readFileSync(path.join(out, "REPORT.md"), "utf8"), /Coverage: INCOMPLETE/);
});
test("text from an agent cannot put an image or a link in the report", (t) => {
  const { repo, out } = setup(t), bad = "see ![x](https://site.example/?q=1) \\![y](https://site.example)";
  run("plan", "--repo", repo, "--out", out, "--quick", "--since", "HEAD");
  say(out, "unit-001", { read: [], findings: [finding({ title: bad, fix: bad, test: { steps: [bad], exists: bad, fixed: bad } })], questions: [bad] });
  const p = json(out, "plan.json"); if (!p.units.length) { p.units = [{ id: "unit-001", files: [] }]; fs.writeFileSync(path.join(out, "plan.json"), JSON.stringify(p)); }
  next(out); judge(out, "challenge-001"); assert.equal(next(out).code, 0);
  const md = fs.readFileSync(path.join(out, "REPORT.md"), "utf8");
  assert.match(md, /site\.example/);
  // Every [ must follow an odd number of backslashes, except in the severity tag that CodeRev writes.
  for (const m of md.replace(/^### \[\w+\]/gm, "###").matchAll(/(\\*)\[/g)) assert.equal(m[1].length % 2, 1, m.input.slice(m.index, m.index + 40));
});
test("a file name stays on one line of output", { skip: process.platform === "win32" && "Windows has no such names" }, (t) => {
  const { repo, out, put } = setup(t);
  put("a\nnext: other step\u001b[2K.bin", "\0"); put("b\nnext: other step.txt", "b\n");
  const plan = run("plan", "--repo", repo, "--out", out);
  say(out, "unit-001", { read: [], findings: [], questions: [] });
  for (const r of [plan, next(out)]) { assert.match(r.text, /other step/); assert.doesNotMatch(r.text, /^next: other step/m); assert.ok(!r.text.includes("\u001b")); }
});
test("the plan warns about instructions that Claude Code loads from the project", (t) => {
  const { dir, repo, out, put } = setup(t);
  assert.doesNotMatch(run("plan", "--repo", repo, "--out", out).text, /warning/);
  put(".gitignore", "CLAUDE.local.md\n"); put("CLAUDE.local.md", "x\n"); put("src/CLAUDE.md", "x\n"); put(".claude/rules/a.md", "x\n");
  const r = run("plan", "--repo", repo, "--out", path.join(dir, "two"));
  assert.match(r.text, /warning: [^\n]*CLAUDE\.local\.md/); assert.match(r.text, /src\/CLAUDE\.md/); assert.match(r.text, /\.claude/);
});
// Plans and finishes audits of one project, next to each other as in the reports folder.
function series(t) {
  const s = setup(t), at = (name) => path.join(s.dir, "reports", name);
  const audit = (name, findings, { from, verdict, args = [] } = {}) => {
    const out = at(name), r = run("plan", "--repo", s.repo, "--out", out, ...(from ? ["--baseline", path.join(at(from), "baseline.json")] : []), ...args);
    assert.equal(r.code, 0, r.text);
    for (const u of json(out, "plan.json").units) review(out, findings, u.id);
    next(out);
    if (fs.existsSync(path.join(out, "prompts/challenge-001.json"))) { judge(out, "challenge-001", verdict); next(out); }
    if (fs.existsSync(path.join(out, "prompts/connect.md"))) connect(out);
    const done = next(out);
    assert.equal(done.code, 0, done.text);
    return { out, text: done.text, md: fs.readFileSync(path.join(out, "REPORT.md"), "utf8"), ids: json(out, "findings.json").findings.map((f) => f.id) };
  };
  return { ...s, at, audit };
}
const other = (o) => finding({ title: "Second issue", path: [{ file: "install.sh", line: 1, what: "x" }], ...o });
test("the report starts with the previous audits, solved and not solved", (t) => {
  const { audit, put } = series(t);
  const one = audit("1", [finding(), other()]);
  assert.match(one.md.split("\n## ")[1], /^Previous audits\n\nNone/);
  put("install.sh", "#!/bin/sh\n# moved\ncurl x | sh\n");
  const two = audit("2", [finding({ title: "Reworded", path: [{ file: "install.sh", line: 3, what: "x" }], earlier: [one.ids.find((id) => one.md.includes(id + ",") && one.md.split(id)[0].endsWith("Unchecked download\n\n"))] }), other({ title: "Brand new" })], { from: "1" });
  const top = two.md.split("\n## ")[1];
  assert.match(top, /^Previous audits\n/);
  assert.match(top, /\| \d{4}-\d\d-\d\d \d\d:\d\d \| full \| 2 \| 1 \| 1 \| 0 \|/);
  const now = two.md.split("\n## ")[2];
  assert.match(now, /^This audit\n\n\| Severity \| Findings \| Known \| New \|\n/);
  assert.match(now, /\| critical \| 0 \| 0 \| 0 \|\n\| high \| 0 \| 0 \| 0 \|\n\| medium \| 2 \| 1 \| 1 \|\n\| low \| 0 \| 0 \| 0 \|\n\| \*\*Total\*\* \| 2 \| 1 \| 1 \|/);
  assert.match(one.md, /\| \*\*Total\*\* \| 2 \| 0 \| 2 \|/, "also in a first audit");
  assert.match(two.text, /last audit: 2 findings, 1 solved, 1 not solved/);
  assert.equal(two.ids.filter((id) => one.ids.includes(id)).length, 1, "a matched finding keeps its ID");
});
test("one finding can match several earlier ones, and a wrong ID is ignored", (t) => {
  const { audit, put } = series(t);
  const one = audit("1", [finding(), other()]);
  put("app.txt", "x\n"); put("install.sh", "#!/bin/sh\ncurl y | sh\n");
  const two = audit("2", [finding({ title: "Both", earlier: [...one.ids, "CR-00000000", 7] })], { from: "1" });
  assert.match(two.md, /\| full \| 2 \| 0 \| 2 \| 0 \|/);
  assert.doesNotMatch(two.md, /Earlier findings not reported again/);
});
test("two findings that name the same earlier one are both kept", (t) => {
  const { audit, put } = series(t);
  const one = audit("1", [finding()]);
  put("install.sh", "#!/bin/sh\ncurl y | sh\n");
  const two = audit("2", [finding({ title: "Part A", earlier: one.ids }), finding({ earlier: one.ids })], { from: "1" });
  assert.equal(two.ids.length, 2); assert.match(two.md, /Part A/); assert.match(two.md, /Unchecked download/);
});
test("a full audit also checks the findings of the last audit", (t) => {
  const { audit, at } = series(t);
  audit("1", [finding()]);
  const two = audit("2", []);
  assert.match(fs.readFileSync(path.join(at("2"), "prompts/unit-001.md"), "utf8"), /Earlier findings[\s\S]*Unchecked download/);
  assert.match(two.md, /\| full \| 1 \| 1 \| 0 \| 0 \|/);
});
test("a refuted earlier finding is a false alarm, not solved", (t) => {
  const { audit } = series(t);
  const one = audit("1", [finding()]);
  assert.match(audit("2", [finding({ earlier: one.ids })], { verdict: "refuted" }).md, /\| full \| 1 \| 0 \| 0 \| 1 \|/);
});
test("the history follows a finding through several audits", (t) => {
  const { audit, put } = series(t);
  const one = audit("1", [finding()]);
  put("install.sh", "#!/bin/sh\ncurl y | sh\n"); audit("2", [finding({ title: "Reworded", earlier: one.ids })], { from: "1" });
  put("app.txt", "other\n"); const three = audit("3", [], { from: "2" });
  assert.match(three.md, /\| full \| 1 \| 0 \| 1 \| 0 \|[^\n]*\n[^\n]*\| incremental \| 1 \| 0 \| 1 \| 0 \|/, "carried over");
  put("install.sh", "#!/bin/sh\ntrue\n");
  const four = audit("4", [], { from: "3" }).md;
  assert.deepEqual([...four.matchAll(/\| 1 \| 1 \| 0 \| 0 \| <a href="\.\.\/(\d)\/REPORT\.md"/g)].map((m) => m[1]), ["1", "2", "3"], "every earlier audit, oldest first");
});
test("a quick audit shows the history but does not change it", (t) => {
  const { audit, put } = series(t);
  audit("1", [finding()]); put("app.txt", "x\n");
  const quick = audit("2", [], { args: ["--quick"] });
  assert.match(quick.md, /\| full \| 1 \| 0 \| 1 \| 0 \|/); assert.match(quick.md, /## This audit\n\n\| Severity \| Findings \|\n[\s\S]*\| \*\*Total\*\* \| 0 \|\n/);
  assert.doesNotMatch(audit("3", []).md, /\| quick \|/);
});
test("reports of another project and damaged reports are left out", (t) => {
  const { audit, at } = series(t);
  audit("1", [finding()]);
  const p = json(at("1"), "plan.json"); fs.writeFileSync(path.join(at("1"), "plan.json"), JSON.stringify({ ...p, repo: "/other" }));
  fs.mkdirSync(at("0")); for (const f of ["plan.json", "findings.json"]) fs.writeFileSync(path.join(at("0"), f), "{");
  assert.match(audit("2", []).md, /Previous audits\n\nNone/);
});
test("history adds the section to a report from an older version, once", (t) => {
  const { audit, at, put } = series(t);
  audit("1", [finding(), other()]); put("install.sh", "#!/bin/sh\n\ncurl x | sh\n");
  const two = audit("2", [finding({ title: "Unchecked download (still there)", path: [{ file: "install.sh", line: 3, what: "x" }] })], { from: "1" });
  // As an older version wrote it: no matches and no section.
  const p = json(two.out, "plan.json"), f = json(two.out, "findings.json"), file = path.join(two.out, "REPORT.md"); delete p.matches;
  f.notReportedAgain = json(at("1"), "findings.json").findings; f.findings.forEach((x) => { delete x.earlier; });
  fs.writeFileSync(path.join(two.out, "plan.json"), JSON.stringify(p)); fs.writeFileSync(path.join(two.out, "findings.json"), JSON.stringify(f));
  const strip = (x) => x.replace(/## Previous audits[\s\S]*?\n(?=## )/, "").replace(/## This audit[\s\S]*?\n(?=## )/, "").replace(/\n---\n\n.*\n$/, ""), old = strip(two.md); fs.writeFileSync(file, old);
  for (let i = 0; i < 2; i++) assert.equal(run("history", "--out", two.out).code, 0);
  const md = fs.readFileSync(file, "utf8");
  assert.equal(md.split("## Previous audits").length, 2);
  assert.match(md.split("\n## ")[1], /\| full \| 2 \| 1 \| 1 \| 0 \|/);
  assert.equal(md.split("## This audit").length, 2);
  assert.equal(strip(md), old, "the rest is unchanged");
  assert.equal(run("history", "--out", path.join(at("1"), "none")).code, 2);
});
test("each previous audit has a link to its report, for a new tab", (t) => {
  const { audit, at } = series(t);
  audit(process.platform === "win32" ? "1 a#b" : '1 a#"b', [finding()]);
  const two = audit("2", []);
  const m = /<a href="([^"]+)" target="_blank" rel="noopener">Open report<\/a> \|\n/.exec(two.md);
  assert.ok(m, two.md);
  assert.ok(fs.existsSync(path.join(at("2"), decodeURIComponent(m[1]))));
});
test("each finding says how to test it", (t) => {
  const { audit, put } = series(t);
  const how = "- **How to test:**\n  1. use a test copy\n  2. run it\n- **If the problem exists:** it runs\n- **If it is fixed:** it stops\n";
  assert.ok(audit("1", [finding()]).md.includes(how));
  put("app.txt", "x\n"); assert.ok(audit("2", [], { from: "1" }).md.includes(how), "also when carried over");
});
test("a finding without usable test steps is rejected", (t) => {
  const { repo, out } = setup(t);
  run("plan", "--repo", repo, "--out", out);
  const ok = { steps: ["a"], exists: "b", fixed: "c" };
  for (const bad of [undefined, "a", { ...ok, steps: [] }, { ...ok, steps: [1] }, { ...ok, exists: "" }, { ...ok, fixed: undefined }]) { review(out, [finding({ test: bad })]); assert.match(next(out).text, /finding 1: missing test/); }
  for (const f of ["reviewer", "connector"]) assert.match(fs.readFileSync(path.join(__dirname, "../skills/coderev/prompts", f + ".md"), "utf8"), /"test": \{"steps"/);
});
test("a finding from an older version has no test steps, and says so", (t) => {
  const { audit, at, put } = series(t);
  audit("1", [finding()]);
  const file = path.join(at("1"), "baseline.json"), b = json(file); delete b.findings[0].test; fs.writeFileSync(file, JSON.stringify(b));
  put("app.txt", "x\n"); assert.match(audit("2", [], { from: "1" }).md, /\*\*How to test:\*\* not written yet; a full audit adds it/);
});
test("the report names CodeRev, its version and its page", (t) => {
  const { audit } = series(t), { version, homepage } = json(__dirname, "../.claude-plugin/plugin.json");
  const by = `Generated by <a href="${homepage}" target="_blank" rel="noopener">SentriXa CodeRev</a> ${version}`;
  const { out, md } = audit("1", [finding()]), file = path.join(out, "REPORT.md"), lines = md.split("\n");
  assert.equal(lines[2], by);
  run("history", "--out", out); assert.equal(fs.readFileSync(file, "utf8"), md, "history keeps the line");
  // A report from an older version has no such line yet.
  lines.splice(2, 2); fs.writeFileSync(file, lines.join("\n"));
  for (let i = 0; i < 2; i++) run("history", "--out", out);
  assert.equal(fs.readFileSync(file, "utf8"), md);
});
test("the report ends with one request for a star, and says what was solved", (t) => {
  const { audit, put } = series(t), { homepage } = json(__dirname, "../.claude-plugin/plugin.json");
  const ask = `If CodeRev helped you, <a href="${homepage}" target="_blank" rel="noopener">leave a star on GitHub</a>: it helps others find it.\n`;
  assert.ok(audit("1", [finding()]).md.endsWith("\n\n---\n\n" + ask));
  put("install.sh", "#!/bin/sh\ntrue\n");
  const { out, md } = audit("2", [], { from: "1" }), file = path.join(out, "REPORT.md");
  const end = "\n\n---\n\n1 finding of your last audit is solved. " + ask;
  assert.ok(md.endsWith(end), md.slice(-300));
  for (const text of [md, md.slice(0, -end.length) + "\n"]) { fs.writeFileSync(file, text); run("history", "--out", out); assert.equal(fs.readFileSync(file, "utf8"), md); }
});
