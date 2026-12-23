import type { ModelCostView } from './inventory.js';
import { modelName, type Decision, type Prices, type Reply, type UsageRow } from './relay-store.js';
import { modeLabel } from './router.js';
import { backupAnswered, deciderFailed, MAX_CHARS, MAX_FILE_NAMES, MAX_REPLY_CHARS, MAX_TASK_CHARS } from './decider.js';
import { costOf, formatUsd, parseUsd } from './costs.js';
import type { ModelChoice } from './settings.js';
import type { IndexHint } from './standings.js';

// What the Modes tab says in words. Pure, so it runs under node:test; the panel bundles it, so nothing here may import from `node:`.

const usd = (value: string | null) => value === null ? 'not listed' : `$${value}`;
/** A price from elsewhere (`factsOf` in src/standings.ts): another list's, or $0 for a model free by its name. Without `from`, Artificial Analysis's. */
type Borrowed = (Pick<Prices, 'inputPerMillion' | 'outputPerMillion'> & { from?: 'artificial-analysis' | 'openrouter' | 'free' | null }) | null | undefined;
type Cost = Pick<ModelCostView, 'inputPerMillion' | 'outputPerMillion'>;
/** A borrowed price, only where OpenCode lists none at all (a $0 listing is OpenCode's own answer), or $0 for a free model. */
const lent = (cost: Cost, borrowed: Borrowed) => borrowed && (borrowed.from === 'free' || (cost.inputPerMillion === null && cost.outputPerMillion === null && (borrowed.inputPerMillion !== null || borrowed.outputPerMillion !== null))) ? borrowed : null;
const sourceName = (borrowed: NonNullable<Borrowed>) => borrowed.from === 'openrouter' ? 'OpenRouter' : 'Artificial Analysis';
/**
 * A listed price of 0 can mean free or not known, so it is never called free; a model OpenCode offers free by its name is. A borrowed price is
 * the model's API price, which a subscription login does not pay.
 */
export function priceLabel(cost: Pick<ModelCostView, 'inputPerMillion' | 'outputPerMillion' | 'tiered'>, borrowed?: Borrowed): string {
  const api = lent(cost, borrowed);
  if (api?.from === 'free') return '$0 (free by its name)';
  if (api) return `${usd(api.inputPerMillion)} in / ${usd(api.outputPerMillion)} out per 1M tokens on the API (${sourceName(api)})`;
  const { inputPerMillion: input, outputPerMillion: output } = cost;
  if (input === null && output === null) return 'price not listed';
  if (input === '0' && output === '0') return '$0 or not listed';
  return `${usd(input)} in / ${usd(output)} out per 1M tokens${cost.tiered ? ' (base tier)' : ''}`;
}

const exact = (value: string | null): bigint | null => { if (value === null) return null; try { return parseUsd(value); } catch { return null; } };
const known = (a: bigint | null, b: bigint | null) => a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1;
/** For the "Add a model" menu: the input price, then the output price, compared exactly; a price not listed sorts last. "$0 or not listed" counts as $0. */
export function cheapestFirst(a: { name: string; cost: Pick<ModelCostView, 'inputPerMillion' | 'outputPerMillion'> }, b: { name: string; cost: Pick<ModelCostView, 'inputPerMillion' | 'outputPerMillion'> }): number {
  return known(exact(a.cost.inputPerMillion), exact(b.cost.inputPerMillion)) || known(exact(a.cost.outputPerMillion), exact(b.cost.outputPerMillion)) || a.name.localeCompare(b.name);
}

/** A price in the model table, whose column header says it is per 1M tokens, input / output. A borrowed one is marked *, which `borrowedNote` explains. */
/**
 * The decision model with the lowest input price, then output, as "provider/id"; null when none has a price. A $0 listing can mean "not
 * listed" and does not count; a model free by its name does. Every provider names its smallest model for routing (30 Nov 2026).
 */
