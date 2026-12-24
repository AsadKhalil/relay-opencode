# Relay's panel for OpenCode 2.6: design

23 December 2026. The owner: "yes build first", then "do all steps", which covers the full panel as version 0.3, without a release.

## Why

OpenCode 2.6 loads no `.cjs` panel. Relay's panel, pill and usage tab are gone there and nothing says so; `/relay` and the rest work. The owner's OpenCode is on 2.6.7. A small trial panel worked in the real app (docs/compatibility.md, 23 Dec, later). This is the full one.

## What it must do

Everything today's two panels and the pill do, on the same strip board (DESIGN.md), with one exception: the **Update Relay** button. OpenCode 2.6 keeps checking for and installing plugin updates to its own built-in panels.

Not in it: anything new for routing, budgets, or a panel for OpenCode 2.5 and older.

## Approaches

1. **One package with both panels.** Not possible: 2.3.0 and 2.5.1 take only a `.js` or `.cjs` file from `./gui-experimental`, 2.6 only a `plugin.toml`.
2. **Two packages.** Everybody has to know which one is theirs, and each release happens twice.
3. **Version 0.3 is for OpenCode 2.6.4 and newer; 0.2 stays for older ones.** Chosen. `main` keeps the 0.2 line until 0.3 is released. Someone on 2.5 who installs 0.3 keeps Relay without a panel (the server part of a package with a `plugin.toml` panel loaded and answered on 2.3.0 and 2.5.1), and the README says which version to pin.

2.6.4 is the first with panel contract 1.22, which has the `server-rpc` right the panel needs (npm, 2.6.0 to 2.6.7 compared).

## How it is built

- `src/panel/`: TypeScript, bundled by esbuild into `dist/gui/init.js`; `dist/gui/plugin.toml` is written from `package.json`. The package exports the `plugin.toml`. Widgets are typed from `@opencode/plugin@2.6.4`, installed under another name, so Relay's server part keeps the 2.3.0 it was tested with.
- **The server part and the calls between it and the panel do not change.**
- The words and sums stay in `src/relay-view.ts` and `src/usage-view.ts`. The panel's engine has no `Intl`, and its clock is always UTC, so both files stop using `Intl`, `toLocaleString` and local dates; the app gives the time offset and writes the times.
- Solid, Vite, the old panel files and the browser preview go.

## What behaves differently from the old panel

- **Changes show at once, and their saves wait for each other.** Each change is made to the newest settings; one that is refused goes back, with the reason in the footer. Typing a line and then pressing Remove on another strip keeps both; the old panel dropped the second.
- **The Artificial Analysis key is typed into OpenCode's own dialog, hidden.** A panel field would keep the text in the window's memory after it is sent.
- **No asking every five seconds.** The pill and Recent choices follow OpenCode's events: another chat on the screen, and the chat on the screen when it starts or ends its work.
- **Notices.** Relay's lines for the person ("Relay is off in this chat, because you picked a model") show as toasts here too, as in the terminal app.
- **No following of the model box.** The app's own box follows Relay's switch by itself (seen on 2.6.7).
- Two controls are OpenCode's own: the effort list and text fields. Their type is the app's.

## Checks

- Tests drive the built panel file: a stand-in for the app draws it as plain objects, without `Intl` and with a clock that refuses local time, and Relay's real server part answers its calls.
- The packed package in the real Desktop 2.6.7, isolated, with mock models: wide and narrow, day and night, keyboard.
- The host smoke on 2.3.0, 2.5.1 and 2.6.7; on 2.6.7 it must name the panel among Relay's features.
