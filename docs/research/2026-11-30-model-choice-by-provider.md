# Which model for which work: what each provider says (30 Nov 2026)

Research for a possible Relay change, prompted by Anthropic's "Which Claude model should you build with?" (Addy Osmani, 9 Nov 2026, claude.dev/blog/which-claude-model-should-you-build-with/). Five web researchers read each provider's own docs on 30 Nov 2026. Quotes came back through page summarizers in places; check a quote against the live page before it goes into user-facing text. Prices are USD per million tokens, input / output / cached input, standard tier.

## The tiers, side by side

| | Top, for the hardest work | Everyday main model | Cheap, fast, high volume | Routing / classifying |
| --- | --- | --- | --- | --- |
| **Anthropic** | Fable 5.2: "hardest technical projects", major refactors, migrations, architecture, long unattended runs. $8 / $40 / $0.20 | Opus 5.5 (start here, `medium`): everyday engineering, debugging, multi-PR work. $4 / $20 / $0.20. Sonnet 5.5: well-scoped bug fixes, spec-driven features, chat, repeated review. $2 / $10 / $0.10 | Haiku 5.5: classification, routing, extraction, side-task subagents. $0.10 / $0.50 / $0.01 (under 100K) | Haiku 5.5 |
| **OpenAI** | `gpt-6.2-astra`: "your hardest projects". $8 / $40 / $0.40 | `gpt-6.2-sol` (selection guide: start here at `medium`): "Fixing bugs and adding features in an existing codebase". $2 / $10 / $0.10. `gpt-6.1-terra`: visual work, computer use, focused verifiable fixes. $1 / $5 / $0.05 | `gpt-6-luna`: "small, repeatable tasks". $0.10 / $0.50 / $0.01 | `gpt-6-luna`, also through the Decisions API |
| **Google** | `gemini-4-carbon`: multi-hour runs, deep research, "escalate to Carbon when Neon at high or xhigh thinking gets stuck". $4 / $20 / $0.20 from 1 Dec | `gemini-4-hydrogen` (start here, "default general-purpose"): routine code edits, worker subagents. $1.50 / $7.50 / $0.075. `gemini-4-neon`: multi-file refactoring, repository-wide debugging. $3 / $15 / $0.15 | `gemini-3.5-flash-lite`: extraction, translation, sub-second latency. $0.30 / $2.50 / $0.03 | `gemini-decision-1` ($0.10 input, no output) or Flash-Lite |
| **Meta (Muse)** | `muse-wonder-1.0` (preview): multi-file repo changes, multi-hour agent runs, the main loop of a coding agent. $4 / $20 / $0.20 | `muse-spark-1.3`: "a lower-cost main loop for agents". $1.25 / $4.25 / $0.15 | `muse-ember-1.0`: sub-agent tasks, tight tool loops. $0.10 / $0.50 / $0.004 | `muse-ember-1.0` |
| **Kimi (Moonshot)** | `kimi-k3.1-pro` at `max` (start here). $2 / $10 / $0.20. `-highspeed`: same model 2–3× faster at twice the price | the same model at `high` or `low` | none in the K3 line (K2.6 and K2.7 Code retire in late Dec 2026) | not published |
| **DeepSeek** | `deepseek-v4-pro`: "SOTA in Agentic Coding" (DeepSeek's news says it is being phased out; its changelog and pricing keep it). $1.32 / $3.96 / $0.044 peak | `deepseek-flash` (V4.1-Flash, the docs' default): "on par with V4-Pro on simple Agent tasks". $0.30 / $1.20 / $0.006 peak; half off-peak | `deepseek-flash` with thinking at `low` | not published |

No provider except Anthropic and OpenAI publishes one table of task, model and effort. Meta's "Choose by workload" list comes closest after them. Kimi and DeepSeek say only where to start.

## Effort

