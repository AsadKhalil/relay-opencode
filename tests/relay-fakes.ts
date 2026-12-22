import { decideWithBackup, type DecisionsRequest, type Rests } from '../src/decider.js';
import type { PriceStep } from '../src/inventory.js';
import type { RelayDeps } from '../src/relay-command.js';
import type { Mode, RelaySettings } from '../src/relay-store.js';

// One fake host for the /relay command and the helper hook. It behaves like the real one where the tests depend on it:
// it keeps the chat's agent and model and changes them on a switch, it reports "no effort" as `default`, a chat that is busy stays busy until its time is up,
// and a send gives back the new message's entry, whose id is the message's id in the chat (seen on 2.3.0, 18 Nov).

type Picked = { choice: string; confidence: number };
export type FakeReply = Picked & { lines?: Partial<Record<Mode, Picked>>; sizes?: Partial<Record<Mode, Picked>> };
type Step = 'get' | 'wait' | 'switchAgent' | 'switchModel' | 'put' | 'remove' | 'prompt' | 'context' | 'models' | 'storageGet' | 'storageSet' | 'storageRemove' | 'storageScan';
export type FakeOptions = {
  /** Default: plan [p/plan], execute [p/exec#high], review [p/review], no lines, decider d/judge. */
  settings?: Partial<RelaySettings>;
  /** Default: agent `plan`, model p/usual. */
  chat?: { agent?: string; model?: { providerID: string; id: string; variant?: string } };
  /** Default: execute at 0.98. `never` does not answer. */
  decision?: FakeReply | Error | 'never' | ((request: DecisionsRequest) => FakeReply);
  /** The decider's time limit in this fake; default 5000. */
  decideMs?: number;
  busyMs?: number; waitMs?: number; sizeMs?: number; readMs?: number;
  /** A file's size by its address; default 2048 bytes. `never` does not answer. */
  sizes?: Record<string, number | null | Error | 'never'>;
  fail?: Partial<Record<Step, Error>>;
  /** Host calls that never answer. */
  hang?: Step[];
  /** The chat models on offer; default `fakeModels`, which list no price. */
  models?: typeof fakeModels;
  /** The chat's messages as `session.context` gives them; default none. `never` does not answer. */
  messages?: unknown[] | 'never';
  /** Storage keys to preload; `never` makes reading that key hang. */
  stored?: Record<string, unknown>;
  /** The chat's parent chat, as `session.get` gives it for a helper's chat; `never` makes `session.get` hang. */
  parentID?: string;
};

const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
export const entry = (id: string, variant: string | null = null, useFor = '') => ({ providerID: 'p', id, variant, useFor });
const listed = (id: string, input: string[], variants: string[], context: number) => ({ providerID: 'p', id, name: id, enabled: true, status: 'active', variants, capabilities: { input, output: ['text'], tools: true }, limit: { context, output: 1000 }, cost: { inputPerMillion: null as string | null, outputPerMillion: null as string | null, cacheReadPerMillion: null as string | null, cacheWritePerMillion: null as string | null, tiered: false, steps: [] as PriceStep[] } });
/** The chat models on offer: all take text; `p/eyes` also takes pictures; `p/small` has a context window of 1,000 tokens. */
export const fakeModels = [listed('plan', ['text'], [], 100_000), listed('exec', ['text'], ['high'], 100_000), listed('review', ['text'], [], 100_000), listed('usual', ['text'], [], 100_000), listed('eyes', ['text', 'image'], [], 100_000), listed('small', ['text'], [], 1000)];

