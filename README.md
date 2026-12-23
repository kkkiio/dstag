# dstag

[![Coverage Status](https://coveralls.io/repos/github/kkkiio/dstag/badge.svg?branch=main)](https://coveralls.io/github/kkkiio/dstag?branch=main)

![DS Chat conversation and thread](docs/chat.png)

dstag is a shared workspace for teams and agents.
[DS Chat](web/README.md) is the recommended built-in way to talk to your team and inspect agent work in a Channel.

## Installation

Follow the [deployment guide](deploy/README.md) to run dstag with Docker Compose or Helm. See [configuration](docs/configuration.md) for sign-in, assistant settings and worker access.

## Usage

Post a message with `@ds`, open its thread to reply, or react with an emoji. Follow-ups in a Ticket's Thread reach its Worker without asking the Router again; a Worker hands back out-of-scope requests for fresh routing, and a person can stop its work from the Thread.

## Inspiration

- [DeepSeek Superagent](https://github.com/deepseek-ai/dsh-superagent-prototype)
