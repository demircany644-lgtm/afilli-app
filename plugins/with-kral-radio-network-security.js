const fs = require('node:fs/promises');
const path = require('node:path');
const { withAndroidManifest, withDangerousMod } = require('expo/config-plugins');

module.exports = function withKralRadioNetworkSecurity(config) {
  config = withAndroidManifest(config, (mod) => {
    const application = mod.modResults.manifest.application?.[0];
    if (application) {
      application.$ ??= {};
      application.$['android:networkSecurityConfig'] = '@xml/network_security_config';
    }
    return mod;
  });

  return withDangerousMod(config, ['android', async (mod) => {
    const xmlPath = path.join(
      mod.modRequest.platformProjectRoot,
      'app/src/main/res/xml/network_security_config.xml',
    );
    await fs.mkdir(path.dirname(xmlPath), { recursive: true });
    await fs.writeFile(xmlPath, `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="false" />
</network-security-config>
`);
    return mod;
  }]);
};
