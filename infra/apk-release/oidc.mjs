import { validPolicy, audience } from './instance-policy.mjs';
const ISSUER = 'https://token.actions.githubusercontent.com';
export const JWKS_URI = ISSUER + '/.well-known/jwks';
export const JWKS_SNAPSHOT_KEY = '_private/oidc/github-jwks.json';
export const JWKS_MAX_AGE = 3600;
export const JWKS_MAX_BYTES = 65536;
export function bytes64(s) {
  const normalized = s.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(normalized.padEnd(Math.ceil(normalized.length/4)*4, '=')), c => c.charCodeAt(0));
}
const decode = s => JSON.parse(new TextDecoder().decode(bytes64(s)));
// Only fixed diagnostic field names, never claim values, JWTs or exception text.
export function claimsFailure(c, policy, now = Math.floor(Date.now()/1000)) {
  if (!validPolicy(policy)) return 'policy';
  const repo=policy.repository.fullName, ownerId=String(policy.repository.ownerId), repoId=String(policy.repository.id);
  const actorId=String(policy.repository.releaseActorId);
  const [owner,name]=repo.split('/');
  const workflow=repo+'/.github/workflows/apk-release.yml@refs/heads/main';
  const subjects=new Set(['repo:'+repo+':environment:'+policy.environment,
    'repo:'+owner+'@'+ownerId+'/'+name+'@'+repoId+':environment:'+policy.environment]);
  if (!c || typeof c !== 'object' || Array.isArray(c)) return 'claims_shape';
  const checks = {
    iss: c.iss === ISSUER,
    aud: typeof c.aud==='string' && c.aud === audience(policy,c.event_name),
    sub: subjects.has(c.sub),
    repository: c.repository === repo,
    repository_id: c.repository_id === repoId,
    repository_owner_id: c.repository_owner_id === ownerId,
    actor_id: c.actor_id === actorId,
    run_attempt: c.run_attempt === '1',
    runner_environment: c.runner_environment === 'github-hosted',
    ref_type: c.ref_type === 'branch',
    workflow_sha: c.workflow_sha === c.sha,
    ref: c.ref === 'refs/heads/main',
    event_name: c.event_name === 'workflow_dispatch' ||
      (c.event_name === 'issue_comment' && c.actor_id === actorId),
    workflow_ref: c.workflow_ref === workflow,
    job_workflow_ref: !c.job_workflow_ref || c.job_workflow_ref === workflow,
    environment: c.environment === policy.environment,
    sha: typeof c.sha === 'string' && /^[a-f0-9]{40}$/.test(c.sha),
    run_id: typeof c.run_id === 'string' && /^[0-9]+$/.test(c.run_id),
    time_type: Number.isInteger(c.exp) && Number.isInteger(c.nbf) && Number.isInteger(c.iat),
    expired: c.exp > now,
    not_before: c.nbf <= now + 30,
    issued_at: c.iat <= now + 30 && c.iat >= now - 600,
    lifetime: c.exp - c.iat <= 600 && c.exp > c.iat
  };
  return Object.keys(checks).find(k => !checks[k]) ?? null;
}
export function claimsAllowed(c, policy, now = Math.floor(Date.now()/1000)) {
  return claimsFailure(c, policy, now) === null;
}
function validPublicKey(k) {
  return k && typeof k === 'object' && k.kty === 'RSA' &&
    (!k.alg || k.alg === 'RS256') && (!k.use || k.use === 'sig') &&
    typeof k.kid === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(k.kid) &&
    typeof k.n === 'string' && /^[A-Za-z0-9_-]{342,1366}$/.test(k.n) &&
    typeof k.e === 'string' && /^[A-Za-z0-9_-]{2,16}$/.test(k.e);
}

