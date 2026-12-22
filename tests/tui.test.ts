import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import tui from '../src/tui.js';
import { usageText } from '../src/relay-view.js';

/** A terminal app with just what Relay's terminal part uses: the location, the RPC client and its events, the keymap, the chat on the screen, a dialog and a toast. */
function terminal(answer: (options: unknown) => Promise<unknown>, location: { directory: string } | null = { directory: '/repo' }) {
  const handlers = new Map<string, (event: unknown) => void>(), route: { current: { type: string; sessionID?: string } } = { current: { type: 'session', sessionID: 'ses-1' } };
  const layers: { mode?: string; commands: { id: string; title: string; palette?: true; slash?: { name: string }; run: () => void | Promise<void> }[] }[] = [];
  const alerts: unknown[] = [], toasts: unknown[] = [], asked: unknown[] = [], picks: unknown[] = [];
  // The message box's model as the app gives it, and the chats as its data holds them: no variant, or `default`, is the model's default effort.
  const box: { current?: { providerID: string; modelID: string; variant?: string } } = {}, chats = new Map<string, { agent?: string; model?: { providerID: string; id: string; variant?: string }; location: { directory: string } }>();
  const ctx = {
    location: location ?? undefined, data: { location: { default: () => ({ directory: '/home' }) }, session: { get: (id: string) => chats.get(id) } },
    client: { rpc: (definition: { id: string }) => ({ events: { on: (name: string, handler: (event: unknown) => void) => { handlers.set(name, handler); return () => { handlers.delete(name); }; } }, pickedModel: async (input: unknown, options: unknown) => { picks.push({ input, options }); return answer(options); }, getRelayUsage: async (input: unknown, options: unknown) => { asked.push({ id: definition.id, input, options }); return answer(options); } }) },
    keymap: { layer: (factory: () => (typeof layers)[number]) => { layers.push(factory()); } },
    ui: { dialog: { alert: async (options: unknown) => { alerts.push(options); } }, toast: { show: (options: unknown) => { toasts.push(options); } }, router: { current: () => route.current }, model: { current: () => box.current } },
  };
  return { ctx, layers, alerts, toasts, asked, handlers, route, box, chats, picks };
}

test('the terminal part adds /relay-stats, which shows usage by model in a dialog', async () => {
  const view = { directory: '/repo', since: null, rows: [], credit: null }, app = terminal(async () => view);
  await tui.setup(app.ctx as never);
  const [command] = app.layers[0].commands;
  assert.deepEqual([tui.id, command.id, command.title, command.palette, command.slash], ['relay-opencode', 'relay-opencode.stats', 'Relay: usage by model', true, { name: 'relay-stats' }]);
  await command.run();
  assert.deepEqual(app.asked, [{ id: 'relay-opencode', input: {}, options: { location: { directory: '/repo' } } }]);
  assert.deepEqual([app.alerts, app.toasts], [[{ title: 'Relay: usage by model', message: usageText(view) }], []]);
});

// 22 Dec 2026: the command was registered and never showed, in 2.3.0 and 2.5.1: a layer belongs to the app's `base` input mode unless it says otherwise.
test('/relay-stats belongs to every input mode, so that the message box can reach it', async () => {
  const app = terminal(async () => ({}));
  await tui.setup(app.ctx as never);
  assert.equal(app.layers[0].mode, 'global');
});

test("Relay's notice about the chat on the screen is shown, one about another chat is not, and none after the part is unloaded", async () => {
  const app = terminal(async () => ({})), stop = await tui.setup(app.ctx as never);
  const notice = (sessionID: string) => app.handlers.get('notice')?.({ data: { sessionID, message: 'Relay did not place this message: no decider chosen.' } });
  notice('ses-1');
  assert.deepEqual(app.toasts, [{ variant: 'info', title: 'Relay', message: 'Relay did not place this message: no decider chosen.', duration: 8000 }]);
  notice('ses-2'); app.route.current = { type: 'home' }; notice('ses-1');
  assert.equal(app.toasts.length, 1);
  await stop?.();
  assert.equal(app.handlers.size, 0);
});

// 22 Dec 2026, seen in 2.3.0 and 2.5.1: the message box follows every switch of the chat's model, by Relay or by a command, so a change that leaves
// the box on another model than the chat's is the person's (or shift+tab's, which the server part tells by the agent).
const at = (id: string, variant?: string) => ({ providerID: 'p', modelID: id, ...(variant ? { variant } : {}) });
const chat = (id: string, variant = 'default', agent = 'plan') => ({ agent, model: { providerID: 'p', id, variant }, location: { directory: '/other' } });
/** How often the terminal part looks at the box, and for how many looks after a change of the chat or its agent nothing in the box counts (src/tui.ts). */
const LOOK_MS = 100, CALM = 10;
/** The terminal part running, with the chat on p/plan and the box following it, and a clock that `look` moves by one look. */
async function watched(t: TestContext, answer: () => Promise<unknown> = async () => ({})) {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const app = terminal(answer); app.chats.set('ses-1', chat('plan')); app.box.current = at('plan');
  const stop = await tui.setup(app.ctx as never), look = (times = 1) => { for (let n = 0; n < times; n++) t.mock.timers.tick(LOOK_MS); };
  look(CALM + 3);
  return { ...app, stop, look };
}

