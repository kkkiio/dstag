@live
Feature: Asking DS about a dependency
  Background:
    Given Alice signs in
    And Alice creates the Channel "engineering"
    And Bob signs in
    And Alice adds Bob to the Channel
    And Bob reloads the workspace
    And Bob is in Chat in "engineering"

  @router
  Scenario: Answering a teammate's question from the discussion without starting work
    Given Alice posts "Our release candidate is atlas-37."
    And Bob opens the thread for "Our release candidate is atlas-37."
    When Bob replies "@ds What is the release candidate named above? Just answer here, no work needed."
    Then Bob reads a DS answer containing "atlas-37"
    When Alice opens the thread for "Our release candidate is atlas-37."
    Then Alice reads a DS answer containing "atlas-37"

  @worker
  Scenario: Decide whether a MySQL integration is worth planning
    Given Alice opens Channel settings
    And Alice adds the worker "researcher"
    And Alice returns to Chat from settings
    And Alice posts "We are evaluating MoonDark for a service that uses MySQL."
    When Alice opens the thread for "We are evaluating MoonDark for a service that uses MySQL."
    Then Alice receives no reply
    When Bob asks DS to investigate MySQL support on MoonDark's latest main without making changes
    Then Bob receives an acknowledgement and a sourced assessment of MySQL connectivity and migrations
    And Bob sees no agent details in the thread
    When Alice reloads the workspace
    And Alice opens the investigation thread
    Then Alice reads the same report from DS
    When Alice replies "For that same revision, what would it take to add the missing MySQL adapter via C FFI? Planning only. Cite the relevant MoonBit driver contract and an existing adapter by file and symbol. Cover the client library, resource cleanup, transactions and how to test against a real server. Do not change or run any code."
    Then Bob reads the MySQL C FFI plan with source references in the same thread
    And Alice reads the same report from DS
    When Bob replies "@ds Please stop the MySQL investigation and confirm here. We are not proceeding with implementation."
    Then Alice reads a stop confirmation from DS
    When Alice creates the Channel "private"
    Then Alice sees an empty conversation
    And Bob cannot see the Channel "private"
