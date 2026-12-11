Feature: Channel settings API

  @p0
  Scenario: Defaults are explicit and updates persist
    Why: users need predictable router behavior per channel instead of global hidden state.

    Given a running dstag server
    When I read the settings for "#general"
    Then the router is enabled with an empty channel prompt
    And agent details are hidden
    When I disable the router and set a channel prompt
    And I enable concise thread details
    Then the same settings are returned on the next read
    When I patch only the router enabled flag
    Then the channel prompt and presentation choice are preserved

  @p0
  Scenario: A disabled router ignores explicit handoffs
    Why: channel configuration must be authoritative; otherwise the setting is decorative.

    Given a running dstag server with a deterministic router
    And the router is disabled for "#general"
    When I send "@ds please investigate the failed deploy" to "#general"
    Then the router model is not invoked
    And no ticket or assignment is created

  @p0
  Scenario: A channel prompt reaches the router evaluation
    Why: channel-specific instructions only matter if they shape the actual routing decision.

    Given a running dstag server with a deterministic router
    And "#general" has the channel prompt "Prefer concise operational summaries."
    When I send "@ds please investigate the failed deploy" to "#general"
    Then the router evaluation receives "Prefer concise operational summaries."