test('a model or an effort that a person changes in the message box is told to Relay once, in the folder of that chat', async t => {
  const app = await watched(t);
  app.box.current = at('big'); app.look(5);
  assert.deepEqual(app.picks, [{ input: { sessionID: 'ses-1', model: { providerID: 'p', id: 'big', variant: null } }, options: { location: { directory: '/other' } } }]);
  app.box.current = at('big', 'high'); app.look(5);
  assert.deepEqual(app.picks.slice(1), [{ input: { sessionID: 'ses-1', model: { providerID: 'p', id: 'big', variant: 'high' } }, options: { location: { directory: '/other' } } }]);
});

// 2.3.0 keeps a model for each agent in the box. After shift+tab had left one for Build, Relay's own switch to Build made the box show it, and Relay took that for a pick (22 Dec).
test("a box that changes because the chat or the chat's agent did is no pick, and a second later a pick counts again", async t => {
  const app = await watched(t), pick = { input: { sessionID: 'ses-1', model: { providerID: 'p', id: 'review', variant: null } }, options: { location: { directory: '/other' } } };
  app.chats.set('ses-1', chat('exec', 'high', 'build')); app.box.current = at('big'); app.look(5);           // together with the agent
  app.chats.set('ses-1', chat('plan', 'default', 'plan')); app.look(5); app.box.current = at('eyes'); app.look(5);   // half a second after it
  app.chats.set('ses-2', chat('review')); app.route.current = { type: 'session', sessionID: 'ses-2' }; app.look(5); app.box.current = at('big'); app.look(CALM);   // half a second after another chat opened
  assert.deepEqual(app.picks, []);
  app.route.current = { type: 'session', sessionID: 'ses-1' }; app.look(CALM + 3); app.box.current = at('review'); app.look(3);
  assert.deepEqual(app.picks, [pick]);
});

test('a box that follows the chat, passes through another model, or has no model yet is no pick', async t => {
  const app = await watched(t);
  app.chats.set('ses-1', chat('exec', 'high')); app.box.current = at('exec', 'high'); app.look(3);           // Relay's switch, or a command's
  app.box.current = at('big'); app.look(); app.box.current = at('exec', 'high'); app.look(3);                // for one look only
  app.box.current = undefined; app.look(3); app.box.current = at('big'); app.look(3);                        // no model yet, then the first one
  app.route.current = { type: 'home' }; app.look(CALM + 3); app.box.current = at('exec'); app.look(3);                           // no chat on the screen
  app.route.current = { type: 'session', sessionID: 'ses-3' }; app.look(CALM + 3); app.box.current = at('big'); app.look(3);   // a chat the app has not read yet
  assert.deepEqual(app.picks, []);
});

test('the watch never keeps the terminal app open by itself', async () => {
  const timers = () => process.getActiveResourcesInfo().filter(kind => kind === 'Timeout').length, before = timers();
  const stop = await tui.setup(terminal(async () => ({})).ctx as never), during = timers();
  await stop?.();
  assert.equal(during, before);
});

const settled = () => new Promise(done => setImmediate(done));
// 22 Dec 2026, seen in 2.3.0 and 2.5.1: OpenCode puts a folder away after about an hour without use. The first call loads it again but is refused, and the pick was lost.
test('a pick that is refused is told again each second, ten times at most, and only while the box still shows it', async t => {
  let refused = 2;
  const app = await watched(t, async () => { if (refused-- > 0) throw new Error('RPC is unavailable: relay-opencode'); return {}; }), second = async (times = 1) => { for (let n = 0; n < times; n++) { app.look(10); await settled(); } };
  app.box.current = at('big'); app.look(3); await settled();
  assert.equal(app.picks.length, 1);
  await second(); assert.equal(app.picks.length, 2);
  await second(5); assert.deepEqual(app.picks, Array(3).fill(app.picks[0]));   // the third was taken
  refused = Infinity; app.box.current = at('review'); await second(20);
  assert.equal(app.picks.length, 13);
  app.box.current = at('big'); app.look(3); await settled(); app.box.current = at('plan'); await second(5);   // Relay had placed the message meanwhile, and the box followed
  assert.equal(app.picks.length, 14);
});

test('a failing call or a failing app never throws out of the watch, which ends when the part is unloaded', async t => {
  const app = await watched(t, async () => { throw new Error('RPC call failed'); });
  app.box.current = at('big'); app.look(3);
  await settled();   // a rejection nobody handles would fail this test
  const { get } = app.ctx.data.session; app.ctx.data.session.get = () => { throw new Error('not ready'); };
  app.box.current = at('review'); app.look(3); app.ctx.data.session.get = get;
  await app.stop?.();
  app.box.current = at('exec'); app.look(CALM + 5); await settled();
  assert.equal(app.picks.length, 1);
});

test('/relay-stats asks for the default folder when none is open, and a failing call shows an error toast and never throws', async () => {
  const app = terminal(async () => { throw new Error('RPC call failed'); }, null);
  await tui.setup(app.ctx as never);
  await assert.doesNotReject(async () => app.layers[0].commands[0].run());
  assert.deepEqual(app.asked, [{ id: 'relay-opencode', input: {}, options: { location: { directory: '/home' } } }]);
  assert.deepEqual([app.alerts, app.toasts], [[], [{ variant: 'error', title: 'Relay', message: 'Relay could not read its usage: RPC call failed' }]]);
});
