// Jest config for the repo's logic + component tests.
//
// The app is a React Native project whose normal test setup relies on the
// react-native jest preset (not declared in package.json). Here we only need
// babel-jest with the repo's babel.config.js plus an asset stub so
// PlayerScreen can be imported with hand-written RN mocks.
//
// Default testMatch picks up every __tests__ directory and *.test / *.spec
// files under the repo (except node_modules).
module.exports = {
  testEnvironment: 'node',
  transform: {
    '^.+\\.(ts|tsx|js|jsx)$': 'babel-jest',
  },
  moduleNameMapper: {
    '\\.(png|jpe?g|gif|webp|svg|ttf|otf|woff2?|mp4|m4v|webm)$':
      '<rootDir>/test-support/assetMock.js',
  },
  testPathIgnorePatterns: ['/node_modules/', '/scripts/verify/'],
  setupFilesAfterEnv: ['<rootDir>/test-support/jest-setup.js'],
};
