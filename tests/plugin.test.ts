import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import plugin from '../src/index.js';

/** A host that keeps what the plugin adds as commands. The host runs the callback again whenever it rebuilds its commands, so the fake runs it twice. */
function commandHost(records: Map<string, unknown>, options: { rpcFails?: boolean; messages?: unknown[]; silent?: boolean; emitFails?: 'throws' | 'rejects'; chat?: object } = {}) {
  const added: any[] = [], emitted: unknown[] = [], prompts: unknown[] = [], hooks: { name: string; handler: (event: any) => Promise<void> }[] = [], asked: any[] = [], calls: { handlers?: any } = {}; let disposed = 0;
  const sessionHooks: { name: string; handler: (event: any) => Promise<void>; disposed: boolean }[] = [];
  const ctx = {
    location: { directory: '/project' },
    storage: { async get(key: string) { return records.get(key); }, async set(key: string, value: unknown) { records.set(key, value); } },
    command: { async transform(callback: (editor: { add(definition: unknown): void }) => void) { for (const list of [[], added]) callback({ add(definition) { list.push(definition); } }); return { async dispose() { disposed++; } }; } },
    tool: { async hook(name: string, handler: (event: any) => Promise<void>) { hooks.push({ name, handler }); return { async dispose() { disposed++; } }; } },
    rpc: { async register(_definition: unknown, handlers: unknown) { calls.handlers = handlers; if (options.rpcFails) throw new Error('RPC failed'); return { events: { emit(...args: unknown[]) { emitted.push(args); if (options.emitFails === 'throws') throw new Error('no stream'); return options.emitFails ? Promise.reject(new Error('no stream')) : Promise.resolve(); } }, async dispose() { disposed++; } }; } },
    model: { async list() { return { data: [{ providerID: 'p', id: 'm', name: 'M', enabled: true, status: 'active', variants: [], capabilities: { input: ['text'], output: ['text'], tools: true }, limit: { context: 100, output: 10 } }] }; } },
    experimental: { generate: { async decisions(request: unknown) { asked.push(request); if (options.silent) return new Promise(() => {}); return { answers: [{ type: 'choice', name: 'mode', choice: 'review', probabilities: [], confidence: 0.95 }], cost: 0 }; } } },
    session: {
      async get() { return options.chat ?? {}; },
      async prompt(input: unknown) { prompts.push(input); },
      async context() { return options.messages ?? []; },
      async hook(name: string, handler: (event: any) => Promise<void>) { const entry = { name, handler, disposed: false }; sessionHooks.push(entry); return { async dispose() { entry.disposed = true; } }; },
    },
  };
  return { ctx, added, emitted, prompts, hooks, asked, sessionHooks, calls, disposed: () => disposed };
}

test('registers /relay, the helper hook, the switch hook, the idle hook and the panel calls once, and disposes them', async () => {
  const host = commandHost(new Map());
  const cleanup = await plugin.setup(host.ctx as never);
  assert.deepEqual(host.added.map(command => [command.name, typeof command.description, typeof command.execute]), [['relay', 'string', 'function']]);
  assert.deepEqual(host.hooks.map(hook => hook.name), ['execute.before']);
  assert.deepEqual(host.sessionHooks.map(hook => hook.name).sort(), ['compaction', 'experimental.idle', 'prompt'], 'one prompt hook for the switch, one idle hook for what a reply took and its usage records, and one before a summary');
  await cleanup?.();
  assert.equal(host.disposed(), 3, 'the command, the helper hook and the panel calls');
  assert.equal(host.sessionHooks.every(hook => hook.disposed), true);
});

test('when the panel calls cannot be registered, start-up fails and leaves no command or hook behind', async () => {
  const host = commandHost(new Map(), { rpcFails: true });
  await assert.rejects(async () => plugin.setup(host.ctx as never), /RPC failed/);
  assert.equal(host.disposed(), 2, 'the command and the helper hook are removed');
  assert.equal(host.sessionHooks.length > 0 && host.sessionHooks.every(hook => hook.disposed), true, 'the session hooks that were added are removed');
});

