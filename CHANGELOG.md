# Changelog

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
