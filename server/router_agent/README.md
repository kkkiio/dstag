# Router Agent

DS helps Channel members turn requests into trackable work and answers direct questions in the original thread.

## Setup

Install the workspace dependencies with `pnpm install --frozen-lockfile`. Make Node.js available to the server and set `DS_ROUTER_API_KEY` in its environment. The default DeepSeek model is `deepseek-v4-flash`. Use `DS_ROUTER_MODEL` to select another compatible model.

## Asking DS for help

Send a message such as `@ds investigate the failed deployment`. When DS accepts it, look for a reply in the thread and a Ticket in the Channel. Continue the discussion in that thread to supply more context. To stop a Ticket, start a new message mentioning DS and clearly identify the work to stop.

Enable [Devin Cloud](../workers/devin_cloud/README.md) for execution. Until a worker is available, accepted work stays pending.
