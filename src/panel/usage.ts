import { formatUsd, grouped, parseUsd } from '../costs.js';
import { usageCells } from '../relay-view.js';
import type { SwitchingView } from '../switching.js';
import type { UsageKind, UsageTotal } from '../usage-log.js';
import { chartOf, dayLabels, METRICS, money, RANGES, rangeOf, savedOf, savingsChart, scaleLabel, short, switchRows, totalCells, type Metric, type Range } from '../usage-view.js';
import { board, type Board } from './board.js';
import type { Calls, Chat, UsageLog } from './calls.js';
const ui = require('@opencode/ui');

// The Relay usage tab (docs/superpowers/specs/2026-11-24-relay-usage-tab-design.md): every reply of every chat for a time range. What it cost
// comes first, then a chart by day, the models, and Relay's switching (2026-11-26-relay-switch-savings-design.md). The server adds it all up
// (getUsageLog); this only draws what it gets.

const REFRESH_MS = 30_000, PAUSE_MS = 300, HIGH = 84, SLOTS = 7;
const RELAYS = [['any', 'Relay on or off'], ['on', 'Relay on'], ['off', 'Relay off']] as const, KINDS = [['any', 'All kinds'], ['chat', 'Chats'], ['helper', 'Helpers'], ['summary', 'Summaries']] as const;
type Filters = { search: string; provider: string | null; effort: string | null; mode: string | null; project: string | null; relay: 'any' | 'on' | 'off'; kind: 'any' | UsageKind };
const NONE: Filters = { search: '', provider: null, effort: null, mode: null, project: null, relay: 'any', kind: 'any' };
const plural = (count: number, one: string, many: string) => `${grouped(Math.round(count))} ${count === 1 ? one : many}`;
const folderOf = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

