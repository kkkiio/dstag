Feature: Clean dschat workspace API

  @p0
  Scenario: A handoff becomes work without exposing operations internals
    Why: the main conversation should read like chat, while execution machinery remains
         available only as restrained opt-in thread details.

    Given a running dstag server with a deterministic router and worker
    And thread agent details are enabled for "#general"
    When I send "@ds the deploy failed, please investigate" to "#general"
    Then the workspace contains the user message as ordinary conversation
    And DS replies in the thread as a normal conversation participant
    And the thread eventually shows concise completion details
    And the workspace does not expose assignment or agent session collections

  @p1
  Scenario: Agent details are hidden unless the channel opts in
    Why: execution detail is useful only when a user asks for it; the default thread
         should remain ordinary conversation.

    Given a running dstag server with a deterministic router and worker
    When I send "@ds the deploy failed, please investigate" to "#general"
    Then the workspace contains the user message as ordinary conversation
    And the thread keeps its agent details hidden

  @p0
  Scenario: Plain messages do not become agent handoffs
    Why: chatting in a channel must not accidentally trigger autonomous work.

    Given a running dstag server
    When I send "plain message without a handoff" to "#general"
    Then the workspace contains the message as ordinary conversation
    And no router evaluation is created
