import type { ListedModel } from '../inventory.js';
import type { Decision, Mode, Prices, RelaySettings, UsageRow } from '../relay-store.js';
import type { OwnChoicePart, tryLine } from '../relay-view.js';
import { describeError } from '../router.js';
import type { IndexHint } from '../standings.js';
import type { Switching } from '../switching.js';
import type { UsageSummary } from '../usage-log.js';

// The panel's calls to Relay's own server part (src/contract.ts has them, src/rpc.ts answers them).

export type RelayView = { directory: string; settings: RelaySettings; decisions: Decision[]; deciders: ListedModel[]; checks: { active: boolean; note: string | null }; priceKey: boolean };
export type ChatView = { on: boolean; last: Decision | null; decider: boolean };
/** What Relay adds to a model: the index and where it came from, a price and context where OpenCode lists none, and each effort's own index. */
export type Score = {
  providerID: string; id: string; index: number | null; matched: string | null; from: 'artificial-analysis' | 'openrouter' | null; prices: Prices | null;
  pricesFrom: 'artificial-analysis' | 'openrouter' | 'free' | null; context: number | null; efforts: { variant: string; index: number }[]; hint: IndexHint | null;
};
export type UsageLog = UsageSummary & { directory: string; before: { since: string | null; rows: UsageRow[] }; credit: string | null; removed: number; switching: Switching | null };
type Answers = {
  listModels: { models: ListedModel[] }; getRelay: RelayView; saveRelay: RelayView; listIntelligence: { source: string; note: string | null; scores: Score[] };
  getOwnChoice: { modes: Record<Mode, OwnChoicePart> }; getUsageLog: UsageLog; getRelayDecisions: { decisions: Decision[] }; getRelayChat: ChatView; setRelayChat: { on: boolean };
  testDecider: Parameters<typeof tryLine>[0]; setPriceKey: { saved: boolean; note: string | null };
};
/** Where a call goes: a project's folder, on the server that its chat belongs to. */
export type Place = { server: string | undefined; directory: string };
/** A chat as the app names it to a panel. */
export type Chat = Pick<PanelProps, 'sessionId' | 'directory'>;

export function calls(ctx: WindowContext) {
  const { Server, Sessions } = ctx.services, changed = ctx.CreateSignal<[]>(), newest = new Map<string, number>();
  const outdate = (part: string) => { const next = (newest.get(part) ?? 0) + 1; newest.set(part, next); return next; };
  return {
    /** Fired after every change of what is shown: the app then draws again. */
    changed,
    placeOf: (chat: Chat): Place => ({ server: Sessions.Get(chat.sessionId)?.serverId, directory: chat.directory }),
    /**
     * One of Relay's calls. A refusal is thrown in the server's own words, a failure in the app's, without the address that it puts in front.
     * OpenCode loads a folder's plugins at the first call for it, and puts them away after about an hour without use. Until they are loaded it
     * refuses the call before anything is done, so the call is made again.
     */
    async ask<M extends keyof Answers>(place: Place, method: M, input: object = {}): Promise<Answers[M]> {
      // shortcut: six tries in 15 seconds. A folder that takes longer shows the refusal, until Refresh or the next thing that happens in the chat.
      for (let pause = 0.5; ; pause *= 2) {
        const answer = await Server.RpcAsync('relay-opencode', method, input, { directory: place.directory, ...(place.server ? { server: place.server } : {}), timeout: 60 });
        if (answer.ok && answer.json) return answer.json.output;
        if (pause > 8 || (answer.status !== 503 && answer.json?.type !== 'rpc.unavailable')) throw new Error(answer.json?.message || answer.error?.replace(/^[A-Z]+ \/\S+ /, '') || `Relay did not answer (${answer.status}).`);
        await task.wait(pause);
      }
    },
    /** Marks answers for `part` that are still on their way as out of date: they are dropped when they come. */
    outdate,
    /** Keeps the answer for one part of what is shown, unless that part was asked for again meanwhile: a slow, older answer never replaces a newer one. */
    async fresh<T>(part: string, answer: Promise<T>, keep: (value: T) => void, miss: (why: string) => void) {
      const mine = outdate(part), then = await answer.then(value => () => keep(value), error => () => miss(describeError(error, 'Relay did not answer.')));
      if (newest.get(part) === mine) then();
      changed.Fire();
    },
  };
}
export type Calls = ReturnType<typeof calls>;