test('the idle hook as registered reads what the reply took from the chat and keeps it with the record', async () => {
  const messages: Record<string, unknown>[] = [{ id: 'm2', type: 'user', time: { created: 1000 } }, { id: 'a1', type: 'assistant', time: { created: 1020, firstToken: 1500, completed: 2000 }, model: { providerID: 'p', id: 'm' }, tokens: { input: 900, output: 20, reasoning: 0, cache: { read: 100, write: 50 } }, cost: 0.003 }];
  const records = new Map<string, unknown>([['relay/settings', { revision: 1, modes: { plan: [], execute: [], review: [{ providerID: 'p', id: 'm', variant: null, useFor: '' }] }, decider: { providerID: 'd', id: 'judge', variant: null } }], ['relay/on/ses-b', true]]), host = commandHost(records, { messages });
  await plugin.setup(host.ctx as never);
  await host.sessionHooks.find(hook => hook.name === 'prompt')!.handler({ sessionID: 'ses-b', messageID: 'm2', delivery: 'steer', prompt: { text: 'Check the diff for mistakes.' } });
  await new Promise(done => setTimeout(done, 20));   // the record is written after the hook returns
  await host.sessionHooks.find(hook => hook.name === 'experimental.idle')!.handler({ sessionID: 'ses-b', background: [] });
  const total = { input: 900, output: 20, reasoning: 0, cacheRead: 100, cacheWrite: 50, costUsd: '0.003' }, prices = { inputPerMillion: null, outputPerMillion: null, cacheReadPerMillion: null, cacheWritePerMillion: null };
  assert.deepEqual((records.get('relay/decisions') as any[]).map(item => [item.messageID, item.reply]), [['m2', { requests: 1, fresh: 950, cached: 100, costUsd: '0.003', seconds: 0.5, model: 'p/m', total, prices, pricesFrom: null }]], "with the prices the host's model list gives, none here");
  assert.equal(host.asked.length, 1, 'the one decider request; reading the reply asks no model');
  // With Artificial Analysis's list stored (fetched for the panel with the owner's key), a model OpenCode lists no price for is priced from it.
  const api = { inputPerMillion: '2', outputPerMillion: '10', cacheReadPerMillion: '0.1', cacheWritePerMillion: '2.5' };
  records.set('relay/aa-models', { fetchedAt: '2026-11-19T00:00:00.000Z', models: [{ slug: 'm', name: 'M', creator: 'P', released: null, index: 30, prices: api }] });
  await host.sessionHooks.find(hook => hook.name === 'prompt')!.handler({ sessionID: 'ses-b', messageID: 'm3', delivery: 'steer', prompt: { text: 'Check it again.' } });
  await new Promise(done => setTimeout(done, 20));
  messages.push({ id: 'm3', type: 'user', time: { created: 3000 } }, { ...messages[1], id: 'a2', time: { created: 3020, firstToken: 3500, completed: 4000 } });
  await host.sessionHooks.find(hook => hook.name === 'experimental.idle')!.handler({ sessionID: 'ses-b', background: [] });
  const second = (records.get('relay/decisions') as any[]).find(item => item.messageID === 'm3');
  assert.deepEqual([second.reply.prices, second.reply.pricesFrom], [api, 'artificial-analysis']);
});

test('the switch hook as registered places a message in a chat whose switch is on, and leaves other chats alone', async () => {
  const records = new Map<string, unknown>([['relay/settings', { revision: 1, modes: { plan: [], execute: [], review: [{ providerID: 'p', id: 'm', variant: null, useFor: '' }] }, decider: { providerID: 'd', id: 'judge', variant: null } }], ['relay/on/ses-b', true]]), host = commandHost(records);
  await plugin.setup(host.ctx as never);
  const prompt = host.sessionHooks.find(hook => hook.name === 'prompt')!;
  await prompt.handler({ sessionID: 'ses-c', messageID: 'm1', delivery: 'steer', prompt: { text: 'Check the diff for mistakes.' } });
  assert.equal(host.asked.length, 0, 'switch off: no decider request');
  await prompt.handler({ sessionID: 'ses-b', messageID: 'm2', delivery: 'steer', prompt: { text: 'Check the diff for mistakes.' } });
  assert.equal(host.asked.length, 1);
  await new Promise(done => setTimeout(done, 20));   // the record is written after the hook returns
  assert.deepEqual((records.get('relay/decisions') as any[]).map(item => [item.kind, item.sessionID, item.mode]), [['chat', 'ses-b', 'review']]);
  assert.deepEqual(host.prompts, [], 'the hook never sends');
});

