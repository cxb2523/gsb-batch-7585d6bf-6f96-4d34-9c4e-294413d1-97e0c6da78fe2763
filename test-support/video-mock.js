/**
 * Mock for react-native-video's default Video component.
 *
 * The latest props are retained on `videoState.props` so tests can fire the
 * real onLoad/onProgress/onEnd callbacks; the ref exposes a stable seek jest
 * fn (the same one PlayerScreen's videoRef.current.seek calls).
 */
const React = require('react');

const seek = jest.fn();

const videoState = {
  props: null,
  seek,
};

const Video = React.forwardRef(function MockVideo(props, ref) {
  videoState.props = props;
  React.useImperativeHandle(
    ref,
    () => ({
      seek,
      pause: jest.fn(),
      resume: jest.fn(),
      presentFullscreenPlayer: jest.fn(),
      dismissFullscreenPlayer: jest.fn(),
    }),
    [],
  );
  return null;
});

module.exports = {
  __esModule: true,
  default: Video,
  videoState,
};
