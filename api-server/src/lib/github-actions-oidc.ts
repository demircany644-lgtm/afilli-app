import { createPublicKey, verify as verifySignature, type KeyObject } from 'node:crypto';

const ISSUER = 'https://token.actions.githubusercontent.com';
const JWKS_URL = `${ISSUER}/.well-known/jwks`;
const AUDIENCE = 'afilli-writer-book-retention';
const REPOSITORY = 'demircany644-lgtm/afilli-app';
const WORKFLOW_REF = `${REPOSITORY}/.github/workflows/writer-book-retention.yml@refs/heads/main`;
const SUBJECT = `repo:${REPOSITORY}:ref:refs/heads/main`;
const JWKS_CACHE_MS = 15 * 60_000;
const CLOCK_SKEW_SECONDS = 60;

type GitHubSigningKey = {
  kty: string;
  kid: string;
  n: string;
  e: string;
  use?: string;
  alg?: string;
  key_ops?: string[];
};

type GitHubClaims = Record<string, unknown> & {
  iss: string;
  aud: string;
  sub: string;
  repository: string;
  repository_owner: string;
  ref: string;
  workflow_ref: string;
  event_name: string;
  iat: number;
  exp: number;
  nbf?: number;
};

export class GitHubActionsTokenError extends Error {}
export class GitHubActionsOidcUnavailableError extends Error {}

let cachedKeys: { expiresAt: number; keys: GitHubSigningKey[] } | null = null;
let inFlightFetch: Promise<GitHubSigningKey[]> | null = null;

function rejectToken(): never {
  throw new GitHubActionsTokenError('GitHub Actions token is not authorized.');
}

async function loadSigningKeys(force = false): Promise<GitHubSigningKey[]> {
  if (!force && cachedKeys && cachedKeys.expiresAt > Date.now()) return cachedKeys.keys;
  if (!force && inFlightFetch) return inFlightFetch;

  const request = (async () => {
    let response: Response;
    try {
      response = await fetch(JWKS_URL, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      throw new GitHubActionsOidcUnavailableError('GitHub token verification keys are unavailable.');
    }
    if (!response.ok) throw new GitHubActionsOidcUnavailableError('GitHub token verification keys are unavailable.');
    let payload: { keys?: GitHubSigningKey[] };
    try { payload = await response.json() as { keys?: GitHubSigningKey[] }; }
    catch { throw new GitHubActionsOidcUnavailableError('GitHub token verification keys are invalid.'); }
    const keys = Array.isArray(payload.keys)
      ? payload.keys.filter(key => key?.kty === 'RSA' && typeof key.kid === 'string'
        && typeof key.n === 'string' && typeof key.e === 'string'
        && (!key.use || key.use === 'sig') && (!key.alg || key.alg === 'RS256')
        && (!key.key_ops || key.key_ops.includes('verify')))
      : [];
    if (!keys.length) throw new GitHubActionsOidcUnavailableError('GitHub token verification keys are empty.');
    cachedKeys = { keys, expiresAt: Date.now() + JWKS_CACHE_MS };
    return keys;
  })();
  inFlightFetch = request;
  try { return await request; }
  finally { if (inFlightFetch === request) inFlightFetch = null; }
}

async function signingKey(kid: string): Promise<KeyObject> {
  let keys = await loadSigningKeys();
  let jwk = keys.find(key => key.kid === kid);
  if (!jwk) {
    keys = await loadSigningKeys(true);
    jwk = keys.find(key => key.kid === kid);
  }
  if (!jwk) return rejectToken();
  try {
    const key = createPublicKey({ key: jwk, format: 'jwk' });
    if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) return rejectToken();
    return key;
  } catch {
    return rejectToken();
  }
}

function decodeJsonPart(part: string): Record<string, unknown> {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) return rejectToken();
  try {
    const value: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return rejectToken();
    return value as Record<string, unknown>;
  } catch {
    return rejectToken();
  }
}

export async function verifyGitHubActionsToken(
  token: string,
  options: {
    now?: number;
    resolveSigningKey?: (kid: string) => Promise<KeyObject>;
  } = {},
): Promise<void> {
  if (typeof token !== 'string' || token.length > 16_000) return rejectToken();
  const parts = token.split('.');
  if (parts.length !== 3) return rejectToken();
  const header = decodeJsonPart(parts[0]);
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || header.kid.length > 128) return rejectToken();
  const key = await (options.resolveSigningKey ?? signingKey)(header.kid);
  let validSignature = false;
  try {
    validSignature = verifySignature(
      'RSA-SHA256',
      Buffer.from(`${parts[0]}.${parts[1]}`, 'ascii'),
      key,
      Buffer.from(parts[2], 'base64url'),
    );
  } catch { return rejectToken(); }
  if (!validSignature) return rejectToken();

  const claims = decodeJsonPart(parts[1]) as Partial<GitHubClaims>;
  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (claims.iss !== ISSUER || claims.aud !== AUDIENCE || claims.sub !== SUBJECT
    || claims.repository !== REPOSITORY || claims.repository_owner !== 'demircany644-lgtm'
    || claims.ref !== 'refs/heads/main' || claims.workflow_ref !== WORKFLOW_REF
    || !['schedule', 'workflow_dispatch'].includes(String(claims.event_name))
    || !Number.isInteger(claims.iat) || !Number.isInteger(claims.exp)
    || (claims.iat as number) > now + CLOCK_SKEW_SECONDS
    || (claims.iat as number) < now - 5 * 60
    || (claims.exp as number) <= now
    || (claims.exp as number) > now + 10 * 60
    || (claims.exp as number) <= (claims.iat as number)
    || (typeof claims.nbf === 'number' && claims.nbf > now + CLOCK_SKEW_SECONDS)) {
    return rejectToken();
  }
}
