import type { Mode } from '../relay-store.js';
import type { ModelChoice } from '../settings.js';
const ui = require('@opencode/ui');

// The strip board (DESIGN.md) in OpenCode's own widgets: its two lights, and the parts both tabs are made of. There is no style sheet here;
// each part carries its colours. The effort list, the text fields and the buttons are the app's own.

export type Bay = Mode | 'decider';
/** A holder's fill, the print on it, and the same hue as text on the board. */
type Hue = readonly [fill: HexColor, on: HexColor, text: HexColor];
type Light = Record<'bay' | 'rail' | 'paper' | 'rule' | 'ink' | 'ink2' | 'ink3' | 'alert', HexColor> & Record<Bay, Hue> & { series: readonly HexColor[] };
const DAY: Light = {
  bay: '#e3e5e0', rail: '#cdd1cb', paper: '#fcfaf4', rule: '#e2dccb', ink: '#1b1d20', ink2: '#434850', ink3: '#575c63', alert: '#a32a1f',
  plan: ['#2360d0', '#ffffff', '#1d4fae'], execute: ['#e19a1c', '#1b1d20', '#7a4d00'], review: ['#1d8553', '#ffffff', '#14663f'], decider: ['#6a4fd6', '#ffffff', '#5536c4'],
  series: ['#8a9099', '#0f8b8d', '#c2457a', '#7a6f66', '#93357f', '#8f9230'],
};
const NIGHT: Light = {
  bay: '#121315', rail: '#26282c', paper: '#2c2b27', rule: '#423e35', ink: '#efede6', ink2: '#c9c5bb', ink3: '#a39f95', alert: '#ff6f61',
  plan: ['#6a9dff', '#0d1117', '#6a9dff'], execute: ['#f2ab2f', '#0d1117', '#f2ab2f'], review: ['#4cc48c', '#0d1117', '#4cc48c'], decider: ['#a593ff', '#0d1117', '#a593ff'],
  series: ['#7f848b', '#3cc4c6', '#ee7eab', '#b3a89e', '#d47fc1', '#c6c95c'],
};
/** `share` of one colour mixed into another. */
const mix = (color: HexColor, into: HexColor, share: number): HexColor =>
  `#${[1, 3, 5].map(at => Math.round(parseInt(color.slice(at, at + 2), 16) * share + parseInt(into.slice(at, at + 2), 16) * (1 - share)).toString(16).padStart(2, '0')).join('')}`;

export type Figures = { price: string; priceTip: string; index: string; estimate: boolean; facts: string; context: string; contextTip: string | undefined };
type Press = () => unknown;
/** The figure columns: a price of two lines, an index as long as "≈36–46", a context. */
const WIDE = { price: 66, index: 46, context: 36 };

