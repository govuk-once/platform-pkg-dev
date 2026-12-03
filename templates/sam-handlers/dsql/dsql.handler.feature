Feature: DSQL items
  Items are stored in Aurora DSQL, with their secret encrypted by KMS.

  Scenario: An item is created and read back
    When I create a DSQL item named "widget" with a secret
    Then the response status is 201
    And the DSQL item's secret is encrypted
    When I fetch the DSQL item just created
    Then the response status is 200
    And the response field "name" is "widget"

  Scenario: An unknown item is not found
    When I GET "/dsql-items/does-not-exist"
    Then the response status is 404
