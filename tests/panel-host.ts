import assert from 'node:assert/strict';
import vm from 'node:vm';
import { bundlePanel } from '../scripts/build-panel.js';
import { registerRpc, RelayRpc } from '../src/rpc.js';
import { asClient, fits, HostError } from './rpc-fakes.js';

// A stand-in for OpenCode 2.6.7's desktop app. It runs the panel file that ships, without `Intl` and with a clock that refuses local time,
// draws its widgets as plain objects, and lets Relay's real server part answer its calls. What it copies was read in the app's source or
// seen in the real app (docs/compatibility.md, 23 Dec 2026): a field's events come after the edit, and `onFocus` runs only when a tab
// comes to the front, not when another chat is shown. How the panel looks is for the real app to show.

export type Node = { type: string; props: Record<string, any>; children: Node[]; text: string };
export type Chat = { id: string; serverId: string; directory: string; busy: boolean };
type Sent = { method: string; input: any; directory: string; server: string | undefined };
const bundle = bundlePanel();

/** A model as OpenCode's own list gives it, before Relay's server part reads it. */
export const listed = (providerID: string, id: string, more: { name?: string; variants?: string[]; price?: [input: number, output: number] | null; context?: number; tools?: boolean; enabled?: boolean } = {}) => ({
  providerID, id, name: more.name ?? id, enabled: more.enabled ?? true, status: 'active', variants: (more.variants ?? []).map(variant => ({ id: variant })),
  capabilities: { input: ['text'], output: ['text'], tools: more.tools ?? true }, limit: { context: more.context ?? 200_000, output: 32_000 },
  cost: more.price === null ? [] : [{ input: more.price?.[0] ?? 1, output: more.price?.[1] ?? 4, cache: { read: 0.1, write: 0 } }],
});
const MODELS = [listed('p', 'big', { name: 'Big', variants: ['low', 'high'], price: [2, 10], context: 1_000_000 }), listed('p', 'small', { name: 'Small', price: [0.15, 0.5] }), listed('q', 'other', { name: 'Other', price: null, tools: false })];
const DECIDERS = [listed('d', 'judge', { name: 'Judge', price: [0.1, 0] }), listed('d', 'spare', { name: 'Spare', price: [0.04, 0] })];

/** A choice of Relay's as its server part stores it, and a reply in the usage history, under its key. */
export const decision = (more: object = {}) => ({ at: '2026-11-24T19:05:00.000Z', sessionID: 'ses-1', kind: 'chat', mode: 'execute', confidence: 0.92, fit: null, model: 'p/small', ms: 840, costUsd: '0.00004', note: 'small work, so the cheapest', messageID: 'msg-1', reply: null, from: null, start: null, ...more });
export const record = (at: string, more: { sessionID?: string } & Record<string, unknown> = {}) => {
  const value = { at, sessionID: 'ses-1', messageID: `m-${at}`, project: '/one', kind: 'chat', agent: 'build', model: 'p/small', requests: 1, again: null, input: 900_000, output: 100_000, reasoning: 0, cacheRead: 0, cacheWrite: 0, costByPrice: '1.06', openCodeUsd: null, pricesFrom: 'opencode', relay: null, ...more };
  return { [`relay/usage-log/${at}/${value.sessionID}/${value.messageID}`]: value };
};

class Signal {
  private heard: ((...args: any[]) => unknown)[] = []; private fired = 0;
  Connect(callback: (...args: any[]) => unknown) { this.heard.push(callback); return { Connected: true, Disconnect: () => { this.heard = this.heard.filter(item => item !== callback); } }; }
  Fire(...args: any[]) { this.fired++; for (const callback of [...this.heard]) callback(...args); }
  Version() { return this.fired; }
}
class Editor {
  private text: string; private focused = false; private edits = 0; private at: [from: number, to: number];
  readonly Changed = new Signal(); readonly Submitted = new Signal(); readonly FocusChanged = new Signal(); readonly KeyPressed = new Signal();
  constructor(initial = '', private readonly later: (work: () => void) => void) { this.text = initial; this.at = [initial.length, initial.length]; }
  Text() { return this.text; }
  SetText(text: string) { if (text === this.text) return; this.text = text; this.at = [text.length, text.length]; this.edits++; this.later(() => this.Changed.Fire(this.text)); }
  Version() { return this.edits; }
  /** Moves the text cursor, or selects. Only the version tells: no event does. */
  SetSelectionUtf16(from: number, to: number) { this.at = [from, to]; this.edits++; return true; }
  /** What a drawing of the field shows. */
  look() { return [this.text, this.focused, ...this.at]; }
  Focused() { return this.focused; }
  Focus() { this.turn(true); }
  Blur() { this.turn(false); }
  private turn(on: boolean) { if (this.focused === on) return; this.focused = on; this.edits++; this.later(() => this.FocusChanged.Fire(on)); }
}

