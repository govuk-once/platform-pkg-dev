Feature: Queued messages
  POST /messages puts a message on the queue for the consumer Lambda.

  Scenario: A message is accepted
    When I POST "/messages" with:
      """
      { "text": "hello" }
      """
    Then the response status is 202
    And the response field "status" is "queued"
    And the message has an id
