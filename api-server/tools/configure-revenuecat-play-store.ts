import { ReplitConnectors } from '@replit/connectors-sdk';

const credentialsJson = process.env.REVENUECAT_PLAY_SERVICE_ACCOUNT_JSON;
if (!credentialsJson) {
  throw new Error('REVENUECAT_PLAY_SERVICE_ACCOUNT_JSON is not configured.');
}

try {
  const parsed: unknown = JSON.parse(credentialsJson);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error();
  }
} catch {
  throw new Error('The Google Play service-account secret is not valid JSON.');
}

const connectors = new ReplitConnectors();
const request = async (path: string, method = 'GET', body?: unknown) => {
  const response = await connectors.proxy('revenuecat', path, {
    method,
    ...(body === undefined ? {} : {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  let payload: Record<string, unknown> = {};
  try {
    payload = await response.json() as Record<string, unknown>;
  } catch {
    // The status below provides enough information without logging credentials.
  }
  if (!response.ok) {
    const error = payload.error && typeof payload.error === 'object'
      ? payload.error as Record<string, unknown>
      : {};
    throw new Error(`RevenueCat request failed (${response.status}, ${String(error.type ?? 'unknown')}).`);
  }
  return payload;
};

const items = (payload: Record<string, unknown>) =>
  Array.isArray(payload.items) ? payload.items as Record<string, unknown>[] : [];

const projects = items(await request('/v2/projects?limit=100'));
const project = projects.find((entry) => entry.name === 'Afilli');
if (typeof project?.id !== 'string') {
  throw new Error('The Afilli RevenueCat project was not found.');
}

const projectPath = `/v2/projects/${encodeURIComponent(project.id)}`;
const apps = items(await request(`${projectPath}/apps?limit=100`));
const app = apps.find((entry) => {
  const store = entry.play_store && typeof entry.play_store === 'object'
    ? entry.play_store as Record<string, unknown>
    : {};
  return entry.type === 'play_store' && store.package_name === 'com.afilli.app';
});
if (typeof app?.id !== 'string') {
  throw new Error('The Afilli Android app was not found in RevenueCat.');
}

const appPath = `${projectPath}/apps/${encodeURIComponent(app.id)}`;
await request(appPath, 'POST', {
  play_store: {
    package_name: 'com.afilli.app',
    play_service_account_credentials_json: credentialsJson,
  },
});

const verified = await request(appPath);
const store = verified.play_store && typeof verified.play_store === 'object'
  ? verified.play_store as Record<string, unknown>
  : {};
if (store.play_service_account_credentials_configured !== true) {
  throw new Error('RevenueCat did not confirm the Google Play service-account configuration.');
}

console.log('RevenueCat Google Play service-account connection verified.');
