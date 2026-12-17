import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

// The iSnap SDK holds the API key's power: it may be imported only on the
// server, in lib/backend/isnap/** and scripts/** (spec §3, §8).
const sdkFence = {
  'no-restricted-imports': [
    'error',
    {
      patterns: [
        {
          group: ['@isnap/sdk', '@isnap/sdk/*'],
          message: 'Import @isnap/sdk only in lib/backend/isnap/** or scripts/**.',
        },
      ],
    },
  ],
};

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  { rules: sdkFence },
  {
    files: ['lib/backend/isnap/**', 'scripts/**', 'tests/**'],
    rules: { 'no-restricted-imports': 'off' },
  },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  // kit/ui is a build output; kit/conformance has its own typecheck.
  globalIgnores(['.next/**', 'out/**', 'build/**', 'next-env.d.ts', 'examples/**', 'playwright-report/**', 'test-results/**', 'data/**', 'kit/ui/**', 'kit/conformance/**']),
]);