export function cheapestDecider(models: readonly { providerID: string; id: string; cost: Cost; borrowed?: Borrowed }[]): string | null {
  let best: { name: string; input: bigint; output: bigint } | null = null;
  for (const model of models) {
    const api = lent(model.cost, model.borrowed), price = api ?? model.cost;
    if (price.inputPerMillion === null || (api?.from !== 'free' && price.inputPerMillion === '0' && (price.outputPerMillion ?? '0') === '0')) continue;
    try {
      const input = parseUsd(price.inputPerMillion), output = parseUsd(price.outputPerMillion ?? '0');
      if (!best || input < best.input || (input === best.input && output < best.output)) best = { name: `${model.providerID}/${model.id}`, input, output };
    } catch { /* a price that cannot be read is left out */ }
  }
  return best?.name ?? null;
}
export function priceCell(cost: Pick<ModelCostView, 'inputPerMillion' | 'outputPerMillion' | 'tiered'>, borrowed?: Borrowed): string {
  const api = lent(cost, borrowed);
  if (api?.from === 'free') return '$0 (free)';
  if (api) return `${usd(api.inputPerMillion)} / ${usd(api.outputPerMillion)}*`;
  const { inputPerMillion: input, outputPerMillion: output } = cost;
  if (input === null && output === null) return 'not listed';
  if (input === '0' && output === '0') return '$0 or not listed';
  return `${usd(input)} / ${usd(output)}${cost.tiered ? ' (base tier)' : ''}`;
}

/** A context window the way people say it: 8K, 200K, 1M. Zero means the catalog does not list it, shown as a dash (the cell says why). */
export function contextLabel(tokens: number): string {
  if (!(tokens > 0)) return '—';
  if (tokens < 1000) return String(tokens);
  const thousands = Math.round(tokens / 1000);
  return thousands < 1000 ? `${thousands}K` : `${+(tokens / 1_000_000).toFixed(1)}M`;
}

/** An intelligence index as the table shows it: one decimal at most, and a dash when no index was found for the model. */
export const indexLabel = (index: number | null | undefined) => index === null || index === undefined ? '—' : String(Math.round(index * 10) / 10);
export const borrowedNote = "* The model's price on its maker's API, from Artificial Analysis or OpenRouter (hover for which): OpenCode lists none. With a Claude login your plan pays instead.";

/** The price cell's tip for a borrowed price: whose list it came from. */
export const priceTip = (borrowed: Borrowed) => !borrowed?.from ? undefined : borrowed.from === 'free' ? 'OpenCode offers this model free (by its name)' : `${sourceName(borrowed)}'s price for this model on its maker's API`;

/** Which Relay the panel is: change it with every version; a test keeps it equal to package.json. */
export const RELAY_VERSION = '0.2.4';
export const versionLabel = `Relay v${RELAY_VERSION}`;

/** A plugin as OpenCode's `plugin.list` and `plugin.check` give it: only what the update line reads. */
export type PluginEntry = { id?: string; source: { type: string; target?: string; version?: string; outdated?: boolean } };
/** What the panel's last row says about updating Relay. Null says nothing: an install from a folder, or Relay not in the list. */
export type RelayUpdate = { kind: 'current' | 'outdated'; target: string } | { kind: 'pinned'; target: string; version: string } | null;
/**
 * Relay's entry in OpenCode's plugin list. OpenCode's check and update move only a target that is not a fixed version (`relay-opencode@latest`
 * or `relay-opencode`); a fixed one is never outdated and an update leaves it as it is (2.3.0, 1 Dec 2026).
 */
export function relayUpdate(plugins: readonly PluginEntry[]): RelayUpdate {
  const source = plugins.find(item => item.id === 'relay-opencode')?.source;
  if (source?.type !== 'package' || !source.target) return null;
  const at = source.target.lastIndexOf('@'), tag = at > 0 ? source.target.slice(at + 1) : '';
  if (/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(tag)) return { kind: 'pinned', target: source.target, version: tag };
  return { kind: source.outdated ? 'outdated' : 'current', target: source.target };
}
export const pinnedNote = (update: { target: string; version: string }) =>
  `Relay ${update.version} is a fixed version and cannot update itself. Switch it once: "opencode plugin remove ${update.target}", then "opencode plugin add relay-opencode@latest", and restart OpenCode.`;
export const updateHint = 'A newer Relay is out. Updating takes about two minutes and reloads Relay, so do it when no chat is working.';

