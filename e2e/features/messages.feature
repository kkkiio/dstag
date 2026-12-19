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
    When Alice searches for "safari"
    Then Alice sees search results
    And Alice sees Alice's message "Safari sign-in fails"
    And Alice does not see "Firefox works" in Chat
    When Alice closes the search results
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

  Scenario: Rendering Markdown in a message
    When Alice posts the Markdown:
      """
      # Release notes

      **Ready** with *care*, ~~old~~, and `code`.

      - first item
      - second item

      - [x] shipped
      - [ ] pending

      > quoted note

      | Name | Value |
      | --- | --- |
      | One | Two |

      ```js
      const mention = "@ds"
      ```

      [Guide](https://example.com/docs) and **Ask @Alice**.
      """
    Then Alice sees the rendered Markdown

  Scenario: Sending an image attachment
    When Alice attaches the image "tiny.png"
    Then Alice sees the pending attachment "tiny.png" as ready
    When Alice removes the pending attachment "tiny.png"
    Then Alice sees no pending attachments
    When Alice attaches the unsupported file "vector.svg"
    Then Alice sees the attachment error "vector.svg is not a supported image. Use PNG, JPEG, WebP, or GIF."
    When Alice attaches the image "photo.png"
    Then Alice sees the pending attachment "photo.png" as ready
    When Alice sends the draft
    Then Alice sees the attached image "photo.png"
    And Alice sees no pending attachments

  Scenario: Sharing an image to the installed PWA
    When Alice opens the installed app
    Then Alice's app manifest registers a share target
    When Alice shares the image "shared.png" with the app
    Then Alice sees the pending attachment "shared.png" as ready
    And Alice's draft is "Shared screenshot"
    And Alice's pending share is cleared
    When Alice sends the draft
    Then Alice sees the attached image "shared.png"
    And Alice sees no pending attachments

  Scenario: Addressing DS before sending a request
    When Alice drafts "@d"
    And Alice accepts the suggested mention
    And Alice continues typing "check the redirect"
    Then Alice's draft is "@ds check the redirect"
    And Alice sees that DS is mentioned
    And Alice sees an empty conversation

  Scenario: Mentioning a teammate in a draft
    Given Bob signs in
    When Alice adds Bob to the Channel
    And Alice drafts "Hello @b"
    And Alice picks "@Bob" from the mentions
    And Alice continues typing "welcome"
    Then Alice's draft is "Hello @Bob welcome"

  Scenario: Finding a reply from the Channel history
    Given Alice posts "Login problem"
    And Alice opens the thread for "Login problem"
    And Alice replies "Clear the Safari cache"
    When Alice searches for "safari cache"
    Then Alice sees search results
    And Alice sees Alice's message "Clear the Safari cache"
    When Alice opens the thread for "Clear the Safari cache"
    Then Alice reads "Login problem" in the thread
    And Alice reads "Clear the Safari cache" in the thread

  Scenario: Addressing DS without typing a mention
    When Alice taps the "@ds" shortcut
    Then Alice is ready to dictate
    When Alice continues typing "check the redirect"
    And Alice taps the "@ds" shortcut
    Then Alice's draft is "@ds check the redirect"

  Scenario: Recognizing people and the agent in a message
    When Alice posts "Hi @Alice, ask @ds!"
    Then Alice sees Alice's message "Hi @Alice, ask @ds!"
    And Alice hovers over "@Alice" and sees "Alice" as "Channel member"
    And Alice hovers over "@ds" and sees "DS" as "Channel agent"

  Scenario: Keeping a thread draft while changing the reading layout
    Given Alice posts "Review the launch plan"
    When Alice opens the thread for "Review the launch plan"
    And Alice drafts "What about mobile?" in the thread
    And Alice expands the thread
    Then Alice sees only the thread conversation
    When Alice restores the split view
    Then Alice sees Alice's message "Review the launch plan"
    When Alice views the conversation on a phone-sized screen
    Then Alice sees only the thread conversation
    And Alice's thread draft is "What about mobile?"
    When Alice closes the thread
    Then Alice sees Alice's message "Review the launch plan"
