const { withAndroidManifest } = require('expo/config-plugins');

module.exports = function withAndroidRotatableLayout(config) {
  return withAndroidManifest(config, (mod) => {
    const activities = mod.modResults.manifest.application?.[0]?.activity ?? [];
    const mainActivity = activities.find((activity) => activity.$?.['android:name']?.endsWith('.MainActivity'));

    if (!mainActivity) {
      throw new Error('Unable to find the Android MainActivity to enable responsive orientation.');
    }

    mainActivity.$ ??= {};
    mainActivity.$['android:screenOrientation'] = 'unspecified';
    return mod;
  });
};
