Feature: Conversation reactions API

  @p1
  Scenario: A user can add and remove one reaction
    Why: reactions are the only lightweight non-message affordance on a clean timeline.

    Given a running dstag server
    And I have sent "plain message without a handoff" to "#general"
    When I toggle "✅" on that conversation item
    Then the item shows one active "✅" reaction
    When I toggle "✅" on that conversation item again
    Then the item has no reactions
