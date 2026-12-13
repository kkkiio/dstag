Feature: Reactions
  Background:
    Given Alice signs in
    And Alice creates the Channel "releases"
    And Alice posts "Ready to ship"

  Scenario: Withdrawing a reaction after returning to the conversation
    When Alice reacts to "Ready to ship" with "✅"
    Then Alice sees 1 "✅" reaction on "Ready to ship" including her own
    When Alice reloads the workspace
    Then Alice sees 1 "✅" reaction on "Ready to ship" including her own
    When Alice withdraws "✅" from "Ready to ship"
    Then Alice sees no reactions on "Ready to ship"

  Scenario: Each teammate can withdraw only their own reaction
    Given Bob signs in
    And Alice adds Bob to the Channel
    And Bob reloads the workspace
    When Bob reacts to "Ready to ship" with "👍"
    Then Alice sees 1 "👍" reaction on "Ready to ship" from others
    When Alice reacts to "Ready to ship" with "👍"
    Then Alice sees 2 "👍" reactions on "Ready to ship" including her own
    When Alice withdraws "👍" from "Ready to ship"
    Then Alice sees 1 "👍" reaction on "Ready to ship" from others
    And Bob sees 1 "👍" reaction on "Ready to ship" including his own
