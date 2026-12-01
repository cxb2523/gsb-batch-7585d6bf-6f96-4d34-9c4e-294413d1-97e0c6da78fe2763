// Mock for src/storage/index.ts: getSettings/saveSettings backed by the same
// in-memory map as the mocked Storage singleton.
const { storage } = require('./storage-mock');

const DEFAULT_SETTINGS = {
  language: 'ar',
  defaultQuality: '1080p',
  mobileDataWarning: true,
  showArabicTitles: true,
  darkMode: true,
  qualityPreference: 'auto',
  subtitleEnabled: false,
  askBeforeResume: false,
  downloadDir: 'downloads',
  playerQuality: 'auto',
};

const SETTINGS_KEY = 'user_settings';

function getSettings() {
  const raw = storage.getString(SETTINGS_KEY);
  if (raw) {
    try {
      return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }
  return { ...DEFAULT_SETTINGS };
}

function saveSettings(settings) {
  storage.set(SETTINGS_KEY, JSON.stringify(settings));
}

module.exports = {
  storage,
  getSettings,
  saveSettings,
  storageKeys: { SETTINGS: SETTINGS_KEY },
};