const range = (low: number, high: number) => `${indexLabel(low)}–${indexLabel(high)}`;
/** A hint in the index column: a bound (<, >) or a range, never a plain number, so it is not read as a score. */
export function hintCell(hint: IndexHint | null | undefined): string {
  if (hint?.kind === 'price' && hint.low !== null && hint.high !== null) return `≈${range(hint.low, hint.high)}`;
  if (hint?.kind !== 'family') return '—';
  return hint.low !== null && hint.high !== null ? range(hint.low, hint.high) : hint.high !== null ? `<${indexLabel(hint.high)}` : hint.low !== null ? `>${indexLabel(hint.low)}` : '—';
}
const reasons: Record<NonNullable<IndexHint['reason']>, string> = {
  free: 'no list scores this free model, and $0 says nothing of its strength', decision: 'the index does not score decision models',
  'no-price': 'no price and no scored version to compare it with', 'few-peers': 'too few scored models at about its price to compare it with',
};
/** A hint as a sentence: where it comes from, or why there is none. */
export function hintText(hint: IndexHint | null | undefined): string {
  if (!hint) return 'no index found';
  if (hint.kind === 'price') return `no index; half of the ${hint.count} scored models at about its price score ${indexLabel(hint.low)} to ${indexLabel(hint.high)}`;
  if (hint.kind === 'family' && hint.low !== null && hint.high !== null) return `no index; likely between ${indexLabel(hint.low)} and ${indexLabel(hint.high)}, the scores of the older ${hint.older} and the newer ${hint.newer}`;
  if (hint.kind === 'family' && hint.high !== null) return `no index; likely below ${indexLabel(hint.high)}, the score of the newer ${hint.newer}`;
  if (hint.kind === 'family' && hint.low !== null) return `no index; likely above ${indexLabel(hint.low)}, the score of the older ${hint.older}`;
  return hint.reason ? `no index: ${reasons[hint.reason]}` : 'no index found';
}

/** What `listIntelligence` adds to a model: its index, a borrowed price and its source, a context OpenCode lists none for, each effort's own index, and a hint when there is no index. */
type Score = { index: number | null; prices: Borrowed; pricesFrom?: 'artificial-analysis' | 'openrouter' | 'free' | null; context?: number | null; efforts?: readonly { variant: string; index: number }[]; hint?: IndexHint | null };
/** The line under a chosen model, and under the decider: its price, its index at the chosen effort when that effort has its own, and its context. */
export function modelFacts(model: { cost: Pick<ModelCostView, 'inputPerMillion' | 'outputPerMillion' | 'tiered'>; limit: { context: number }; variants: readonly string[] }, score: Score | undefined, variant: string | null = null): string {
  const own = score?.efforts?.find(effort => effort.variant === variant), index = own?.index ?? score?.index ?? null;
  const borrowed = score?.prices ? { ...score.prices, from: score.pricesFrom ?? null } : null, context = model.limit.context > 0 ? model.limit.context : score?.context ?? 0;
  return [priceLabel(model.cost, borrowed), index === null ? hintText(score?.hint) : `index ${indexLabel(index)}${own ? ` at ${variant} effort` : model.variants.length ? ' at its highest effort' : ''}`,
    context > 0 ? `${contextLabel(context)} context${model.limit.context > 0 ? '' : ' (OpenRouter)'}` : 'context not listed'].join(' · ');
}
/** The index cell's tip: whose list the index came from, and for which listed model. */
export function indexTip(model: { matched: string | null; from: 'artificial-analysis' | 'openrouter' | null; variants: readonly string[] }): string {
  if (model.matched === null || model.from === null) return 'No index found for this model';
  return `Artificial Analysis, ${model.from === 'openrouter' ? "from OpenRouter's copy, " : ''}for ${model.matched}${model.variants.length ? ', at its highest effort' : ''}`;
}

