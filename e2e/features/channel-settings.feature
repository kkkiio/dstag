@agents
Feature: Choosing how DS participates in a Channel
  Background:
    Given Alice signs in
    And Alice creates the Channel "operations"
    And Alice opens Channel settings

  Scenario: New Channels allow requests and keep progress details hidden
    Then Alice sees that DS accepts requests
    And Alice sees the Channel instruction ""
    And Alice sees that progress details are hidden

  Scenario: Changing whether DS responds preserves other choices
    Given Alice sets the Channel instruction to "Keep replies brief"
    And Alice chooses to see progress in threads
    And Alice returns to Chat from settings
    When Alice opens Channel settings
    And Alice turns off DS requests
    And Alice returns to Chat from settings
    And Alice reloads the workspace
    And Alice opens Channel settings
    Then Alice sees that DS requests are off
    And Alice sees the Channel instruction "Keep replies brief"
    And Alice sees that progress details are enabled

  Scenario: Cancelling an edit keeps the saved instruction
    Given Alice sets the Channel instruction to "Reply in French"
    And Alice returns to Chat from settings
    When Alice opens Channel settings
    And Alice drafts the Channel instruction "Reply in Spanish"
    And Alice cancels the changes
    And Alice opens Channel settings
    Then Alice sees the Channel instruction "Reply in French"

  Scenario: A mention stays in Chat when DS requests are off
    Given Alice turns off DS requests
    And Alice returns to Chat from settings
    When Alice posts "@ds investigate the failed deployment"
    And Alice opens the thread for "@ds investigate the failed deployment"
    Then Alice receives no reply
    When Alice enables Inspect for the Channel
    And Alice opens Tickets
    Then Alice sees no Tickets

  Scenario: DS follows the Channel's instructions
    Given Alice adds the worker "reviewer"
    And Alice sets the Channel instruction to "Begin every reply with Ops:"
    And Alice returns to Chat from settings
    When Alice posts "@ds summarize this discussion"
    And Alice opens the thread for "@ds summarize this discussion"
    Then Alice reads a reply from DS starting with "Ops:"

  Scenario: Sharing the Channel purpose with teammates
    Given Bob signs in
    And Alice sets the Channel purpose to "Plan releases and coordinate deployments. Share the rollout schedule, who is on call, and the checks needed before each change goes live."
    And Alice returns to Chat from settings
    And Alice adds Bob to the Channel
    When Bob reloads the workspace
    Then Bob sees the Channel purpose "Plan releases and coordinate deployments. Share the rollout schedule, who is on call, and the checks needed before each change goes live."
    When Bob expands the Channel purpose
    Then Bob can read the full Channel purpose

  Scenario: Clearing the purpose keeps the Channel instruction
    Given Alice sets the Channel purpose to "Prepare the launch"
    And Alice sets the Channel instruction to "Keep replies brief"
    And Alice returns to Chat from settings
    When Alice opens Channel settings
    And Alice sets the Channel purpose to ""
    And Alice returns to Chat from settings
    And Alice reloads the workspace
    Then Alice sees no Channel purpose
    When Alice opens Channel settings
    Then Alice sees the Channel instruction "Keep replies brief"

  Scenario: Switching Channels from settings
    Given Alice returns to Chat from settings
    And Alice creates the Channel "general"
    When Alice opens Channel settings
    And Alice switches to "operations"
    Then Alice is in Chat in "operations"

  Scenario: Saving a purpose while drafting an instruction
    Given Alice drafts the Channel instruction "Reply in Spanish"
    When Alice sets the Channel purpose to "Coordinate incident response"
    Then Alice can continue editing the instruction "Reply in Spanish"
    When Alice reloads the workspace
    Then Alice sees the Channel instruction ""
    When Alice returns to Chat from settings
    Then Alice sees the Channel purpose "Coordinate incident response"

  Scenario: A worker keeps its description while disabled
    Given Alice adds the worker "reviewer"
    When Alice describes "reviewer" as "Review the team's release notes"
    And Alice disables "reviewer"
    And Alice returns to Chat from settings
    And Alice reloads the workspace
    And Alice opens Channel settings
    Then Alice sees "reviewer" disabled with the description "Review the team's release notes"

    When Alice removes the worker "reviewer"
    And Alice returns to Chat from settings
    And Alice reloads the workspace
    And Alice opens Channel settings
    Then Alice sees no workers in the Channel

  Scenario: Pausing and removing a remote tool server
    When Alice adds "monitor" as a disabled MCP server
    And Alice reloads the workspace
    Then Alice sees "monitor" disabled in MCP settings
    When Alice removes the MCP server "monitor"
    Then Alice sees no connected MCP servers