function snapshotFailure(snapshot, now = Math.floor(Date.now()/1000)) {
  if (snapshot === null) return 'jwks_snapshot_missing';
  if (!snapshot || snapshot.schema !== 1 || snapshot.issuer !== ISSUER ||
      snapshot.jwksUri !== JWKS_URI || !Number.isSafeInteger(snapshot.fetchedAt) ||
      !Array.isArray(snapshot.keys) || snapshot.keys.length < 1 || snapshot.keys.length > 32 ||
      !snapshot.keys.every(validPublicKey) ||
      new Set(snapshot.keys.map(k => k.kid)).size !== snapshot.keys.length) return 'jwks_snapshot_invalid';
  if (snapshot.fetchedAt > now + 30 || now - snapshot.fetchedAt >= JWKS_MAX_AGE) return 'jwks_snapshot_expired';
  return null;
}

async function fetchLiveJwks(fetcher) {
  // Only the fixed GitHub HTTPS URL. No caller-provided URL, redirects or token headers.
  for (let attempt = 0; attempt < 2; attempt++) {
    let response;
    try {
      response = await fetcher(JWKS_URI, {
        // GitHub JWKS is published behind an HTTP edge. Workers fetch sends
        // no User-Agent by default and some WAFs reject anonymous clients.
        // Only headers on this fixed public HTTPS GET; never attach JWTs.
        // Workers before compatibility date 2026-12-22 require an opt-in flag
        // for redirect:'error'; without it fetch throws before network I/O.
        // Manual mode never follows a redirect. Reject all non-success responses
        // (and any unexpectedly followed response) rather than trusting another URL.
        method: 'GET', redirect: 'manual',
        headers: {Accept:'application/json',
          'User-Agent':'fbmn-admin-apk-release/1'},
        signal: AbortSignal.timeout(5000)
      });
      if (response.ok && !response.redirected) return response;
      try { await response.body?.cancel(); } catch {}
      if (response.status !== 429 && response.status < 500) break;
    } catch {}
  }
  return null;
}

export async function authorize(request, fetcher = (url, init) => globalThis.fetch(url, init),
  report = () => {}, {policy, loadSnapshot = async () => null, reportSource = () => {}} = {}) {
  let stage = 'token_format';
  const deny = reason => { report(reason); return null; };
  try {
    if(!validPolicy(policy)) return deny('policy');
    const auth = request.headers.get('Authorization') || '';
    if (!auth.startsWith('Bearer ') || auth.length > 12000) return deny('token_format');
    const parts = auth.slice(7).split('.');
    if (parts.length !== 3 || parts.some(p => !/^[A-Za-z0-9_-]+$/.test(p))) return deny('token_format');
    const [h,p,s] = parts, header = decode(h), claims = decode(p);
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') return deny('header');
    const failure = claimsFailure(claims,policy);
    if (failure) return deny('claim_' + failure);
    stage = 'jwks_fetch';
    const res = await fetchLiveJwks(fetcher);
    let jwks, snapshot = null;
    if (res) {
      stage = 'jwks_parse';
      jwks = await res.json();
      if (!jwks || !Array.isArray(jwks.keys)) return deny(stage);
      // A successful response is authoritative: do not fall back for unknown kid,
      // malformed data, key import error or failed signature.
    } else {
      stage = 'jwks_snapshot_invalid';
      snapshot = await loadSnapshot();
      const snapshotError = snapshotFailure(snapshot);
      if (snapshotError) return deny(snapshotError);
      jwks = snapshot;
    }
    stage = 'jwks_key';
    const matches = jwks.keys.filter(k => k?.kid === header.kid);
    if (matches.length !== 1 || !validPublicKey(matches[0])) return deny(stage);
    const jwk = matches[0];
    stage = 'key_import';
    // Import only the RSA public verification parameters; ignore certificate-chain metadata.
    const key = await crypto.subtle.importKey('jwk', {kty:'RSA',n:jwk.n,e:jwk.e,alg:'RS256',ext:true,key_ops:['verify']},
      {name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'}, false, ['verify']);
    stage = 'signature';
    if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, bytes64(s), new TextEncoder().encode(h+'.'+p))) return deny(stage);
    // Recheck time after network I/O.
    const finalFailure = claimsFailure(claims,policy);
    if (finalFailure) return deny('claim_' + finalFailure);
    if (snapshot) {
      const snapshotError = snapshotFailure(snapshot);
      if (snapshotError) return deny(snapshotError);
    }
    reportSource(snapshot ? 'snapshot' : 'live');
    return claims;
  } catch { return deny(stage); }
}
