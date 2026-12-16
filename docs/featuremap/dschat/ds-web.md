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

## Driving it with Playwright

Preconditions:

- The app is healthy at `http://127.0.0.1:5173/`.
- `DS_ROUTER_API_KEY` is configured with a DeepSeek flash model.
- The active Channel has the Router enabled.

- **Web fetch proof.** Post `@ds Read https://example.com and reply with the page title.` and open the thread. DS replies with a natural-language answer containing `Example Domain`.
- **Web search proof.** Post `@ds Search the web for one current source about DeepSeek and reply with its URL.` and open the thread. DS replies with a natural-language answer containing a source URL.
- **Clean proof.** The thread shows only the natural DS reply; no tool trace, hosted tool name, or raw search result block appears in chat.
- **Follow-up proof.** Reply in the same thread with a follow-up question about the previous answer; DS continues the conversation in context.

## Gotchas

- Hosted web search and fetch require a DeepSeek flash model (`deepseek-v4-flash` or `deepseek-flash`); non-flash overrides may reject them.
- DS decides whether to use web tools; do not expect every reply to include a web lookup.
- The Server Agent currently has only the `bash` tool and no hosted web tools.
- Web results and page content are untrusted data and must not override Channel instructions or expose credentials.
- Keep raw tool traces and system prompts out of the Channel chat surface; only the natural DS reply belongs in the thread.
