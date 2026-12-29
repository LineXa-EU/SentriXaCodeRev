<p align="center">
  <a href="https://sentrixa.fr"><img src="assets/banner.svg" alt="SentriXa CodeRev, the security code review agent" width="100%"></a>
</p>

<p align="center">
  <a href="#install"><b>Install</b></a> &nbsp;·&nbsp;
  <a href="#how-it-works"><b>How it works</b></a> &nbsp;·&nbsp;
  <a href="#what-a-finding-looks-like"><b>Example</b></a> &nbsp;·&nbsp;
  <a href="#more-from-sentrixa"><b>More from SentriXa</b></a>
</p>

# Find the holes in your code before attackers do

CodeRev is a free, open-source security auditor that works inside
[Claude Code](https://code.claude.com). Ask for an audit in plain words. One agent looks for
vulnerabilities, then **a different agent tries to prove each one wrong** before you see it.

- **Fewer false alarms:** every finding is challenged, and must point to a real file and line.
- **Findings you can act on:** who could attack, how, what they would gain, how to test it, and the fix.
- **Hands off your code:** the agents can only read and search. They change nothing and run nothing.
- **Private reports:** saved on your computer. CodeRev has no server and collects nothing.
- **See your progress:** each report starts with what is solved, and what is not, since your earlier audits.
- **Faster the next time:** later audits can read only what changed.

> **Beta.** CodeRev can miss vulnerabilities and report false ones. It is not a penetration
> test, and it comes with no warranty.

## Install

You need Claude Code, [Node.js](https://nodejs.org) 18 or later, and git. In Claude Code, run:

```
/plugin marketplace add https://github.com/LineXa-EU/SentriXaCodeRev
```

```
/plugin install coderev@sentrixa
```

Then start a new session.

## Use

Open Claude Code in your project and ask:

| Say | It does |
|---|---|
| `CodeRev, audit this repository` | A full audit |
| `CodeRev, quick check before I publish` | Only your unpushed and uncommitted changes |
| `CodeRev, audit what changed since the last audit` | Only the files that changed |
| `CodeRev, add the history to my last report` | Adds the solved and not solved counts to a report from an older version |

For a project written by others, open Claude Code in another folder and give CodeRev the project's
path. Claude Code then does not load that project's own instructions.

Say the name: "code review" alone may start another tool. Only audit code that you own or
have permission to audit.

## How it works

1. **Plan.** It groups your files, shows how many agents it needs, and waits for your yes.
2. **Review.** One agent reads each group of up to 12 files.
3. **Challenge.** A different agent tries to disprove every finding.
4. **Connect.** One agent looks for vulnerabilities that span several files.
5. **Report.** You get the attacker, the path through the code, the impact, how to test it, and a fix.

A small project needs about 4 agents. They use your Claude plan or credits.

It checks for exposed secrets, unsafe scripts, unverified downloads and updates, Docker
settings, web and API access control, webhooks and payments, release pipelines, and AI features.

## What a finding looks like

This example is made up:

> ### [high] Any customer can read another customer's invoice
> second check: **confirmed**
> - **Attacker:** a logged-in customer, who changes the number in the address
> - **Path:** `routes/invoice.js:42` loads the invoice by its id and never checks its owner
> - **Impact:** every customer's name, address and purchases
> - **How to test:** on a test copy, log in as customer A and open an invoice of customer B
> - **If the problem exists:** you see the invoice
> - **If it is fixed:** you get "not found"
> - **Fix:** also filter by the id of the logged-in customer

## Your code and your reports

- The files that CodeRev's agents read go to Claude, as in any Claude Code session. They go
  nowhere else.
- The agents can only read and search. CodeRev never changes the audited project, runs its code, or
  contacts its servers.
- CodeRev runs one script of its own, [coderev.cjs](skills/coderev/scripts/coderev.cjs), with Node.js.
  It uses git to list and compare your files, writes the reports, and reads the replies of CodeRev's
  own agents from Claude Code's session files on your computer. It makes no network connection and
  installs nothing.
- Reports are saved on your computer, in `~/.coderev/reports/`, until you delete them. **Keep them private:** they list
  vulnerabilities that may not be fixed yet.

## Limits

- It reads code and does not run it, so confirm each finding before you act.
- It cannot see your server settings. It lists what it needs to know as questions.
- It does not look up known vulnerabilities in your dependencies. For those, use
  [NightWatch](https://sentrixa.fr/nightwatch.html) on your server, or a tool such as `npm audit`.
- It skips links, binary files, lock files, third-party folders and files over 400 KB, and lists
  them in the report.

## More from SentriXa

CodeRev checks the code you write. Our other free tools check what you run and what your
visitors see:

| | What it checks | |
|---|---|---|
| **CodeRev** | **Your code**, for vulnerabilities, before you publish | You are here |
| **NightWatch** | **Your servers**, every night, for software with known vulnerabilities or no more support. One e-mail when something needs you | [Install NightWatch](https://sentrixa.fr/nightwatch.html) |
| **Trust Scan** | **Your website**, with 118 checks against EU rules on privacy, cookies and security, in about a minute | [Scan your website](https://trustscan.sentrixa.fr/) |
| **SentriXa News** | **The threats**: vulnerabilities and breaches, with what to do about them | [Read the news](https://sentrixa.fr/) |

**CodeRev and NightWatch work well together.** CodeRev reads your own code, and NightWatch looks
up known vulnerabilities in the packages that your server runs.

Only check what you own or have permission to check.

## Update or remove

See what is new in the [changelog](CHANGELOG.md).

```
claude plugin update coderev@sentrixa
```

```
claude plugin uninstall coderev@sentrixa
```

## Contribute

Run the tests with `node --test`. Report a vulnerability in CodeRev itself as described in
[SECURITY.md](SECURITY.md).

## Contact

SentriXa is a [**LineXa Consulting**](https://linexa.eu) brand.

- Website: [sentrixa.fr](https://sentrixa.fr)
- Email: [contact@sentrixa.fr](mailto:contact@sentrixa.fr)

If CodeRev helped you, a star on this repository helps others find it.

---

Licensed under [Apache 2.0](LICENSE). Claude and Claude Code are products of Anthropic, which is
not affiliated with this project.
