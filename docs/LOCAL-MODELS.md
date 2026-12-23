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
- **Chat Completions** (Morph, and a custom endpoint set to Chat Completions, which is what a model on this machine uses): the endpoint has nothing like it, so the engine does it. Each request is sent with the oldest command outputs replaced by a short note, oldest first, until the conversation is under the threshold. The outputs of the turn in progress always stay. The commands the tester ran, its own notes and its findings stay too, so it knows what it tried and can run a command again. The run's record, the trace and the report keep every output in full: only what is sent to the model is shorter.

- **Anthropic's Messages API** (Anthropic): nobody does it, and the card has no compaction choice. Claude signs its thinking, and a signed block is only valid in a conversation that is left exactly as it was, so the engine clears nothing there and does not use the API's own compaction. The window you set still limits how much one command's output may carry, and Claude's own windows are large. A run on it says in its progress that its conversation is not shortened.

The window also lowers the limit on one command's output. A window of 400K or more keeps the engine's limit of 200,000 bytes. A smaller window gets half its size in bytes, and never less than 16,000: 64,000 bytes for 128K. One reply can then no longer fill a small window by itself.

## Setting up a model on this machine

1. **Start the server with the window you want, and note it.** Most servers load a model with less context than the model supports, and some start with a few thousand tokens. Set the size on the server first (for example `--ctx-size` for llama-server, `--max-model-len` for vLLM, `num_ctx` for Ollama). A server that splits its context between parallel slots gives each request only its share: with llama-server, `--ctx-size` is divided by `--parallel`.
2. **Add the endpoint.** In Settings, Provider, choose Add custom endpoint. Give the Base URL of the server's OpenAI-compatible API (Ollama answers at `http://127.0.0.1:11434/v1`), set API to Chat Completions, and set Authentication to None if the server asks for no key. A pentest's engine runs in a container and reaches an address such as `127.0.0.1` through Docker's `host.docker.internal`: that works with Docker Desktop on Windows and macOS, but on Linux a server that listens only on 127.0.0.1 cannot be reached from a container, so make it listen on an address the container can reach and keep that port closed to the network.
3. **Open its card and choose the model.**
4. **Set the window a little below what the server serves**: 120 for a server started with 128K, so a request never reaches the server's own limit. Set Compaction to Automatic.
5. **Start the pentest and read its progress.** Once the sandbox has been checked, a line says which window and compaction the run uses. If the model's answers stop making sense after a long time, see below.

## Choosing the numbers

| What you see | Likely cause |
|---|---|
| The server refuses a request because it is longer than its context, or answers with an error after many turns | The window on the card is larger than what the server serves, so compaction starts too late. Lower it. |
| The tester runs the same command again and again, or loses track of what it found | The window on the card is smaller than it needs to be, so outputs are cleared too early. Raise it, up to what the server serves. |
| Compaction is Automatic but nothing is ever cleared | No window is set, so it starts at 892,500 tokens. The card says so. Enter the model's window. |
| Everything works, but long pentests slow down | Each request carries the whole conversation. A smaller window keeps requests short, at the cost of more commands run again. |

## What the run records

- Once the sandbox has been checked, and before the first request to the model, the run's progress has a line such as `model context: window 128,000 tokens, compaction on from 108,800 tokens; the oldest command outputs are cleared from what is sent to the model`. A run on the engine's defaults says it used them.
- The first time outputs are cleared, the progress says so, once.
- The first entry of the trace names the model, the window and the compaction.
- The run's report, `<run folder>/report.json`, has a `context` block: the window, whether it was chosen or the engine's own, the compaction, who did it (`provider`, `local` or `none`), the threshold in tokens and the limit on one command's output.

## Limits

- Token counts are estimates (three characters to the token, a little high on purpose), not the server's own count. A server that counts differently may start sooner or later than the card says.
- Compaction clears command outputs. It does not summarize, and it does not shorten the tester's own messages or the instructions. A turn whose commands, run together, return more than the window can hold still fails; the limit on one command's output is there to make that rare.
- The settings belong to a provider, not to a model. A provider that serves models with different windows needs the smallest.
- Nothing here relaxes a pentest safeguard: the authorization, the consent, the traffic marker, the scope and pacing, and the non-destructive default apply to every model.

The code is in `src/shared/context.ts` (the settings and their defaults) and `src/harnesses/pentest/engine/src/ph4/context.py` (`compact_messages` and `output_limit_bytes`). The Chat Completions adapter that applies compaction is `src/harnesses/pentest/engine/src/ph4/chat_compat.py`, and the tests are `tests/shared/context.test.ts`, `tests/harnesses/pentest/context-run.test.ts` and `src/harnesses/pentest/engine/tests/test_context.py`.