type TableModel = { providerID: string; id: string; name: string; cost: Cost; limit: { context: number }; index?: number | null; borrowed?: Borrowed };
export type TableOrder = 'provider' | 'price' | 'context' | 'index';
const shown = (model: TableModel) => ({ name: model.name, cost: lent(model.cost, model.borrowed) ?? model.cost });
const orders: Record<TableOrder, (a: TableModel, b: TableModel) => number> = {
  provider: (a, b) => a.providerID.localeCompare(b.providerID) || a.name.localeCompare(b.name),
  price: (a, b) => cheapestFirst(shown(a), shown(b)),
  context: (a, b) => b.limit.context - a.limit.context || a.name.localeCompare(b.name),
  index: (a, b) => (b.index ?? -1) - (a.index ?? -1) || a.name.localeCompare(b.name),
};
/** The rows of the "Add a model" table: models with every typed word in their provider, id or name, of one provider when one is chosen, in the order chosen. */
export function modelRows<M extends TableModel>(models: readonly M[], view: { query: string; provider: string; order: TableOrder }): M[] {
  const words = view.query.toLowerCase().split(/\s+/).filter(Boolean);
  return models.filter(model => (!view.provider || model.providerID === view.provider) && words.every(word => `${model.providerID} ${model.id} ${model.name}`.toLowerCase().includes(word))).sort(orders[view.order]);
}

/** What "Add" puts in a mode's list for this model: the default effort when it is not in the list yet, else the first effort that is not; undefined when every one is. */
export function nextEffort(chosen: readonly ModelChoice[], model: { providerID: string; id: string; variants: readonly string[] }): string | null | undefined {
  return [null, ...model.variants].find(variant => !chosen.some(choice => choice.providerID === model.providerID && choice.id === model.id && choice.variant === variant));
}

type Shown = Pick<Decision, 'mode' | 'model' | 'confidence' | 'fit' | 'ms' | 'note'>;
const percent = (value: number) => `${Math.round(value * 100)}%`;
const facts = (item: Shown & { mode: NonNullable<Shown['mode']> }, model: string) =>
  [modeLabel(item.mode), model, ...(item.confidence === null ? [] : [`${percent(item.confidence)} sure`]), ...(item.fit === null ? [] : [`line fit ${percent(item.fit)}`]), `${Math.round(item.ms)} ms`].join(', ');
const noted = (text: string, note: string | null) => `${text}${note === null ? '' : ` (${note})`}.`;

/** What one decision did. A chat or helper that stayed on its own model is said to be left alone. */
const outcome = (decision: Shown & Pick<Decision, 'kind'>) => {
  const { mode, model } = decision;
  return mode !== null && model !== null ? facts({ ...decision, mode }, model) : decision.kind === 'helper' ? 'left as it was' : 'nothing switched';
};
/** The newest decision as one line, with the reason when nothing was switched. */
export function decisionLine(decision: (Shown & Pick<Decision, 'kind'>) | undefined): string {
  if (!decision) return 'No /relay message yet.';
  return noted(`Last choice${decision.kind === 'helper' ? ' (a helper)' : ''}: ${outcome(decision)}`, decision.note);
}
const amount = (tokens: number) => Math.round(tokens).toLocaleString('en-US');
/** A cost of 0 can mean "not listed", so it is left out, like a cost that was not reported. */
const cost = (usd: string | null) => usd === null || usd === '0' ? [] : [`$${usd}`];
/** $0 for both input and output can mean "not listed", as with no price at all. A price that is not listed is left out. */
const priced = (prices: Prices) => (prices.inputPerMillion ?? '0') === '0' && (prices.outputPerMillion ?? '0') === '0' ? ' Price: $0 or not listed.'
  : ` Prices for a million tokens: ${([[prices.inputPerMillion, 'in'], [prices.outputPerMillion, 'out'], [prices.cacheReadPerMillion, 'cache read'], [prices.cacheWritePerMillion, 'cache write']] as const).flatMap(([usd, what]) => usd === null ? [] : [`$${usd} ${what}`]).join(', ')}.`;
