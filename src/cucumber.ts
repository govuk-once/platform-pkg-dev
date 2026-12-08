/**
 * The shared Cucumber configuration for every Connect package. A package's
 * `src/cucumber.mjs` extends it:
 *
 *   import { devCucumberConfig } from '@govuk-connect/dev/cucumber';
 *   export default devCucumberConfig();
 *
 * Step definitions are not listed here: `dev cucumber` bundles every `*.steps.ts`
 * and imports the bundle, so steps may import with `.js` like the rest of src/.
 */

/** Where features call the API; the default is `dev sam:start --built`. */
export const DEFAULT_BASE_URL = 'http://127.0.0.1:3000';

export interface CucumberConfig {
  readonly paths?: readonly string[];
  readonly format?: readonly string[];
  readonly strict?: boolean;
  readonly [option: string]: unknown;
}

const BASE: CucumberConfig = {
  // Beside the routes they test, e.g. src/routes/thing/thing.route.feature.
  paths: ['**/*.feature'],
  format: ['progress-bar'],
  // A step with no definition fails the run rather than being skipped quietly.
  strict: true,
};

/** Builds a package's Cucumber config from the shared base; overrides replace. */
export function devCucumberConfig(overrides: CucumberConfig = {}): CucumberConfig {
  return { ...BASE, ...overrides };
}

export default devCucumberConfig;
