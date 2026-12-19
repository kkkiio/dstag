@agents
Feature: Asking DS for help
  Background:
    Given Alice signs in
    And Alice creates the Channel "operations"
    And Alice opens Channel settings
    And Alice adds the worker "reviewer"
    And Alice returns to Chat from settings

  Scenario: Talking to teammates without asking DS to start work
    When Alice posts "The deployment failed"
    Then Alice sees Alice's message "The deployment failed"
    When Alice opens the thread for "The deployment failed"
    Then Alice receives no reply
    When Alice enables Inspect for the Channel
    And Alice opens Tickets
    Then Alice sees no Tickets

  Scenario: DS acknowledges a request in its thread
    When Alice posts "@ds investigate the failed deployment"
    And Alice opens the thread for "@ds investigate the failed deployment"
    Then Alice reads a reply from DS in the thread
    And Alice sees no agent details in the thread
    And Alice sees that DS handled "@ds investigate the failed deployment"
    When Alice reacts to "@ds investigate the failed deployment" with "✅"
    Then Alice sees 1 "✅" reaction on "@ds investigate the failed deployment" including her own
    And Alice sees that DS handled "@ds investigate the failed deployment"

  Scenario: Tracking a request from Chat in Tickets
    Given Alice enables Inspect for the Channel
    When Alice posts "@ds investigate the failed deployment"
    And Alice opens Tickets
    Then Alice sees a Ticket for the deployment

  Scenario: Following a request through to completion
    Given Alice opens Channel settings
    And Alice chooses to see progress in threads
    And Alice returns to Chat from settings
    When Alice posts "@ds summarize this discussion"
    And Alice opens the thread for "@ds summarize this discussion"
    Then Alice reads a reply from DS in the thread
    And Alice sees a completion update in the thread

  @rc1
  Scenario: Asking the team's assistant rc1 for help
    When Alice drafts "@r"
    And Alice picks "@rc1" from the mentions
    And Alice continues typing "investigate the failed deployment"
    Then Alice's draft is "@rc1 investigate the failed deployment"
    When Alice sends the draft
    And Alice opens the thread for "@rc1 investigate the failed deployment"
    Then Alice reads a reply from rc1 in the thread