/** What the reply took, once it is known: the whole reply and the model that gave it, that model's prices, then the reply's first request. */
const took = (reply: Reply | null | undefined) => {
  if (!reply) return '';
  const { total, requests } = reply;
  const whole = total === null ? ` Requests in the reply: ${requests}.` : ` Reply${reply.model === null ? '' : ` from ${reply.model}`}: ${[
    `${requests} request${requests === 1 ? '' : 's'}`, `${amount(total.input)} tokens in`, `${amount(total.output)} out`, ...(total.reasoning > 0 ? [`${amount(total.reasoning)} reasoning`] : []),
    `${amount(total.cacheRead)} read from cache`, `${amount(total.cacheWrite)} written to cache`, ...cost(total.costUsd),
  ].join(', ')}.`;
  return `${whole}${reply.prices === null ? '' : priced(reply.prices)} First request: ${[
    `${amount(reply.fresh)} tokens read new`, `${amount(reply.cached)} from cache`, ...cost(reply.costUsd), ...(reply.seconds === null ? [] : [`first word after ${reply.seconds} s`]),
  ].join(', ')}.`;
};
/** One row of Recent choices. The time is left out: the panel shows it in the viewer's own clock. */
export const recentLine = (decision: Shown & Pick<Decision, 'kind'> & { reply?: Reply | null }) => `${noted(`${decision.kind === 'helper' ? 'Helper' : 'Chat'}: ${outcome(decision)}`, decision.note)}${took(decision.reply)}`;

const kinds = [['input', 'in', 'inputPerMillion'], ['output', 'out', 'outputPerMillion'], ['cacheRead', 'cache read', 'cacheReadPerMillion'], ['cacheWrite', 'cache write', 'cacheWritePerMillion']] as const;
/**
 * One row of Usage by model: the model and its effort, the counts, the cost by price (marked * when Artificial Analysis gave the prices), and
 * how each kind of token was priced. Output is priced with its reasoning. OpenCode's own cost is added when it is more than $0.
 */
export function usageCells(row: UsageRow) {
  const hash = row.model.lastIndexOf('#'), costs = kinds.flatMap(([kind]) => { const usd = row.byPrice[kind]; return usd === null ? [] : [parseUsd(usd)]; });
  const byPrice = !costs.length ? [] : kinds.flatMap(([kind, label, price]) => {
    const tokens = kind === 'output' ? `${amount(row.output)}${row.reasoning > 0 ? ` + ${amount(row.reasoning)} reasoning` : ''}` : amount(row[kind]);
    const usd = row.byPrice[kind], per = row.prices?.[price] ?? null, count = kind === 'output' ? row.output + row.reasoning : row[kind];
    if (usd !== null && per !== null && costOf(count, per) === parseUsd(usd)) return [`${label} ${tokens} x $${per} a million = $${usd}`];
    if (usd !== null) return [`${label} ${tokens}: $${usd} by each reply's own price${per === null ? '' : ` (the last was $${per} a million)`}`];
    return count > 0 ? [`${label} ${tokens}: no price listed`] : [];
  });
  return {
    model: hash < 0 ? row.model : row.model.slice(0, hash), effort: hash < 0 ? '-' : row.model.slice(hash + 1), requests: amount(row.requests), input: amount(row.input), output: amount(row.output),
    cacheRead: amount(row.cacheRead), cacheWrite: amount(row.cacheWrite), cost: costs.length ? `$${formatUsd(costs.reduce((sum, usd) => sum + usd, 0n))}${row.pricesFrom === 'artificial-analysis' ? '*' : ''}` : 'not listed',
    byPrice: [...byPrice, ...(row.openCodeUsd !== null && row.openCodeUsd !== '0' ? [`OpenCode's own cost: $${row.openCodeUsd}`] : [])],
  };
}
/** What `/relay-stats` shows: a table of every model and effort, how each one's cost was worked out, and the credit Artificial Analysis asks for. */
export function usageText(view: { since: string | null; rows: readonly UsageRow[]; credit: string | null }): string {
  if (!view.rows.length) return 'No reply counted yet. Relay counts every message it places: /relay, or any message in a chat with Relay on.';
  const cells = view.rows.map(usageCells);
  const table = [['model', 'effort', 'requests', 'in', 'out', 'cache read', 'cache write', 'cost'], ...cells.map(cell => [cell.model, cell.effort, cell.requests, cell.input, cell.output, cell.cacheRead, cell.cacheWrite, cell.cost])];
  const widths = table[0].map((_, column) => Math.max(...table.map(line => line[column].length)));
  const lines = table.map(line => line.map((cell, column) => column < 2 ? cell.padEnd(widths[column]) : cell.padStart(widths[column])).join('  ').trimEnd());
  const blocks = view.rows.flatMap((row, at) => cells[at].byPrice.length ? [`${row.model}, cost by price:`, ...cells[at].byPrice.map(line => `  ${line}`)] : []);
  const footer = [...(view.rows.some(row => row.pricesFrom === 'artificial-analysis') ? ['* at Artificial Analysis prices, all or in part'] : []), ...(view.credit ? [view.credit] : [])];
  const since = view.since ? `, since ${view.since.slice(0, 10)} ${view.since.slice(11, 16)} UTC` : '';
  return [`Relay: usage by model${since}`, '', ...lines, ...(blocks.length ? ['', ...blocks] : []), ...(footer.length ? ['', ...footer] : [])].join('\n');
}