export function usagePanel(ctx: WindowContext, { ask, fresh, changed, placeOf }: Calls) {
  const { I18n, Layout, Sessions, System } = ctx.services, typed = ctx.CreateEditor(), open = new Set<string>();
  let range: Range = '7d', filters = NONE, thisChat = false, metric: Metric = 'cost', compare: 'default' | 'plan' = 'default';
  let log: { of: string; value: UsageLog } | null = null, error = '', loading = false, pause: ReturnType<typeof setTimeout> | undefined;

  /** Whose figures: a project's folder, and one chat while This chat is on. Figures of another one are never shown. */
  const keyOf = (chat: Chat) => { const { server, directory } = placeOf(chat); return `${server} ${directory} ${thisChat ? chat.sessionId : ''}`; };
  const load = (chat: Chat) => {
    const now = System.Now(), of = keyOf(chat);
    loading = true; changed.Fire();
    void fresh('usage', ask(placeOf(chat), 'getUsageLog', { ...rangeOf(range, now, System.UtcOffset(now)), ...filters, chat: thisChat ? chat.sessionId : null }),
      value => { log = { of, value }; error = ''; loading = false; }, why => { error = why; loading = false; });
  };
  /** Asks again for the chat on the screen, after what to show has changed. */
  const again = () => { const chat = Sessions.Routed(); if (chat) load({ sessionId: chat.id, directory: chat.directory }); };
  const only = (change: Partial<Filters>) => { filters = { ...filters, ...change }; again(); };
  const search = (text: string) => { typed.SetText(text); if (text !== filters.search) only({ search: text }); };
  const clear = () => { typed.SetText(''); only(NONE); };
  typed.SetText(''); typed.FocusChanged.Connect(() => changed.Fire());
  typed.Changed.Connect(() => {
    changed.Fire(); clearTimeout(pause);
    pause = setTimeout(() => { const text = typed.Text().trim().slice(0, 200); if (text !== filters.search) only({ search: text }); }, PAUSE_MS);
  });
  // Asked for again while the tab is on the screen; a tick is left out while an answer is still coming, so slow answers never pile up.
  setInterval(() => { if (!loading && Layout.PanelState('usage') === 'visible') again(); }, REFRESH_MS);

  const heading = (b: Board, text: string, end: UiNode | null = null) => ui.row({ w: 'full', gap: 8, align: 'center', wrap: true }, [ui.text(text.toUpperCase(), { size: 12, weight: 750, tracking: 0.72, color: b.c.ink, role: 'heading' }), ui.spacer(), end]);
  const small = (b: Board, text: string, more: UiTextProps = {}) => b.say(text, { size: 11.5, lineHeight: 17, ...more });
  const tiles = (b: Board, cells: UiNode[], style: UiBoxProps = {}) => ui.row({ w: 'full', align: 'stretch', ...style }, cells.flatMap((cell, at) => at ? [b.rule(), cell] : [cell]));
  const dot = (style: UiBoxProps) => ui.box({ w: 8, h: 8, radius: 2, ...style });
  const legend = (b: Board, items: { name: string; mark: UiNode }[]) => ui.row({ w: 'full', gap: 10, wrap: true }, items.map(({ name, mark }) => ui.row({ key: name, gap: 4, align: 'center' }, [mark, ui.text(name, { size: 11, color: b.c.ink2 })])));
  /** A chart: one column a day over its name, and at least seven, so a single day does not fill the plate. Boxes, so each day has its sentence as a tooltip. */
  const chart = (b: Board, name: string, scale: string, empty: string, days: readonly string[], column: (at: number) => { title: string; bars: UiNode[] }) => {
    const slots = Math.max(SLOTS, days.length), first = Math.floor((slots - days.length) / 2), gap = slots > 40 ? 1 : slots > 10 ? 2 : 6, names = dayLabels(days);
    const each = (fill: (at: number) => UiNode) => Array.from({ length: slots }, (_, slot) => days[slot - first] === undefined ? ui.box({ key: `s${slot}` }, []) : fill(slot - first));
    const day = (text: string) => ui.text(text, { size: 10, mono: true, color: b.c.ink3, textAlign: 'center', noWrap: true });
    return ui.col({ key: name, w: 'full', gap: 3 }, [
      ui.text(scale || ' ', { size: 10.5, mono: true, tabular: true, color: b.c.ink3 }),
      empty ? ui.box({ w: 'full', h: HIGH, center: true }, [small(b, empty, { textAlign: 'center' })])
        : ui.row({ w: 'full', h: HIGH, cols: slots, gap, role: 'img', label: name }, each(at => { const { title, bars } = column(at); return ui.col({ key: days[at], h: 'full', justify: 'end', hover: b.c.rule, help: title }, bars); })),
      ui.box({ w: 'full', h: 1, fill: b.c.rule }),
      days.length > 10 ? ui.row({ w: 'full', justify: 'between' }, names.filter(Boolean).map(day)) : ui.row({ w: 'full', cols: slots, gap }, each(at => day(names[at]!))),
    ]);
  };
  /** A value's height in a chart; one that is there at all is at least a point high. */
  const high = (value: number, max: number) => Math.max(1, value / max * (HIGH - 6));

  const use = (b: Board, { days, matching }: UsageLog) => {
    const { bars, legend: models, max } = chartOf(days, metric), { label } = METRICS.find(item => item.id === metric)!;
    return b.paper({ key: 'use' }, [
      heading(b, `${label} by day`, b.segments('Chart shows', METRICS, metric, id => { metric = id; changed.Fire(); })),
      chart(b, `${label} by day`, max ? scaleLabel(metric, max) : '', metric === 'cost' && !max && matching ? 'No price in this range: see Tokens or Requests.' : '', days.map(day => day.day),
        // The largest model stands at the bottom, as in the legend's order.
        at => ({ title: bars[at]!.title, bars: bars[at]!.parts.filter(part => part.value > 0).reverse().map(part => ui.box({ key: part.model, w: 'full', h: high(part.value, max), fill: b.c.series[part.color] })) })),
      legend(b, models.map(item => ({ name: item.model, mark: dot({ fill: b.c.series[item.color] }) }))),
    ]);
  };

  const byModel = (b: Board, totals: readonly UsageTotal[]) => ui.col({ key: 'models', w: 'full', gap: 6 }, [
    heading(b, 'By model', ui.text('most spent first · press one to see it alone', { size: 11.5, color: b.c.ink2 })),
    b.paper({ pad: 0, gap: 0, clip: 3, role: 'list' }, totals.flatMap((total, at) => {
      const cell = totalCells(total);
      return [at > 0 && ui.box({ key: `rule-${total.model}`, w: 'full', h: 1, fill: b.c.rule }), b.pressed(`Show only ${total.model}`, () => search(total.model), { key: total.model, w: 'full', gap: 8, px: 10, py: 6, hover: b.c.rule }, [
        ui.col({ grow: 1, shrink: true, minW: 0 }, [ui.text(cell.name, { size: 12.5, weight: 600, mono: true, color: b.c.ink, truncate: true, w: 'full' }), ui.text(cell.detail, { size: 11.5, color: b.c.ink2, wrap: true })]),
        b.print(cell.cost, { size: 12.5, weight: 650 }),
      ])];
    })),
  ]);

  const switched = (b: Board, value: UsageLog) => {
    const { switching } = value, plan = switching?.plan ?? null, view = compare === 'plan' && plan ? plan : switching?.default;
    return b.paper({ key: 'switching' }, [
      heading(b, 'Relay switching', b.segments('Compare with', [{ id: 'default', label: 'Default model' }, { id: 'plan', label: 'Plan model', off: !plan, help: switching && !plan ? "Set a Plan model in Relay's settings first." : undefined }], view && view === plan ? 'plan' : 'default', id => { compare = id; changed.Fire(); })),
      ...(view ? plateOf(b, view) : [small(b, 'The model prices could not be read. Refresh to try again.')]),
    ]);
  };
  const plateOf = (b: Board, view: SwitchingView) => {
    const saved = savedOf(view), rows = switchRows(view), { bars, max } = savingsChart(view), blue = b.c.series[1];
    const counts = [plural(view.chats, 'chat compared', 'chats compared'), view.notCompared && `${plural(view.notCompared, 'chat', 'chats')} not compared (default not known)`,
      view.leftOut && `${plural(view.leftOut, 'reply', 'replies')} left out (no price)`, parseUsd(view.deciderUsd) > 0n && `Relay's decisions ${money(view.deciderUsd)}`].filter(Boolean).join(' · ');
    return [
      ui.col({ w: 'full', radius: 3, border: b.c.rule, clip: 3 }, [
        tiles(b, [b.cell('Switches', grouped(view.switches.reduce((sum, item) => sum + item.count, 0))), b.cell('Spent', money(view.spent))]), ui.box({ w: 'full', h: 1, fill: b.c.rule }),
        tiles(b, [b.cell('Without switching', money(view.without)), b.cell(saved.more ? 'Extra cost' : 'Saved', `${saved.amount}${saved.more || saved.percent === null ? '' : ` · ${saved.percent}%`}`)]),
      ]),
      !view.switches.length && small(b, 'Relay moved no chat in this range.'),
      chart(b, 'Spent and cost without switching by day', max ? scaleLabel('cost', max) : '', '', view.days.map(day => day.day), at => {
        // On 90 days a column is about three points wide: a margin would leave nothing of the filled bar. The lower of the two comes last, so neither hides the other.
        const bar = bars[at]!, side = bars.length > 40 ? 0 : 2;
        const without = bar.without > 0 && ui.box({ pin: { left: 0, right: 0, bottom: 0 }, h: high(bar.without, max), border: b.c.series[0], borderWidth: 1.25 }), spent = bar.spent > 0 && ui.box({ pin: { left: side, right: side, bottom: 0 }, h: high(bar.spent, max), fill: blue });
        return { title: bar.title, bars: without || spent ? [ui.box({ w: 'full', h: HIGH }, bar.spent > bar.without ? [spent, without] : [without, spent])] : [] };
      }),
      legend(b, [{ name: 'without switching', mark: dot({ border: b.c.series[0], borderWidth: 1.5 }) }, { name: 'spent', mark: dot({ fill: blue }) }]),
      ...(rows.length ? [heading(b, 'Switches to each model'), ui.col({ w: 'full', gap: 4, role: 'list' }, rows.map(row => ui.row({ key: row.model, w: 'full', gap: 8, align: 'center', role: 'listitem', help: row.model }, [
        ui.text(row.name, { size: 12.5, weight: 600, mono: true, color: b.c.ink, truncate: true, grow: 1, shrink: true }), ui.row({ w: 120, h: 6, radius: 2, clip: 2, fill: b.c.rule }, [ui.box({ w: Math.max(2, Math.round(row.share * 120)), h: 6, fill: b.c.series[row.color] })]),
        b.print(grouped(row.count), { size: 12, weight: 650, w: 40, textAlign: 'end' }),
      ])))] : []),
      small(b, `An estimate: the same replies at the prices of ${view.model === null ? "each chat's model before Relay first moved it" : `your Plan model, ${view.model}`}. It says nothing of whether that model would have answered as well.`),
      small(b, `${counts}. Decisions before this version, and decisions for helpers, are not counted.`),
    ];
  };

  const figures = (b: Board, chat: Chat, value: UsageLog) => {
    const { totals, options, matching, first, before, credit } = value, add = (count: (total: UsageTotal) => number) => totals.reduce((sum, total) => sum + count(total), 0);
    const priced = totals.flatMap(total => total.cost === null ? [] : [parseUsd(total.cost)]), lent = totals.some(total => total.cost !== null && total.aaPriced), unpriced = add(total => total.unpriced);
    const read = add(total => total.input + total.cacheRead + total.cacheWrite), written = add(total => total.output + total.reasoning), filtered = narrowed() || filters.search;
    /** "All …", or one value that the range has; the one that is on stays in the list when the range has none of it. */
    const pick = (name: string, all: string, values: readonly string[], now: string | null, set: (next: string | null) => void, label = (item: string) => item) =>
      ui.select({ key: `relay-usage-${name}`, label: name, value: now ?? '*', options: [{ value: '*', label: all }, ...values.concat(now === null || values.includes(now) ? [] : now).map(item => ({ value: item, label: label(item) }))], onChange: event => set(event.value === '*' ? null : event.value!) });
    const one = <T extends string>(name: string, items: readonly (readonly [T, string])[], now: T, set: (next: T) => void) => ui.select({ key: `relay-usage-${name}`, label: name, value: now, options: items.map(([item, label]) => ({ value: item, label })), onChange: event => set(event.value as T) });
    const turn = (name: string) => () => { if (!open.delete(name)) open.add(name); changed.Fire(); };
    return [
      tiles(b, [
        b.cell('Spent', `${priced.length || !totals.length ? money(formatUsd(priced.reduce((sum, cost) => sum + cost, 0n))) : 'no price'}${lent ? '*' : ''}`, unpriced ? `${plural(unpriced, 'reply', 'replies')} with no price` : ''),
        b.cell('Tokens', short(read + written), `${short(read)} in · ${short(written)} out`), b.cell('Replies', short(add(total => total.replies)), plural(add(total => total.requests), 'request', 'requests')),
      ], { key: 'sums', fill: b.c.paper, radius: 3, clip: 3, shadow: 'raised' }),
      use(b, value),
      matching ? byModel(b, totals) : small(b, `No replies in this range${thisChat ? ' in this chat' : ''}${filtered ? ' with these filters' : ''}. Relay counts every chat from the version that brought this tab on.`),
      ui.row({ key: 'search', w: 'full' }, [b.field(typed, { key: 'search', label: 'Search models', placeholder: 'Search models, e.g. kimi or opencode-go' })]),
      b.fold({ title: 'Filters', sub: narrowed() ? `${narrowed()} on` : 'provider, effort, mode, project, Relay, kind' }, open.has('filters'), turn('filters'), () => [ui.row({ w: 'full', gap: 6, wrap: true }, [
        pick('Provider', 'All providers', options.providers, filters.provider, provider => only({ provider })), pick('Effort', 'All efforts', options.efforts, filters.effort, effort => only({ effort })), pick('Mode or agent', 'All modes', options.modes, filters.mode, mode => only({ mode })),
        pick('Project', 'All projects', options.projects, filters.project, project => only({ project }), path => options.projects.some(other => other !== path && folderOf(other) === folderOf(path)) ? path : folderOf(path)),
        one('Relay on or off', RELAYS, filters.relay, relay => only({ relay })), one('Kind', KINDS, filters.kind, kind => only({ kind })),
      ])]),
      switched(b, value),
      small(b, `Every reply of every chat, Relay on or off. ${first ? `History since ${I18n.Date(Date.parse(first), 'monthDayYear')}; records older than 90 days are removed. ` : ''}${lent ? '* at public prices (Artificial Analysis or OpenRouter), all or in part; on a subscription this estimates what the plan was used for, not a bill. ' : ''}In counts tokens read new, from a cache and into a cache; out counts reasoning too. Go is billed by allowance, so its cost is its list price.`),
      credit !== null && small(b, credit),
      b.fold({ title: 'Before this history', sub: "Relay's own messages since 19 Nov" }, open.has('before'), turn('before'), () => before.rows.length ? before.rows.map(row => {
        const cell = usageCells(row);
        return ui.col({ key: row.model, w: 'full' }, [
          ui.rich([{ text: cell.model, weight: 650, color: b.c.ink }, { text: cell.effort === '-' ? ': ' : ` · ${cell.effort}: ` }, { text: `${cell.requests} request${row.requests === 1 ? '' : 's'}, ${cell.cost}` }], { size: 12, color: b.c.ink2, wrap: true, w: 'full' }),
          small(b, `in ${cell.input} · out ${cell.output} · cache read ${cell.cacheRead} · cache write ${cell.cacheWrite}`)]);
      }) : [b.say('Nothing counted before this history.')]),
    ];
  };
  /** How many filters are on, without the search. */
  const narrowed = () => [filters.provider, filters.effort, filters.mode, filters.project].filter(value => value !== null).length + Number(filters.relay !== 'any') + Number(filters.kind !== 'any');

  const draw = (b: Board, chat: Chat) => {
    const shown = log?.of === keyOf(chat) ? log.value : null, count = narrowed(), filtered = [filters.search && `"${filters.search}"`, count && plural(count, 'filter', 'filters')].filter(Boolean).join(' and ');
    return b.page('Relay usage', b.button(loading ? 'Loading…' : 'Refresh', again, { icon: 'refresh', disabled: loading }), [
      ui.row({ key: 'what', w: 'full', gap: 8, wrap: true }, [
        b.segments('Time range', RANGES, range, id => { range = id; again(); }),
        b.segments('Which chats', [{ id: 'all', label: 'All chats' }, { id: 'this', label: 'This chat' }], thisChat ? 'this' : 'all', id => { thisChat = id === 'this'; again(); }),
      ]),
      filtered ? b.note('warn', `Filtered: ${filtered}`, b.button('Clear', clear)) : null,
      error ? b.note('bad', error) : null,
      ...(shown ? figures(b, chat, shown) : [small(b, loading ? 'Loading…' : '')]),
    ]);
  };

  return {
    render: (view: View, chat: PanelProps) => view.Memo('usage', `${changed.Version()} ${typed.Version()} ${view.dark} ${keyOf(chat)}`, () => draw(board(view.dark), chat)),
    /** The tab came to the front, or shows another chat. */
    load,
  };
}
