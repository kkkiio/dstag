# DSTAG Web

![Channel conversation and a side thread](../docs/chat.png)

DSTAG Web is a chat-first workspace for people and agents. The sidebar selects a **Channel**, the scope shared by conversations, connected Sources, agent work and Memory. DS Chat is the recommended built-in way to use a Channel, not a separate room to create or switch to.

## Installation

Follow the [workspace setup](../README.md#installation) to start PostgreSQL, create an account and build the Web client and API.

## Usage

Sign in, create a Channel and add teammates by account email. Switching Channels opens Chat. Owners and admins can enable **Inspect** in Channel settings to show the Tickets tab to everyone in that Channel. Inspect is off by default.

### Chat — what are we discussing?

Start a conversation or reply in its thread. Mention `@ds` to direct a request to the agent. Follow up in the same thread to supply context, change direction or ask for a stop. People can collaborate without learning how the Router assigns work.

### Tickets — what are agents doing?

Use this read-only view for an occasional check or to investigate a problem. Open a Ticket to see its original mandate, subscribed Threads, Input delivery and read state, execution attempts and reports. To request a change, return to Chat. An empty list means no work has been accepted yet.

### Wiki — what do agents understand?

Open a file in the read-only Wiki to review setups, decisions and procedures that agents learned while working. Ask for corrections in Chat.

The Wiki tab is off by default. Owners and admins can show it to Channel members under **Channel settings → General → Wiki**. Agents continue to maintain and use the Wiki while the tab is hidden.
