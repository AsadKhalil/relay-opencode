import { formatUsd, parseUsd } from '../costs.js';
import type { ListedModel } from '../inventory.js';
import { hostVariant, modelName, modes, USE_FOR_MAX, type Decision, type Mode, type ModeChoice, type RelaySettings } from '../relay-store.js';
import {
  borrowedNote, cheapestDecider, checksLine, contextLabel, decisionLine, hintCell, hintText, indexLabel, indexTip, modelFacts, modelRows, nextEffort, noDeciderNote, ownChoiceNote, ownChoicePart,
  priceCell, priceTip, privacyNote, recentLine, severalModelsHint, switchHint, toldTo, tryLine, versionLabel, type OwnChoicePart, type TableOrder,
} from '../relay-view.js';
import { describeError, modeLabel, reviewRules, safeHead } from '../router.js';
import { offered, type ModelChoice } from '../settings.js';
import type { UsageTotal } from '../usage-log.js';
import { money, rangeOf, short } from '../usage-view.js';
import { board, type Board, type Figures } from './board.js';
import type { Calls, Chat, Place, RelayView, Score } from './calls.js';
const ui = require('@opencode/ui');

// The Relay panel: the settings as a strip board (DESIGN.md). Each mode is a bay and each chosen model a strip in it, with its slot, its
// figures and its "use it for" line; the decider is the controller above the bays.

const BAYS: readonly [Mode, string][] = [['plan', 'Thinks, explains and plans. Cannot change files.'], ['execute', 'Writes, changes, fixes and runs. Can change files.'], ['review', 'Checks existing work and reports. Cannot change files.']];
const CHEAP = 'A cheap, fast decision model is enough to pick the mode. Each provider suggests its smallest one for routing.';
const GONE = 'OpenCode no longer offers this model: remove it, or reconnect its provider';
const PRICES = "For a model OpenCode lists no price for, such as Claude through a subscription login, Relay can take its prices and its intelligence index from Artificial Analysis. Make a free key at artificialanalysis.ai and save it here. It is kept in OpenCode's plugin storage on this machine, sent only to Artificial Analysis, and never shown again.";
const ORDERS: { value: TableOrder; label: string }[] = [{ value: 'provider', label: 'By provider' }, { value: 'price', label: 'Cheapest first' }, { value: 'context', label: 'Largest context' }, { value: 'index', label: 'Highest index' }];
const ROW = 42, RACK = 320;

type Note = { text: string; bad: boolean };
type Change = Partial<Pick<RelaySettings, 'modes' | 'decider'>> & { backup?: ModelChoice | null };
/** Gives the parts to save, or null when nothing is different. `backup` is only named when it changes: left out, the server keeps it. */
type Edit = (settings: RelaySettings) => Change | null;
/** Whose list of models is open. */
type Rack = Mode | 'decider' | 'backup';
/** What is known of one project folder. A chat is drawn from its own folder's only, so another project's models never show in it. */
type Home = Place & {
  asked: boolean; waiting: number; decisions: Decision[]; models?: ListedModel[]; missing?: string; relay?: RelayView; /** On their way to the server. */ edits: Edit[]; scores?: { source: string | null; note: string | null; of: Map<string, Score> };
  own?: Record<Mode, OwnChoicePart>; spend?: { spent: string; tokens: string; replies: string }; error?: string; refused?: string; trying?: boolean; tried?: Note; keying?: boolean; keyNote?: Note;
};
type Rated = ListedModel & { score: Score | undefined; index: number | null; borrowed: ReturnType<typeof lentOf> };