test('what a decision cost is recorded also when OpenCode gives only its tokens, through the hook as registered; $0 for both can mean not listed', async () => {
  const records = new Map<string, unknown>([['relay/settings', { revision: 1, modes: { plan: [], execute: [], review: [{ providerID: 'p', id: 'm', variant: null, useFor: '' }] }, decider: { providerID: 'd', id: 'judge', variant: null } }], ['relay/on/ses-b', true]]), host = commandHost(records);
  const chat = (await host.ctx.model.list()).data[0], judge = { ...chat, providerID: 'd', id: 'judge', cost: [{ input: 0.24, output: 0, cache: { read: 0.24, write: 0 } }] };
  Object.assign(host.ctx.model, { list: async (input: { types?: string[] }) => ({ data: input.types?.includes('decision') ? [judge] : [chat] }) });
  Object.assign(host.ctx.experimental.generate, { decisions: async () => ({ answers: [{ type: 'choice', name: 'mode', choice: 'review', probabilities: [], confidence: 0.95 }], tokens: { input: 742, output: 0 } }) });
  await plugin.setup(host.ctx as never);
  await host.sessionHooks.find(hook => hook.name === 'prompt')!.handler({ sessionID: 'ses-b', messageID: 'm2', delivery: 'steer', prompt: { text: 'Check the diff for mistakes.' } });
  await new Promise(done => setTimeout(done, 20));   // the record is written after the hook returns
  assert.deepEqual((records.get('relay/decisions') as any[]).map(item => [item.mode, item.costUsd]), [['review', '0.00017808']]);
  judge.cost = [{ input: 0, output: 0, cache: { read: 0, write: 0 } }];
  await host.sessionHooks.find(hook => hook.name === 'prompt')!.handler({ sessionID: 'ses-b', messageID: 'm3', delivery: 'steer', prompt: { text: 'Check the tests for mistakes.' } });
  await new Promise(done => setTimeout(done, 20));
  Object.assign(judge, { name: 'Judge Free' });
  await host.sessionHooks.find(hook => hook.name === 'prompt')!.handler({ sessionID: 'ses-b', messageID: 'm4', delivery: 'steer', prompt: { text: 'Check the docs for mistakes.' } });
  await new Promise(done => setTimeout(done, 20));
  assert.deepEqual((records.get('relay/decisions') as any[]).map(item => [item.messageID, item.costUsd]), [['m2', '0.00017808'], ['m3', null], ['m4', '0']], 'free by its name is $0');
});

test('a decider that ran out of time is not waited for again by the next message, through the hook as registered', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const records = new Map<string, unknown>([['relay/settings', { revision: 1, modes: { plan: [], execute: [], review: [{ providerID: 'p', id: 'm', variant: null, useFor: '' }] }, decider: { providerID: 'd', id: 'judge', variant: null } }], ['relay/on/ses-b', true]]), host = commandHost(records, { silent: true });
  await plugin.setup(host.ctx as never);
  const send = (messageID: string) => host.sessionHooks.find(hook => hook.name === 'prompt')!.handler({ sessionID: 'ses-b', messageID, delivery: 'steer', prompt: { text: 'Check the diff for mistakes.' } });
  const first = send('m1');
  while (!host.asked.length) await new Promise(done => setImmediate(done));
  t.mock.timers.tick(5000);
  await first;
  await send('m2');   // no time passes here, so this would hang if the decider were asked
  assert.equal(host.asked.length, 1);
});

test('a notice goes out as an event of the plugin, and one that cannot be sent never fails the message', async () => {
  for (const emitFails of [undefined, 'throws', 'rejects'] as const) {
    const host = commandHost(new Map<string, unknown>([['relay/on/ses-b', true]]), { emitFails });
    await plugin.setup(host.ctx as never);
    await host.sessionHooks.find(hook => hook.name === 'prompt')!.handler({ sessionID: 'ses-b', messageID: 'm1', delivery: 'steer', prompt: { text: 'Check the diff for mistakes.' } });
    await new Promise(done => setImmediate(done));   // a rejection nobody handles would fail this test
    assert.deepEqual(host.emitted, [['notice', { sessionID: 'ses-b', message: 'Relay did not place this message: no decider chosen.' }]]);
  }
});

