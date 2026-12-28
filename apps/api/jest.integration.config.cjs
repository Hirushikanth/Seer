/** @type {import('jest').Config} */
const envFile = process.env.SEER_TEST_ENV_FILE;
if (envFile) {
  // Loaded by the integration launcher; contains the disposable database connection URLs.
  process.loadEnvFile(envFile);
}

module.exports = {
  displayName: 'integration',
  testEnvironment: 'node',
  rootDir: '.',
  testRegex: 'test/integration/.*\\.integration\\.spec\\.ts$',
  extensionsToTreatAsEsm: ['.ts'],
  moduleNameMapper: {
    // ts-jest runs the TypeScript sources as ESM, where relative imports use .js specifiers.
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  transform: {
    '^.+\\.ts$': ['ts-jest', { useESM: true, tsconfig: '<rootDir>/tsconfig.json' }],
  },
  moduleFileExtensions: ['ts', 'js', 'json'],
  clearMocks: true,
};
