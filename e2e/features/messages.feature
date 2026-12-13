Feature: Conversations
  Background:
    Given Alice signs in
    And Alice creates the Channel "support"

  Scenario: A draft stays with the right Channel
    When Alice drafts "Waiting for a screenshot"
    And Alice creates the Channel "engineering"
    Then Alice's draft is ""
    When Alice reloads the workspace
    And Alice switches to "support"
    Then Alice's draft is "Waiting for a screenshot"
    And Alice sees an empty conversation

  Scenario: Finding a message and returning to the conversation
    Given Alice posts "Safari sign-in fails"
    And Alice posts "Firefox works"
    When Alice filters messages by "safari"
    Then Alice sees Alice's message "Safari sign-in fails"
    And Alice does not see "Firefox works" in Chat
    When Alice clears the filter
    Then Alice sees Alice's message "Firefox works"

  Scenario: Replies stay in their original thread after a new visit
    Given Alice posts "Safari sign-in fails"
    And Alice posts "Firefox works"
    When Alice opens the thread for "Safari sign-in fails"
    And Alice replies "Only on mobile"
    And Alice reloads the workspace
    Then Alice sees one reply to "Safari sign-in fails"
    And Alice does not see "Only on mobile" in Chat
    When Alice opens the thread for "Safari sign-in fails"
    Then Alice reads "Only on mobile" in the thread

  Scenario: Sending a two-line update as one message
    Given Alice drafts "Sign-in works again"
    When Alice starts a new line with Shift+Enter and types "Please retest"
    Then Alice sees an empty conversation
    When Alice sends the draft
    Then Alice sees one message with both lines
      """
      Sign-in works again
      Please retest
      """
    And Alice's draft is ""

  Scenario: Addressing DS before sending a request
    When Alice chooses Ask DS
    And Alice continues typing "check the redirect"
    Then Alice's draft is "@ds check the redirect"
    And Alice sees that DS is mentioned
    And Alice sees an empty conversation
