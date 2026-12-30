# AI agents

## Check

```sh
sdc-build-wp check                              # the whole project
sdc-build-wp check functions.php _src/scripts/main.js
sdc-build-wp check --json
```

`check` reports style, script, PHP, HTML and WordPress metadata problems without rewriting sources or writing `dist/` (it does refresh the generated `_theme.scss`). With files, it also compiles the entries that import them.

```json
{ "success": false, "version": "5.15.0", "durationMs": 120, "components": ["style", "scripts", "blocks", "php", "html"], "unchecked": null, "problems": [{ "component": "php", "severity": "error", "file": "functions.php", "line": 12, "column": null, "rule": "php-syntax", "message": "syntax error, unexpected end of file" }], "errors": [], "warnings": [] }
```

- Errors exit `1`. Formatting and other warnings exit `0` unless `--ci` is added.
- `unchecked` lists requested files that nothing checks.
- Block scripts are only checked for syntax; a build runs the full webpack compile.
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
| `1` | It has errors; `problems` lists them |
| `2` | No result: watch mode is stopped or paused, still building, or the wait timed out |

`--wait` returns once watch mode is idle and no source file has changed for a second. It waits 60 seconds by default. `changed` lists sources the build rewrote in the last few seconds; read them again before editing.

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
