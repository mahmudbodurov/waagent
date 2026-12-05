const js = require('@eslint/js');
const prettier = require('eslint-config-prettier');

const nodeGlobals = {
  Buffer: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  __dirname: 'readonly',
  __filename: 'readonly',
  clearInterval: 'readonly',
  clearTimeout: 'readonly',
  console: 'readonly',
  fetch: 'readonly',
  global: 'readonly',
  module: 'readonly',
  process: 'readonly',
  require: 'readonly',
  setInterval: 'readonly',
  setTimeout: 'readonly'
};

const browserGlobals = {
  Blob: 'readonly',
  FormData: 'readonly',
  confirm: 'readonly',
  document: 'readonly',
  localStorage: 'readonly',
  sessionStorage: 'readonly',
  window: 'readonly'
};

const testGlobals = {
  describe: 'readonly',
  test: 'readonly',
  expect: 'readonly',
  beforeEach: 'readonly',
  afterEach: 'readonly',
  beforeAll: 'readonly',
  afterAll: 'readonly',
  it: 'readonly'
};

module.exports = [
  {
    ignores: [
      'node_modules/**',
      'geekbot_sessions/**',
      'groups/**',
      'logs/**',
      'shell-sandbox/**',
      '.kernels/**',
      'zoho-mcp/**',
      '.idea/**',
      '.playwright-mcp/**',
      '.qodo/**',
      'history.db*',
      '*.json'
    ]
  },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      globals: nodeGlobals
    },
    rules: {
      'no-unused-vars': 'warn',
      'no-undef': 'error',
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-control-regex': 'off',
      'prefer-const': 'warn',
      complexity: ['warn', { max: 20 }],
      'max-depth': ['warn', 5],
      'max-lines': ['warn', { max: 1200, skipBlankLines: true, skipComments: true }],
      'max-lines-per-function': [
        'warn',
        { max: 120, skipBlankLines: true, skipComments: true, IIFEs: true }
      ],
      'max-params': ['warn', 5],
      'max-statements': ['warn', 80],
      'no-var': 'error',
      eqeqeq: ['error', 'always'],
      curly: ['error', 'all'],
      'no-trailing-spaces': 'warn',
      'eol-last': ['error', 'always'],
      semi: ['error', 'always'],
      quotes: ['error', 'single', { avoidEscape: true }],
      'comma-dangle': ['warn', 'never'],
      'no-console': 'off'
    }
  },
  {
    files: ['src/admin-ui/public/**/*.js'],
    languageOptions: {
      globals: browserGlobals
    }
  },
  {
    files: ['**/*.test.js'],
    languageOptions: {
      globals: {
        ...nodeGlobals,
        ...testGlobals
      }
    },
    rules: {
      'max-lines-per-function': 'off',
      'max-statements': 'off'
    }
  },
  prettier
];
