import { pillView } from '../relay-view.js';
import { describeError } from '../router.js';
import { calls, type Chat, type ChatView } from './calls.js';
import { relayPanel } from './models.js';
import { usagePanel } from './usage.js';
const plugin = require('@opencode/plugin');

// What OpenCode 2.6 loads as Relay's part of its window: the Relay panel, the Relay usage tab, and the pill above the chat box.

module.exports = plugin.defineWindow(ctx => {
  const { Layout, Server, Sessions, Toast } = ctx.services, server = calls(ctx), { ask, fresh, placeOf } = server, relay = relayPanel(ctx, server), usage = usagePanel(ctx, server);
  ctx.AddPanel({ id: 'models', title: 'Relay', description: 'The models for Plan, Execute and Review', icon: 'outline-steer', width: 380, fallback: true, render: relay.render, onFocus: relay.load });
  ctx.AddCommand({ id: 'open', title: 'Open Relay', keywords: 'relay models modes plan execute review decider', requiresSession: true, run: () => Layout.TogglePanel('models') });
  ctx.AddPanel({ id: 'usage', title: 'Relay usage', description: 'What every chat used, by model and day', icon: 'window-analytics', width: 420, render: usage.render, onFocus: usage.load });
  ctx.AddCommand({ id: 'usage', title: 'Open Relay usage', keywords: 'relay usage cost tokens requests chart models', requiresSession: true, run: () => Layout.TogglePanel('usage') });

  // The pill: whether every message in the chat goes through Relay, the row that turns it, and the chat's last choice. It is hidden until
  // Relay's server part has answered for that chat, and keeps what it showed when an answer fails.
  const chats = new Map<string, ChatView>();
  const look = (chat: Chat) => fresh(`chat ${chat.sessionId}`, ask(placeOf(chat), 'getRelayChat', { sessionID: chat.sessionId }), view => { chats.set(chat.sessionId, view); }, () => {});
  const turn = async (chat: Chat, on: boolean) => {
    try { await ask(placeOf(chat), 'setRelayChat', { sessionID: chat.sessionId, on }); } catch (error) { Toast.Error('Relay', describeError(error, 'Relay did not answer.')); }
    await look(chat);
  };
  ctx.AddComposerPill({
    id: 'relay',
    show: chat => {
      const state = chats.get(chat.sessionId); if (!state) return null;
      const { label, icon, tone, rows } = pillView(state), run = { toggle: () => { void turn(chat, !state.on); }, decider: () => Layout.OpenPanel('models'), last: undefined };
      return { label, icon, tone, title: 'Relay', rows: rows.map(row => ({ ...row, run: run[row.id] })) };
    },
  });

  // Everything follows the chat on the screen by the app's events, so nothing is asked for while nothing happens.
  const here = (): Chat | null => { const chat = Sessions.Routed(); return chat && { sessionId: chat.id, directory: chat.directory }; }, shows = (panel: string) => Layout.PanelState(panel) === 'visible';
  /** Another chat is on the screen, or the server is back. */
  const show = () => { const chat = here(); if (!chat) return; void look(chat); if (shows('models')) relay.load(chat); if (shows('usage')) usage.load(chat); };
  /** Relay may have placed a message of the chat on the screen, or counted a reply. */
  const news = (counted = false) => { const chat = here(); if (!chat) return; void look(chat); if (shows('models')) relay.news(chat, counted); };
  let last = '';
  Sessions.RoutedChanged.Connect(show);
  Server.Connected.Connect(up => { if (up) show(); });
  Sessions.Changed.Connect(({ id, busy }) => {
    if (id !== here()?.sessionId || last === `${id} ${busy}`) return;
    last = `${id} ${busy}`; news();
    // What a reply took is written down just after the chat is done.
    if (!busy) task.delay(2, news, true);
  });
  // Of the server of the chat on the screen. To ask for every server's is refused, and stops the whole panel, when Relay runs on another computer.
  Server.OnEvent<{ sessionID: string; message: string }>('rpc.relay-opencode.notice').Connect(({ data }) => { if (data?.sessionID === here()?.sessionId) { Toast.Info('Relay', data.message); news(); } });
  show();
});