- Every provider says to use the lowest effort that is good enough: Anthropic ("one level down can get you the result you need at a lower rate"), OpenAI ("keep the lightest setting that meets your quality bar"), Google ("pick the lowest thinking_level that passes your quality bar"), Meta ("Use the lowest level that gives you acceptable results").
- Raise effort before moving up a model: Anthropic ("Before you move models, try adjusting your effort level"; past `high`, try the next model at a lower effort) and Google ("Before switching to a larger or smaller model, tune thinking_level"). OpenAI disagrees: "Treat reasoning.effort as a tuning knob, not the primary way to recover quality."
- Defaults differ: Opus 5.5 `medium`; Sol `medium` to start; Hydrogen and Neon `high`, Carbon `medium`; Wonder and Ember `max`, Spark `high`; Kimi K3.1 Pro `max` (API) or `high` (Kimi Code); DeepSeek `high`. Kimi K3 cannot turn thinking off.

## Switching in the middle of a chat

- **The cache:** Anthropic: "The prompt cache belongs to the model that wrote it", so the first turn on a new model rewrites the whole chat. Google: changing `thinking_level` mid-session invalidates "100% of the prompt prefix". Kimi: "Switching levels invalidates prefix-cache hits. Decide on the effort level before the conversation starts and avoid switching it mid-session." OpenAI: a different model "can use different weights and caching behavior"; its API can change effort without losing the cache, through `configuration_update`. Meta and DeepSeek: not published.
- **Quality:** Kimi warns that a chat switched to K3 from another model "may become highly unstable", and Kimi Code says switching "degrades output quality and reduces cache hits". Anthropic: a move down a tier loses the earlier thinking. Google: resend the previous model's thought blocks; "The backend manages compatibility."
- **Relay today:** its cost check (`stayOrGo` in `src/router.ts`) compares models by provider and id only. It counts a change of effort on the same model as free, which Google's and Kimi's docs say is not.

## Mixing models

- Big model plans, smaller model builds: endorsed by Google ("Have Carbon or Neon design system interfaces or isolate a hard bug on the first turn. Then pass previous_interaction_id to Hydrogen to write the code edits"; its Orchestrator matched Carbon's success with 24% less quota) and Meta ("the larger model plans, and Muse Ember handles the volume"). Anthropic is cautious: measure `opusplan` before making it your default, and "keep a multi-model setup only if it beats every single-model point" on score against spend. OpenAI and DeepSeek publish no planner/executor advice.
- Routing: Anthropic: "When the routing rule is simple, such as one model for each step type, let code pick the model rather than asking a model to." Every provider with a routing model names its cheapest one (Haiku, Luna, `gemini-decision-1` or Flash-Lite, Ember).

## Sources

- Anthropic: claude.dev/blog/which-claude-model-should-you-build-with/ (9 Nov 2026).
- OpenAI: developers.openai.com/api/docs/models, guides/model-selection, guides/reasoning, guides/latest-model, pricing, guides/prompt-caching, guides/decisions, deprecations; openai.com/index/practical-guide-building-gpt-6/ (2 Oct 2026); openai.com/index/introducing-gpt-6-2-astra-sol (17 Nov 2026).
- Google: aistudio.google.com/docs/choosing-a-model, models, latest-model, thinking, caching, pricing, deprecations, decisions-api; blog.google Gemini 4 posts (30 Sep to 18 Nov 2026).
- Meta: dev.meta.ai/docs/choose-a-model, models, muse-wonder, muse-spark, muse-ember, reasoning, prompt-caching, pricing-rate-limits, coding-agents; research.meta.ai/blog posts on Muse Spark 1.3, Wonder and Ember.
- Kimi: platform.kimi.ai/docs/models, pricing/chat, guide/kimi-k3-1-pro-quickstart, guide/use-reasoning-effort, guide/context-caching, guide/use-advisor-tool; kimi.com/code/docs models page; kimi.com/blog/kimi-k3 and kimi-k3-1-pro.
- DeepSeek: api-docs.deepseek.com/quick_start/pricing, updates, news (24 Apr, 13 Aug, 10 Sep, 17 Oct 2026), guides/thinking_mode, guides/kv_cache, agent_integrations/opencode.