const same = (a: ModelChoice, b: ModelChoice) => modelName(a) === modelName(b);
const isModel = (choice: ModelChoice | null | undefined, model: Pick<ListedModel, 'providerID' | 'id'>) => !!choice && choice.providerID === model.providerID && choice.id === model.id;
const lentOf = (score: Score | undefined) => score?.prices ? { ...score.prices, from: score.pricesFrom } : null;
/** A hint's range in whole points, so it fits its column ("≈47–61"); the sentence behind it keeps the decimals. */
const compact = (text: string) => text.includes('–') ? text.replace(/(\d+)\.\d+/g, '$1') : text;
/** A model's figures: its price, its index (its own at this effort, when that effort has one) and its context, each with the sentence behind it. */
function figuresOf(model: ListedModel, score: Score | undefined, variant: string | null): Figures {
  const lent = lentOf(score), price = priceCell(model.cost, lent), index = score?.efforts.find(effort => effort.variant === variant)?.index ?? score?.index ?? null, context = model.limit.context || score?.context || 0;
  return {
    price, priceTip: `${priceTip(lent) ?? 'Price for 1M tokens, input over output, as OpenCode lists it'}${price.includes('(base tier)') ? '; the base tier: more for long chats' : ''}`,
    index: index === null ? compact(hintCell(score?.hint)) : indexLabel(index), estimate: index === null, facts: modelFacts(model, score, variant),
    context: contextLabel(context), contextTip: !context ? 'Context size not listed' : score?.context ? "From OpenRouter's list: OpenCode lists none" : undefined,
  };
}
const tidy = (text: string) => text.replace(/\s+/g, ' ').trim();

