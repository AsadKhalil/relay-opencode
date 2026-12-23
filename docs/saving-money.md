# When Relay saves money

No saving in dollars has been measured yet. This page is arithmetic on list prices, plus what two checks on an isolated OpenCode showed: one with mock models, and one with Claude Sonnet and Haiku and a real cache, on a route that has no prices. The working is in [the cost research](research/2026-11-17-relay-cost-and-model-choice.md).

**A switch to another model has a price.** A provider keeps a cache of the chat for each model. A model that has not seen the chat reads all of it at full price on its first request, and the model you left loses its cache after a few minutes (five with Anthropic, unless a longer time is set). A change of mode on the same model has no such price. In the check, a move between Plan and Execute, the review rules and another effort all left the start of the request as it was; only a change of model did not (18 Nov 2026, OpenCode 2.3.0 with a mock model, so what was seen is the request, not a real cache). With real Claude models the cache itself showed the same: in a chat of 30,000 tokens each of those changes read the chat from cache, and the first request after a move to Haiku read 24,706 tokens new (18 Nov 2026, OpenCode 2.3.2, the Claude Agent provider with a subscription login). On that route a chat left alone was still in the model's cache after twenty minutes.

So Relay saves when there is little to read again, or when the other model is far cheaper:

- a new chat, or a chat that has been idle longer than the cache lasts;
- a provider that has no cache;
- a model about seven times cheaper or more. On paper that pays within one to four requests.

It does not save when a long chat moves to a model that is only about twice cheaper, for one question or one small fix. On paper such a move pays only after 6 to 18 requests on the cheaper model.

## What Relay does about it

Since 18 Nov 2026:

- **A step down happens only when it pays.** When your line picks a cheaper model of the same mode, or no line fits and the mode's first model is the cheaper one, Relay works out what reading the chat again would cost, and what the cheaper model would save over the next requests. It moves the chat only if the saving is at least one and a half times that cost. Otherwise the chat's model stays for that message, the mode still sets the agent, and Recent choices says why.
- **A step up is always made, with no such check (since 22 Dec).** When Relay chooses by itself, big or unclear work goes to the model with the highest index, also in a long chat. When your line, or the order of your list, picks the model, it is a step up when that model has a higher index than the chat's model, or costs more a request. Before, only the price of a request told: in a long chat the stronger model can be the cheaper one a request, because its cached read costs less, and then big work stayed on the weaker model.
- **Small work stays where it is when the cheapest model costs no less in this chat (since 22 Dec).** The cheapest model for a typical request can cost more a request in a long chat. Relay's own choice then keeps the chat's model.
- **A lower effort on the same model, between two rows of one mode, is weighed the same way (since 30 Nov).** Google's and Kimi's docs say a change of effort in the middle of a chat throws the cache away, as a change of model does. While the cache lives, Relay lowers the effort only when this mode's last replies, three or more at each effort among Relay's last 20 records, show the saving pays for reading the chat again. With fewer, the chat keeps its effort and Recent choices says why; in practice that is most of the time in a chat that is still warm. A higher effort is always used, and a model with no cache price changes effort freely.
- **The whole chat must fit.** A chat is moved to a model only when the chat so far, with the attached files, fits that model with the room OpenCode keeps free before it compacts a chat.
- **Recent choices shows what each reply took**, so you can see what a switch cost.

The check uses OpenCode's listed prices and a few guesses: a cache that lasts five minutes unless you set a cache time for the model in OpenCode (`cache.ttl`), 1,500 new tokens in and 500 out for each coming request, and 6 requests for a line until three replies of that line are on record. With no listed price (a plan, a local model, "$0 or not listed") there is no cost check, and your line is followed.

## What you can do

- **In a long chat, use `/relay` at clear points** instead of leaving Relay on: at the first message, and when a plan is approved and the building starts. With Relay on, every message can move the chat.
- **Ask for checks through a helper.** Ask the model to have a helper (a subagent) check the work. A helper is a chat of its own, so nothing is read again and your chat keeps its cache. Relay gives a helper that checks work your Review model.
- **Try one model at two efforts first.** Choose the same model for all three modes, with a higher effort for Plan and Review and a lower one for Execute. The model does not change, so with Claude the chat was not read again (18 Nov test). Two cautions: a lower effort can do worse work, and Google's and Kimi's docs say an effort change does lose the cache. Relay does not weigh this setup: the chat's model at Plan's effort is not in Execute's list, so it moves as before.
- **For two levels inside one mode, use one model at two efforts.** For example, Sonnet at low for small work and Sonnet at high for big work, with no lines, so Relay chooses between them. In the 18 Nov test with Claude models, a change of effort kept the chat cached, while a change of model made the new model read it all again; Google and Kimi document the opposite for their models. Since 30 Nov, in a chat whose cache is still warm, Relay keeps the higher effort unless its records show the lower one pays (above), so on Claude this setup now spends more on thinking than it needs to. Choose an effort on both rows: Relay can't rank "default effort" against the same model's named effort.

## Reading Saved in the usage tab

The **Relay switching** plate in the Relay usage tab puts a number on Relay's moves. It is an estimate: the same replies, priced at the model the chat would otherwise have stayed on. Nothing was run on that model.

- **Saved** is the cost without switching less what was spent. Spent includes what Relay's decisions cost, so a free decider adds nothing and a paid one comes off the saving.
- It counts cost only. Whether the other model would have answered as well is what the bench runs measure, not this plate.
- On a move, the tokens the chat had already sent are priced as cache reads on the other side, since the model it stayed on would have kept its cache. So are the tokens of a cache that the provider lost by itself within five minutes. Relay does not check whether that cache would have run out first, so after a long pause the saving looks smaller than it was.
- Replies through a subscription login (the Claude login, Codex) list no price, so they are priced at public per-token prices: Artificial Analysis's with a saved key, else OpenRouter's. On a subscription that estimates what the plan was used for, not a bill.

The limits of this check are in [known limits](status.md#known-limits).
