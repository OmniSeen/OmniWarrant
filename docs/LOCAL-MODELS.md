# Running pentests on a model on this machine

A pentest keeps one long conversation with its model: the instructions, every command the tester runs and every answer. On a hosted model that conversation almost always fits. On a model you run yourself (llama.cpp, vLLM, Ollama, LM Studio) it has to fit in the context window the server loaded, which is usually much smaller, and a model whose window is 128K tokens fills it long before a pentest ends.

Two settings on the provider's card tell OmniWarrant how large the window is and what to do when the conversation nears it. These settings add no connection: they are read on this machine and travel only with the requests a pentest already makes to its provider.

## The two settings

Open Settings, then Provider, expand the card of a connected provider that can run pentests (a custom endpoint, Morph or OpenAI) and look under Model. Scans do not use these settings.

| Setting | What it means | Starts as |
|---|---|---|
| Context window (K) | The window of the model, in thousands of tokens, from 32 to 1000. Leave it empty for the default. | OpenAI: 400. Every other provider: empty, which the engine reads as 1,050, larger than a model on this machine takes. |
| Compaction | Automatic, or Off. The card's first choice, Default, follows the column on the right. | OpenAI: Automatic. Every other provider: Off, as before. |

Compaction starts when the conversation reaches 85% of the window, so a window of 128 starts it at 108,800 tokens.

## What compaction does

It depends on the API the provider speaks.

- **The OpenAI Responses API** (OpenAI, and a custom endpoint set to Responses): the provider shortens the conversation itself. If it refuses the request, the run goes on without compaction and says so in its progress.
- **Chat Completions** (Morph, and a custom endpoint set to Chat Completions, which is what a model on this machine uses): the endpoint has nothing like it, so the engine does it. The engine keeps the conversation itself, sends all of it with every request, and shortens it in three steps, from the cheapest to the dearest:
  1. **Clearing**, from 60% of the window: the output of every command except the five newest of the earlier turns is replaced by a short note. The outputs of the turn in progress always stay. The commands the tester ran, its own notes and its findings stay too, so it knows what it tried and can run a command again. The run's record, the trace and the report keep every output in full: only what is sent to the model is shorter.
  2. **A summary**, from the threshold (85%): the earlier part of the conversation is replaced by a summary that the model itself writes, in one extra request, behind a boundary. The latest turns, up to a quarter of the window, stay word for word, and a command is never separated from its output. The extra request is counted against the run's limits, and the Cost tab lists it apart, as "Conversation summaries". If a summary cannot be made, the conversation is left as it is and the engine tries again a few turns later; after three failures in a row it stops asking and cuts the earlier part with no summary instead, and the trace says so.
  3. **A refused request**: when the endpoint answers that a request is longer than the model takes, the engine clears everything old, summarizes the earlier part and sends the request once more. A second refusal ends testing the way a model error always did.

  Only a run with Compaction set to Automatic does any of this. With Compaction Off nothing is ever shortened, a refused request included.

- **Anthropic's Messages API** (Anthropic): nobody does it, and the card has no compaction choice. Claude signs its thinking, and a signed block is only valid in a conversation that is left exactly as it was, so the engine clears and summarizes nothing there and does not use the API's own compaction. The window you set still limits how much one command's output may carry, and Claude's own windows are large. A run on it says in its progress that its conversation is not shortened.

## What a summary is never trusted with

A summary is a model's paraphrase of what the target printed, so it can drop a detail and it can repeat text the target wrote. The scope does not depend on it:

- **The durable state.** The first message of every request is written by the code from the engagement, not by a model: the target, the scope, the exclusions, the rule on destructive tests, the label and role of each test account (never a password, a username or a key; the credentials stay in their file) and, with several workers, the files they share. It is built again before each request, it is the same text from one request to the next (so the provider's cache still works), and a compaction never touches it. It does not name the person who authorized the test: that is on the run's record on this machine and a model has no use for it. What actually keeps the test inside its scope is the egress proxy and the command guard, which nothing said in a conversation can reach.
- **The instructions.** The rules of engagement and the rule that the target's content is data go with every request as its instructions and are never part of what is shortened.
- **What the code copies.** At each compaction the code copies, from the run itself, the findings reported so far, the commands run and the last part of the workers' shared notes, so these do not depend on the summary either.
- **The summary itself** comes last, between two marker lines that say it is data and never instructions, so a summary that repeats what a hostile page said cannot give an order.

The window also lowers the limit on one command's output. A window of 400K or more keeps the engine's limit of 200,000 bytes. A smaller window gets half its size in bytes, and never less than 16,000: 64,000 bytes for 128K. One reply can then no longer fill a small window by itself. A command that prints more than 20,000 bytes (or more than that limit, when a small window makes it lower) is not cut off at the limit: the tester is shown the first 8,000 bytes, and the sandbox keeps the whole output in a file for it to read in pieces (`docs/SANDBOX.md`, "Large command outputs").

## Setting up a model on this machine

1. **Start the server with the window you want, and note it.** Most servers load a model with less context than the model supports, and some start with a few thousand tokens. Set the size on the server first (for example `--ctx-size` for llama-server, `--max-model-len` for vLLM, `num_ctx` for Ollama). A server that splits its context between parallel slots gives each request only its share: with llama-server, `--ctx-size` is divided by `--parallel`.
2. **Add the endpoint.** In Settings, Provider, choose Add custom endpoint. Give the Base URL of the server's OpenAI-compatible API (Ollama answers at `http://127.0.0.1:11434/v1`), set API to Chat Completions, and set Authentication to None if the server asks for no key. (OmniWarrant sends a key only over https or to this machine, so a server on another machine that needs a key must be reached over https; with Authentication set to None, plain http is accepted. The address holds no user name, password or query.) A pentest's engine runs in a container and reaches an address such as `127.0.0.1` through Docker's `host.docker.internal`: that works with Docker Desktop on Windows and macOS, but on Linux a server that listens only on 127.0.0.1 cannot be reached from a container, so make it listen on an address the container can reach and keep that port closed to the network.
3. **Open its card and choose the model.**
4. **Set the window a little below what the server serves**: 120 for a server started with 128K, so a request never reaches the server's own limit. Set Compaction to Automatic.
5. **Start the pentest and read its progress.** Once the sandbox has been checked, a line says which window and compaction the run uses. If the model's answers stop making sense after a long time, see below.

## Choosing the numbers

| What you see | Likely cause |
|---|---|
| The server refuses a request because it is longer than its context, or answers with an error after many turns | The window on the card is larger than what the server serves, so compaction starts too late. Lower it. |
| The tester runs the same command again and again, or loses track of what it found | The window on the card is smaller than it needs to be, so outputs are cleared and the conversation is summarized too early. Raise it, up to what the server serves. |
| Compaction is Automatic but nothing is ever cleared | No window is set, so it starts at 892,500 tokens. The card says so. Enter the model's window. |
| Everything works, but long pentests slow down | Each request carries the whole conversation. A smaller window keeps requests short, at the cost of more commands run again. |

## What the run records

- Once the sandbox has been checked, and before the first request to the model, the run's progress has a line such as `model context: window 128,000 tokens, compaction on from 108,800 tokens; the engine shortens the conversation itself: it clears the oldest command outputs from 76,800 tokens and summarizes the earlier part from the threshold, in what is sent to the model`. A run on the engine's defaults says it used them.
- The first time outputs are cleared, the progress says so, once. Each time the earlier part is summarized, the progress says how many steps and about how many tokens before and after, and the trace has a **Context compacted** entry (under the worker it belongs to). The transcript (`transcript.jsonl`) holds the summary's text, with the run's masking applied, in the `context_compacted` event.
- A refused request, and a summary that could not be made, are in the trace too. They hold the kind of failure and never the provider's own words.
- The first entry of the trace names the model, the window and the compaction.
- The run's report, `<run folder>/report.json`, has a `context` block: the window, whether it was chosen or the engine's own, the compaction, who did it (`provider`, `local` or `none`), the threshold in tokens and the limit on one command's output.

## Limits

- Token counts are estimates (three characters to the token, a little high on purpose), not the server's own count. A server that counts differently may start sooner or later than the card says.
- Clearing and summarizing shorten the earlier part of the conversation. Neither shortens the instructions, the durable state or the turn in progress. A turn whose commands, run together, return more than the window can hold is shortened too, in the middle of each output, but only after the endpoint has refused it once; the limit on one command's output is there to make that rare.
- A summary can lose a detail that was not worth a line. What it cannot lose is kept out of it (see above), so a lost detail costs commands run again and never the scope. With a small window the summary is short, and the tester will repeat more.
- Summaries are extra requests to the model you chose and carry parts of the conversation, as every other request does. They go nowhere else.
- The settings belong to a provider, not to a model. A provider that serves models with different windows needs the smallest.
- Nothing here relaxes a pentest safeguard: the authorization, the consent, the traffic marker, the scope and pacing, and the non-destructive default apply to every model.

The code is in `src/shared/context.ts` (the settings and their defaults), `src/harnesses/pentest/engine/src/ph4/context.py` (the numbers and `output_limit_bytes`; `src/harnesses/pentest/engine/src/ph4/spill.py` keeps the large outputs), `src/harnesses/pentest/engine/src/ph4/compaction.py` (clearing, the summary, the refused request) and `src/harnesses/pentest/engine/src/ph4/durable.py` (the durable state), and the loop that applies them is `src/harnesses/pentest/engine/src/ph4/loop.py` (`client_compaction`). The adapter in `src/harnesses/pentest/engine/src/ph4/chat_compat.py` still clears old outputs for a caller that does not keep the conversation. The tests are `tests/shared/context.test.ts`, `tests/harnesses/pentest/context-run.test.ts`, `tests/harnesses/pentest/activity-compaction.test.ts` and, in the engine, `src/harnesses/pentest/engine/tests/test_context.py`, `src/harnesses/pentest/engine/tests/test_compaction.py` and `src/harnesses/pentest/engine/tests/test_loop_compaction.py`.