/** What the test box shows for one try: what Relay would do with the sample message. */
export function tryLine(result: Shown & Pick<Decision, 'costUsd'>): string {
  const { mode } = result;
  if (mode === null) return noted('No answer', result.note);
  return noted(`${facts({ ...result, mode }, result.model ?? 'no model')}, cost ${result.costUsd === null ? 'not reported' : `$${result.costUsd}`}`, result.note);
}

/** Under a list of several models. Lines win; with none, Relay chooses by itself (src/ranking.ts): an unsure size takes the highest index (25 Nov), no size the first model. */
export const severalModelsHint = 'Several models: write a line for each and the decider follows your lines. Write none and Relay chooses by itself: the highest index for big, unclear or risky work, the cheapest for small, clear work. When it is not sure how big the work is, the highest index is used; when the decider gives no size, the first model in this list.';

/** Relay's own choice for one mode, as `getOwnChoice` gives it: null when the mode is not Relay's to choose (it has lines, or one usable model). */
export type OwnChoicePart = null | { kind: 'unranked'; reason: string } | { kind: 'ranked'; strongest: string; cheapest: string };
/** The line under one chosen model: which work Relay gives it by itself, or null when it gets none. */
export function ownChoicePart(part: OwnChoicePart, choice: ModelChoice): string | null {
  if (part?.kind !== 'ranked') return null;
  const name = modelName(choice), big = part.strongest === name, small = part.cheapest === name;
  return big && small ? 'Relay: all work (highest index and cheapest)' : big ? 'Relay: big work (highest index)' : small ? 'Relay: small work (cheapest)' : null;
}
/** The line under a list Relay would choose for by itself but cannot rank, saying what is missing. */
export const ownChoiceNote = (part: OwnChoicePart): string | null => part?.kind === 'unranked' ? `Relay can't rank this list: ${part.reason}. The first model is used.` : null;

/** Whose servers can get what the decider is told: its provider's, and the backup decider's. */
export const toldTo = (providerID: string | null, backupID: string | null = null) => [...new Set([providerID ?? "the decider's provider", ...(backupID === null ? [] : [backupID])])].join(' and ');
/** What leaves the machine to make a choice, and to whom. It names everything `describe` in `decider.ts` puts in a request, with that file's own limits. */
export const privacyNote = (providerID: string | null, backupID: string | null = null) =>
  `To choose, Relay sends to ${providerID ?? "the decider's provider"}: your message text (at most ${MAX_CHARS.toLocaleString('en-US')} characters; twice in the request when the chat has a last reply), the end of the chat's last reply (at most ${MAX_REPLY_CHARS.toLocaleString('en-US')} characters of its text, which may quote code or files, with your home folder as ~), the start of the chat's first message when Relay asks how big the work is (at most ${MAX_TASK_CHARS.toLocaleString('en-US')} characters, with your home folder as ~), the names and sizes of attached files (the first ${MAX_FILE_NAMES}), how many pictures are attached, whether the chat's agent can change files (only when there is no last reply), and the lines you wrote above. ${backupID === null ? '' : `When the decider gives no answer, the same goes to ${backupID}, for the backup decider. `}Never the contents of attached files, pictures, the model's reasoning or tool output, other earlier messages, or model names, prices or scores. While a decider and a Review model are chosen, the task text of each helper that a model starts is sent the same way — written by the calling model, so it may itself quote code, files or earlier chat, and the person does not see it before it goes out.`;

