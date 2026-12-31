---
name: sdc-build-wp
description: Development standards for building and improving WordPress themes and plugins in projects that use the sdc-build-wp build system. Use when writing or editing PHP templates, SCSS/CSS, JavaScript, blocks, or patterns in such a project.
---

# WordPress Theme & Plugin Development (sdc-build-wp projects)

Guidance for building and improving the WordPress theme or plugin in this
project. The project uses the sdc-build-wp build system.

## Build system

- sdc-build-wp handles formatting, linting, compilation, and minification.
  Do not run separate formatters or bundlers.
- After editing, run `sdc-build-wp verify --json <files you edited>`. Exit `0`
  passed; `1` means fix the listed `problems`. `source` is `watch` or `check`.
- To catch PHP runtime errors while watch mode is running, load the page you
  changed, then run `sdc-build-wp status --json` and read `runtime`.
- If `source` is `check` and files need formatting, run
  `sdc-build-wp check --fix <files you edited>`.
- Builds auto-fix styles and scripts (including TS and JSX), and watch mode also
  formats PHP and HTML. Files listed in `changed` were rewritten; read them again
  before editing them.
- A pass does not cover how the page renders. Block package imports are only
  checked by a build.
- Use `npx sdc-build-wp` if the command is not on your `PATH`.
- Edit source files only: SCSS/CSS in `_src/style/`, JS/TS in `_src/scripts/`,
  images in `_src/images/`, fonts in `_src/fonts/`. Never edit `dist/` or
  block `build/` directories; they are regenerated.
- Build configuration lives in `.sdc-build-wp/config.json`. For build
  commands, watch-mode keys, and troubleshooting, see
  `node_modules/sdc-build-wp/README.md` and the guides in
  `node_modules/sdc-build-wp/docs/`, or run `sdc-build-wp --help`.

## PHP

- In template `.php` files, prefer HTML with interspersed PHP over echoing
  markup from PHP when possible.
- Prefer curly brace syntax over alternative syntax (`if { }`, not
  `if : endif;`).
- Reasonably assume custom called functions already exist; only use a
  `function_exists()` check in extreme cases.
- Watch mode auto-formats PHP on save; syntax errors are logged and block
  formatting and reload.

## CSS / SCSS

- Use `rem` units and existing CSS variables for colors and other attributes
  when possible. Check `theme.json` and `_src/style/` partials for existing
  tokens before introducing new values.
- When using a WordPress-related CSS variable (custom or theme.json-based),
  do not add a backup/fallback value.
- Styles compile through Sass with stylelint auto-fixing; logical properties
  are preferred (enforced by the lint config).

## Blocks, patterns, and style variations

- Custom blocks live in `blocks/<name>/src/` (with `block.json`), patterns in
  `patterns/`, style variations in `styles/`. In watch mode, press `n` to
  scaffold these from templates instead of creating the files by hand.
- Source `theme.json`, style variations, and `block.json` files are validated
  against official WordPress schemas on every build; fix reported metadata
  errors at the source rather than working around them.
- Prefer core blocks, block supports, theme.json settings, patterns, and
  style variations over custom code when they satisfy the requirement.

## Accessibility

- Aim for WCAG 2.1 AA compliance in all code and interactivity.
