import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Plugin } from '@opencode/plugin';
import type { PromptInput } from '@opencode/schema/prompt-input';
import type { Session } from '@opencode/schema/session';
import { backupNote, firstRequest, LATE, lastReply, within, type DecideInput } from './decider.js';
import type { ListedModel } from './inventory.js';
import { chatFacts } from './chat-facts.js';
import { chatStart, chatSwitch, getRelaySettings, hostVariant, modelName, modes, recentDecisions, recordDecision, setChatStart, setChatSwitch, type Decision, type RelayStore } from './relay-store.js';
import { brief, linesFor, REVIEW_RULES_KEY, reviewRules, route, sizesFor, type DeciderAnswer } from './router.js';
import { readStored, standingsOf } from './standings.js';
import type { ModelChoice } from './settings.js';

// `/relay <message>` in a normal chat: ask the decider which mode, and which of that mode's models, fit the message; put the chat on that agent and model; send the message.
// The message is sent once and unchanged whatever goes wrong before the send, and the note in the record says what happened.

/** What Relay left a chat on. Kept in memory only: after a reload, a chat's next message or hand pick fills it in again. */
// shortcut: an entry stays until the next reload, a few hundred bytes for each chat that Relay placed.
export type Left = {
  agent: string | null; model: ModelChoice | null;
  /** The model before Relay's last switch in the chat, and when that switch was. */
  from: ModelChoice | null; at: number;
  /** A model that a person picked in the terminal app's message box since the chat's last message. */
  picked?: ModelChoice;
};
/** How long the terminal app's message box may go on sending the model from before a switch. In 10 timed tries it had caught up after 0.8 seconds (22 Dec 2026, 2.3.0 and 2.5.1). */
export const CATCH_UP_MS = 2000;
const sameChoice = (a: ModelChoice | null, b: ModelChoice | null) => a !== null && b !== null && modelName(a) === modelName(b);
/** Whether `model` is the one from before Relay's last switch, so soon after it that the message box may only be late. */
const lateBox = (left: Left, model: ModelChoice | null) => Date.now() - left.at < CATCH_UP_MS && sameChoice(model, left.from);
/** The terminal part saw a person change the model or its effort in the message box (src/tui.ts). It counts for the chat's next message, and only in a chat that Relay remembers (`standsOn`). */
export function notePick(left: Map<string, Left>, sessionID: string, model: ModelChoice): void {
  const entry = left.get(sessionID);
  if (entry && !lateBox(entry, model)) entry.picked = model;
}

export type RelayDeps = {
  session: Pick<Plugin.Context['session'], 'get' | 'wait' | 'switchAgent' | 'switchModel' | 'prompt' | 'instructions' | 'context'>;
  store: RelayStore;
  chatModels: () => Promise<ListedModel[]>;
  /** Asks the decider, then `backup` when the decider gives no answer. */
  decide: (decider: ModelChoice | null, input: DecideInput, backup?: ModelChoice | null) => Promise<DeciderAnswer>;
  /** A file's size in bytes, or null when it is not a file on this machine. */
  fileSize: (uri: string) => Promise<number | null>;
  /** Tells the person something about a chat, in the terminal app. It never throws, and nothing waits for it. */
  notify: (sessionID: string, message: string) => void;
  /** What Relay left each chat on: one table for the command, the hook and the panel's calls. */
  left: Map<string, Left>;
  /** How long a busy chat is waited for before the message goes out unchanged, and how long OpenCode may take to confirm a send. Default: two minutes. */
  waitMs?: number;
  /** How long reading one file's size may take. Default: one second. */
  sizeMs?: number;
  /** How long a read, a switch or a save may take before Relay goes on without it. Default: five seconds. */
  readMs?: number;
};
type Invocation = { readonly sessionID: Session.ID; readonly prompt: PromptInput.Prompt; readonly delivery: 'steer' | 'queue' };
type AttachedFile = { readonly uri?: string; readonly name?: string };

