// Checks a bench run's usage-tab answers (results.json `usageTab`) against the runner's own record of every request. Read-only, offline.
// Usage: npx tsx scripts/bench/tab-check.ts <results.json> (a run of the off and on-one sides; on-one starts every chat on the strong model)
import { readFileSync } from 'node:fs';
import { formatUsd, parseUsd } from '../../src/costs.js';

type Prices = { inputPerMillion: string | null; outputPerMillion: string | null; cacheReadPerMillion: string | null; cacheWritePerMillion: string | null };
type Entry = { model: string; turn?: number; cost: string; tokens: { input: number; output: number; reasoning: number; cache: { read: number; write: number } } };
type Chat = { task: string; side: string; passed: boolean; testTail: string; entries: Entry[]; decisions: { mode: string | null; model: string | null; note: string | null }[] };
const results = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as { models: { strong: string; cheap: string }; prices: Record<string, Prices>; chats: Chat[]; usageTab: any };
const { strong } = results.models, kimi = results.prices[strong]!;
const usd = (value: bigint) => `$${formatUsd(value < 0n ? -value : value)}${value < 0n ? ' (below 0)' : ''}`;
const at = (tokens: number, perMillion: string | null) => perMillion === null ? null : BigInt(Math.max(0, Math.round(tokens))) * parseUsd(perMillion) / 1_000_000n;
/** Tokens times each kind's price, as the tab's priceTotal does; null when a kind with tokens has no price (as switching's costAt). */
function priced(t: { input: number; output: number; read: number; write: number }, p: Prices): bigint | null {
  const parts = [[t.input, p.inputPerMillion], [t.output, p.outputPerMillion], [t.read, p.cacheReadPerMillion], [t.write, p.cacheWritePerMillion]] as const;
  if (parts.some(([count, price]) => count > 0 && price === null)) return null;
  return parts.reduce((sum, [count, price]) => sum + (at(count, price) ?? 0n), 0n);
}

const on = results.chats.filter(chat => chat.side === 'on-one'), off = results.chats.filter(chat => chat.side === 'off');
const fromDecisions = new Map<string, number>(), fromRequests = new Map<string, number>();
const add = (map: Map<string, number>, model: string) => map.set(model, (map.get(model) ?? 0) + 1);
let spentByHand = 0n, withoutByHand = 0n, recordsLeftOut = 0;
const rows: string[] = [];
for (const chat of on) {
  // 1. Relay's own records: the chat starts on the strong model; a record that put the chat on another model is a switch.
  let current = strong, mine = 0;
  for (const decision of chat.decisions) if (decision.model !== null && decision.model !== current) { add(fromDecisions, decision.model); current = decision.model; mine++; }
  // 2. The requests, grouped into the tab's records by the message they answer.
  const turns = new Map<number, Entry[]>();
  for (const entry of chat.entries) { const turn = entry.turn ?? -1; turns.set(turn, [...turns.get(turn) ?? [], entry]); }
  const records = [...turns.entries()].sort((a, b) => a[0] - b[0]).map(([, entries]) => ({
    model: entries[0]!.model, cost: entries.reduce((sum, entry) => sum + parseUsd(entry.cost), 0n),
    input: entries.reduce((sum, entry) => sum + entry.tokens.input, 0), output: entries.reduce((sum, entry) => sum + entry.tokens.output + entry.tokens.reasoning, 0),
    read: entries.reduce((sum, entry) => sum + entry.tokens.cache.read, 0), write: entries.reduce((sum, entry) => sum + entry.tokens.cache.write, 0),
  }));
  // 3. Without switching: from the first move on, each record at the strong model's prices; on a move, its fresh input and cache writes up to
  // the last record's prompt count as cache reads, as src/switching.ts does.
  let previous = { model: strong, input: 0, read: 0, write: 0 }, compared = false, chatSpent = 0n, chatWithout = 0n;
  for (const record of records) {
    if (record.model !== previous.model) { add(fromRequests, record.model); compared = true; }
    chatSpent += record.cost;
    let other = record.cost;
    if (compared) {
      const moved = record.model !== previous.model, shift = moved ? Math.min(record.input + record.write, previous.input + previous.read + previous.write) : 0;
      const fromWrite = Math.min(shift, record.write), fromInput = Math.min(shift - fromWrite, record.input);
      const there = priced({ input: record.input - fromInput, output: record.output, read: record.read + fromWrite + fromInput, write: record.write - fromWrite }, kimi);
      if (there === null) recordsLeftOut++; else other = there;
    }
    chatWithout += other; previous = record;
  }
  spentByHand += chatSpent; withoutByHand += chatWithout;
  rows.push(`| ${chat.task} | ${chat.passed ? 'passed' : chat.testTail ? 'failed' : 'unknown'} | ${mine} | ${records.length} | ${usd(chatSpent)} | ${usd(chatWithout)} |`);
}
const offSpent = off.reduce((sum, chat) => sum + chat.entries.reduce((total, entry) => total + parseUsd(entry.cost), 0n), 0n);