/**
 * The model to put in Desktop's model picker after Relay switched a chat. Desktop sends the picker's model with every message (seen on
 * 2.3.0, 17 Nov), so a picker left on the old model would undo the switch on the next one. Null for a helper's record and when nothing was switched.
 */
// shortcut: the record keeps the model as "provider/id#variant", so an id that itself holds a "#" and has no variant is cut at that "#".
export function pickerModel(decision: Pick<Decision, 'kind' | 'model'>): { providerID: string; modelID: string; variant?: string } | null {
  if (decision.kind !== 'chat' || decision.model === null) return null;
  const slash = decision.model.indexOf('/'); if (slash <= 0) return null;
  const rest = decision.model.slice(slash + 1), hash = rest.lastIndexOf('#');
  const modelID = hash < 0 ? rest : rest.slice(0, hash), variant = hash < 0 ? undefined : rest.slice(hash + 1);
  if (!modelID || variant === '') return null;
  return { providerID: decision.model.slice(0, slash), modelID, ...(variant === undefined ? {} : { variant }) };
}

export const noDeciderNote = "No decider chosen. Until you choose one below, /relay and Relay on send every message to the chat's current model without switching.";

type PillRow = { id: 'toggle' | 'decider' | 'last'; label: string; tone?: 'warning' };
/**
 * The pill above a chat box: whether every message in that chat goes through Relay, the row that turns it, and the chat's last choice.
 * With no decider chosen Relay switches nothing, so the pill says so; switched on, its capsule says it too, with a warning icon.
 */
export function pillView(state: { on: boolean; last: (Shown & Pick<Decision, 'kind'>) | null; decider: boolean }): { label: string; icon?: 'circle-exclamation'; tone: 'success' | 'warning' | undefined; rows: PillRow[] } {
  // A decider that did not answer the chat's last message (no credit left, say: 27 Nov) is as loud as no decider; the next answer clears it.
  const { on, last, decider } = state, unswitched = last !== null && last.model === null, failed = decider && last !== null && deciderFailed(last.note);
  // The backup decider placed the last message: the chat was placed, but the decider needs fixing.
  const backedUp = decider && last !== null && !failed && backupAnswered(last.note), warn = on && (!decider || failed || backedUp);
  return {
    label: on ? (!decider ? 'Relay on · no decider' : failed ? 'Relay on · decider failed' : backedUp ? 'Relay on · backup decider' : 'Relay on') : 'Relay off',
    ...(warn ? { icon: 'circle-exclamation' as const } : {}),
    tone: warn ? 'warning' : on ? 'success' : undefined,
    rows: [
      { id: 'toggle', label: on ? 'Turn Relay off for this chat' : 'Turn Relay on for this chat' },
      ...(decider ? [] : [{ id: 'decider' as const, label: 'No decider chosen, so Relay switches nothing. Open Relay to choose one.', tone: 'warning' as const }]),
      ...(failed ? [{ id: 'decider' as const, label: 'The decider did not answer the last message, so this chat stayed as it was. Open Relay to choose another one.', tone: 'warning' as const }] : []),
      ...(backedUp ? [{ id: 'decider' as const, label: 'Your decider did not answer, so the backup decider placed the last message. Open Relay to fix your decider.', tone: 'warning' as const }] : []),
      { id: 'last', label: last === null ? 'No choice in this chat yet.' : decisionLine(last), ...(unswitched ? { tone: 'warning' as const } : {}) },
    ],
  };
}

export const switchHint = 'To send every message in one chat through Relay, type /relay on in that chat or use the Relay pill above its chat box; /relay off turns it off. In the terminal app, /relay on and /relay off work the same way, without the pill, and a model you pick yourself turns Relay off.';

export const checksLine = (checks: { active: boolean; note: string | null }) =>
  checks.active ? 'Helpers that check work start on a Review model.' : `Helpers that check work keep the chat's model: ${checks.note ?? 'not set up'}.`;
