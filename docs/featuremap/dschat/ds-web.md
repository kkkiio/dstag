# DS web access

In Channels with the Servant enabled, DS can use hosted web search and web fetch to answer requests that need current information or the contents of a URL.

## Sub-features

- `ds-web-search` lets DS search the web for current information before replying or delegating.
- `ds-web-fetch` lets DS read URLs referenced in the request.
- `ds-web-reply` returns findings as a normal DS reply in the thread, preserving useful citations.
- `ds-web-delegate` lets the Servant use web findings as context when accepting or attaching work.

## How to get to it (user POV)

- Open a Channel where the Servant is enabled and a DeepSeek flash model is configured.
- Mention `@ds` with a question that needs current web information, or include a URL to read.
- Open the resulting thread and read DS's reply.

## Driving it with control-dstag

Preconditions:

- Use `control-dstag launch --mode servant` with a dedicated DS_SERVANT_API_KEY. Live prompts can incur charges. Use synthetic data and a fresh run.

- **Read a URL.** `control-dstag agent prompt --text "Read https://example.com and reply with its page title."` → `control-dstag browser wait --thread --text "Example Domain" --timeout 110000`. The DS response contains the page title.
- **Search.** `control-dstag browser click --role button --name "Close thread"` → `control-dstag agent prompt --text "Find a current DeepSeek release announcement and cite the official source."` → `control-dstag browser wait --thread --text APP --timeout 110000` → `control-dstag browser snapshot`. Check the date and cited source in the reply.
- **Continue.** `control-dstag chat reply --text "What date was it published?"` → `control-dstag browser snapshot`. Wait for the next answer and compare it with the cited page.

## Gotchas

- Use a web-capable model. A correct title alone cannot prove a web request happened.
- Check citations before relying on them. The reviewer fixture cannot validate web research.