/** The widgets as plain objects. A container takes `(props, children)` or `(style, props, children)`; what is null or false is left out. */
const flat = (children: unknown): Node[] => (Array.isArray(children) ? children.flat(Infinity) : []).filter(child => child !== null && child !== undefined && child !== false)
  .map(child => typeof child === 'object' ? child as Node : { type: 'text', props: {}, children: [], text: String(child) });
const container = (type: string) => (style: object, props?: object | unknown[], children?: unknown[]): Node => {
  const node = { type, props: Array.isArray(props) ? { ...style } : { ...style, ...props }, children: flat(Array.isArray(props) ? props : children), text: '' };
  if (type === 'col' && node.children.some(child => child.type === 'field' && child.props.variant === 'bare')) throw new Error('a bare field in a column counts as no height and hangs out of it (2.6.7): put it in a row');
  return node;
};
const leaf = (type: string) => (props: Record<string, any> = {}): Node => ({ type, props, children: [], text: type === 'button' ? props.text ?? '' : '' });
const widgets = {
  ...Object.fromEntries(['box', 'row', 'col', 'frame'].map(type => [type, container(type)])),
  ...Object.fromEntries(['button', 'iconButton', 'select', 'spacer', 'loader', 'divider'].map(type => [type, leaf(type)])),
  text: (content: string | number, props = {}): Node => ({ type: 'text', props, children: [], text: String(content) }),
  rich: (items: ({ text: string } | string)[], props = {}): Node => ({ type: 'text', props: { ...props, items }, children: [], text: items.map(item => typeof item === 'string' ? item : item.text).join('') }),
  icon: (name: string, props = {}): Node => ({ type: 'icon', props: { name, ...props }, children: [], text: '' }),
  field: (props: Record<string, any>): Node => { if (props.variant === 'bare' && ('size' in props || 'disabled' in props)) throw new Error('a bare field takes no size and no disabled (2.6.7)'); return { type: 'field', props: { ...props, drawn: props.editor.look() }, children: [], text: '' }; },
  virtualList: (props: Record<string, any>): Node => ({ type: 'virtualList', props, children: Array.from({ length: Math.min(props.count, 60) }, (_, at) => props.renderRow(at)), text: '' }),
};

export const all = (node: Node | null): Node[] => node === null ? [] : [node, ...node.children.flatMap(all)];
/** What a reader sees: every text, button and pick inside, in order. */
export const texts = (node: Node | null) => all(node).flatMap(item => item.type === 'select' ? [item.props.options.find((option: { value: string }) => option.value === item.props.value)?.label ?? item.props.placeholder ?? ''] : item.text ? [item.text] : []);
/** The name a control goes by for a screen reader: its label, else its own words. */
export const nameOf = (node: Node) => node.props.label ?? (node.text || texts(node).join(' '));