export function fakeRelay(options: FakeOptions = {}) {
  const calls: { name: string; input: unknown }[] = [], data = new Map<string, unknown>(), rests: Rests = new Map(), notices: [chat: string, message: string][] = [];
  const settings: RelaySettings = { revision: 1, modes: { plan: [entry('plan')], execute: [entry('exec', 'high')], review: [entry('review')] }, decider: { providerID: 'd', id: 'judge', variant: null }, ...options.settings };
  data.set('relay/settings', settings);
  for (const [key, value] of Object.entries(options.stored ?? {})) if (value !== 'never') data.set(key, value);
  const chat: { agent: string; model: { providerID: string; id: string; variant?: string } } = { agent: options.chat?.agent ?? 'plan', model: options.chat?.model ?? { providerID: 'p', id: 'usual', variant: 'default' } };
  const idleAt = Date.now() + (options.busyMs ?? 0);
  /** Every call is listed, a failing one included. */
  const step = <T>(name: Step, input: unknown, work: () => T): T => { calls.push({ name, input }); const failure = options.fail?.[name]; if (failure) throw failure; return options.hang?.includes(name) ? new Promise(() => undefined) as T : work(); };
  const decisions = async (request: DecisionsRequest): Promise<unknown> => {
    calls.push({ name: 'decisions', input: request });
    const decision = options.decision ?? { choice: 'execute', confidence: 0.98 };
    if (decision instanceof Error) throw decision;
    if (decision === 'never') return new Promise(() => undefined);
    const reply = typeof decision === 'function' ? decision(request) : decision;
    const choice = (name: string, picked: Picked) => ({ type: 'choice', name, choice: picked.choice, probabilities: [], confidence: picked.confidence });
    return { answers: [choice('mode', reply), ...Object.entries(reply.lines ?? {}).map(([mode, picked]) => choice(`${mode}_line`, picked)), ...Object.entries(reply.sizes ?? {}).map(([mode, picked]) => choice(`${mode}_size`, picked))], cost: 0, tokens: { input: 418, output: 38 } };
  };
  const deps: RelayDeps = {
    session: {
      async get(input: { sessionID: string }) { return step('get', input, () => options.parentID === 'never' ? new Promise(() => undefined) : ({ id: input.sessionID, agent: chat.agent, model: { ...chat.model }, ...(options.parentID ? { parentID: options.parentID } : {}) })); },
      async wait(input: unknown) { step('wait', input, () => undefined); const left = idleAt - Date.now(); if (left > 0) await sleep(left); calls.push({ name: 'idle', input }); },
      async switchAgent(input: { agent: string }) { await step('switchAgent', input, () => { chat.agent = input.agent; }); },
      async switchModel(input: { model: { providerID: string; id: string; variant?: string } }) { await step('switchModel', input, () => { chat.model = { variant: 'default', ...input.model }; }); },
      async prompt(input: { sessionID: string; delivery?: string }) { return step('prompt', input, () => ({ id: 'msg-sent', sessionID: input.sessionID, time: { created: Date.now() }, type: 'user', payload: {}, delivery: input.delivery ?? 'steer' })); },
      async context(input: unknown) { return step('context', input, () => options.messages === 'never' ? new Promise(() => undefined) : structuredClone(options.messages ?? [])); },
      instructions: { entry: { async put(input: unknown) { await step('put', input, () => undefined); }, async remove(input: unknown) { await step('remove', input, () => undefined); } } },
    } as never,
    store: {
      async get(key: string) { return step('storageGet', key, () => options.stored?.[key] === 'never' ? new Promise(() => undefined) : structuredClone(data.get(key))); },
      async set(key: string, value: unknown) { await step('storageSet', key, () => { data.set(key, structuredClone(value)); }); },
      // Plugin storage also removes and scans keys in order (2.3): the usage records use both.
      async remove(key: string) { await step('storageRemove', key, () => { data.delete(key); }); },
      async scan(input: { prefix: string; after?: string; limit?: number }) {
        return step('storageScan', input, () => {
          const keys = [...data.keys()].filter(key => key.startsWith(input.prefix) && (input.after === undefined || key > input.after)).sort(), page = keys.slice(0, input.limit ?? 100);
          return { entries: page.map(key => ({ key, value: structuredClone(data.get(key)) })), ...(keys.length > page.length ? { next: page.at(-1) } : {}) };
        });
      },
    } as RelayDeps['store'],
    chatModels: async () => step('models', undefined, () => options.models ?? fakeModels),
    decide: (decider, input, backup = null) => decideWithBackup({ decisions }, decider, backup, input, options.decideMs, rests),
    fileSize: async uri => {
      calls.push({ name: 'size', input: uri });
      const size = options.sizes?.[uri];
      if (size instanceof Error) throw size;
      return size === 'never' ? new Promise<number | null>(() => undefined) : size === undefined ? 2048 : size;
    },
    notify: (sessionID, message) => { notices.push([sessionID, message]); },
    left: new Map(),
    waitMs: options.waitMs, sizeMs: options.sizeMs, readMs: options.readMs,
  };
  return { deps, calls, data, chat, notices };
}
