# dstag

Agent system for teams.
Add agent as your team member, tag `@ds` in channel, and delegate tasks to it while they focus on other work.

## Quick Start

```bash
docker compose up -d
```

See [Configuration](./docs/configuration.md) for more information.

## Channel

A Channel is an isolated behavior boundary for a team space. DS Chat channels can configure whether the `@ds` router is enabled, add a channel-specific router instruction, and choose whether concise agent details appear inside threads.

## Supported Worker Agents

- [x] Devin Cloud
- [ ] Codex Cloud
- [ ] Kubernetes Job With pi-coding-agent

## Inspiration

- [DeepSeek Superagent](https://github.com/deepseek-ai/dsh-superagent-prototype)
