import { test } from 'node:test';
import assert from 'node:assert/strict';
import tui from '../src/tui.js';
import { usageText } from '../src/relay-view.js';

/** A terminal app with just what Relay's terminal part uses: the location, the RPC client and its events, the keymap, the chat on the screen, a dialog and a toast. */
function terminal(answer: (options: unknown) => Promise<unknown>, location: { directory: string } | null = { directory: '/repo' }) {
  const handlers = new Map<string, (event: unknown) => void>(), route: { current: { type: string; sessionID?: string } } = { current: { type: 'session', sessionID: 'ses-1' } };
  const layers: { mode?: string; commands: { id: string; title: string; palette?: true; slash?: { name: string }; run: () => void | Promise<void> }[] }[] = [];
  const alerts: unknown[] = [], toasts: unknown[] = [], asked: unknown[] = [];
  const ctx = {
    location: location ?? undefined, data: { location: { default: () => ({ directory: '/home' }) } },
    client: { rpc: (definition: { id: string }) => ({ events: { on: (name: string, handler: (event: unknown) => void) => { handlers.set(name, handler); return () => { handlers.delete(name); }; } }, getRelayUsage: async (input: unknown, options: unknown) => { asked.push({ id: definition.id, input, options }); return answer(options); } }) },
    keymap: { layer: (factory: () => (typeof layers)[number]) => { layers.push(factory()); } },
    ui: { dialog: { alert: async (options: unknown) => { alerts.push(options); } }, toast: { show: (options: unknown) => { toasts.push(options); } }, router: { current: () => route.current } },
  };
  return { ctx, layers, alerts, toasts, asked, handlers, route };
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

test('/relay-stats asks for the default folder when none is open, and a failing call shows an error toast and never throws', async () => {
  const app = terminal(async () => { throw new Error('RPC call failed'); }, null);
  await tui.setup(app.ctx as never);
  await assert.doesNotReject(async () => app.layers[0].commands[0].run());
  assert.deepEqual(app.asked, [{ id: 'relay-opencode', input: {}, options: { location: { directory: '/home' } } }]);
  assert.deepEqual([app.alerts, app.toasts], [[], [{ variant: 'error', title: 'Relay', message: 'Relay could not read its usage: RPC call failed' }]]);
});
