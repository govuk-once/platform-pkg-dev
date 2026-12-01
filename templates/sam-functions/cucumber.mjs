// Feature tests for this package's routes. `dev cucumber` reads this, and bundles
// every *.steps.ts as the step definitions. Override any of the shared defaults:
//   devCucumberConfig({ format: ['pretty'], tags: 'not @slow' })
import { devCucumberConfig } from '@govuk-connect/dev/cucumber';

export default devCucumberConfig();
