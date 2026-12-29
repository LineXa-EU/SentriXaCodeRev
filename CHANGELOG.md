# Changelog

## Unreleased

- CodeRev has its own icon.
- The README says what CodeRev runs and reads on your computer.

## 0.2.0 (2026-12-24)

See your progress from one audit to the next, and check each finding yourself.

- Each report now starts with "Previous audits": for every earlier audit of the project, how many
  findings are solved, not solved, or were false alarms, with a link to its report.
- "This audit" then sums up the current findings by severity, and says how many are new.
- Each new finding has "How to test": safe steps for a test copy, what you see if the problem
  exists, and what you see once it is fixed.
- The report names the CodeRev version that wrote it, with a link to this page, and ends with
  a short request for a star.
- A finding that is still there keeps its ID, also when its text or line changed.
- A full audit now also checks what became of the findings of the last audit.
- For a report from an older version, ask `CodeRev, add the history to my last report`.

## 0.1.1 (2026-12-24)

Safer handling of project files, and clearer reports. We recommend this update to everyone.

**Working with a project**

- A quick audit no longer uses the git filters that are set up in a project, and git no longer
  fetches missing files during an audit.
- The plan tells you when a project contains instructions that Claude Code loads by itself, such
  as `CLAUDE.md`. The agents treat them as data.
- File names are always shown on one line, in quotes.

**Reports**

- An earlier finding stays in the report until an agent has checked it again. If none did, it is
  marked "not rechecked".
- A quick audit lists deleted files. If a change is too large to show in full, the plan and the
  report say so.
- An incremental report says that only changed files were read.
- Text from a project or an agent is shown as plain text, without links or images.

## 0.1.0

First public version.
