/**
 * Mock for @react-navigation/native used by PlayerScreen tests.
 * Route params are configurable per render via __setRouteParams.
 */
const React = require('react');

let routeParams = {};
const goBack = jest.fn();
const navigate = jest.fn();

module.exports = {
  __esModule: true,
  useRoute: () => ({ params: routeParams, key: 'Player-test', name: 'Player' }),
  useNavigation: () => ({ goBack, navigate, setOptions: jest.fn(), addListener: () => () => {} }),
  // Run the focus callback as a normal effect so its setup/cleanup execute.
  useFocusEffect: (callback) => {
    React.useEffect(() => {
      const cleanup = callback();
      return typeof cleanup === 'function' ? cleanup : undefined;
    }, [callback]);
  },
  __setRouteParams: (params) => {
    routeParams = params || {};
  },
  __resetNavigationMocks: () => {
    goBack.mockClear();
    navigate.mockClear();
  },
};
