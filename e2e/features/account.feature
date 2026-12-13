Feature: Workspace access

  Scenario: Correcting a mistyped password
    When Alice tries to sign in with the wrong password
    Then Alice sees a sign-in error
    When Alice signs in
    Then Alice has no Channels

  Scenario: Signing out protects my workspace on a shared computer
    Given Alice signs in
    And Alice creates the Channel "planning"
    When Alice signs out
    And Alice reloads the workspace
    Then Alice must sign in again
