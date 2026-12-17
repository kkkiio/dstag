Feature: Reading the agents' wiki index
  Background:
    Given Alice signs in
    And Alice creates the Channel "engineering"
    And DS maintains the wiki file "redirect.md" in the Channel "engineering"

  Scenario: The Wiki tab projects agent knowledge read-only
    And Alice reloads the workspace
    When Alice opens Wiki
    Then Alice sees the Wiki file "redirect.md"
    When Alice opens the Wiki file "redirect.md"
    Then Alice sees the wiki note "The redirect lives in web/src/router.ts."
    And Alice can only read the Wiki

  Scenario: No index means no Wiki tab
    When Alice creates the Channel "design"
    Then Alice sees no Wiki tab
