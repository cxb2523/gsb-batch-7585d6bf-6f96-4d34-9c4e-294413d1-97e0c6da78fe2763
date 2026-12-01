/**
 * Hand-rolled react-native mock for PlayerScreen component tests.
 *
 * Components are distinct function components that simply render their
 * children, so react-test-renderer keeps the tree traversable and tests can
 * find TouchableOpacity fibers and invoke their real onPress handlers.
 * Native-only APIs are stubbed.
 */
const React = require('react');

function makeComponent(name) {
  const Component = React.forwardRef(function MockRNComponent(props, _ref) {
    return props && Object.prototype.hasOwnProperty.call(props, 'children') ? props.children : null;
  });
  Component.displayName = name;
  return Component;
}

class MockAnimatedValue {
  constructor(value) {
    this._value = value;
  }
  setValue(value) {
    this._value = value;
  }
  interpolate() {
    return this;
  }
}

module.exports = {
  __esModule: true,
  View: makeComponent('View'),
  Text: makeComponent('Text'),
  TouchableOpacity: makeComponent('TouchableOpacity'),
  ActivityIndicator: makeComponent('ActivityIndicator'),
  Image: makeComponent('Image'),
  ScrollView: makeComponent('ScrollView'),
  Modal: function MockModal(props) {
    return props.visible ? props.children : null;
  },
  StyleSheet: {
    create: (styles) => styles,
    hairlineWidth: 1,
    absoluteFillObject: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  },
  StatusBar: Object.assign(
    function MockStatusBar() {
      return null;
    },
    {
      setTranslucent: jest.fn(),
      setHidden: jest.fn(),
      setBarStyle: jest.fn(),
      currentHeight: 0,
    },
  ),
  Animated: {
    Value: MockAnimatedValue,
    timing: () => ({
      start: (cb) => {
        if (typeof cb === 'function') cb({ finished: true });
        return { stop: () => {} };
      },
    }),
    View: makeComponent('AnimatedView'),
  },
  I18nManager: { isRTL: false, doLeftAndRightSwapInRTL: false },
  Platform: { OS: 'android', select: (o) => o.android ?? o.default },
  NativeModules: {},
  useWindowDimensions: () => ({ width: 400, height: 800, scale: 2, fontScale: 1 }),
};
