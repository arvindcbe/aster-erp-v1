import js from '@eslint/js';
import boundaries from 'eslint-plugin-boundaries';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/.turbo/**',
      '**/coverage/**',
      'playwright-report/**',
      'test-results/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    plugins: {
      boundaries,
    },
    settings: {
      'boundaries/include': ['apps/**/*', 'packages/**/*'],
      'boundaries/elements': [
        { type: 'core', pattern: 'packages/core/src/**/*' },
        { type: 'db', pattern: 'packages/db/src/**/*' },
        { type: 'ui', pattern: 'packages/ui/src/**/*' },
        {
          type: 'module-public',
          pattern: 'packages/modules/*/src/{service,events}.ts',
          capture: ['module'],
        },
        {
          type: 'module-routes',
          pattern: 'packages/modules/*/src/routes.ts',
          capture: ['module'],
        },
        {
          type: 'module-internal',
          pattern: 'packages/modules/*/src/**',
          capture: ['module'],
        },
        {
          type: 'plugin',
          pattern: 'packages/plugins/*/src/**/*',
          capture: ['plugin'],
        },
        { type: 'server', pattern: 'apps/server/src/**/*' },
        { type: 'web', pattern: 'apps/web/src/**/*' },
      ],
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      'boundaries/element-types': [
        'error',
        {
          default: 'disallow',
          rules: [
            {
              from: 'core',
              allow: ['core'],
            },
            {
              from: 'db',
              allow: ['core', 'db'],
            },
            {
              from: 'plugin',
              allow: ['core', ['plugin', { plugin: '${from.plugin}' }]],
            },
            {
              from: ['module-public', 'module-routes', 'module-internal'],
              allow: [
                'core',
                'db',
                'module-public',
                ['module-routes', { module: '${from.module}' }],
                ['module-internal', { module: '${from.module}' }],
              ],
            },
            {
              from: 'server',
              allow: ['core', 'db', 'module-public', 'module-routes', 'plugin', 'server'],
            },
            {
              from: 'ui',
              allow: ['ui'],
            },
            {
              from: 'web',
              allow: ['core', 'ui', 'web'],
            },
          ],
        },
      ],
    },
  },
);
