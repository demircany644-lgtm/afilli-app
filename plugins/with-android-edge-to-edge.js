const { withGradleProperties } = require('expo/config-plugins');

function ensureEdgeToEdgeEnabled(properties) {
  const existing = properties.find(
    (property) => property.type === 'property' && property.key === 'edgeToEdgeEnabled',
  );

  if (existing) {
    existing.value = 'true';
  } else {
    properties.push({
      type: 'property',
      key: 'edgeToEdgeEnabled',
      value: 'true',
    });
  }

  return properties;
}

module.exports = function withAndroidEdgeToEdge(config) {
  return withGradleProperties(config, (mod) => {
    mod.modResults = ensureEdgeToEdgeEnabled(mod.modResults);
    return mod;
  });
};

module.exports.ensureEdgeToEdgeEnabled = ensureEdgeToEdgeEnabled;
