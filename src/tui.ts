import type { Plugin } from '@opencode/plugin/tui';
import { RelayRpc } from './contract.js';
import type { UsageRow } from './relay-store.js';
import { usageText } from './relay-view.js';
import { describeError } from './router.js';

// Relay's part in OpenCode's terminal app. `/relay-stats` shows, in a dialog, the totals Relay kept of its own messages before the usage tab
// (the tab's "Before this history"). The server part keeps the totals; this only asks for them. The server part's notices (a message that Relay
// did not place) are shown as toasts, since the terminal app has no pill. Only types come from `@opencode/plugin/tui`: its index loads the terminal's Solid runtime, which this does not need.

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

const tui: Plugin.Definition = {
  id: 'relay-opencode',
  setup(ctx) {
    // Without `global` a layer belongs to the app's `base` input mode, and the message box never reached the command (2.3.0 and 2.5.1, 22 Dec 2026).
    ctx.keymap.layer(() => ({
      mode: 'global',
      commands: [{ id: 'relay-opencode.stats', title: TITLE, description: 'Every message Relay placed, by model and effort: requests, tokens and cost', group: 'Relay', palette: true, slash: { name: 'relay-stats' }, run: () => showUsage(ctx) }],
    }));
    return ctx.client.rpc(RelayRpc).events.on('notice', event => {
      const route = ctx.ui.router.current(), { sessionID, message } = event.data as { sessionID: string; message: string };
      if (route.type === 'session' && route.sessionID === sessionID) ctx.ui.toast.show({ variant: 'info', title: 'Relay', message, duration: 8000 });
    });
  },
};
export default tui;
