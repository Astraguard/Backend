import { defineWorkspace } from 'vitest/config';

// Selected by glob, not by a hand-picked file list, so a new test file can't be silently skipped.
export default defineWorkspace([
  {
    extends: './vitest.config.ts',
    test: {
      name: 'unit',
      include: ['test/**/*.test.ts'],
      exclude: ['test/**/*.integration.test.ts'],
    },
  },
  {
    extends: './vitest.config.ts',
    test: {
      name: 'integration',
      include: ['test/**/*.integration.test.ts'],
    },
  },
]);
