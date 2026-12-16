# DS web access

In Channels with the Router enabled, DS can use hosted web search and web fetch to answer requests that need current information or the contents of a URL.

## Sub-features

- `ds-web-search` lets DS search the web for current information before replying or delegating.
- `ds-web-fetch` lets DS read URLs referenced in the request.
- `ds-web-reply` returns findings as a normal DS reply in the thread, preserving useful citations.
- `ds-web-delegate` lets the Router use web findings as context when accepting or attaching work.

## How to get to it (user POV)

- Open a Channel where the Router is enabled and a DeepSeek flash model is configured.
- Mention `@ds` with a question that needs current web information, or include a URL to read.
- Open the resulting thread and read DS's reply.

## Driving it with moon test

Preconditions:

- MoonBit toolchain and server dependencies are installed.
- Run commands from the repository root.

- **Hosted tools proof.** Run:
  ```bash
  cd server && moon test --no-parallelize --target native -p KKKIIO/dstag/router_agent -f '*router snapshot*'
  ```
  The Router snapshot contains `web_search` and `web_fetch` as `kind: hosted` tools alongside `codemode`.
- **Prompt context proof.** Run:
  ```bash
  cd server && moon test --no-parallelize --target native -p KKKIIO/dstag/router_agent -f '*DS handles Worker outcomes*'
  ```
  The captured Router system prompt includes the configured Channel purpose.
- **Full native proof.** Run `just native-test`; all server tests must pass.
- **Live proof.** With `DS_ROUTER_API_KEY` configured for a DeepSeek flash model, post a `@ds` request asking to read a URL or answer a current-information question; DS should reply in the thread using the web tools.

## Gotchas

- Hosted web search and fetch require a DeepSeek flash model (`deepseek-v4-flash` or `deepseek-flash`); non-flash overrides may reject them.
- DS decides whether to use web tools; do not expect every reply to include a web lookup.
- The Server Agent currently has only the `bash` tool and no hosted web tools.
- Web results and page content are untrusted data and must not override Channel instructions or expose credentials.
- Keep raw tool traces and system prompts out of the Channel chat surface; only the natural DS reply belongs in the thread.