export function relayPanel(ctx: WindowContext, { ask, fresh, outdate, changed, placeOf }: Calls) {
  const { Dialog, I18n, Layout, System } = ctx.services, homes = new Map<string, Home>(), open = new Set<string>(), fields: Editor[] = [];
  const field = () => { const editor = ctx.CreateEditor(), draw = () => changed.Fire(); fields.push(editor); editor.SetText(''); editor.Changed.Connect(draw); editor.FocusChanged.Connect(draw); return editor; };
  const search = field(), sample = field();
  let rack: Rack | null = null, provider = '', order: TableOrder = 'provider', added = '';

  const homeOf = (chat: Chat) => {
    const place = placeOf(chat), key = `${place.server} ${place.directory}`;
    let home = homes.get(key); if (!home) homes.set(key, home = { ...place, asked: false, waiting: 0, decisions: [], edits: [] });
    return home;
  };

  // ---- loading ----
  const partOf = (home: Home, name: string) => `${name} ${home.server} ${home.directory}`;
  const part = <T>(home: Home, name: string, answer: Promise<T>, keep: (value: T) => void, miss: (why: string) => void = () => {}) => { home.waiting++; return fresh(partOf(home, name), answer.finally(() => { home.waiting--; }), keep, miss); };
  const take = (home: Home, relay: RelayView) => { home.relay = relay; home.decisions = relay.decisions; home.error = undefined; };
  const loadSettings = (home: Home) => part(home, 'settings', ask(home, 'getRelay'), relay => take(home, relay), why => { home.error = why; });
  const loadOwn = (home: Home) => part(home, 'own', ask(home, 'getOwnChoice'), ({ modes }) => { home.own = modes; }, () => { home.own = undefined; });
  const loadRecent = (home: Home) => part(home, 'recent', ask(home, 'getRelayDecisions'), ({ decisions }) => { home.decisions = decisions; });
  const loadSpend = (home: Home) => {
    const now = System.Now(), week = { ...rangeOf('7d', now, System.UtcOffset(now)), search: '', provider: null, effort: null, mode: null, relay: 'any', kind: 'any', project: null };
    return part(home, 'spend', ask(home, 'getUsageLog', week), ({ totals }) => {
      const priced = totals.flatMap(total => total.cost === null ? [] : [parseUsd(total.cost)]), add = (count: (total: UsageTotal) => number) => short(totals.reduce((sum, total) => sum + count(total), 0));
      home.spend = {
        spent: `${priced.length ? money(formatUsd(priced.reduce((sum, usd) => sum + usd, 0n))) : totals.length ? 'no price' : '$0'}${totals.some(total => total.cost !== null && total.aaPriced) ? '*' : ''}`,
        tokens: add(total => total.input + total.output + total.reasoning + total.cacheRead + total.cacheWrite), replies: add(total => total.replies),
      };
    }, () => { home.spend = undefined; });
  };
  const load = (home: Home) => {
    home.asked = true; home.refused = undefined;
    void loadSettings(home).then(() => fill(home)); void loadSpend(home);
    void part(home, 'models', ask(home, 'listModels'), ({ models }) => { home.models = models.filter(model => model.enabled && model.status !== 'deprecated'); home.missing = undefined; }, why => { home.missing = why; });
    // Asked for apart from the rest: a list that is slow or missing holds nothing up. Relay's own choice is worked out from what this call stores, so it comes after.
    void part(home, 'scores', ask(home, 'listIntelligence'), ({ source, note, scores }) => { home.scores = { source, note, of: new Map(scores.map(score => [`${score.providerID}/${score.id}`, score])) }; }, why => { home.scores = { source: null, note: why, of: new Map() }; }).then(() => loadOwn(home));
    changed.Fire();
  };

  // ---- saving: one change after the other, each made on the newest settings, so a line left just before another press is not lost ----
  let queue: Promise<void> = Promise.resolve();
  /** The settings as they are once the changes on their way are saved. The panel shows these, so the next change is made on what the person sees. */
  const soon = (home: Home, { settings }: RelayView) => home.edits.reduce<RelaySettings>((now, change) => { const { backup = now.backup, ...next }: Change = change(now) ?? {}; return { ...now, ...next, backup: backup ?? undefined }; }, settings);
  const save = async (home: Home, change: Edit) => {
    for (let again = true; ; again = false) {
      const settings = home.relay?.settings, next = settings && change(settings); if (!next) return;
      try {
        const relay = await ask(home, 'saveRelay', { revision: settings.revision, modes: settings.modes, decider: settings.decider, ...next });
        outdate(partOf(home, 'settings')); home.refused = undefined; take(home, relay); fill(home); void loadOwn(home); return;
      } catch (error) {
        const why = describeError(error, 'Relay did not answer.');
        // Without `fill`: a line that could not be saved stays in its field.
        await loadSettings(home);
        // Another window saved first: the change is made once more, on what that window saved.
        if (!again || !/stale settings/i.test(why)) { home.refused = `Could not save: ${why}`; return; }
      }
    }
  };
  const edit = (home: Home, change: Edit) => {
    home.edits.push(change); changed.Fire();
    queue = queue.then(() => save(home, change)).finally(() => { home.edits.shift(); changed.Fire(); });
  };
  const editList = (home: Home, mode: Mode, change: (list: ModeChoice[]) => ModeChoice[]) => edit(home, ({ modes }) => ({ modes: { ...modes, [mode]: change(modes[mode]) } }));

  // ---- the "use it for" lines: one field for each choice, saved when it is left or Enter is pressed ----
  const lines = new Map<string, { editor: Editor; home: Home; save: () => void }>();
  const lineOf = (home: Home, mode: Mode, choice: ModeChoice) => {
    const key = `${home.server} ${mode} ${modelName(choice)}`, found = lines.get(key);
    if (found) { found.home = home; return found; }
    const editor = field(), line = { editor, home, save: () => {
      const useFor = safeHead(tidy(editor.Text()), USE_FOR_MAX).trimEnd();
      if (editor.Text() !== useFor) editor.SetText(useFor);
      edit(line.home, ({ modes }) => modes[mode].some(item => same(item, choice) && item.useFor !== useFor) ? { modes: { ...modes, [mode]: modes[mode].map(item => same(item, choice) ? { ...item, useFor } : item) } } : null);
    } };
    editor.SetText(choice.useFor);
    editor.FocusChanged.Connect(on => { if (!on) line.save(); });
    lines.set(key, line);
    return line;
  };
  /** Puts the saved lines in their fields, but never in the one that is being typed in. */
  const fill = (home: Home) => { if (home.relay) for (const mode of modes) for (const choice of soon(home, home.relay).modes[mode]) { const { editor } = lineOf(home, mode, choice); if (!editor.Focused() && editor.Text() !== choice.useFor) editor.SetText(choice.useFor); } };

  // ---- what is pressed ----
  const turn = (name: string) => { if (!open.delete(name)) open.add(name); changed.Fire(); };
  const closeRack = () => { rack = null; changed.Fire(); };
  /** Escape: closes the list, and gives the keyboard back to what opened it. */
  const leaveRack = () => { const key = `relay-open-${rack}`; closeRack(); void task.wait().then(() => Layout.Focus(key)); };
  /** One list of models is open at a time, and it starts afresh. */
  const openRack = (what: Rack) => { rack = what; provider = ''; order = 'provider'; search.SetText(''); changed.Fire(); void task.wait().then(() => search.Focus()); };
  search.KeyPressed.Connect(leaveRack);
  /** What Relay would do with a sample message. Nothing is switched, sent or recorded. */
  const tryIt = async (home: Home) => {
    const text = sample.Text(); if (home.trying || !text.trim() || !home.relay?.settings.decider) return;
    home.trying = true; changed.Fire();
    try { const answer = await ask(home, 'testDecider', { text }); home.tried = { text: tryLine(answer), bad: answer.mode === null }; }
    catch (error) { home.tried = { text: describeError(error, 'Could not ask the decider.'), bad: true }; }
    home.trying = false; changed.Fire();
  };
  const setKey = async (home: Home, key: string | null) => {
    if (home.keying) return;
    home.keying = true; changed.Fire();
    try {
      const { saved, note } = await ask(home, 'setPriceKey', { key });
      home.keyNote = { bad: !!note, text: !saved ? 'Key removed.' : note ? `Key saved, but ${note}.` : 'Key saved. Prices and the index now come from Artificial Analysis.' };
      load(home);
    } catch (error) { home.keyNote = { bad: true, text: describeError(error, 'Could not save the key.') }; }
    home.keying = false; changed.Fire();
  };
  /** The key is typed into the app's own hidden box: it is in no field of the panel, and only `setPriceKey` gets it. */
  const askKey = async (home: Home) => {
    const key = (await Dialog.PromptAsync({ title: 'Artificial Analysis key', body: "Kept in OpenCode's plugin storage on this machine, and sent only to Artificial Analysis.", placeholder: 'Paste a key', confirmLabel: 'Save', secret: true }))?.trim();
    if (key) await setKey(home, key);
  };

  // ---- drawing ----
  const scoreOf = (home: Home, model: ListedModel) => home.scores?.of.get(`${model.providerID}/${model.id}`);
  const rated = (home: Home) => (model: ListedModel): Rated => { const score = scoreOf(home, model); return { ...model, limit: { ...model.limit, context: model.limit.context || score?.context || 0 }, score, index: score?.index ?? null, borrowed: lentOf(score) }; };
  const noteOf = (b: Board, note: Note | undefined) => note ? b.note(note.bad ? 'bad' : 'ok', note.text) : null;
  /** The effort of a choice: a list when the model has efforts, without those that `taken` rules out. `place` is its strip, whichever model is on it: the app finds a list by its key in the whole window. */
  const effortOf = (place: string, name: string, choice: ModelChoice, model: ListedModel | undefined, taken: (variant: string | null) => boolean, pick: (variant: string | null) => void) => model?.variants.length
    ? ui.select({ key: `relay-effort-${place}`, label: `Effort for ${name}`, value: choice.variant ?? 'default', options: [null, ...model.variants].filter(variant => variant === choice.variant || !taken(variant)).map(variant => ({ value: variant ?? 'default', label: variant ?? 'default' })), onChange: event => pick(hostVariant(event.value)) })
    : choice.variant ? ui.text(choice.variant, { size: 12 }) : null;

  /** The list a model is picked from: a search, a provider and an order, then one row for each model with its figures. */
  const rackOf = (b: Board, title: string, all: Rated[], part: { action: string; name: (model: Rated) => string; can: (model: Rated) => boolean; mark: (model: Rated) => string; tip?: (model: Rated) => string | undefined; pick: (model: Rated) => void }) => {
    const rows = modelRows(all, { query: search.Text(), provider, order }), providers = [...new Set(all.map(model => model.providerID))].sort();
    const row = (at: number) => {
      const model = rows[at]!, figures = figuresOf(model, model.score, null);
      return ui.row({ w: 'full', h: ROW, gap: 6, px: 4, align: 'center', role: 'listitem' }, [
        ui.col({ grow: 1, shrink: true, minW: 0 }, [ui.text(model.name, { size: 12.5, weight: 600, color: b.c.ink, truncate: true, w: 'full' }), ui.text(`${model.providerID}${part.mark(model)}`, { size: 11.5, color: b.c.ink2, truncate: true, w: 'full' })]),
        ui.row({ h: 28, gap: 6, align: 'stretch' }, b.figures({ ...figures, facts: model.index === null ? hintText(model.score?.hint) : indexTip({ matched: model.score?.matched ?? null, from: model.score?.from ?? null, variants: model.variants }) })),
        b.button(part.action, () => part.pick(model), { label: part.name(model), disabled: !part.can(model), help: part.tip?.(model) }),
      ]);
    };
    return ui.frame({ key: 'rack', w: 'full', fill: b.c.paper, radius: 3, shadow: 'raised', pad: 8, gap: 6, role: 'group', label: title, keys: ['Escape'], onKey: leaveRack }, [
      ui.row({ w: 'full', gap: 6, align: 'center' }, [b.field(search, { key: 'search', label: 'Search models', placeholder: 'Search, e.g. sonnet or ollama', keys: ['Escape'] }), b.button('Done', closeRack)]),
      ui.row({ w: 'full', gap: 6, align: 'center' }, [
        ui.select({ key: 'relay-provider', label: 'Provider', value: provider || '*', options: [{ value: '*', label: `All providers (${all.length})` }, ...providers.map(id => ({ value: id, label: `${id} (${all.filter(model => model.providerID === id).length})` }))], onChange: event => { provider = event.value === '*' ? '' : event.value!; changed.Fire(); } }),
        ui.select({ key: 'relay-order', label: 'Order', value: order, options: ORDERS, onChange: event => { order = event.value as TableOrder; changed.Fire(); } }),
      ]),
      rows.length > 0 && ui.row({ w: 'full', gap: 6, pl: 4, pr: 53 }, [b.label('model', { grow: 1 }), ...b.headings()]),
      rows.length > 0 && ui.virtualList({ key: 'models', w: 'full', h: Math.min(RACK, rows.length * ROW), count: rows.length, estimatedRowHeight: ROW, version: `${changed.Version()} ${b.c.bay}`, rowKey: at => `${rows[at]!.providerID}/${rows[at]!.id}`, renderRow: row }),
      b.say(rows.length ? `${rows.length} of ${all.length} models` : 'No model matches. Try fewer words, or All providers.', { size: 11.5 }),
      rows.some(model => priceCell(model.cost, model.borrowed).endsWith('*')) && b.say(borrowedNote, { size: 11.5 }),
    ]);
  };

  /** The decider or its backup: its strip, or the empty slot, and its list of models while that is open. */
  const controller = (b: Board, home: Home, relay: RelayView, backup: boolean) => {
    const what = backup ? 'backup' : 'decider', the = backup ? 'the backup decider' : 'the decider', { settings } = relay, choice = backup ? settings.backup : settings.decider, model = choice && offered(relay.deciders, choice);
    /** `now` is the one that is changed or taken away: when another window has chosen another model since, that one stays. */
    const put = (next: ModelChoice | null, now?: ModelChoice) => edit(home, saved => now && !(saved[what] && same(saved[what], now)) ? null : backup ? { backup: next } : { decider: next });
    const deciders = rack === what ? relay.deciders.filter(item => item.enabled && item.status !== 'deprecated').map(rated(home)) : [], cheapest = cheapestDecider(deciders);
    return [
      choice ? b.strip({
        key: what, mode: 'decider', slot: backup ? 'B' : 'D', slotHelp: backup ? 'The backup decider, asked when the decider gives no answer' : 'The decider', choice, off: !model, figures: model ? figuresOf(model, scoreOf(home, model), choice.variant) : null,
        second: [effortOf(what, the, choice, model ?? undefined, () => false, variant => put({ ...choice, variant }, choice)), !model && b.stamp('unavailable', 'alert', GONE),
          b.link(`relay-open-${what}`, `${rack === what ? 'Keep this' : 'Change the'} ${what}`, 'decider', () => rack === what ? closeRack() : openRack(what)), ui.spacer()],
        remove: b.cross(`Remove ${the} ${choice.providerID} / ${choice.id}`, () => put(null, choice)),
      }) : rack !== what && b.slot(`relay-open-${what}`, backup ? 'Choose a backup decider' : 'Choose a decider', 'decider', !backup, () => openRack(what)),
      ...(rack === what ? [b.say(CHEAP), rackOf(b, `Choose ${the}`, deciders, {
        action: 'Use', name: item => `Use ${item.name} from ${item.providerID} as ${the}`, can: item => !isModel(settings.decider, item) && !(backup && isModel(settings.backup, item)),
        mark: item => `${backup && isModel(settings.decider, item) ? ' · the decider' : isModel(choice, item) ? ' · in use' : ''}${cheapest === `${item.providerID}/${item.id}` ? ' · cheapest' : ''}`,
        pick: item => { closeRack(); put({ providerID: item.providerID, id: item.id, variant: null }); },
      })] : []),
    ];
  };

  const bayOf = (b: Board, home: Home, relay: RelayView, mode: Mode, what: string) => {
    const name = modeLabel(mode), list = relay.settings.modes[mode], own = home.own?.[mode] ?? null, gone = (choice: ModeChoice) => !!home.models && !offered(home.models, choice);
    const strips = list.map((choice, at) => {
      const model = home.models && offered(home.models, choice), shown = `${choice.id}${choice.variant ? ` at ${choice.variant}` : ''}`, stamp = ownChoicePart(own, choice), line = lineOf(home, mode, choice), over = tidy(line.editor.Text()).length - USE_FOR_MAX;
      return b.strip({
        // The model and which of its strips this is, not its effort: a strip that keeps its key keeps the keyboard when the effort changes.
        key: `${choice.providerID}/${choice.id} ${list.slice(0, at).filter(item => isModel(item, choice)).length}`, mode, slot: String(at + 1), slotHelp: at ? `Slot ${at + 1}` : 'First: used when no line fits', choice, off: gone(choice), arrives: added === `${mode} ${modelName(choice)}`, figures: model ? figuresOf(model, scoreOf(home, model), choice.variant) : null,
        second: [
          effortOf(`${mode}-${at}`, `${shown} in ${name}`, choice, model, variant => list.some(item => same(item, { ...choice, variant })), variant => {
            // What stands in the line goes along.
            lineOf(home, mode, { ...choice, variant }).editor.SetText(line.editor.Text());
            editList(home, mode, items => items.map(item => same(item, choice) ? { ...item, variant } : item));
          }),
          gone(choice) && b.stamp('unavailable', 'alert', GONE), stamp ? b.stamp(stamp.replace(/^Relay: | \(.*\)$/g, ''), mode, stamp) : null,
          b.ruled(line.editor, mode, { label: `What ${shown} is for in ${name}`, placeholder: 'Use it for…', onSubmit: line.save }),
        ],
        remove: b.cross(`Remove ${choice.providerID} / ${choice.id}${choice.variant ? ` / ${choice.variant}` : ''} from ${name}`, () => editList(home, mode, items => items.filter(item => !same(item, choice)))),
        below: over > 0 ? b.say(`At most ${USE_FOR_MAX} characters: the last ${over} are left out.`, { size: 11.5, color: b.c.alert }) : null,
      });
    });
    const inList = (model: ListedModel) => list.some(choice => isModel(choice, model)), why = ownChoiceNote(own), title = list.some(choice => choice.useFor) ? 'Your lines decide between these' : 'No lines: Relay picks by the size of the work', fold = `${mode} lines`;
    return b.bay(mode, name, what, [
      ...strips,
      !list.length && b.say(`None yet: /relay leaves the chat as it is for ${name}.`),
      list.some(gone) && b.warning(`${GONE}.`),
      list.length > 1 && b.fold({ title, where: name, fine: mode }, open.has(fold), () => turn(fold), () => [b.say(severalModelsHint)]),
      why !== null && b.warning(why),
      mode === 'review' && b.say(checksLine(relay.checks)),
      rack !== mode ? b.slot(`relay-open-${mode}`, `Add a model to ${name}`, mode, false, () => openRack(mode)) : rackOf(b, `Add a model to ${name}`, (home.models ?? []).map(rated(home)), {
        action: 'Add', name: model => `Add ${model.name} from ${model.providerID} to ${name}`, can: model => nextEffort(list, model) !== undefined,
        mark: model => `${model.capabilities.tools ? '' : ' · no tools'}${inList(model) ? ' · in the list' : ''}`, tip: model => inList(model) ? 'Adds it once more, with another effort' : undefined,
        // It goes in with the default effort, or with the first effort that is not in the list yet; the effort is changed on its strip.
        pick: model => {
          const variant = nextEffort(list, model); if (variant === undefined) return;
          const choice = { providerID: model.providerID, id: model.id, variant, useFor: '' };
          added = `${mode} ${modelName(choice)}`;
          editList(home, mode, items => items.some(item => same(item, choice)) ? items : [...items, choice]);
        },
      }),
    ]);
  };

  const costStrip = (b: Board, spend: Home['spend']) => {
    return b.pressed('Open Relay usage', () => Layout.OpenPanel('usage'), { key: 'spend', w: 'full', fill: b.c.paper, hover: b.c.rule, radius: 3, clip: 3, shadow: 'raised', align: 'stretch' }, [
      b.cell('7-day spend', spend?.spent ?? '…'), b.rule(), b.cell('Tokens', spend?.tokens ?? '…'), b.rule(), b.cell('Replies', spend?.replies ?? '…'), b.rule(),
      ui.row({ px: 10, gap: 4, align: 'center' }, [ui.text('Usage', { size: 12.5, weight: 600, color: b.c.plan[2] }), ui.icon('arrow-right', { size: 12, color: b.c.plan[2] })])]);
  };
  const logOf = (b: Board, decisions: readonly Decision[]) => {
    const today = I18n.Date(System.Now(), 'monthDayYear'), columns = (cells: UiNode[], more: UiBoxProps) => ui.row({ w: 'full', gap: 8, align: 'center', ...more }, cells);
    return b.paper({ gap: 5, role: 'list', label: 'Recent choices' }, [
      columns([b.label('when', { w: 58 }), b.label('mode', { w: 58 }), b.label('model', { grow: 1 }), b.label('sure', { w: 34, textAlign: 'end' }), b.label('reply', { w: 60, textAlign: 'end' })], {}),
      ...decisions.map((item, at) => {
        const time = Date.parse(item.at), line = `${I18n.Date(time, 'monthDayTime')} · ${recentLine(item)}`, cost = item.reply?.total?.costUsd ?? item.reply?.costUsd;
        return columns([
          b.print(I18n.Date(time, I18n.Date(time, 'monthDayYear') === today ? 'time' : 'monthDay'), { w: 58, color: b.c.ink2 }), ui.row({ w: 58 }, [b.tag(item.mode ? modeLabel(item.mode) : 'none', item.mode)]),
          ui.text(item.model ? item.model.slice(item.model.indexOf('/') + 1) : item.note ?? (item.kind === 'helper' ? 'left as it was' : 'nothing switched'), { size: 12, color: b.c.ink, grow: 1, shrink: true, truncate: true }),
          b.print(item.confidence === null ? '—' : `${Math.round(item.confidence * 100)}%`, { w: 34, textAlign: 'end' }), b.print(cost ? `$${cost}` : '—', { w: 60, textAlign: 'end', truncate: true }),
        ], { key: `${item.at} ${at}`, role: 'listitem', label: line, help: line });
      }),
    ]);
  };

  const draw = (b: Board, home: Home) => {
    const { models } = home, relay = home.relay && { ...home.relay, settings: soon(home, home.relay) }, { ink, ink2 } = b.c, code = (text: string) => ({ text, mono: true, weight: 600, color: ink }), told = relay?.settings.decider?.providerID ?? null, backup = relay?.settings.backup?.providerID ?? null;
    const drawer = (title: string, sub: string | undefined, body: () => (UiNode | null | false)[]) => b.fold({ title, sub }, open.has(title), () => turn(title), body);
    const sends = `What it sends to ${toldTo(told, backup)}`, wrong = home.refused ?? (home.missing && !home.error ? `Could not load the models: ${home.missing}` : null);
    const source = !home.scores ? 'Index: loading…' : !home.scores.source ? `Index: not shown (${home.scores.note}).`
      : `Index: ${home.scores.source}. For a model with efforts it is the highest effort's score; lower efforts score less.${home.scores.note ? ` (${home.scores.note})` : ''}`;
    return b.page('Relay', null, [
      ui.rich([{ text: 'Type ' }, code('/relay'), { text: ' and a message: Relay picks Plan, Execute or Review, switches the chat to your model for it, and sends the message. ' }, code('/relay on'), { text: ' does it for every message in a chat.' }], { size: 12.5, lineHeight: 19, color: ink2, wrap: true, w: 'full' }),
      home.error ? b.note('bad', `Could not load Relay's settings: ${home.error}`) : null,
      ...(relay ? [
        relay.settings.decider === null && b.note('warn', noDeciderNote),
        b.bay('decider', 'Decider', 'Picks the mode and model for each message.', [
          ...controller(b, home, relay, false), ...(relay.settings.decider ? controller(b, home, relay, true) : []),
          b.say(decisionLine(home.decisions[0])),
          ui.row({ w: 'full', gap: 6, align: 'center' }, [
            b.field(sample, { key: 'sample', label: 'A sample message to try the decider with', placeholder: 'Try a message, e.g. fix the login test', onSubmit: () => tryIt(home) }),
            b.button(home.trying ? 'Asking…' : 'Try', () => tryIt(home), { icon: 'enter', disabled: home.trying || !sample.Text().trim() || !relay.settings.decider }),
          ]),
          noteOf(b, home.tried),
          b.fold({ title: sends, fine: 'decider' }, open.has('sends'), () => turn('sends'), () => [b.say(privacyNote(told, backup))]),
        ]),
        costStrip(b, home.spend),
        ui.row({ w: 'full', pl: 38, pr: 16, gap: 6 }, [b.label('model', { grow: 1 }), ...b.headings()]),
        ...BAYS.map(([mode, what]) => bayOf(b, home, relay, mode, what)),
        ui.col({ w: 'full', gap: 4 }, [
          drawer('Recent choices', `${home.decisions.length} of the last 20`, () => [home.decisions.length ? logOf(b, home.decisions) : b.say('No /relay message yet.')]),
          drawer('Prices from Artificial Analysis', relay.priceKey ? 'key saved' : 'no key', () => [
            b.say(PRICES), ui.row({ gap: 6 }, [b.button(home.keying ? 'Saving…' : 'Save a key', () => askKey(home), { disabled: home.keying }), b.button('Remove the key', () => setKey(home, null), { disabled: home.keying || !relay.priceKey })]), noteOf(b, home.keyNote)]),
          drawer('How Relay works', undefined, () => [switchHint, severalModelsHint, source, borrowedNote, 'These settings are the same in every project.', 'OpenCode updates Relay: see its Settings, Extensions, Plugins.'].map(text => b.say(text))),
          drawer('Review rules', 'added to every review', () => [b.paper({}, [ui.text(reviewRules, { size: 11.5, mono: true, lineHeight: 17, color: ink2, wrap: true, selectable: true, w: 'full' })])]),
        ]),
      ] : []),
    ], ui.col({ w: 'full' }, [wrong ? ui.row({ w: 'full', px: 12, pt: 8 }, [b.note('bad', wrong)]) : null, ui.row({ w: 'full', px: 14, py: 7, gap: 8, align: 'center' }, [
      ui.text(`${models ? `${models.length} model${models.length === 1 ? '' : 's'} available` : home.waiting ? 'Loading…' : 'No models loaded'}${home.edits.length ? ' · saving…' : ''}`, { size: 11.5, color: ink2, role: 'status' }), ui.spacer(),
      ui.text(versionLabel, { size: 11.5, mono: true, color: ink2, help: 'The Relay version this panel runs' }), b.button('Refresh', () => load(home), { icon: 'refresh' }),
    ])]));
  };

  return {
    render: (view: View, props: PanelProps) => {
      const home = homeOf(props);
      if (!home.asked) { home.asked = true; task.defer(load, home); }
      // A moved text cursor or a selection is no event: only the version of its field tells.
      return view.Memo('relay', `${changed.Version()} ${fields.map(item => item.Version()).join()} ${view.dark} ${home.server} ${home.directory}`, () => draw(board(view.dark), home));
    },
    /** The panel came to the front, or shows another chat. */
    load: (chat: Chat) => load(homeOf(chat)),
    /** Something happened in the chat on the screen: a choice may be new, or, once the chat is done, its reply `counted`. */
    news: (chat: Chat, counted: boolean) => { const home = homeOf(chat); void loadRecent(home); if (counted) void loadSpend(home); },
  };
}