export type Options = {
  models?: Record<string, ReturnType<typeof listed>[]>; deciders?: ReturnType<typeof listed>[]; stored?: Record<string, unknown>; fetcher?: typeof fetch;
  now?: string; offset?: number; dark?: boolean; chats?: Chat[]; decisions?: (request: any) => unknown;
  /** Calls that a server without Relay refuses, for ever. */
  away?: string[];
  /** The server that the panel's file came from, when that is not on this computer: the app then keeps the panel to that server. */
  from?: string;
};
export async function openApp(options: Options = {}) {
  const chats = new Map((options.chats ?? [{ id: 'ses-1', serverId: 'local', directory: '/one', busy: false }, { id: 'ses-2', serverId: 'local', directory: '/two', busy: false }]).map(chat => [chat.id, chat]));
  let routed: Chat | null = [...chats.values()][0]!, now = Date.parse(options.now ?? '2026-11-24T20:30:00Z'), dark = options.dark ?? false, running = 0;
  const offset = options.offset ?? -5 * 3600;

  // ---- time: the panel's timers run only when a test lets time pass ----
  let timers: { id: number; at: number; every: number | null; work: () => unknown }[] = [], ids = 0;
  const soon: (() => unknown)[] = [];
  const timer = (work: () => unknown, ms: number, every: number | null) => { timers.push({ id: ++ids, at: now + ms, every, work }); return ids; };
  const stop = (id?: number | null) => { timers = timers.filter(item => item.id !== id); };
  /** Runs what was put off, and waits until every call has its answer. */
  const settle = async () => { for (let quiet = 0; quiet < 3;) { quiet = soon.length || running ? 0 : quiet + 1; while (soon.length) await soon.shift()!(); await new Promise(done => setImmediate(done)); } };

  // ---- Relay's real server part, one for each project folder, on one plugin storage ----
  const data = new Map<string, unknown>(Object.entries(options.stored ?? {})), left = new Map(), servers = new Map<string, Promise<any>>();
  const storage = {
    async get(key: string) { return structuredClone(data.get(key)); }, async set(key: string, value: unknown) { data.set(key, structuredClone(value)); }, async remove(key: string) { data.delete(key); },
    async scan({ prefix, after, limit }: { prefix: string; after?: string; limit?: number }) {
      const keys = [...data.keys()].filter(key => key.startsWith(prefix) && (after === undefined || key > after)).sort(), page = keys.slice(0, limit ?? 100);
      return { entries: page.map(key => ({ key, value: structuredClone(data.get(key)) })), ...(keys.length > page.length ? { next: page.at(-1) } : {}) };
    },
  };
  const server = (directory: string) => {
    let found = servers.get(directory);
    if (!found) servers.set(directory, found = (async () => {
      let handlers: any;
      await registerRpc({
        location: { directory }, storage, session: { async get() { return { agent: 'plan', model: { providerID: 'p', id: 'small', variant: 'default' } }; }, instructions: { entry: { async remove() {} } } },
        model: { async list(input: { types?: string[] }) { return { data: input.types?.includes('decision') ? options.deciders ?? DECIDERS : options.models?.[directory] ?? MODELS }; } },
        experimental: { generate: { async decisions(request: unknown) { return options.decisions?.(request) ?? { answers: [], cost: 0 }; } } },
        rpc: { async register(_definition: unknown, given: unknown) { handlers = asClient(given); return { async dispose() {} }; } },
      } as never, { fetcher: options.fetcher ?? (async () => { throw new Error('no network in tests'); }) as typeof fetch, now: () => now, left });
      return handlers;
    })());
    return found;
  };
  /** What OpenCode answers while a folder's plugins are not loaded, or when none of them has the call (2.6.4 and 2.6.7). */
  const unavailable = { ok: false, status: 400, json: { _tag: 'RpcError', type: 'rpc.unavailable', message: `RPC is unavailable: ${RelayRpc.id}` }, text: '' };
  const sent: Sent[] = [], held = new Map<string, (() => void)[]>(), broken = new Map<string, object>((options.away ?? []).map(method => [method, unavailable])), asleep = new Map<string, { takes: number; till?: number }>();
  const RpcAsync = async (id: string, method: string, input: unknown = {}, to: { directory?: string; server?: string } = {}) => {
    assert.equal(id, RelayRpc.id);
    const declared = (RelayRpc.methods as Record<string, { input: unknown; output: unknown }>)[method], given = JSON.parse(JSON.stringify(input));
    assert.deepEqual(fits(declared!.input, given, 'input'), [], `what the panel sends to ${method} fits the contract`);
    assert.ok(to.directory, `${method} names the project folder`);
    sent.push({ method, input: given, directory: to.directory!, server: to.server });
    running++;
    try {
      const wrong = broken.get(method);
      if (wrong) return wrong;
      const late = asleep.get(to.directory!);
      if (late) { late.till ??= now + late.takes; if (now < late.till) return unavailable; asleep.delete(to.directory!); }
      let answer: object;
      try {
        const output = await (await server(to.directory!))[method](given);
        assert.deepEqual(fits(declared!.output, output), []);
        answer = { ok: true, status: 200, json: JSON.parse(JSON.stringify({ output })), text: '' };
      } catch (error) { if (!(error instanceof HostError)) throw error; answer = { ok: false, status: 422, json: { type: error.type, message: error.message }, text: '' }; }
      const gate = held.get(method);
      if (gate) { running--; await new Promise<void>(open => gate.push(open)); running++; }
      return answer;
    } finally { running--; }
  };

  // ---- the window ----
  const events: { name: string; server: string | undefined; signal: Signal }[] = [], routedChanged = new Signal(), sessionChanged = new Signal();
  const panels = new Map<string, any>(), commands = new Map<string, any>(), states = new Map<string, Map<string, string>>(), memos = new Map<string, { version: unknown; node: Node | null }>();
  let pill: any = null, focus: string | null = null;
  const toasts: string[] = [], dialogs: Record<string, any>[] = [], replies: (string | null)[] = [];
  const statesOf = (chat: string) => { let found = states.get(chat); if (!found) states.set(chat, found = new Map()); return found; };
  const propsOf = () => ({ sessionId: routed!.id, directory: routed!.directory, active: true, placement: 'side', width: 435, height: 900 });
  const OpenPanel = (id: string) => {
    const mine = statesOf(routed!.id); assert.ok(panels.has(id), `a panel ${id}`);
    if (mine.get(id) === 'visible') return;
    for (const other of mine.keys()) if (mine.get(other) === 'visible') mine.set(other, 'listed');
    mine.set(id, 'visible'); panels.get(id).onFocus?.(propsOf());
  };
  const ClosePanel = (id: string) => { statesOf(routed!.id).set(id, 'closed'); panels.get(id).onClose?.(propsOf()); };
  const toast = (kind: string) => (title: string, text = '') => { toasts.push(`${kind}: ${title}: ${text}`); };
  const services = {
    Server: { RpcAsync, OnEvent: (name: string, to: { server?: string } = {}) => {
      if (options.from && to.server && to.server !== options.from) throw new Error('Remote plugin cannot subscribe to events from another server');
      const signal = new Signal(); events.push({ name, server: to.server ?? options.from, signal }); return signal;
    }, Connected: new Signal() },
    Sessions: { Get: (id: string) => chats.get(id) ?? null, Routed: () => routed, RoutedChanged: routedChanged, Changed: sessionChanged },
    Layout: { OpenPanel, ClosePanel, TogglePanel: (id: string) => statesOf(routed!.id).get(id) === 'visible' ? ClosePanel(id) : OpenPanel(id), PanelState: (id: string, chat?: string) => statesOf(chat ?? routed!.id).get(id) ?? 'closed', Focus: (key: string) => { focus = key; } },
    Dialog: { PromptAsync: async (spec: Record<string, any>) => { dialogs.push(spec); return replies.shift() ?? null; } },
    Toast: { Info: toast('info'), Success: toast('success'), Error: toast('error') },
    System: { Now: () => now, UtcOffset: () => offset },
    I18n: { Date: (ms: number, style: string) => {
      const at = new Date(ms + offset * 1000).toISOString(), day = `${at.slice(5, 7)}-${at.slice(8, 10)}`;
      const styles: Record<string, string> = { time: at.slice(11, 16), monthDay: day, monthDayTime: `${day} ${at.slice(11, 16)}`, monthDayYear: at.slice(0, 10) };
      assert.ok(styles[style], `a date style this stand-in knows: ${style}`); return styles[style]!;
    } },
  };
  const ctx = {
    services, CreateSignal: () => new Signal(), CreateEditor: (initial?: string) => new Editor(initial, work => { soon.push(work); }),
    AddPanel: (spec: any) => { panels.set(spec.id, spec); }, AddCommand: (spec: any) => { commands.set(spec.id, spec); }, AddComposerPill: (spec: any) => { pill = spec; },
  };
  const module = { exports: {} as any };
  const inside = vm.createContext({
    module, exports: module.exports, console, require: (name: string) => name === '@opencode/ui' ? widgets : { contract: '1.22', defineWindow: (setup: unknown) => ({ setup }) },
    setTimeout: (work: () => unknown, ms = 0) => timer(work, ms, null), clearTimeout: stop, setInterval: (work: () => unknown, ms = 0) => timer(work, ms, ms), clearInterval: stop,
    task: { defer: (work: (...args: any[]) => unknown, ...args: any[]) => { soon.push(() => work(...args)); }, delay: (seconds: number, work: (...args: any[]) => unknown, ...args: any[]) => timer(() => work(...args), seconds * 1000, null), wait: (seconds = 0) => new Promise<void>(done => { if (seconds) timer(done, seconds * 1000, null); else soon.push(done); }) },
  });
  vm.runInContext(`delete globalThis.Intl;
    for (const name of ['getTimezoneOffset', 'getFullYear', 'getMonth', 'getDate', 'getDay', 'getHours', 'getMinutes', 'toLocaleString', 'toLocaleDateString', 'toLocaleTimeString', 'toDateString', 'toString']) Date.prototype[name] = () => { throw new Error('Date.' + name + ' is local time, and the engine has none'); };
    for (const kind of [Number, BigInt]) kind.prototype.toLocaleString = () => { throw new Error('toLocaleString needs Intl'); };`, inside);
  vm.runInContext(await bundle, inside, { filename: 'init.js' });
  module.exports.setup(ctx);
  await settle();

  /** Draws a panel as the app does: a part whose version did not change is not built again. */
  const draw = (id: string): Node => {
    const keys = new Set<string>();
    const view = { dark, reducedMotion: false, Handler: (work: unknown) => work, Memo: (key: string, version: unknown, build: () => Node | null) => {
      assert.ok(!keys.has(key), `one memo ${key} a drawing`); keys.add(key);
      const kept = memos.get(`${id}/${key}`); if (kept && kept.version === version) return kept.node;
      const node = build(); memos.set(`${id}/${key}`, { version, node }); return node;
    } };
    const node = panels.get(id).render(view, propsOf()) as Node;
    for (const item of all(node)) { const named = item.children.flatMap(child => child.props.key ? [child.props.key] : []); assert.equal(new Set(named).size, named.length, `keys of neighbours differ: ${named.join(', ')}`); }
    // The app draws a field as it was when the panel built it, so a cursor or a selection that the memo's version leaves out stands still on the screen (2.6.7).
    for (const item of all(node)) if (item.type === 'field') assert.deepEqual(Array.from(item.props.drawn), item.props.editor.look(), `${nameOf(item)}: drawn with its text, its cursor and its selection`);
    for (const item of all(node)) if (item.type === 'select') assert.ok(item.props.options.some((option: { value: string }) => option.value === item.props.value), `${nameOf(item)}: what is chosen is one of its options, else the app shows an empty list`);
    // The app looks a list's button up in the whole window by its key alone, to open the list beside it and to give the keyboard back.
    const lists = all(node).flatMap(item => item.type === 'select' ? [String(item.props.key)] : []);
    assert.equal(new Set(lists).size, lists.length, `every list has a key of its own: ${lists.join(', ')}`);
    for (const key of lists) assert.match(key, /^relay-/, 'a key that no other part of the window has');
    return node;
  };
  const shown = () => [...panels.keys()].find(id => statesOf(routed!.id).get(id) === 'visible') ?? assert.fail('a panel is open');
  const find = (kind: string, name: string | RegExp, fit: (node: Node) => boolean): Node => {
    const nodes = all(draw(shown())).filter(fit), found = nodes.filter(node => typeof name === 'string' ? nameOf(node) === name : name.test(nameOf(node)));
    assert.equal(found.length, 1, `one ${kind} ${name}, among: ${nodes.map(nameOf).join(' | ')}`); return found[0]!;
  };
  const field = (name: string) => find('field', name, node => node.type === 'field').props.editor as Editor;
  const app = {
    sent, toasts, dialogs, data, storage, settle, find,
    tree: () => draw(shown()), texts: () => texts(draw(shown())),
    sees: (what: string | RegExp) => texts(draw(shown())).some(text => typeof what === 'string' ? text.includes(what) : what.test(text)),
    /** Every sentence behind a tooltip on the open panel. */
    tips: () => all(draw(shown())).flatMap(node => node.props.help ? [node.props.help as string] : []),
    names: (kind: 'button' | 'select' | 'field') => all(draw(shown())).filter(node => kind === 'button' ? !!node.props.onPress : node.type === kind).map(nameOf),
    can: (name: string | RegExp) => !find('button', name, node => !!node.props.onPress).props.disabled,
    async press(name: string | RegExp) { const node = find('button', name, item => !!item.props.onPress); assert.ok(!node.props.disabled, `${name} can be pressed`); void node.props.onPress({ kind: 'press' }); await settle(); },
    options: (name: string) => Array.from<{ label?: string; value: string }, string>(find('select', name, node => node.type === 'select').props.options, option => option.label ?? option.value),
    async pick(name: string, label: string) {
      const node = find('select', name, item => item.type === 'select'), option = node.props.options.find((item: { label?: string; value: string }) => (item.label ?? item.value) === label);
      assert.ok(option && !node.props.disabled, `${label} can be picked in ${name}`); void node.props.onChange({ kind: 'change', value: option.value }); await settle();
    },
    value: (name: string) => field(name).Text(),
    /** The control that the panel last gave the keyboard to, when it is still there. */
    focused: () => { const node = all(draw(shown())).find(item => item.props.key === focus); return node ? nameOf(node) : null; },
    /** Types in a field and stays in it. */
    async type(name: string, text: string) { const editor = field(name); editor.Focus(); editor.SetText(text); await settle(); },
    async leave(name: string) { field(name).Blur(); await settle(); },
    /** Moves the text cursor in a field, or selects a part of its text. */
    async select(name: string, from: number, to = from) { field(name).SetSelectionUtf16(from, to); await settle(); },
    async enter(name: string) { const node = find('field', name, item => item.type === 'field'); void node.props.onSubmit?.({ kind: 'submit', text: node.props.editor.Text() }); node.props.editor.Submitted.Fire(node.props.editor.Text()); await settle(); },
    async key(name: string, key: string) {
      const node = find('field', name, item => item.type === 'field'); if (node.props.keys?.includes(key)) node.props.editor.KeyPressed.Fire(key);
      else for (const frame of all(draw(shown())).filter(item => item.props.keys?.includes(key) && all(item).includes(node))) void frame.props.onKey({ kind: 'key', keyName: key });
      await settle();
    },
    async run(command: string) { assert.equal(commands.get(command).requiresSession, true); void commands.get(command).run(); await settle(); },
    commands: () => [...commands.values()].map(item => item.title as string),
    open: async (id: string) => { OpenPanel(id); await settle(); }, state: (id: string) => statesOf(routed!.id).get(id) ?? 'closed',
    /** Shows another chat, with the same side tab open beside it when `panel` names one. */
    async show(chat: string, panel?: string) { routed = chats.get(chat)!; if (panel) statesOf(chat).set(panel, 'visible'); routedChanged.Fire(routed); await settle(); },
    async work(chat: string, busy: boolean) { chats.get(chat)!.busy = busy; sessionChanged.Fire(chats.get(chat)); await settle(); },
    async connection(up: boolean) { services.Server.Connected.Fire(up); await settle(); },
    /** An event of a server: the chat's own, unless `serverId` names another. Who names no server hears that of the chat on the screen. */
    async event(name: string, value: unknown, serverId = routed!.serverId) { for (const item of events) if (item.name === name && (item.server === '*' || serverId === (item.server ?? routed!.serverId))) item.signal.Fire({ type: name, data: value, serverId }); await settle(); },
    pill: () => pill.show(propsOf()) as { label: string; icon?: string; tone?: string; rows: { id: string; label: string; run?: () => void }[] } | null,
    async pressPill(row: string) { pill.show(propsOf()).rows.find((item: { id: string }) => item.id === row).run(); await settle(); },
    light(night: boolean) { dark = night; },
    /** Lets time pass, running each timer when it is due. */
    async pass(ms: number) {
      const end = now + ms;
      for (;;) { const next = timers.filter(item => item.at <= end).sort((a, b) => a.at - b.at)[0]; if (!next) break; now = next.at; if (next.every) next.at += next.every; else stop(next.id); void next.work(); await settle(); }
      now = end;
    },
    /** Holds back the answers to one call. Each `release` gives the panel one of them, the oldest first, or the one at `at`. */
    hold(method: string) { const gate: (() => void)[] = []; held.set(method, gate); return { waiting: () => gate.length, release: async (at = 0) => { gate.splice(at, 1)[0]!(); await settle(); }, end: async () => { held.delete(method); while (gate.length) gate.shift()!(); await settle(); } }; },
    break(method: string, status = 0, error?: string) { broken.set(method, { ok: false, status, text: '', error }); }, mend() { broken.clear(); },
    /** OpenCode has not loaded this folder, or has put it away: the first call for it starts that, and until it is done every call is refused. */
    unload(directory: string, takes: number) { asleep.set(directory, { takes }); },
    asked: (method: string) => sent.filter(item => item.method === method),
    answer(reply: string | null) { replies.push(reply); },
    server,
  };
  return app;
}
export type TestApp = Awaited<ReturnType<typeof openApp>>;
