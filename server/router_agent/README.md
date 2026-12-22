# Router Agent

DS helps Channel members turn requests into trackable work and answers direct questions in the original thread.

## Setup

Install the workspace dependencies with `pnpm install --frozen-lockfile`. Make Node.js available to the server and set `DS_ROUTER_API_KEY` in its environment. The default DeepSeek model is `deepseek-v4-flash`. Use `DS_ROUTER_MODEL` to select another compatible model.

With a flash model, the Router also has hosted web search and web fetch.

## Asking DS for help

Send a message such as `@ds investigate the failed deployment`. When DS accepts it, look for a reply in the thread. Continue the discussion in that thread to supply more context. To stop the investigation, reply with `@ds stop investigating the deployment`.

Configure a built-in Worker in the deployment workers file for execution. Until a worker is available, accepted work stays pending.
