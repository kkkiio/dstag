Feature: Reading the agents' wiki index
  Background:
    Given Alice signs in
    And Alice creates the Channel "engineering"
    And DS maintains the wiki file "redirect.md" in the Channel "engineering"

  Scenario: The Wiki tab projects agent knowledge read-only
    When Alice opens Channel settings
    And Alice turns on Wiki
    And Alice returns to Chat from settings
    And Alice opens Wiki
    Then Alice sees the Wiki file "redirect.md"
    When Alice opens the Wiki file "redirect.md"
    Then Alice sees the wiki note "The redirect lives in web/src/servant.ts."
    And Alice can only read the Wiki

  Scenario: Wiki stays hidden by default even when agents have written files
    When Alice reloads the workspace
    Then Alice sees no Wiki tab

  Scenario: Showing Wiki before the first file
    When Alice creates the Channel "design"
    And Alice opens Channel settings
    And Alice turns on Wiki
    And Alice returns to Chat from settings
    And Alice reloads the workspace
    And Alice opens Wiki
    Then Alice sees the empty Wiki

  Scenario: Hiding the tab keeps the Channel's knowledge
    When Alice opens Channel settings
    And Alice turns on Wiki
    And Alice turns off Wiki
    And Alice returns to Chat from settings
    Then Alice sees no Wiki tab
    When Alice opens Channel settings
    And Alice turns on Wiki
    And Alice returns to Chat from settings
    And Alice opens Wiki
    Then Alice sees the Wiki file "redirect.md"
