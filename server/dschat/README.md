# dschat

The built-in chat service uses the DSTAG Channel ID directly. A Channel has at most one dschat Source, and there is no additional room identity. Creating a Channel through dschat provisions its Source and owner membership in one transaction.

## Membership

`dschat_channel_members` grants local accounts access to a Channel. It is not a directory of Slack or GitHub users. The core `channels` package can create a Channel or Source without any dschat account.

Chat operations check membership inside their transaction. For Ticket reads, the Web API takes the user from the login session and calls `authorize` before querying `tickets` in the same transaction. The membership lock lasts until the read finishes. The query itself always constrains the Ticket to that Channel.

## Message lifecycle

`dschat_messages` stores conversations. A root message and its replies share the root ID as the Source thread key. Each human post commits an immutable `MessageCreated` snapshot to MoonDark Tasks in the same transaction as the message. Reactions stay local.

The [Source adapter](../sources/dschat/source.mbt) consumes that snapshot asynchronously. A retry uses the same `message:<id>:created` event key. Later edits to the message cannot change the original Trigger. In the other direction, the adapter records an agent reply and marks the OutboxMessage sent atomically, without creating another human request.
