Feature: DynamoDB items
  Items are stored in DynamoDB, with their secret encrypted by KMS.

  Scenario: An item is created and read back
    When I create a DynamoDB item named "widget" with a secret
    Then the response status is 201
    And the DynamoDB item's secret is encrypted
    When I fetch the DynamoDB item just created
    Then the response status is 200
    And the response field "name" is "widget"

  Scenario: An unknown item is not found
    When I GET "/dynamo-items/does-not-exist"
    Then the response status is 404