test("a pick that the terminal part reports reaches the hook, which turns Relay off in that chat", async () => {
  // The second time OpenCode sets the plugin up again before the pick, as it does after about an hour without use: Relay then remembers no chat.
  for (const again of [false, true]) {
    const chat = { agent: 'build', model: { providerID: 'p', id: 'm' } }, records = new Map<string, unknown>([['relay/on/ses-b', true]]); let host = commandHost(records, { chat });
    await plugin.setup(host.ctx as never);
    const message = () => host.sessionHooks.find(hook => hook.name === 'prompt')!.handler({ sessionID: 'ses-b', messageID: 'm1', delivery: 'steer', prompt: { text: 'Check the diff for mistakes.' } });
    await message();
    if (again) { host = commandHost(records, { chat }); await plugin.setup(host.ctx as never); }
    await host.calls.handlers.pickedModel({ sessionID: 'ses-b', model: { providerID: 'p', id: 'other', variant: null } }, {});
    chat.model = { providerID: 'p', id: 'other' };
    await message();
    assert.notEqual(records.get('relay/on/ses-b'), true, `set up again: ${again}`);
    assert.match((host.emitted.at(-1) as [string, { message: string }])[1].message, /^You picked the model yourself, so Relay is off in this chat\./);
  }
});

test('the helper hook as registered asks the host\'s decision call and gives a checking helper the Review model', async () => {
  const records = new Map<string, unknown>([['relay/settings', { revision: 1, modes: { plan: [], execute: [], review: [{ providerID: 'p', id: 'm', variant: null, useFor: '' }] }, decider: { providerID: 'd', id: 'judge', variant: null } }]]), host = commandHost(records);
  await plugin.setup(host.ctx as never);
  const event = { tool: 'subagent', sessionID: 'ses-b', input: { agent: 'general', prompt: 'Check the diff for mistakes.' } as { agent: string; prompt: string; model?: string } };
  await host.hooks[0].handler(event);
  assert.equal(event.input.model, 'p/m');
  assert.deepEqual(host.asked.map(request => request.model), [{ providerID: 'd', id: 'judge' }]);
  assert.deepEqual((records.get('relay/decisions') as any[]).map(item => [item.kind, item.sessionID, item.mode, item.model]), [['helper', 'ses-b', 'review', 'p/m']]);
});

test('/relay as registered sends the message once, marked as placed, and records it', async () => {
  const records = new Map<string, unknown>(), host = commandHost(records);
  await plugin.setup(host.ctx as never);
  await host.added[0].execute({ sessionID: 'ses-b', prompt: { text: 'hi' }, delivery: 'queue' });
  assert.deepEqual(host.prompts, [{ text: 'hi', sessionID: 'ses-b', delivery: 'queue', metadata: { relay: 'sent' } }]);
  assert.deepEqual((records.get('relay/decisions') as any[]).map(item => [item.kind, item.sessionID, item.mode, item.note]), [['chat', 'ses-b', null, 'no decider chosen']]);
});

test('the plugin id, the RPC id and the package name are one name: relay-opencode', async () => {
  // OpenCode keeps each plugin's saved settings under its id, so a new name loses everyone's settings (the rename from feature-pilot did, 17 Nov 2026).
  const { RelayRpc } = await import('../src/contract.js'), { default: tui } = await import('../src/tui.js');
  const { name } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { name: string };
  assert.deepEqual([plugin.id, RelayRpc.id, tui.id, name], ['relay-opencode', 'relay-opencode', 'relay-opencode', 'relay-opencode'], 'the terminal part too');
});

test('the version the panel shows is the package version', async () => {
  const { RELAY_VERSION } = await import('../src/relay-view.js');
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  assert.equal(RELAY_VERSION, version, 'change RELAY_VERSION in src/relay-view.ts with every version (CONTRIBUTING.md)');
});
