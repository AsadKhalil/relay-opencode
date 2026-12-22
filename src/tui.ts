import type { Plugin } from '@opencode/plugin/tui';
import { RelayRpc } from './contract.js';
import { hostVariant, modelName, type UsageRow } from './relay-store.js';
import { usageText } from './relay-view.js';
import { describeError } from './router.js';

// Relay's part in OpenCode's terminal app. `/relay-stats` shows, in a dialog, the totals Relay kept of its own messages before the usage tab
// (the tab's "Before this history"). The server part keeps the totals; this only asks for them. The server part's notices (a message that Relay
// did not place) are shown as toasts, since the terminal app has no pill. And it tells the server part when a person picks a model. Only types come from `@opencode/plugin/tui`: its index loads the terminal's Solid runtime, which this does not need.

const TITLE = 'Relay: usage by model';
type UsageView = { since: string | null; rows: UsageRow[]; credit: string | null };

/** Asks Relay for the totals and shows them. It never throws: a failure becomes an error toast. */
async function showUsage(ctx: Plugin.Context): Promise<void> {
  try {
    const location = ctx.location ?? ctx.data.location.default();
    const view = await ctx.client.rpc(RelayRpc).getRelayUsage({}, { location }) as UsageView;
    await ctx.ui.dialog.alert({ title: TITLE, message: usageText(view) });
  } catch (error) {
    ctx.ui.toast.show({ variant: 'error', title: 'Relay', message: `Relay could not read its usage: ${describeError(error, 'no answer')}` });
  }
}

/** How often the message box's model is looked at, and for how many looks after a change of the chat or its agent nothing in the box counts. */
const LOOK_MS = 100, CALM = 10;
/**
 * Tells the server part when a person changes the model or its effort in the message box. The box also follows every switch of the chat's model,
 * by Relay or by a command, so only a model that the chat is not on counts, and only once it has stood for two looks. Nothing counts for a second
 * after another chat was opened or the chat's agent changed: 2.3.0's box then shows a model of its own for that agent. shift+tab changes the box's
 * model too, before the chat's agent; the server part tells that one. Nothing here may throw: an error would land in the terminal app.
 *
 * OpenCode puts a folder away after about an hour without use. The first call loads it again and is refused meanwhile, so a refused pick is told
 * again each second, ten times at most, and only while the box still shows it: a box that moved on is another pick's, or followed Relay.
 */
// shortcut: it looks ten times a second, so a model picked and sent within a fifth of a second is not noticed, and Relay places that message.
function watchPicks(ctx: Plugin.Context): () => void {
  let place = '', calm = CALM, seen = '', stood = '';
  const look = () => {
    const route = ctx.ui.router.current(), box = ctx.ui.model.current(), id = route.type === 'session' ? route.sessionID : '';
    const model = box && { providerID: box.providerID, id: box.modelID, variant: hostVariant(box.variant) }, name = model ? modelName(model) : '';
    const own = id ? ctx.data.session.get(id) : undefined, now = `${id} ${own?.agent}`;
    if (now !== place) { place = now; calm = CALM; }
    if (calm > 0) { calm--; seen = stood = name; return; }
    if (name !== seen) { seen = name; return; }
    if (name === stood) return;
    const before = stood; stood = name;
    if (!before || !model || !own?.model || modelName({ ...own.model, variant: hostVariant(own.model.variant) }) === name) return;
    const tell = async (tries: number): Promise<void> => {
      if (tries === 0 || stood !== name) return;
      try { await ctx.client.rpc(RelayRpc).pickedModel({ sessionID: id, model }, { location: own.location }); } catch { setTimeout(() => void tell(tries - 1), 1000).unref(); }
    };
    void tell(10);
  };
  const timer = setInterval(() => { try { look(); } catch { /* the next look may work */ } }, LOOK_MS);
  timer.unref();   // the watch alone never keeps the app open
  return () => { clearInterval(timer); stood = ''; };
}

const tui: Plugin.Definition = {
  id: 'relay-opencode',
  setup(ctx) {
    // Without `global` a layer belongs to the app's `base` input mode, and the message box never reached the command (2.3.0 and 2.5.1, 22 Dec 2026).
    ctx.keymap.layer(() => ({
      mode: 'global',
      commands: [{ id: 'relay-opencode.stats', title: TITLE, description: 'Every message Relay placed, by model and effort: requests, tokens and cost', group: 'Relay', palette: true, slash: { name: 'relay-stats' }, run: () => showUsage(ctx) }],
    }));
    const unwatch = watchPicks(ctx), quiet = ctx.client.rpc(RelayRpc).events.on('notice', event => {
      const route = ctx.ui.router.current(), { sessionID, message } = event.data as { sessionID: string; message: string };
      if (route.type === 'session' && route.sessionID === sessionID) ctx.ui.toast.show({ variant: 'info', title: 'Relay', message, duration: 8000 });
    });
    return () => { unwatch(); quiet(); };
  },
};
export default tui;
