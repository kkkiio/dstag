Feature: Private Channels
  Background:
    Given Alice signs in
    And Alice creates the Channel "planning"

  Scenario: An invited teammate can read the discussion and contribute
    Given Alice posts "Release on Friday"
    When Bob signs in
    Then Bob has no Channels
    When Alice adds Bob to the Channel
    And Bob reloads the workspace
    Then Bob is in Chat in "planning"
    And Bob sees Alice's message "Release on Friday"
    When Bob posts "I can cover the release"
    Then Alice sees Bob's message "I can cover the release"

  Scenario: Joining one Channel does not reveal another
    Given Alice creates the Channel "payroll"
    And Alice posts "Salary reviews"
    And Bob signs in
    When Alice switches to "planning"
    And Alice adds Bob to the Channel
    And Bob reloads the workspace
    Then Bob is in Chat in "planning"
    And Bob cannot see the Channel "payroll"
    And Bob sees an empty conversation

  Scenario: Switching Channels returns me to Chat
    Given Alice posts "Release on Friday"
    And Alice creates the Channel "design"
    When Alice enables Inspect for the Channel
    And Alice opens Tickets
    And Alice switches to "planning"
    Then Alice is in Chat in "planning"
    And Alice sees Alice's message "Release on Friday"

  Scenario: Inspect is an optional shared view in one Channel
    Given Bob signs in
    And Alice adds Bob to the Channel
    Then Alice sees no Tickets tab
    When Alice enables Inspect for the Channel
    And Bob reloads the workspace
    Then Bob sees the Tickets tab
    When Alice creates the Channel "design"
    Then Alice sees no Tickets tab
    When Alice switches to "planning"
    And Alice opens Tickets
    And Alice opens Channel settings
    And Alice turns off Inspect
    And Alice returns to Chat from settings
    Then Alice is in Chat in "planning"
    And Alice sees no Tickets tab
    When Bob reloads the workspace
    Then Bob sees no Tickets tab
