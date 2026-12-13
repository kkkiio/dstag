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
    And Alice saves the settings
    When Alice opens Channel settings
    And Alice turns off DS requests
    And Alice saves the settings
    And Alice reloads the workspace
    And Alice opens Channel settings
    Then Alice sees that DS requests are off
    And Alice sees the Channel instruction "Keep replies brief"
    And Alice sees that progress details are enabled

  Scenario: Cancelling an edit keeps the saved instruction
    Given Alice sets the Channel instruction to "Reply in French"
    And Alice saves the settings
    When Alice opens Channel settings
    And Alice sets the Channel instruction to "Reply in Spanish"
    And Alice cancels the changes
    And Alice opens Channel settings
    Then Alice sees the Channel instruction "Reply in French"

  Scenario: A mention stays in Chat when DS requests are off
    Given Alice turns off DS requests
    And Alice saves the settings
    When Alice posts "@ds investigate the failed deployment"
    And Alice opens the thread for "@ds investigate the failed deployment"
    Then Alice receives no reply
    When Alice enables Inspect for the Channel
    And Alice opens Tickets
    Then Alice sees no Tickets

  Scenario: DS follows the Channel's instructions
    Given Alice sets the Channel instruction to "Begin every reply with Ops:"
    And Alice saves the settings
    When Alice posts "@ds summarize this discussion"
    And Alice opens the thread for "@ds summarize this discussion"
    Then Alice reads a reply from DS starting with "Ops:"
