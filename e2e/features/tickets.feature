Feature: Checking on agent work
  Background:
    Given Alice signs in
    And Alice creates the Channel "engineering"
    And Alice posts "@ds investigate the redirect"
    And DS has accepted Alice's request as "Investigate redirect"

  Scenario: Reviewing the original request and the latest progress
    When Alice enables Inspect for the Channel
    And Alice opens Tickets
    And Alice opens the Ticket "Investigate redirect"
    Then Alice sees the original scope "Review the sign-in callback"
    And Alice sees the progress report "Checking Safari"
    And Alice can only read the Ticket

  Scenario: Work stays in the Channel that requested it
    When Alice enables Inspect for the Channel
    And Alice opens Tickets
    Then Alice sees the Ticket "Investigate redirect"
    When Alice creates the Channel "design"
    And Alice enables Inspect for the Channel
    And Alice opens Tickets
    Then Alice sees no Tickets
