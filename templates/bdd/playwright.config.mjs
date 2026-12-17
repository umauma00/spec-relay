// How the scenarios run, the same for the old and the new system. The kit's
// bdd.mjs runs Playwright with this file and sets, through the environment,
// the address of the system under test, which side it is, which scenarios
// run, and where the results go. It also passes --workers=1 and --retries=0:
// the scenarios share one test database, and a retry would pass a scenario
// that fails half the time.
//
// This file is part of the agreed tests: after the business review, bdd.mjs
// refuses to run the new system when it changed.
import { defineConfig } from '@playwright/test';
import { defineBddConfig } from 'playwright-bdd';

const env = process.env;
const testDir = defineBddConfig({
  // bdd.mjs passes the feature files of the features it runs (a JSON list).
  features: env.SPEC_RELAY_BDD_FEATURES ? JSON.parse(env.SPEC_RELAY_BDD_FEATURES) : '../../migration/features/**/*.feature',
  featuresRoot: '../../migration/features',
  // bdd.mjs runs one feature at a time with the shared steps and its own
  // (steps/<ID>.mjs, steps/<ID>/): a JSON list of files.
  steps: ['support.mjs', ...(env.SPEC_RELAY_BDD_STEPS ? JSON.parse(env.SPEC_RELAY_BDD_STEPS) : ['steps/**/*.mjs'])],
  outputDir: env.SPEC_RELAY_BDD_GEN || '.features-gen',
  tags: env.SPEC_RELAY_BDD_TAGS || undefined,
  language: 'ja',
  missingSteps: 'fail-on-gen',
});

export default defineConfig({
  testDir,
  timeout: 60_000,
  workers: 1,
  fullyParallel: false,
  retries: 0,
  outputDir: env.SPEC_RELAY_BDD_OUTPUT || 'test-results',
  use: {
    baseURL: env.SPEC_RELAY_BASE_URL,
    // Windows 11 comes with Edge, so no browser has to be downloaded. Elsewhere
    // run `npx playwright install chromium` in this folder once, or set
    // SPEC_RELAY_E2E_CHANNEL (chrome, msedge) to use an installed browser.
    channel: env.SPEC_RELAY_E2E_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined),
    ...(env.SPEC_RELAY_E2E_EXECUTABLE ? { launchOptions: { executablePath: env.SPEC_RELAY_E2E_EXECUTABLE } } : {}),
    // The language, time zone and window of the people who use the screens.
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    viewport: { width: 1280, height: 800 },
    // A trace records what is typed, passwords included.
    trace: 'off',
  },
});
