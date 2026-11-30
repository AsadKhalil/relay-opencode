# Decider improvements Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A backup decider, short replies after a question placed in Execute, an effort change weighed as a move, and a hint toward a cheap decider.

**Architecture:** `decideWithBackup` in `src/decider.ts` wraps `decide`; the settings get an optional `backup`; `/relay`, the switch and the review helper pass it through `deps.decide`; the pill reads the note. The decider gets the chat's last reply in every setup, with reworded instructions measured on a real free decider. `stayOrGo` in `src/router.ts` weighs a lower effort on the same model like a step down.

**Tech Stack:** TypeScript ESM, node:test through tsx, Solid (panel), OpenCode 2.3.0 CLI for the smoke and the measurement.

**Spec:** `docs/superpowers/specs/2026-11-30-decider-improvements-design.md`

## Global Constraints

- Keep each file's line endings: CRLF in `src/`, `tests/`, `scripts/` (except `scripts/decider-followup-cases.json`, LF), `AGENTS.md` and most of `docs/`; LF in `README.md`, `CONTRIBUTING.md`, `PRODUCT.md`. Edit through a Node script that keeps them.
- The person's message is never dropped, doubled or changed; the hooks never throw; everything they wait for is bounded.
- Money is compared as bigint through `parseUsd` / `usdString` (`src/costs.ts`), never floating point.
- A new guard is checked red then green: break it, see the test fail, restore it.
- Mark a deliberate simplification with `// shortcut:` naming its ceiling.
- Four checks before any claim: `npm run typecheck`, `npm test`, `npm run build`, `node scripts/check-package.mjs`; then `npm run smoke:host:model` with `RELAY_SMOKE_CLI` set to the 2.3.0 CLI.
- Real decider requests only to `opencode/jev-1.13-free` from an isolated host with a scratch root outside the profile (owner's yes: "start with 1 and 2", then "looks good"). Nothing touches the owner's OpenCode.
- Commit as "Muhammad Asad" <40663983+AsadKhalil@users.noreply.github.com>, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. No push without the owner's word.

## Review Focus

1. The owner's stored settings have no `backup` key: they must load and save unchanged (Task 2, covered by the existing first store test).
2. A bench run restores settings without `backup`: the owner's backup must survive it (Task 2, bench test).
3. The person makes the backup model their decider: the save must not fail; the backup is dropped (Task 2).
4. Both deciders fail or run late: the message is sent once, the note keeps both reasons, the pill says "decider failed" (Task 3).
5. Effort names outside the known list ("High", "thinking", a provider's own word) or `null`: no cost check, the chat moves as today (Task 5).

---

### Task 1: `decideWithBackup` (code and test written on 30 Nov, not committed)

**Files:** Modify `src/decider.ts`, `src/router.ts` (`DeciderAnswer` gains `backupFor?: string`); Test `tests/decider.test.ts`.

**Interfaces:**
- Produces: `decideWithBackup(host: DecisionsHost, decider: ModelChoice | null, backup: ModelChoice | null, input: DecideInput, timeoutMs = TIMEOUT_MS): Promise<DeciderAnswer>`; `backupNote(answer: DeciderAnswer): string | null` → `"the backup decider answered (<the decider's reason>)"`; `backupAnswered(note: string | null): boolean` (matches at the start or after `"; "`).

- [ ] **Step 1:** Put `replied` in `src/decider.ts` back to its committed form (the reply-in-every-setup change belongs to Task 4): `git diff src/decider.ts` must show only the three new exports.
- [ ] **Step 2:** Red-green check of the guard: make `decideWithBackup` return `first` always, run `npx tsx --test tests/decider.test.ts`, expect the test "a backup decider answers only when the decider did not…" to fail; restore; expect 26 pass.
- [ ] **Step 3:** Commit `src/decider.ts src/router.ts tests/decider.test.ts`: "A backup decider answers when the decider gives no answer".

### Task 2: The `backup` setting

**Files:** Modify `src/relay-store.ts` (`RelaySettings`, `shape`, `decode`, `saveRelaySettings`), `src/contract.ts` (settings output and `saveRelay` input), `scripts/bench/run.ts:164`, `scripts/bench/relay-settings.ts:18`, `scripts/panel-preview/fixtures.ts:107`; Test `tests/relay-store.test.ts` (test written, red), `tests/rpc.test.ts`, `tests/bench.test.ts`.

**Interfaces:**
- Produces: `RelaySettings = { revision: number; modes: Record<Mode, ModeChoice[]>; decider: ModelChoice | null; backup?: ModelChoice }` (the key is absent when there is none). `saveRelaySettings` input may carry `backup: ModelChoice | null`; absent keeps the stored one.

- [ ] **Step 1:** Run `npx tsx --test tests/relay-store.test.ts`. Expected: the backup test fails (written 30 Nov).
- [ ] **Step 2:** Add to that test file, after it: test "making the backup model the decider drops the backup": save `{ decider: judge, backup: spare }`, then save `{ decider: spare }` (backup left out) → saved has no `backup` key and `decider` is `spare`.
- [ ] **Step 3:** Implement. `shape` accepts the listed keys plus an optional `backup` (choice or `null`). Errors, exactly: `'The backup decider must be a decision model that is offered'` (a backup that is new and not in `decisionModels`), `'The backup decider must be another model than the decider'` (same `providerID` and `id` as the decider, any variant; checked only when the backup was given in this save). A backup kept from storage that now equals the new decider is dropped. Stored settings without `backup`, and with `backup: null`, decode with no `backup` key.
- [ ] **Step 4:** `src/contract.ts`: `backup: choice` in the settings output properties (not required); `backup: nullableChoice` in the `saveRelay` input properties (not required). Extend the rpc test "getRelay and saveRelay keep one set of settings…": a save with `backup` fits the declared input and its answer fits the declared output.
- [ ] **Step 5:** Bench: `run.ts` sends `backup: null` with the bench settings; `relay-settings.ts` restores `backup: before.backup ?? null`. In `tests/bench.test.ts`, the fake `saveRelay` keeps `backup`, and a test asserts the owner's backup is back after a run's restore. Panel preview fixture keeps `backup` the same way.
- [ ] **Step 6:** `npm test`. Expected: all pass.
- [ ] **Step 7:** Commit: "Relay settings keep a backup decider".

### Task 3: Using the backup: `/relay`, the switch, the helper, the pill, the panel, the smoke

**Files:** Modify `src/relay-command.ts` (`RelayDeps.decide` and its call at :120), `src/review-helper.ts:45`, `src/index.ts:22`, `src/relay-view.ts` (`pillView`), `src/gui.tsx` (Decider bay), `tests/relay-fakes.ts:83`, `scripts/smoke-host-model.mjs`; Test `tests/relay-command.test.ts`, `tests/review-helper.test.ts`, `tests/relay-view.test.ts`.

**Interfaces:**
- Consumes: Task 1's three exports; Task 2's `settings.backup`.
- Produces: `RelayDeps.decide: (decider: ModelChoice | null, input: DecideInput, backup?: ModelChoice | null) => Promise<DeciderAnswer>`.

- [ ] **Step 1: Failing tests.**
  - relay-command: with the switch on, a decider that throws "no credit" and a backup that answers Execute at 0.9: the chat goes to `build` on the Execute model, the message is sent once, the record's note is `"the backup decider answered (the decider gave no answer: no credit)"`. Both failing: the chat stays, the message is sent once, the note starts `"the decider gave no answer: no credit; the backup decider gave no answer:"`.
  - review-helper: a helper placed by the backup carries the same note.
  - relay-view: `pillView` with that note on the last record → label `'Relay on · backup decider'`, icon `'circle-exclamation'`, tone `'warning'`, rows `[['toggle', null], ['decider', 'warning'], ['last', …]]`, decider row text `'Your decider did not answer, so the backup decider placed the last message. Open Relay to fix your decider.'`; a later good choice clears it; with both reasons the label stays `'Relay on · decider failed'`.
- [ ] **Step 2:** Run them. Expected: they fail.
- [ ] **Step 3:** Implement. `index.ts` and `relay-fakes.ts` wire `decide` to `decideWithBackup`. `relay-command.ts` and `review-helper.ts` pass `settings.backup ?? null` and push `backupNote(answer)` into the notes when it is not null. `pillView`: `backedUp = decider && last !== null && backupAnswered(last.note)`, warning like `failed`, checked after `failed`.
- [ ] **Step 4:** Panel (`src/gui.tsx`): in the Decider bay, below strip D, a strip "B" for the backup with its id, provider, effort select, figures and a remove button, the same parts as strip D; with no backup, a button "Choose a backup decider", shown only when a decider is chosen. The `adding` signal gains `'backup'`; its `ModelTable` is labelled "Choose a backup decider", and `can` refuses the decider and the backup. `saveRelay` sends `backup` only when the change carries it.
- [ ] **Step 5:** Smoke: a second mock decision model `model-judge-2`; the mock decider fails with 402 only for the model id in `decision.failFor`. New step after the "decider has no credit left" step: save `backup: model-judge-2`, `failFor: 'model-judge'`, send a plain message: one request to the chat's model, the chat placed by the backup's answer, the note matches `/^the backup decider answered \(the decider gave no answer: .*Insufficient balance/`, the pill reads `'Relay on · backup decider'`; then save `backup: null`. The PASS line mentions it.
- [ ] **Step 6:** `npm test` all pass; `npm run build`; smoke PASS.
- [ ] **Step 7:** Commit: "The backup decider places a message when the decider gives no answer".

### Task 4: Short replies after a question

**Files:** Modify `src/decider.ts` (`replied`, `modeQuestion`), `scripts/decider-followup-cases.json` (three cases added 30 Nov, not committed), `scripts/decider-examples.ts` (header comment and `oneModelEach` comment: one model a mode now gets the reply); Test `tests/decider.test.ts`.

- [ ] **Step 1:** `replied` becomes: a chat message with a non-empty reply. Update the decider tests that assert a one-model request has no reply; add one: with no lines and no sizes, a reply is told and the mode question uses the reply wording. Run: pass.
- [ ] **Step 2:** Change only the reply wording of `modeQuestion`. Append to its instructions: `"A short answer that accepts what the last reply proposed or picks one of the ways it offered to carry it out, such as \"yes\", \"go ahead\", \"continue\" or the name of an option, asks for that work now: choose execute. A question about the proposal is not: choose plan."` Update the test that pins that wording.
- [ ] **Step 3:** Measure (23 requests, $0), from a scratch root outside the profile:
  ```sh
  R=/c/relay-followup-wording; mkdir -p $R/home $R/appdata $R/local $R/tmp; W=$(cygpath -w $R)
  HOME="$W\home" USERPROFILE="$W\home" APPDATA="$W\appdata" LOCALAPPDATA="$W\local" TEMP="$W\tmp" TMP="$W\tmp" \
  RELAY_SMOKE_CLI=<2.3.0 CLI> RELAY_EXAMPLES_SET=scripts/decider-followup-cases.json RELAY_EXAMPLES_ONE=1 \
  RELAY_EXAMPLES_OUT=<scratch>/followup-wording.json ./node_modules/.bin/tsx scripts/decider-examples.ts
  ```
  Bar: at least 21 of 23 right and 0 sent to Execute by mistake. Then remove `$R`.
- [ ] **Step 4:** If the bar is missed, try at most two more wordings, measured the same way. If none meets it, keep the reply in every setup (Step 1) and the original wording, and record the three results. Either way, record every run in `docs/compatibility.md` (baseline 18 of 23 with "subagent" Plan 91%; reply only 18 of 23 with "subagent" Plan 25%; each wording).
- [ ] **Step 5:** Commit: "The decider sees the last reply in every setup; short go-aheads after a question" (or without the second half).

### Task 5: A lower effort on the same model is weighed as a move

**Files:** Modify `src/router.ts` (`stayOrGo`); Test `tests/router.test.ts`.

**Interfaces:**
- Consumes: `Attachment.past` (`mode`, `model` as `modelName`, `reply.requests`, `reply.costUsd`).
- Produces: notes, exactly:
  - too few replies: `"lowering the effort to <to> would make <provider/id> read this chat again, and there are too few replies at each effort to show it pays, so the chat keeps <from>"`
  - does not pay: `"lowering the effort to <to> would cost about $X to read this chat again and save about $Y over N requests, so the chat keeps <from>"` (amounts with `aboutUsd`, as the model-move note).

- [ ] **Step 1: Failing tests** (Execute list holds the same model twice, `high` then `low`; the chat on `high` answered a minute ago):
  - no past replies → the chat stays on `high` (switch true, model is the current one) with the too-few note;
  - three replies at each effort in Execute where `low` saves at least 1.5 × the re-read cost → moves to `low`, note null;
  - three each where it saves less → stays with the cost note;
  - `low` to `high` → moves, note null;
  - cache gone (`agoMs` past the model's cache time) → moves;
  - variants `'High'`, `'thinking'` or `null` on either side → moves as today.
- [ ] **Step 2:** Run: fail.
- [ ] **Step 3:** Implement in `stayOrGo`: effort order `['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']`; applies when `pick` and `current` share `providerID` and `id`, both variants are in the list, the pick's is lower, and the cache is warm by the existing rule. The re-read cost is the whole chat (`size × (write − read)`; nothing is held at another effort). The saving per request is the median of `costUsd / requests` over past replies in this mode at each effort, at least three each; requests as the existing rule computes them for the pick. Same 1.5× rule. `// shortcut:` the cache rule is applied to every provider; only Google's and Kimi's docs state it.
- [ ] **Step 4:** Red-green on the guard (make it never stay; the "no past replies" test fails; restore). `npm test` all pass.
- [ ] **Step 5:** Commit: "A lower effort on the same model is weighed like a move".

### Task 6: A hint toward a cheap decider

**Files:** Modify `src/relay-view.ts` (new helper), `src/gui.tsx` (decider and backup tables); Test `tests/relay-view.test.ts`.

**Interfaces:**
- Produces: `cheapestDecider(models: readonly { providerID: string; id: string; input: string | null; output: string | null; free: boolean }[]): string | null` → `"provider/id"` of the lowest input price (output breaks a tie), counting `$0` only when `free` (`isFreeCopy`); `null` when no price is known.

- [ ] **Step 1: Failing test:** a paid pair `$0.10/$0` and `$0.50/$2`, a `0/0` model not free by name, and a free-by-name model → the free-by-name one; without it → the $0.10 one; all unknown → `null`.
- [ ] **Step 2:** Implement; in both decider tables `mark` adds `' · cheapest'` to that model, and a line above the table reads: "A cheap, fast decision model is enough to pick the mode. Each provider suggests its smallest one for routing."
- [ ] **Step 3:** `npm test`, `npm run build`, `npm run preview:panel` and look at the Decider bay with and without a backup.
- [ ] **Step 4:** Commit: "The decider list marks the cheapest decision model".

### Task 7: Docs, checks and the record

**Files:** `docs/guide.md` (Decider: the backup, the pill's "backup decider", the cheapest mark), `docs/status.md` (limits: twice the wait; the effort rule for every provider), `AGENTS.md` (Invariants: "one for each /relay …" adds "and one more to the backup decider when the decider gave no answer"), `PRODUCT.md` (one line: a backup decider), `docs/compatibility.md` (the smoke with a backup; Task 4's runs), `docs/implementation-progress.md` (one dated line).

- [ ] **Step 1:** Write the docs.
- [ ] **Step 2:** Run the four checks and the smoke fresh; copy the counts as printed.
- [ ] **Step 3:** Commit: "Docs for the backup decider, short replies and the effort rule". Ask the owner before pushing or releasing.
