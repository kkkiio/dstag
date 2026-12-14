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

  Scenario: Correcting an incomplete email address
    When Alice starts signing in with "alice@"
    Then Alice sees no email warning
    When Alice submits the incomplete address
    Then Alice sees a request for a valid email address
    When Alice signs in
    Then Alice has no Channels
