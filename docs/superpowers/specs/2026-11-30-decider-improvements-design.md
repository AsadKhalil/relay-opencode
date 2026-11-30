# Decider improvements: design (short)

Owner, 30 Nov 2026: "i want to improve my decider", then "looks good" to the four parts below. The panel redesign and the note when a model is picked come after this, as their own design.

## Why

- From 26 to 28 Nov the owner's decider had no credit left. Every message was left where it was, and nothing said so until the pill warning in 0.2.3.
- On 27 Nov a reply of "subagent" to "Which execution approach do you want?" was placed in Plan at 0.88, and the chat stayed in Plan. The made-up set reproduced it: "subagent" Plan at 91%, with "yes", "continue", "go ahead" and "inline" also missed (18 of 23, `scripts/decider-followup-cases.json`, 30 Nov).
- The providers' own docs (`docs/research/2026-11-30-model-choice-by-provider.md`): Google and Kimi say a change of effort in the middle of a chat throws away the cache, and Kimi says to avoid it. Every provider says a cheap, fast model is enough to route.

## The four parts

1. **Backup decider.** A second decision model the person chooses in the panel. When the decider gives no answer (an error such as no credit left, an unreadable answer, or no answer within the time limit), Relay asks the backup once. The record says "the backup decider answered (<the decider's reason>)", and the pill shows the warning tone with "Relay on · backup decider" and a row that opens the panel. When both fail, the note keeps both reasons and the pill says "decider failed" as now. Settings: `backup` is optional. Leaving it out of a save keeps it, `null` removes it, and a new one must be an offered decision model other than the decider. A late decider can now hold a message up to twice the time limit (2 × 5 s).
2. **Short replies after a question.** The decider gets the end of the chat's last reply in every setup, not only when a mode has lines or a size question (measured 30 Nov: "subagent" fell from Plan at 91% to Plan at 25%, which with the switch on leaves the chat where it is). The mode question's wording is then changed so a short answer that accepts or picks a way to carry out what the reply proposed counts as Execute. It ships only if the 23-case set, run as one model a mode against `opencode/jev-1.13-free` from an isolated host, gets at least 21 of 23 right and sends no Plan case to Execute. Only the wording used with a reply changes, so a chat's first message is asked exactly as measured before.
3. **An effort change counts as a move.** In `stayOrGo`, the same model at a lower effort is weighed like a move to a cheaper model while the cache is warm: the cost to read the chat again against the saving per request, which comes from the last replies at each effort in this mode (at least three of each). With too few replies, the chat keeps its effort and the record says why. A higher effort always goes, as a step up does now. Effort names are ordered none, minimal, low, medium, high, xhigh, max; a name outside that list goes as today.
4. **Suggest a cheap decider.** The panel's decider list says that a cheap, fast decision model is enough, and marks the cheapest listed one.

## Approaches considered

- Backup: an automatic fallback to any free decision model was dropped, because it would send the person's message to a model they never chose. The person picks the backup.
- Short replies: a rule in code ("a short message after a question means Execute") was dropped. It would misplace "why?" or "which costs less?", and Relay's design asks the decider about the work. The reply plus wording is measured instead.
- Effort: ignoring the cache (today) was dropped because of the providers' docs. Never lowering the effort mid-chat was dropped, because a long chat that has gone cold loses nothing by moving.

## Not in this change

- The panel redesign, light colours and the note when a model is picked.
- Any change to which modes or models a person chooses.
- The panel's test box still tries only the decider, not the backup.

## Limits

- Part 3 applies the cache rule to every provider. Only Google and Kimi document it; for the others, a chat can keep a higher effort a little longer than needed (`// shortcut:` in the code).
- Part 2 is measured on made-up messages to one free decision model.