const tab = results.usageTab, view = tab?.on?.switching?.default, plan = tab?.on?.switching?.plan;
const listed = (map: Map<string, number>) => [...map].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([model, count]) => ({ model, count }));
console.log('## One model a mode: each chat, by hand from the requests\n\n| Exercise | Tests | Switches (Relay records) | Records | Spent | Without switching |\n| --- | --- | --- | --- | --- | --- |');
console.log(rows.join('\n'));
console.log(`\n## The tab against the hand count\n`);
const line = (what: string, tabValue: unknown, hand: unknown) => console.log(`- ${what}: tab ${JSON.stringify(tabValue)} · by hand ${JSON.stringify(hand)} · ${JSON.stringify(tabValue) === JSON.stringify(hand) ? 'SAME' : 'DIFFERENT'}`);
if (!view) console.log(`- The tab's answer is missing: ${JSON.stringify(tab?.on?.error ?? tab)}`);
else {
  line('Switches (Relay records)', view.switches, listed(fromDecisions));
  line('Switches (models of the requests)', view.switches, listed(fromRequests));
  line('Spent less the decider', formatUsd(parseUsd(view.spent) - parseUsd(view.deciderUsd)), formatUsd(spentByHand));
  line('Without switching (Default view)', view.without, formatUsd(withoutByHand));
  line('Without switching (Plan view)', plan?.without, formatUsd(withoutByHand));
  line('Plan view model', plan?.model, strong);
  console.log(`- Chats compared ${view.chats}, not compared ${view.notCompared}, left out ${view.leftOut} (by hand ${recordsLeftOut}), decider ${usd(parseUsd(view.deciderUsd))}`);
  for (const total of tab.on.totals) {
    const hand = on.flatMap(chat => chat.entries).filter(entry => total.model.startsWith(entry.model)).reduce((sum, entry) => sum + parseUsd(entry.cost), 0n);
    line(`On side, ${total.model} (${total.replies} replies)`, total.cost, formatUsd(hand));
  }
  const saved = parseUsd(view.without) - parseUsd(view.spent);
  console.log(`\n## The estimate beside the real Relay-off side\n\n- Saved (tab): ${usd(saved)} of ${usd(parseUsd(view.without))} without switching (${view.without === '0' ? '-' : Number(saved * 1000n / parseUsd(view.without)) / 10}%)`);
  console.log(`- Relay off, spent by the runner: ${usd(offSpent)}; the tab's Relay-off answer: ${JSON.stringify(tab.off?.totals?.map((total: any) => [total.model, total.replies, total.cost]))}`);
  console.log(`- Without switching (estimate) less Relay off (real): ${usd(parseUsd(view.without) - offSpent)}. Two runs never take the same tokens, so this is a check of the estimate, not a pass or fail.`);
}
