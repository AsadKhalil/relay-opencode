# Update Relay from its panel: implementation plan

**Spec:** docs/superpowers/specs/2026-12-01-relay-update-button-design.md

### Task 1: What the panel says about updating (`src/relay-view.ts`)

- Test first in `tests/relay-view.test.ts`: `relayUpdate(plugins)` gives `{ kind: 'pinned', target, version }` for `relay-opencode@0.2.3`; `{ kind: 'outdated', target }` for `relay-opencode@latest` with `outdated: true`; `{ kind: 'current', target }` for `relay-opencode@latest` and for `relay-opencode`; null for a `local` source, another plugin, or none. `pinnedNote` names the version and both commands.
- `export function relayUpdate(plugins: readonly PluginEntry[]): RelayUpdate` and `pinnedNote(update)`.

### Task 2: The panel's last row (`src/gui.tsx`)

- A resource keyed on the project folder: `plugin.list`, then `plugin.check({ target })` only when the list says current. A failure shows nothing.
- **Update Relay** calls `plugin.update({ targets: [target] })`; the line shows running, done, or the error.

### Task 3: Docs

- README installs `@latest`, and its Update section names the button and the one-time switch; guide.md (the last row); AGENTS.md (a gotcha); compatibility.md (the 1 Dec probe); implementation-progress.md.

Checks: typecheck, test, build, package check.