const PICTURE = /\.(png|jpe?g|gif|webp|bmp)$/i;
const bare = (uri: string) => uri.replace(/[?#].*$/, '');
/** The host gives no type for an attached file, so a picture is told by its address or its name. */
export function isPicture(file: AttachedFile): boolean {
  const uri = file.uri ?? '';
  return uri.startsWith('data:image/') || PICTURE.test(file.name ?? '') || (!uri.startsWith('data:') && PICTURE.test(bare(uri)));
}
export type Upload = { readonly name: string; readonly mime: string; readonly path: string };
/**
 * Desktop 2.3.0 sends a pasted picture or file as an upload: a line with its path in the text, an entry in the message's metadata, and no
 * file part (seen on 17 Nov). Only well-formed entries count; the metadata comes from the client.
 */
export function uploadsOf(metadata: unknown): Upload[] {
  const list = (metadata as { attachments?: unknown } | null | undefined)?.attachments;
  return Array.isArray(list) ? list.filter((item): item is Upload => !!item && typeof item === 'object' && typeof item.name === 'string' && typeof item.mime === 'string' && typeof item.path === 'string') : [];
}
const isImage = (upload: Upload) => upload.mime.startsWith('image/');

/** What the decider may be told of a file: its name, else its address without what follows a ? or #. Never the content that a `data:` address holds. */
const nameOf = (file: AttachedFile) => file.name ?? (file.uri && !file.uri.startsWith('data:') ? bare(file.uri) : '');

/** The path of a file on this machine, or null. A `file:` address that names another machine is never opened: on Windows that would be a network call. */
export function localPath(uri: string): string | null {
  try { const url = new URL(uri); return url.protocol === 'file:' && !url.host ? fileURLToPath(url) : null; } catch { return null; }
}
export async function fileSize(uri: string): Promise<number | null> {
  const path = localPath(uri);
  return path === null ? null : (await stat(path)).size;
}

type ChatNow = Awaited<ReturnType<RelayDeps['session']['get']>>;
/** Null when the work was done, else why it was not: it failed, or gave no answer within `ms`. */
async function tried(what: string, work: () => Promise<unknown>, ms: number): Promise<string | null> {
  try { return await within(work, ms) === LATE ? `${what}: no answer within ${ms / 1000} seconds` : null; } catch (error) { return `${what}: ${brief(error)}`; }
}
const switchTo = (session: Pick<RelayDeps['session'], 'switchModel'>, sessionID: Session.ID, { providerID, id, variant }: ModelChoice) => session.switchModel({ sessionID, model: { providerID, id, ...(variant === null ? {} : { variant }) } });
const modelOf = (chat: Pick<ChatNow, 'model'>): ModelChoice | null => chat.model ? { providerID: chat.model.providerID, id: chat.model.id, variant: hostVariant(chat.model.variant) } : null;
/** The chat as it is now, or null when that cannot be read in time. */
async function chatNow(deps: { session: Pick<RelayDeps['session'], 'get'> }, sessionID: Session.ID, ms: number): Promise<ChatNow | null> {
  const chat = await within(() => deps.session.get({ sessionID }), ms).catch(() => LATE);
  return typeof chat === 'symbol' ? null : chat;
}
/** What a chat is on now, remembered as if Relay had left it there, or null when that cannot be read in time. */
export async function standsOn(deps: { session: Pick<RelayDeps['session'], 'get'> }, sessionID: Session.ID, ms: number): Promise<Left | null> {
  const chat = await chatNow(deps, sessionID, ms);
  return chat && { agent: chat.agent ?? null, model: modelOf(chat), from: null, at: 0 };
}
/**
 * The terminal app sends its message box's model along with every message. A box that has not caught up with Relay's last switch takes the
 * chat back to the model before it, and a running reply goes on with that one. So Relay's model goes back at once, before anything slow, and
 * also while the chat is working: the one time Relay switches a working chat (the owner, 22 Dec 2026). Not for a message from a window, which
 * sends its own model picker's choice. It never throws, and gives why Relay's model could not be put back, else null.
 */
export async function putBack(deps: Pick<RelayDeps, 'left' | 'session'>, sessionID: Session.ID, ms: number): Promise<string | null> {
  const left = deps.left.get(sessionID), model = left?.model;
  if (!left || !model || !lateBox(left, left.from)) return null;
  const chat = await chatNow(deps, sessionID, ms);
  if (chat === null || !sameChoice(modelOf(chat), left.from)) return null;
  const failed = await tried("Relay's model not put back", () => switchTo(deps.session, sessionID, model), ms);
  if (failed === null) left.at = Date.now();
  return failed;
}
/**
 * The model that a person picked by hand, when this message comes with it: the terminal part said so, the chat is on it, and it is not Relay's
 * own. Not when the agent changed too, because shift+tab changes the model as well and nobody picked that one. Null when nothing was picked.
 */
export async function handPick(deps: Pick<RelayDeps, 'left' | 'session'>, sessionID: Session.ID, ms: number): Promise<ModelChoice | null> {
  const left = deps.left.get(sessionID), picked = left?.picked;
  if (!left || !picked || sameChoice(picked, left.model)) return null;
  const chat = await chatNow(deps, sessionID, ms);
  return chat !== null && (chat.agent ?? null) === left.agent && sameChoice(picked, modelOf(chat)) ? picked : null;
}

export type Timing = { readonly waitMs: number; readonly sizeMs: number; readonly readMs: number };
export type Placed = { outcome: Pick<Decision, 'mode' | 'confidence' | 'fit' | 'model' | 'ms' | 'costUsd' | 'from' | 'start'>; notes: string[] };
export const timingOf = (deps: Pick<RelayDeps, 'waitMs' | 'sizeMs' | 'readMs'>): Timing => ({ waitMs: deps.waitMs ?? 120_000, sizeMs: deps.sizeMs ?? 1000, readMs: deps.readMs ?? 5000 });

/** The outcome of a message that Relay did not place. */
export const unplaced: Placed['outcome'] = { mode: null, confidence: null, fit: null, model: null, ms: 0, costUsd: null, from: null, start: null };

/**
 * Decides which mode and model fit one message and puts the chat on them. It never throws: what goes wrong becomes a note, and the chat
 * stays as it is from there on. `unsure` is what an answer under 0.6 means; `timing.waitMs` is how long a busy chat is waited for; `window` says
 * that the message came from a window, which sends its own model picker's choice, and not from the terminal app; `waitFirst` waits for a running
 * reply before the chat is read, so that the decider sees how that reply ended.
 */
export async function placeMessage(deps: RelayDeps, timing: Timing, input: { readonly sessionID: Session.ID; readonly prompt: PromptInput.Prompt; readonly unsure: 'plan' | 'stay'; readonly uploads?: readonly Upload[]; readonly window?: boolean; readonly waitFirst?: boolean }): Promise<Placed> {
  const { sessionID, prompt } = input, { waitMs, sizeMs, readMs } = timing;
  const outcome: Placed['outcome'] = { ...unplaced };
  const notes: string[] = [];
  const attempt = async (what: string, work: () => Promise<unknown>): Promise<boolean> => {
    const failed = await tried(what, work, readMs);
    if (failed !== null) notes.push(failed);
    return failed === null;
  };
  const sized = async (uri: string): Promise<number | null> => {
    try { const bytes = await within(() => deps.fileSize(uri), sizeMs); return typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0 ? bytes : null; } catch { return null; }
  };
  /** Null when the chat is idle, else why it cannot be switched now. */
  const idle = async (): Promise<string | null> => {
    try { return await within(() => deps.session.wait({ sessionID }), waitMs) === LATE ? `the chat was still busy after ${waitMs / 1000} seconds` : null; }
    catch (error) { return `could not wait for the chat: ${brief(error)}`; }
  };
  const reading = async <T>(what: string, work: () => Promise<T>): Promise<T> => {
    try { return await work(); } catch (error) { throw new Error(`${what} could not be read: ${brief(error)}`); }
  };
  /** For the cost check only: the chat's messages and Relay's earlier records. Null when they fail or take longer than the other reads may, and then the line is simply followed. */
  const spare = async <T>(work: () => Promise<T>): Promise<T | null> => {
    try { const value = await within(work, Math.min(readMs / 2, 1000)); return value === LATE ? null : value; } catch { return null; }
  };
  const place = async (): Promise<void> => {
    const stuck = input.window ? null : await putBack(deps, sessionID, readMs);
    if (stuck !== null) notes.push(stuck);
    // With no decider, or settings that cannot be read, nothing can change, so there is nothing to wait for.
    if (input.waitFirst && await spare(async () => (await getRelaySettings(deps.store)).decider) !== null) {
      // Until it is sent, the message shows nowhere in the chat, so a wait that a person notices is told.
      const waiting = setTimeout(() => deps.notify(sessionID, 'This chat is still working. Relay sends your message when it is done.'), 300);
      const busy = await idle(); clearTimeout(waiting);
      if (busy !== null) { notes.push(busy); return; }
    }
    const read = await within(() => Promise.all([
      reading('the settings', () => getRelaySettings(deps.store)), reading('the chat', () => deps.session.get({ sessionID })), reading('the model list', deps.chatModels),
      spare(() => deps.session.context({ sessionID })), spare(() => recentDecisions(deps.store)), spare(() => readStored(deps.store)),
      // Wrapped, so a read that answered "none yet" is told apart from one that failed or was late (null): only the first may write the start.
      spare(async () => ({ value: await chatStart(deps.store, sessionID) })),
    ]), readMs);
    if (read === LATE) { notes.push(`Relay's settings, the chat or the model list did not answer within ${readMs / 1000} seconds`); return; }
    const [settings, chat, models, messages, past, stored, start] = read;
    const files: readonly AttachedFile[] = prompt.files ?? [], uploads = input.uploads ?? [];
    const pictures = files.filter(isPicture).length + uploads.filter(isImage).length;
    const facts = await Promise.all([
      ...files.filter(file => !isPicture(file)).map(async file => ({ name: nameOf(file), bytes: file.uri ? await sized(file.uri) : null })),
      ...uploads.filter(upload => !isImage(upload)).map(async upload => ({ name: upload.name, bytes: await sized(pathToFileURL(upload.path).href) })),
    ]);
    // shortcut: four bytes to a token. Dense text takes more, so a file close to a model's size can still be too big for it.
    const attachment = { needsImage: pictures > 0, tokens: Math.ceil(facts.reduce((sum, file) => sum + (file.bytes ?? 0), 0) / 4), chat: messages === null ? null : chatFacts(messages, Date.now()), past: past ?? [] };
    const current = modelOf(chat), before = deps.left.get(sessionID);
    // A new entry, so an earlier pick ends here; one made while this message is being placed lands in it and counts for the next message.
    const left: Left = { agent: chat.agent ?? null, model: current, from: before?.from ?? null, at: before?.at ?? 0 };
    deps.left.set(sessionID, left);
    Object.assign(outcome, { from: current && modelName(current), start: start?.value ?? null });
    // The end of the last reply lets the decider place a short follow-up ("Implement it.") by the plan or review before it; the home folder is hidden.
    const reply = messages === null ? null : lastReply(messages, homedir());
    // The chat's first message tells the size question how hard the task is, when a short follow-up does not (25 Nov).
    const task = messages === null ? null : firstRequest(messages, homedir(), prompt.text);
    // Relay's own choice in a mode with no lines reads only stored copies; when they are late, the mode gets its first model and a note.
    const standings = stored === null ? null : standingsOf(stored, models, [...modes.flatMap(mode => settings.modes[mode]), ...(current ? [current] : [])]);
    const answer = await deps.decide(settings.decider, { kind: 'chat', text: prompt.text, agent: chat.agent ?? null, files: facts, images: pictures, lines: linesFor(settings, models, attachment, current), reply, task, sizes: sizesFor(settings, models, attachment, current, standings) }, settings.backup ?? null);
    const backed = backupNote(answer);
    if (backed !== null) notes.push(backed);
    const result = route(answer, settings, models, attachment, current, input.unsure, standings);
    Object.assign(outcome, { mode: result.mode, ms: answer.ms }, answer.kind === 'answer' ? { confidence: answer.confidence, costUsd: answer.costUsd } : {});
    if (result.note !== null) notes.push(result.note);
    if (!result.switch) return;
    const { providerID, id, variant } = result.model;
    const agentChanges = chat.agent !== result.agent;
    const modelChanges = !(current !== null && current.providerID === providerID && current.id === id && current.variant === variant);
    if (agentChanges || modelChanges) {
      // Nothing about a chat is changed while it is working, and nothing needs changing here unless the agent or the model actually differs.
      const busy = await idle();
      if (busy !== null) { notes.push(busy); return; }
    }
    // The pill or a hand pick can turn Relay off while the decider works. The person was then told what the chat stays on, so it stays there.
    if (input.unsure === 'stay' && await spare(() => chatSwitch(deps.store, sessionID)) === false) { notes.push('Relay was turned off in this chat meanwhile'); return; }
    if (agentChanges && await attempt('agent not switched', () => deps.session.switchAgent({ sessionID, agent: result.agent }))) left.agent = result.agent;
    const on = !modelChanges || await attempt('model not switched', () => switchTo(deps.session, sessionID, result.model));
    if (on && modelChanges) Object.assign(left, { model: { providerID, id, variant }, from: current, at: Date.now() });
    if (on) Object.assign(outcome, { model: modelName(result.model), fit: result.fit });
    // The chat's first real move keeps where it started. The message does not wait for the write, and a failed one is not reported.
    if (on && modelChanges && start !== null && start.value === null && outcome.from !== null) {
      outcome.start = outcome.from;
      void setChatStart(deps.store, sessionID, outcome.from).catch(() => {});
    }
    if (result.mode === 'review') await attempt('review rules not set', () => deps.session.instructions.entry.put({ sessionID, key: REVIEW_RULES_KEY, value: reviewRules }));
    // shortcut: a failed remove is not reported. Rules that stay only say how to review, and there may be none to remove.
    else try { await within(() => deps.session.instructions.entry.remove({ sessionID, key: REVIEW_RULES_KEY }), readMs); } catch { /* see the shortcut above */ }
  };
  try { await place(); } catch (error) { notes.push(brief(error)); }
  return { outcome, notes };
}

/**
 * The record, for the panel; losing it must not fail a message that was sent. `messageID` is the message's id in the chat, when the host gave
 * one. A message that Relay did not place also gives a notice, since the terminal app has no pill to show it.
 */
export async function recordPlaced(deps: Pick<RelayDeps, 'store' | 'notify' | 'readMs'>, sessionID: string, { outcome, notes }: Placed, messageID: string | null = null, notice = outcome.model === null ? `Relay did not place this message: ${notes.join('; ')}.` : null): Promise<void> {
  if (notice !== null) deps.notify(sessionID, notice);
  try { await within(() => recordDecision(deps.store, { at: new Date().toISOString(), sessionID, kind: 'chat', ...outcome, note: notes.length ? notes.join('; ') : null, messageID }), timingOf(deps).readMs); } catch { /* not recorded */ }
}

const saveSwitch = async (store: RelayStore, sessionID: string, on: boolean, readMs: number): Promise<void> => {
  if (await within(() => setChatSwitch(store, sessionID, on), readMs) === LATE) throw new Error(`Relay: the switch could not be saved within ${readMs / 1000} seconds.`);
};
/** Turns Relay on in a chat, for `/relay on` and the pill alike. What the chat is on now is remembered, so a pick made before its next message counts, and an earlier one is forgotten. */
export async function turnOn(deps: Pick<RelayDeps, 'store' | 'left'> & { session: Pick<RelayDeps['session'], 'get'> }, sessionID: Session.ID, readMs: number): Promise<void> {
  await saveSwitch(deps.store, sessionID, true, readMs);
  const now = await standsOn(deps, sessionID, readMs);
  if (now === null) deps.left.delete(sessionID); else deps.left.set(sessionID, now);
}
/**
 * Turns Relay off in a chat, for `/relay off`, the pill and a hand pick alike: the switch goes, and so do the review rules, which would otherwise stay with
 * the chat. The chat keeps its model and agent, and the answer says which; Relay forgets it, so nothing is put back there. It fails only when
 * the switch cannot be saved.
 */
export async function turnOff(deps: Pick<RelayDeps, 'store' | 'left'> & { session: Pick<RelayDeps['session'], 'get' | 'instructions'> }, sessionID: Session.ID, readMs: number): Promise<string> {
  await saveSwitch(deps.store, sessionID, false, readMs);
  deps.left.delete(sessionID);
  const [chat] = await Promise.all([
    chatNow(deps, sessionID, readMs),
    within(() => deps.session.instructions.entry.remove({ sessionID, key: REVIEW_RULES_KEY }), readMs).catch(() => LATE),
  ]);
  const model = chat && modelOf(chat);
  if (!chat || !model) return 'Relay is off in this chat.';
  return `Relay is off in this chat. It stays on ${modelName(model)} and the ${chat.agent ?? 'default'} agent${chat.agent === 'plan' ? ', which cannot change files (shift+tab changes the agent)' : ''}.`;
}

export function relayCommand(deps: RelayDeps) {
  const timing = timingOf(deps), { readMs, waitMs } = timing;
  const turns = new Map<string, Promise<void>>();

  async function relay({ sessionID, prompt, delivery }: Invocation): Promise<void> {
    const placed = await placeMessage(deps, timing, { sessionID, prompt, unsure: 'plan', waitFirst: true });
    let failure: { error: unknown } | undefined, sent: unknown;
    // The marker tells the hook of a chat whose switch is on that this message is placed already. The host keeps it with the message and does not send it to the model.
    try {
      sent = await within(() => deps.session.prompt({ ...prompt, sessionID, delivery, metadata: { relay: 'sent' } }), waitMs);
      // Never sent again: it may have gone. The person is told, and the chat's next message is not held.
      if (sent === LATE) {
        const late = `OpenCode did not confirm the message within ${waitMs / 1000} seconds`;
        failure = { error: new Error(`Relay: ${late}. It may still arrive, so look in the chat before you send it again.`) }; placed.notes.push(`${late}, so it may not have gone`);
      }
    } catch (error) { failure = { error }; placed.notes.push(`the message could not be sent: ${brief(error)}`); }
    // The send gives back the new message's entry; its id is the message's id in the chat (seen on 2.3.0, 18 Nov).
    const messageID = (sent as { id?: unknown } | null | undefined)?.id;
    await recordPlaced(deps, sessionID, placed, typeof messageID === 'string' ? messageID : null);
    if (failure) throw failure.error;
  }

  return {
    name: 'relay',
    description: 'Relay: pick the model for this message (plan, execute or review) and send it. /relay on or /relay off: do it for every message in this chat',
    async execute(input: Invocation): Promise<void> {
      if (!input.prompt.text.trim()) throw new Error('Relay: type your message after /relay.');
      const word = input.prompt.text.trim().toLowerCase(), toggle = word === 'on' ? true : word === 'off' ? false : null;
      // One at a time in a chat: the next message waits for this one, whether this one works or not.
      // The queue is joined here, before anything is awaited, so two calls join it in the order they were made, not in the order their own checks happen to answer.
      const turn = (turns.get(input.sessionID) ?? Promise.resolve()).then(async () => {
        if (toggle === null) return relay(input);
        // `/relay on` or `/relay off`: the switch for this chat. Nothing is sent, and nothing is decided.
        if (!toggle) return deps.notify(input.sessionID, await turnOff(deps, input.sessionID, readMs));
        await turnOn(deps, input.sessionID, readMs);
        deps.notify(input.sessionID, 'Relay is on in this chat: it picks the model for every message. /relay off turns it off.');
      });
      const settled = turn.then(() => undefined, () => undefined);
      turns.set(input.sessionID, settled);
      void settled.then(() => { if (turns.get(input.sessionID) === settled) turns.delete(input.sessionID); });
      return turn;
    },
  };
}