export function board(dark: boolean) {
  const c = dark ? NIGHT : DAY;
  /** Prose, small and wrapping. */
  const say = (text: string, more: UiTextProps = {}) => ui.text(text, { size: 12, lineHeight: 18, color: c.ink2, wrap: true, w: 'full', ...more });
  /** A printed field label. */
  const label = (text: string, more: UiTextProps = {}) => ui.text(text.toUpperCase(), { size: 10, weight: 600, mono: true, tracking: 0.3, color: c.ink3, noWrap: true, ...more });
  const print = (text: string, more: UiTextProps = {}) => ui.text(text, { size: 11.5, weight: 550, mono: true, tabular: true, lineHeight: 14, color: c.ink, noWrap: true, ...more });
  /** A figure in its ruled column. An estimate is in italics, so it is not read as a reading. Two lines are input over output; words wrap. */
  const figure = (text: string, w: number, help?: string, estimate = false) => {
    const lines = text.replace(' (base tier)', '').split(' / ');
    return ui.row({ w, align: 'stretch', help }, [ui.box({ w: 1, fill: c.rule }), ui.col({ grow: 1, shrink: true, justify: 'center', align: 'end' }, lines.map(line =>
      ui.rich([{ text: line, italic: estimate }], { size: 11.5, weight: 550, mono: true, tabular: true, lineHeight: 13, color: estimate ? c.ink3 : c.ink, textAlign: 'end', ...(lines.length === 1 && line.includes(' ') ? { wrap: true } : { noWrap: true }) })))]);
  };
  const figures = (shown: Figures | null) => [
    figure(shown?.price ?? '—', WIDE.price, shown?.priceTip), figure(shown?.index ?? '—', WIDE.index, shown?.facts, shown?.estimate ?? true), figure(shown?.context ?? '—', WIDE.context, shown?.contextTip)];
  /** The printed names over those columns. */
  const headings = () => [label('$/M in·out', { w: WIDE.price, textAlign: 'end' }), label('index', { w: WIDE.index, textAlign: 'end' }), label('ctx', { w: WIDE.context, textAlign: 'end' })];
  const button = (text: string, run: Press, more: UiButtonProps = {}) => ui.button({ text, size: 'small', variant: 'outline', onPress: run, ...more });
  /** Something of the board's own that is pressed, with the mouse or the keyboard. */
  const pressed = (name: string, run: Press, style: UiBoxProps, children: (UiNode | null | false)[]) => ui.row({ role: 'button', label: name, focusable: true, cursor: 'pointer', align: 'center', onPress: run, ...style }, children);
  const cross = (name: string, run: Press) => ui.iconButton({ icon: 'close-small', size: 'small', label: name, color: c.ink3, onPress: run });
  const outlined = (text: string, color: HexColor, help: string) =>
    ui.box({ border: color, borderWidth: 1.5, radius: 3, px: 5, help }, [ui.text(text.toUpperCase(), { size: 10, weight: 700, mono: true, tracking: 0.4, lineHeight: 14, color, noWrap: true })]);

  return {
    c, say, label, print, figures, headings, button, pressed, cross,
    /** A tab as a whole: its name, what scrolls, and a last row when there is one. */
    page: (name: string, end: UiNode | null, body: (UiNode | null | false)[], foot: UiNode | null = null) => ui.col({ w: 'full', h: 'full', fill: c.bay, color: c.ink }, [
      ui.row({ w: 'full', px: 14, pt: 12, pb: 8, gap: 8, align: 'center' }, [
        ui.box({ w: 22, h: 22, radius: 6, center: true, gradient: ['#4f7cff', '#9b6bff'], angle: 135 }, [ui.text('R', { size: 12, weight: 700, color: '#ffffff' })]),
        ui.text(name, { size: 15, weight: 700, color: c.ink, role: 'heading' }), ui.spacer(), end,
      ]),
      ui.col({ key: 'body', grow: 1, w: 'full', minH: 0, scrollY: true, px: 12, pt: 2, pb: 16, gap: 10 }, body), foot,
    ]),
    bay: (mode: Bay, name: string, what: string, children: (UiNode | null | false)[]) => ui.col({ key: `bay-${mode}`, w: 'full', gap: 6, pad: 8, radius: 5, fill: mix(c.rail, c.bay, 0.52), role: 'region', label: name }, [
      ui.row({ w: 'full', gap: 8, px: 2, align: 'center' }, [ui.text(name.toUpperCase(), { size: 12, weight: 750, tracking: 0.72, color: c[mode][2], role: 'heading' }), ui.text(what, { size: 12, color: c.ink2, truncate: true, shrink: true })]), ...children]),
    rule: () => ui.box({ w: 1, fill: c.rule }),
    /** One figure under its printed label, with a small line below when there is more to say. */
    cell: (name: string, value: string, more = '') => ui.col({ grow: 1, shrink: true, minW: 0, px: 10, py: 7, gap: 2 }, [label(name), print(value, { size: 16, weight: 650, lineHeight: 20 }), more ? ui.text(more, { size: 11.5, color: c.ink2, wrap: true }) : null]),
    /** Paper: what is lifted off the board. */
    paper: (style: UiBoxProps, children: (UiNode | null | false)[]) => ui.col({ w: 'full', fill: c.paper, radius: 3, shadow: 'raised', pad: 10, gap: 8, ...style }, children),
    /** One chosen model: its slot, its name, its figures, and under them what can be changed. One that is not offered is pulled out a little. */
    strip: (part: { key: string; mode: Bay; slot: string; slotHelp: string; choice: ModelChoice; figures: Figures | null; off: boolean; arrives?: boolean; second: (UiNode | null | false)[]; remove: UiNode; below?: UiNode | null }) =>
      ui.row({ key: part.key, w: 'full', pl: part.off ? 10 : 0, role: 'listitem' }, [ui.row({ grow: 1, shrink: true, fill: c.paper, radius: 3, clip: 3, shadow: 'raised', align: 'stretch', ...(part.arrives ? { enter: 'slide-left fade' } : {}) }, [
        ui.box({ w: 24, fill: c[part.mode][0], center: true, help: part.slotHelp }, [ui.text(part.slot, { size: 12, weight: 700, mono: true, color: c[part.mode][1] })]),
        ui.col({ grow: 1, shrink: true, py: 6, pl: 6, pr: 8, gap: 5 }, [
          ui.row({ w: 'full', gap: 6, align: 'stretch' }, [
            ui.col({ grow: 1, shrink: true, minW: 0, help: `${part.choice.providerID} / ${part.choice.id}` }, [ui.text(part.choice.id, { size: 12.5, weight: 650, mono: true, color: c.ink, truncate: true, w: 'full' }), ui.text(part.choice.providerID, { size: 11.5, color: c.ink2, truncate: true, w: 'full' })]),
            ...figures(part.figures),
          ]),
          ui.row({ w: 'full', gap: 6, align: 'center' }, [...part.second, part.remove]), part.below ?? null,
        ]),
      ])]),
    stamp: (text: string, mode: Bay | 'alert', help: string) => outlined(text, mode === 'alert' ? c.alert : c[mode][2], help),
    tag: (text: string, mode: Bay | null) => ui.box({ fill: mode ? c[mode][0] : c.rail, radius: 3, px: 5, py: 1 }, [ui.text(text.toUpperCase(), { size: 10, weight: 700, mono: true, tracking: 0.4, lineHeight: 14, color: mode ? c[mode][1] : c.ink2, noWrap: true })]),
    link: (key: string, text: string, mode: Bay, run: Press) => pressed(text, run, { key }, [ui.rich([{ text, underline: true }], { size: 12, weight: 600, color: c[mode][2] })]),
    /** The empty slot at the end of a bay; filled when it is the next step to take. */
    slot: (key: string, text: string, mode: Bay, filled: boolean, run: Press) => pressed(text, run, { key, w: 'full', gap: 6, px: 10, py: 7, radius: 3, border: c[mode][0], borderWidth: 1.5, ...(filled ? { fill: c[mode][0] } : { hover: mix(c[mode][0], c.bay, 0.12) }) },
      [ui.icon('plus', { size: 12, color: c[mode][filled ? 1 : 2] }), ui.text(text, { size: 12.5, weight: 600, color: c[mode][filled ? 1 : 2] })]),
    /** A row of choices of which one is on. */
    segments: <T extends string>(name: string, items: readonly { id: T; label: string; off?: boolean; help?: string }[], value: T, pick: (id: T) => unknown) => ui.row({ radius: 4, border: c.rail, fill: c.paper, clip: 4, role: 'group', label: name }, items.map(item => {
      const on = item.id === value;
      return pressed(on ? `${item.label}, chosen` : item.label, () => pick(item.id), { key: item.id, px: 8, py: 3, fill: on ? c.ink : c.paper, hover: on ? c.ink : c.rule, help: item.help, ...(item.off ? { disabled: true, opacity: 0.5 } : {}) }, [ui.text(item.label, { size: 12, weight: 600, color: on ? c.bay : c.ink, noWrap: true })]);
    })),
    note: (tone: 'warn' | 'bad' | 'ok', text: string, end: UiNode | null = null) => {
      const hue = tone === 'bad' ? c.alert : c[tone === 'ok' ? 'review' : 'execute'][0];
      return ui.row({ key: `note-${tone}-${text}`, w: 'full', gap: 8, px: 10, py: 8, radius: 4, align: 'center', fill: mix(hue, c.paper, 0.11), border: mix(hue, c.paper, 0.38), role: tone === 'bad' ? 'alert' : 'status', label: text }, [
        tone !== 'ok' && ui.icon('warning', { size: 14, color: hue }), say(text, { color: c.ink, w: undefined, grow: 1, shrink: true }), end]);
    },
    /** A warning line inside a bay. */
    warning: (text: string) => ui.row({ key: `warning-${text}`, w: 'full', gap: 6, px: 2 }, [ui.icon('warning', { size: 13, color: c.alert }), say(text, { color: c.alert, w: undefined, grow: 1, shrink: true })]),
    /** A part folded away under its title. What is inside is built only while it is open. `where` tells two folds with one title apart. */
    fold: (part: { title: string; sub?: string; where?: string; fine?: Bay }, open: boolean, turn: Press, body: () => (UiNode | null | false)[]) => {
      const name = `${open ? 'Hide' : 'Show'} ${part.where ? `${part.where}: ` : ''}${part.title}`, icon = ui.icon(open ? 'chevron-down' : 'chevron-right', { size: 12, color: part.fine ? c[part.fine][2] : c.ink2 });
      const head = part.fine ? pressed(name, turn, { gap: 4, px: 2 }, [icon, ui.rich([{ text: part.title, underline: true }], { size: 11.5, color: c[part.fine][2] })])
        : pressed(name, turn, { w: 'full', gap: 6, px: 10, py: 8, radius: 4, hover: mix(c.rail, c.bay, 0.7) }, [icon, ui.text(part.title, { size: 12.5, weight: 600, color: c.ink }), ui.spacer(), part.sub ? ui.text(part.sub, { size: 11.5, color: c.ink2, truncate: true, shrink: true }) : null]);
      return ui.col({ key: `fold-${part.where ?? ''}-${part.fine ? 'fine' : 'drawer'}-${part.title}`, w: 'full', radius: 4, ...(part.fine ? {} : { fill: mix(c.rail, c.bay, 0.4) }) }, [head, open && ui.col({ w: 'full', gap: 8, ...(part.fine ? { px: 2, pt: 4 } : { px: 10, pt: 2, pb: 10 }) }, body())]);
    },
    /** The app's text field on the board's paper. */
    field: (editor: Editor, props: { key: string; label: string; placeholder: string; keys?: string[]; onSubmit?: UiHandler }) =>
      ui.box({ grow: 1, shrink: true, minW: 0, fill: c.paper, border: editor.Focused() ? c.plan[0] : c.rail, radius: 4, px: 8, py: 4 }, [ui.field({ editor, variant: 'bare', ...props })]),
    /** The same as a ruled line on a strip. The row around the field gives it its height: in a column the app counts a bare field as none. */
    ruled: (editor: Editor, mode: Bay, props: { label: string; placeholder: string; onSubmit: UiHandler }) =>
      ui.col({ grow: 1, shrink: true, minW: 0 }, [ui.row({ w: 'full', py: 2 }, [ui.field({ editor, variant: 'bare', ...props })]), ui.box({ w: 'full', h: 1, fill: editor.Focused() ? c[mode][0] : c.rule })]),
  };
}
export type Board = ReturnType<typeof board>;
