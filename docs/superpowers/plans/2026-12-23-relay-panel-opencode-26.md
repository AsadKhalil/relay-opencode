# Relay's panel for OpenCode 2.6: plan

Design: docs/superpowers/specs/2026-12-23-relay-panel-opencode-26-design.md. Branch `v0.3`, from 45de4a2. Each step: a test that fails first, the code, the four checks.

1. **Engine-neutral words and sums.** `amount`, `short`, `money`, `rangeOf` without `Intl`, `toLocaleString` or local dates. The present texts are pinned by the present tests; new ones compare with `Intl` over many numbers, and check a range over a clock change.
2. **The package.** `scripts/build-panel.mjs` (one function for the build and the tests), `plugin.toml` from `package.json`, the export, `check-package.mjs`, the panel's own typecheck. Tests: the manifest's id, version and contract; the bundle holds nothing the engine refuses.
3. **The stand-in app** for tests (`tests/panel-host.ts`).
4. **The Relay panel:** decider and backup, the bays, the model rack, lines and efforts, saving, the test box, the cost strip, the drawers, the footer.
5. **The usage tab:** ranges, filters, chart, models, the switching plate, notes.
6. **The pill, the commands, the notices, the events.**
7. **Remove** the old panel, Solid, Vite and the preview.
8. **Look and use** in the real Desktop 2.6.7, isolated. Fix what shows.
9. **Host smoke** on three versions.
10. **One review** of the whole branch by a reader who did not write it.
11. **Records:** README, guide, privacy, status, compatibility, progress, DESIGN.md, PRODUCT.md, AGENTS.md.

Not without the owner's yes: a push, a release, an install into their OpenCode.
