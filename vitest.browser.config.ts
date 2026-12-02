import { defineConfig } from 'vitest/config';

// Tests in a real browser (Playwright's Chromium), against the built dist/browser scripts. Run
// after the build, on their own, so nothing rebuilds dist/ underneath them.
export default defineConfig({
  test: {
    include: ['test/browser/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
