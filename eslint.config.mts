import { configs } from './scripts/eslint-config.ts';

const pluginConfigs = [
  ...configs,
  {
    ignores: ['src/__mocks__/**', 'src/**/*.test.ts']
  },
  {
    // Config/build files run in Node and legitimately import Node builtins
    files: ['vitest.config.ts', 'scripts/**/*.ts'],
    rules: {
      'import-x/no-nodejs-modules': 'off'
    }
  }
];

export default pluginConfigs;
