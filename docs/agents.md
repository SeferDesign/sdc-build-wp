# AI agents

## Verify

```sh
sdc-build-wp verify                                   # the whole project
sdc-build-wp verify functions.php --json
```

Returns watch mode's result when it is running in this checkout (waiting for it, `--timeout` seconds at most), and runs `check` on the files otherwise, including when watch is paused, times out or runs in another checkout. `source` says which answered. Exit `0` passed, `1` failed.

## Check

```sh
sdc-build-wp check                              # the whole project
sdc-build-wp check functions.php _src/scripts/main.js
sdc-build-wp check --json
sdc-build-wp check --fix functions.php            # format and lint-fix, then check
```

`check` reports style, script, PHP, HTML and WordPress metadata problems without rewriting sources (unless `--fix`) or writing `dist/` (it does refresh the generated `_theme.scss`). With files, it also compiles the entries that import them.

```json
{ "success": false, "version": "5.15.0", "durationMs": 120, "components": ["style", "scripts", "blocks", "php", "html"], "unchecked": null, "problems": [{ "component": "php", "severity": "error", "file": "functions.php", "line": 12, "column": null, "rule": "php-syntax", "message": "syntax error, unexpected end of file" }], "errors": [], "warnings": [] }
```

- Errors exit `1`. Formatting and other warnings exit `0` unless `--ci` is added.
- `unchecked` lists requested files that nothing checks.
- `--fix` rewrites only the files named, and lists those it changed in `changed`.
- Block scripts are checked for syntax and relative imports. Package imports and the full webpack compile are left to a build.
- `--builds` and `--skip-validation` work as they do for builds.

## Watch status

While watch mode runs it writes `.sdc-build-wp/status.json` (added to `.gitignore`).

```sh
sdc-build-wp status --wait            # wait for the latest save to build
sdc-build-wp status --json            # current state, without waiting
sdc-build-wp status --wait --timeout 120
```

| Exit | Meaning |
| --- | --- |
| `0` | The last build succeeded |
| `1` | It has errors, listed in `problems`, or PHP errors in `runtime` |
| `2` | No result: watch mode is stopped or paused, still building, or the wait timed out |

`--wait` returns once watch mode is idle and no source file has changed for a second. It waits 60 seconds by default. `runtime` holds up to 20 PHP fatal errors, warnings and notices logged since the last build (load the page first; needs the `errors` component and `errorLogPath`). Fatal and parse errors exit `1`. `changed` lists sources the build rewrote in the last few seconds; read them again before editing.

## Agent skill

This package ships an [Agent Skill](https://agentskills.io) at `.agents/skills/sdc-build-wp/SKILL.md` with WordPress theme/plugin development standards and conventions for AI coding agents working in projects built with sdc-build-wp. Because agents don't discover skills inside `node_modules`, run the installer from your project root:

```sh
sdc-build-wp agents            # interactive prompt
sdc-build-wp agents reference  # add a pointer to the packaged skill in AGENTS.md
sdc-build-wp agents copy       # copy the skill into .agents/skills/
```

`reference` (recommended) appends a short section to your project's `AGENTS.md` (creating it if needed) directing agents to the skill inside `node_modules`. The pointer sits in always-loaded agent context, keeps your `AGENTS.md` minimal, and guidance stays current with the installed version.

`copy` places a standalone copy in `.agents/skills/sdc-build-wp/` where agents discover it as an on-demand skill; re-run it after upgrading to refresh the copy.

The reference is only added once; both commands are safe to re-run.
