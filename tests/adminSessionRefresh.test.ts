process.env.NODE_ENV = 'test';
import assert from 'assert';
import crypto from 'crypto';
import app, { createSignedToken, verifySignedToken, verifyAdminRequest, getMaxAdminSessionSeconds } from '../api/index';
import { getAuthorizedAdminEmails } from '../api/firebaseTokenVerifier';
import {
  getAuthorizedAdminGoogleEmails,
  isAuthorizedAdminGoogleAccount,
  getExplicitAuthMethod,
  getValidAuthToken,
  getVerifiedUserRole,
  setAuthSession,
  clearAuthSession,
  loginWithServer,
  verifyAndRefreshAdminSession,
  consumeSessionExpiredNotice,
  _setFirebaseAuthForTesting,
} from '../src/lib/auth';
import { dispatchPurchaseOrderEmail } from '../src/services/poEmailClient';
import { dispatchOrderPlacedWhatsApp } from '../src/lib/whatsapp';

// Isolated sessionStorage & localStorage mocks
const sStore: Record<string, string> = {};
const lStore: Record<string, string> = {};
(global as any).sessionStorage = {
  getItem: (k: string) => (k in sStore ? sStore[k] : null),
  setItem: (k: string, v: string) => { sStore[k] = String(v); },
  removeItem: (k: string) => { delete sStore[k]; },
  clear: () => { Object.keys(sStore).forEach(k => delete sStore[k]); },
};
(global as any).localStorage = {
  getItem: (k: string) => (k in lStore ? lStore[k] : null),
  setItem: (k: string, v: string) => { lStore[k] = String(v); },
  removeItem: (k: string) => { delete lStore[k]; },
  clear: () => { Object.keys(lStore).forEach(k => delete lStore[k]); },
};
(global as any).window = {
  dispatchEvent: () => true,
};

function makeFakeRs256Jwt(claims: Record<string, any>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-kid', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const sig = Buffer.from('mock-rsa-signature').toString('base64url');
  return `${header}.${payload}.${sig}`;
}

function resetAllState() {
  (global as any).sessionStorage.clear();
  (global as any).localStorage.clear();
  _setFirebaseAuthForTesting(null);
}

async function runTests() {
  console.log('=== TEJAS CANVASSING: ADMIN SESSION & TOKEN REFRESH TESTS ===');
  let passed = 0;
  let failed = 0;

  async function test(name: string, fn: () => void | Promise<void>) {
    try {
      await fn();
      console.log(`PASS: ${name}`);
      passed++;
    } catch (err: any) {
      console.error(`FAIL: ${name} ->`, err?.message || err);
      failed++;
    } finally {
      _setFirebaseAuthForTesting(null);
    }
  }

  // Locate Express route handlers
  const router = (app as any)._router;
  const findHandler = (subPath: string, method: 'get' | 'post') => {
    for (const layer of router.stack) {
      if (layer.route) {
        const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
        if (paths.includes(subPath) && layer.route.methods?.[method]) {
          return layer.route.stack[0].handle;
        }
      } else if (layer.name === 'router' && layer.handle?.stack) {
        for (const subLayer of layer.handle.stack) {
          if (subLayer.route) {
            const subPaths = Array.isArray(subLayer.route.path) ? subLayer.route.path : [subLayer.route.path];
            if (subPaths.includes(subPath) && subLayer.route.methods?.[method]) {
              return subLayer.route.stack[0].handle;
            }
          }
        }
      }
    }
    return null;
  };

  const loginHandler = findHandler('/login', 'post');
  const verifyHandler = findHandler('/verify', 'get');
  const refreshHandler = findHandler('/refresh', 'post');
  const logoutHandler = findHandler('/logout', 'post');

  assert(Boolean(loginHandler), 'Found /api/auth/login handler');
  assert(Boolean(verifyHandler), 'Found /api/auth/verify handler');
  assert(Boolean(refreshHandler), 'Found /api/auth/refresh handler');

  const execRoute = async (handler: any, opts: { headers?: any; body?: any } = {}) => {
    let statusCode = 200;
    let body: any = null;
    const req: any = {
      headers: opts.headers || {},
      body: opts.body || {},
    };
    const res: any = {
      status: (code: number) => { statusCode = code; return res; },
      json: (data: any) => { body = data; return res; },
    };
    await handler(req, res);
    return { statusCode, body };
  };

  // 1. Authorized Google admin whitelist parity
  await test('1. Authorized Google Admin emails match between frontend and backend', () => {
    const fe = getAuthorizedAdminGoogleEmails();
    const be = getAuthorizedAdminEmails();
    for (const email of be) {
      assert.strictEqual(isAuthorizedAdminGoogleAccount(email), true, `Frontend must authorize ${email}`);
      assert(fe.includes(email), `Frontend email list includes ${email}`);
    }
    assert.strictEqual(isAuthorizedAdminGoogleAccount('intruder@gmail.com'), false);
  });

  // 2. Google Admin reload / sleeping tab: expired token in storage must NOT block authStateReady()
  await test('2. Google Admin recovers after 1+ hr expiration even when expired token sits in storage', async () => {
    resetAllState();
    const now = Math.floor(Date.now() / 1000);
    const expiredGoogleToken = makeFakeRs256Jwt({
      email: 'nani@tejasc.in',
      email_verified: true,
      sub: 'google-uid-1',
      iat: now - 7200,
      exp: now - 3600,
    });
    const freshGoogleToken = makeFakeRs256Jwt({
      email: 'nani@tejasc.in',
      email_verified: true,
      sub: 'google-uid-1',
      iat: now,
      exp: now + 3600,
    });

    setAuthSession(expiredGoogleToken, {
      sub: 'google-uid-1',
      username: 'nani',
      role: 'admin',
      name: 'Tejas Admin',
      email: 'nani@tejasc.in',
    }, 'google');

    const mockAuth: any = {
      currentUser: null,
      authStateReady: async () => {
        await new Promise(r => setTimeout(r, 15));
        mockAuth.currentUser = {
          uid: 'google-uid-1',
          email: 'nani@tejasc.in',
          getIdToken: async (force?: boolean) => (force ? freshGoogleToken : expiredGoogleToken),
        };
      },
    };
    _setFirebaseAuthForTesting(mockAuth);

    const token = await getValidAuthToken();
    assert.strictEqual(token, freshGoogleToken, 'Must wait for authStateReady and mint fresh Firebase token');
    assert.strictEqual(sStore['tejas_auth_token_v1'], freshGoogleToken, 'Updated sessionStorage with fresh token');
    assert.strictEqual(lStore['tejas_auth_token_v1'], freshGoogleToken, 'Updated localStorage with fresh token');
  });

  // 3. Google Admin transient getIdToken(true) error never returns expired fallback token
  await test('3. Google Admin getIdToken(true) error rejects expired cached fallback token', async () => {
    resetAllState();
    const now = Math.floor(Date.now() / 1000);
    const expiredToken = makeFakeRs256Jwt({
      email: 'tejasadinarayan@gmail.com',
      email_verified: true,
      sub: 'google-uid-2',
      iat: now - 7200,
      exp: now - 120,
    });
    _setFirebaseAuthForTesting({
      currentUser: {
        uid: 'google-uid-2',
        email: 'tejasadinarayan@gmail.com',
        getIdToken: async (force?: boolean) => {
          if (force) throw new Error('network hiccup');
          return expiredToken;
        },
      },
      authStateReady: async () => {},
    });

    const token = await getValidAuthToken(true);
    assert.strictEqual(token, null, 'Must never return expired cached Firebase token');
  });

  // 4. Username/Password login -> HMAC token accepted, refresh slides lifetime cleanly
  await test('4. Username/Password login issues HMAC token & near-expiry token triggers /api/auth/refresh', async () => {
    resetAllState();
    const loginRes = await execRoute(loginHandler, {
      body: {
        username: process.env.ADMIN_USERNAME || 'tejasadinarayan',
        password: process.env.ADMIN_PASSWORD || 'adinarayan1977',
        roleHint: 'admin',
      },
    });
    assert.strictEqual(loginRes.statusCode, 200);
    assert.strictEqual(loginRes.body.success, true);
    assert(Boolean(loginRes.body.token), 'Login returned signed HMAC token');

    // Verify with /api/auth/verify
    const verifyRes = await execRoute(verifyHandler, {
      headers: { authorization: `Bearer ${loginRes.body.token}` },
    });
    assert.strictEqual(verifyRes.statusCode, 200);
    assert.strictEqual(verifyRes.body.valid, true);
    assert.strictEqual(verifyRes.body.user.role, 'admin');

    // Store a near-expiry (600s remaining < 24h sliding threshold) HMAC token
    const nearExpiryToken = createSignedToken({
      sub: 'admin-tejas-01',
      username: 'admintejas1679',
      role: 'admin',
      email: 'nani@tejasc.in',
      name: 'Tejas Adinarayan (Admin)',
    }, 600);
    setAuthSession(nearExpiryToken, loginRes.body.user, 'password');

    const originalFetch = global.fetch;
    let refreshCalled = false;
    global.fetch = (async (url: any, init?: any) => {
      if (String(url).includes('/api/auth/refresh')) {
        refreshCalled = true;
        const r = await execRoute(refreshHandler, { headers: init?.headers });
        return {
          ok: r.statusCode >= 200 && r.statusCode < 300,
          status: r.statusCode,
          headers: new Map([['content-type', 'application/json']]),
          json: async () => r.body,
        } as any;
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as any;

    try {
      const resolved = await getValidAuthToken();
      assert.strictEqual(refreshCalled, true, 'Must call /api/auth/refresh when HMAC token is within sliding window');
      assert(Boolean(resolved) && resolved !== nearExpiryToken, 'Must receive and return renewed 7-day HMAC token');
      const verifiedNew = verifySignedToken(resolved!);
      assert(Boolean(verifiedNew) && verifiedNew!.exp - Math.floor(Date.now() / 1000) > 5 * 24 * 3600);
    } finally {
      global.fetch = originalFetch;
    }
  });

  // 5. /api/auth/refresh security checks
  await test('5. /api/auth/refresh strictly rejects expired, mock, tampered, non-admin, and header-spoofed requests', async () => {
    const expired = createSignedToken({
      sub: 'admin-tejas-01',
      username: 'tejasadinarayan',
      role: 'admin',
      email: 'nani@tejasc.in',
      name: 'Admin',
    }, -60);
    assert.strictEqual((await execRoute(refreshHandler, { headers: { authorization: `Bearer ${expired}` } })).statusCode, 401);

    const emp = createSignedToken({
      sub: 'EMP-01',
      username: 'employee',
      role: 'employee',
      email: 'employee@tejasc.in',
      name: 'Staff',
    }, 3600);
    assert.strictEqual((await execRoute(refreshHandler, { headers: { authorization: `Bearer ${emp}` } })).statusCode, 401);

    const tampered = `${expired.split('.')[0]}.${expired.split('.')[1]}.forgedSig123`;
    assert.strictEqual((await execRoute(refreshHandler, { headers: { authorization: `Bearer ${tampered}` } })).statusCode, 401);

    assert.strictEqual((await execRoute(refreshHandler, { headers: { 'x-admin-email': 'nani@tejasc.in' } })).statusCode, 401);
  });

  // 6. Username/Password offline failure must NOT mint client mock Admin token
  await test('6. Admin loginWithServer rejects on unreachable backend instead of minting client mock token', async () => {
    resetAllState();
    const originalFetch = global.fetch;
    global.fetch = (async () => { throw new Error('ECONNREFUSED'); }) as any;
    try {
      const res = await loginWithServer('admintejas1679', 'adinarayan1977', 'admin');
      assert.strictEqual(res.success, false, 'Must fail cleanly instead of issuing client mock admin token');
      assert.strictEqual(await getValidAuthToken(), null);
      assert.strictEqual(getVerifiedUserRole(), null);
    } finally {
      global.fetch = originalFetch;
    }
  });

  // 7. Cross-storage shadowing: stale/expired sessionStorage token does not hide valid localStorage HMAC token
  await test('7. Valid localStorage HMAC token overrides stale expired sessionStorage token', async () => {
    resetAllState();
    const validHmac = createSignedToken({
      sub: 'admin-tejas-01',
      username: 'tejasadinarayan',
      role: 'admin',
      email: 'nani@tejasc.in',
      name: 'Tejas Adinarayan (Admin)',
    });
    const now = Math.floor(Date.now() / 1000);
    sStore['tejas_auth_token_v1'] = makeFakeRs256Jwt({
      email: 'nani@tejasc.in',
      email_verified: true,
      sub: 'old',
      iat: now - 7200,
      exp: now - 3600,
    });
    lStore['tejas_auth_token_v1'] = validHmac;

    const resolved = await getValidAuthToken();
    assert.strictEqual(resolved, validHmac);
  });

  // 8. Concurrent Email + WhatsApp dispatches share one refreshed Firebase token (mocked transport, zero live sends)
  await test('8. Parallel Gmail and WhatsApp dispatch calls both receive refreshed Firebase Admin token', async () => {
    resetAllState();
    const now = Math.floor(Date.now() / 1000);
    const expiredGoogle = makeFakeRs256Jwt({
      email: 'nani@tejasc.in',
      email_verified: true,
      sub: 'google-uid-1',
      iat: now - 7200,
      exp: now - 100,
    });
    const refreshedGoogle = makeFakeRs256Jwt({
      email: 'nani@tejasc.in',
      email_verified: true,
      sub: 'google-uid-1',
      iat: now,
      exp: now + 3600,
    });
    setAuthSession(expiredGoogle, {
      sub: 'google-uid-1',
      username: 'nani',
      role: 'admin',
      name: 'Tejas Admin',
      email: 'nani@tejasc.in',
    }, 'google');

    let getIdTokenCalls = 0;
    _setFirebaseAuthForTesting({
      currentUser: {
        uid: 'google-uid-1',
        email: 'nani@tejasc.in',
        getIdToken: async () => {
          getIdTokenCalls++;
          await new Promise(r => setTimeout(r, 15));
          return refreshedGoogle;
        },
      },
      authStateReady: async () => {},
    });

    const originalFetch = global.fetch;
    const seenAuthHeaders: Record<string, string> = {};
    global.fetch = (async (url: any, init?: any) => {
      const basePath = String(url).split('?')[0];
      seenAuthHeaders[basePath] = init?.headers?.Authorization || init?.headers?.authorization || '';
      return {
        ok: true,
        status: 200,
        headers: new Map([['content-type', 'application/json']]),
        json: async () => ({
          success: true,
          isLiveSent: true,
          status: basePath.includes('dispatch-po') ? 'Sent' : 200,
          deliveryStatus: 'Accepted',
          messageId: 'mock-msg-id',
        }),
        text: async () => JSON.stringify({ success: true }),
      } as any;
    }) as any;

    try {
      const [emailRes, waRes] = await Promise.all([
        dispatchPurchaseOrderEmail({
          to: 'supplier@example.com',
          supplierName: 'Test Supplier Mills',
          subject: 'Test PO',
          html: '<p>Test</p>',
          orderId: 'TC-MOCK-1',
          poNumber: 'TC-MOCK-1',
        }),
        dispatchOrderPlacedWhatsApp({
          to: '919999999999',
          buyerName: 'Test Buyer',
          brand: 'Brand',
          qty: 10,
          rate: 5000,
          orderId: 'TC-MOCK-1',
          poNumber: 'TC-MOCK-1',
        }),
      ]);

      assert.strictEqual(emailRes.success, true);
      assert.strictEqual(waRes.success, true);
      assert.strictEqual(getIdTokenCalls, 1, 'Concurrent dispatches deduplicate into 1 Firebase token refresh');
      assert.strictEqual(seenAuthHeaders['/api/dispatch-po'], `Bearer ${refreshedGoogle}`);
      assert.strictEqual(seenAuthHeaders['/api/dispatch-whatsapp'], `Bearer ${refreshedGoogle}`);
    } finally {
      global.fetch = originalFetch;
    }
  });

  // 9. Unrecoverable expired session sets clear re-auth notice instead of staying broken
  await test('9. Unrecoverable expired Admin session clears stale state and records notice', async () => {
    resetAllState();
    const expired = createSignedToken({
      sub: 'admin-tejas-01',
      username: 'tejasadinarayan',
      role: 'admin',
      email: 'nani@tejasc.in',
      name: 'Admin',
    }, -600);
    setAuthSession(expired, {
      sub: 'admin-tejas-01',
      username: 'tejasadinarayan',
      role: 'admin',
      email: 'nani@tejasc.in',
      name: 'Admin',
    }, 'password');

    assert.strictEqual(getVerifiedUserRole(), 'admin', 'Before verification check');
    const status = await verifyAndRefreshAdminSession();
    assert.strictEqual(status.authenticated, false);
    assert.strictEqual(status.expired, true);
    assert.strictEqual(getVerifiedUserRole(), null, 'Stale unrecoverable session cleared');
    const notice = consumeSessionExpiredNotice();
    assert(Boolean(notice && notice.includes('expired')), 'Expired notice recorded for LoginView');
    assert.strictEqual(consumeSessionExpiredNotice(), null, 'Notice is consumed once');
  });

  // 10. Clean check that express verifyAdminRequest still honors both HMAC & failClosed
  await test('10. verifyAdminRequest authorizes fresh server token cleanly', async () => {
    const freshToken = createSignedToken({
      sub: 'admin-tejas-01',
      username: 'tejasadinarayan',
      role: 'admin',
      email: 'nani@tejasc.in',
      name: 'Tejas Adinarayan (Admin)',
    });
    const ok = await verifyAdminRequest(
      { headers: { authorization: `Bearer ${freshToken}` }, body: {} } as any,
      { disallowBodyPassword: true, failClosed: true }
    );
    assert.strictEqual(ok, true);
  });

  // 11. Disabled admin or logged-out/revoked HMAC token cannot refresh or authenticate
  await test('11. Revoked HMAC token (/api/auth/logout) and disabled admin (ADMIN_DISABLED=true) are strictly rejected on /api/auth/refresh', async () => {
    const token = createSignedToken({
      sub: 'admin-tejas-01',
      username: 'tejasadinarayan',
      role: 'admin',
      email: 'nani@tejasc.in',
      name: 'Tejas Adinarayan (Admin)',
    });
    assert(Boolean(logoutHandler), 'Found /api/auth/logout handler');

    // Valid before logout
    const r1 = await execRoute(refreshHandler, { headers: { authorization: `Bearer ${token}` } });
    assert.strictEqual(r1.statusCode, 200);

    // Revoke original token via /api/auth/logout
    const rOut = await execRoute(logoutHandler, { headers: { authorization: `Bearer ${token}` } });
    assert.strictEqual(rOut.statusCode, 200);

    // Original token is now revoked and rejected by /api/auth/refresh and verifySignedToken
    const r2 = await execRoute(refreshHandler, { headers: { authorization: `Bearer ${token}` } });
    assert.strictEqual(r2.statusCode, 401);
    assert.strictEqual(verifySignedToken(token), null);

    // Disabled admin blocks both login and refresh even with fresh token
    const prevDisabled = process.env.ADMIN_DISABLED;
    process.env.ADMIN_DISABLED = 'true';
    try {
      const rDisabledRefresh = await execRoute(refreshHandler, { headers: { authorization: `Bearer ${r1.body.token}` } });
      assert.strictEqual(rDisabledRefresh.statusCode, 401);
      const rDisabledLogin = await execRoute(loginHandler, {
        body: {
          username: process.env.ADMIN_USERNAME || 'tejasadinarayan',
          password: process.env.ADMIN_PASSWORD || 'adinarayan1977',
          roleHint: 'admin',
        },
      });
      assert.strictEqual(rDisabledLogin.statusCode, 403);
    } finally {
      if (prevDisabled === undefined) delete process.env.ADMIN_DISABLED;
      else process.env.ADMIN_DISABLED = prevDisabled;
    }
  });

  // 12. Maximum session lifetime enforcement on /api/auth/refresh
  await test('12. /api/auth/refresh enforces maximum session lifetime and caps TTL near cap', async () => {
    const now = Math.floor(Date.now() / 1000);
    const maxCap = getMaxAdminSessionSeconds();

    // Past max cap -> rejected (401)
    const overMaxToken = createSignedToken({
      sub: 'admin-tejas-01',
      username: 'tejasadinarayan',
      role: 'admin',
      email: 'nani@tejasc.in',
      name: 'Admin',
      sessionStartedAt: now - maxCap - 60,
    }, 3600);
    const rOver = await execRoute(refreshHandler, { headers: { authorization: `Bearer ${overMaxToken}` } });
    assert.strictEqual(rOver.statusCode, 401);

    // 1200s left under max cap -> allowed, but refreshed TTL is capped to <= 1200s
    const nearCapToken = createSignedToken({
      sub: 'admin-tejas-01',
      username: 'tejasadinarayan',
      role: 'admin',
      email: 'nani@tejasc.in',
      name: 'Admin',
      sessionStartedAt: now - (maxCap - 1200),
    }, 3600);
    const rNear = await execRoute(refreshHandler, { headers: { authorization: `Bearer ${nearCapToken}` } });
    assert.strictEqual(rNear.statusCode, 200);
    assert(rNear.body.expiresIn <= 1200 && rNear.body.expiresIn > 0, `Capped TTL (got ${rNear.body.expiresIn})`);
    const parsedNew = verifySignedToken(rNear.body.token);
    assert(Boolean(parsedNew) && parsedNew!.sessionStartedAt === now - (maxCap - 1200));
  });

  // 13. Google auth cannot overwrite active Username/Password session
  await test('13. Active Username/Password session is never overwritten by Google auth', async () => {
    resetAllState();
    const hmacToken = createSignedToken({
      sub: 'admin-tejas-01',
      username: 'admintejas1679',
      role: 'admin',
      email: 'nani@tejasc.in',
      name: 'Tejas Adinarayan (Admin)',
    });
    setAuthSession(hmacToken, {
      sub: 'admin-tejas-01',
      username: 'admintejas1679',
      role: 'admin',
      email: 'nani@tejasc.in',
      name: 'Tejas Adinarayan (Admin)',
    }, 'password');

    const now = Math.floor(Date.now() / 1000);
    const googleToken = makeFakeRs256Jwt({
      email: 'nani@tejasc.in',
      email_verified: true,
      sub: 'google-uid-9',
      iat: now,
      exp: now + 3600,
    });
    _setFirebaseAuthForTesting({
      currentUser: {
        uid: 'google-uid-9',
        email: 'nani@tejasc.in',
        getIdToken: async () => googleToken,
      },
      authStateReady: async () => {},
    });

    const resolved = await getValidAuthToken(true);
    assert.strictEqual(resolved, hmacToken, 'Must keep active HMAC password token');
    assert.strictEqual(getExplicitAuthMethod(), 'password', 'Auth method remains password');
  });

  // 14. Username/Password HMAC in storage cannot overwrite active valid Google session
  await test('14. Active Google session is never overwritten by leftover HMAC token in storage', async () => {
    resetAllState();
    const leftoverHmac = createSignedToken({
      sub: 'admin-tejas-01',
      username: 'admintejas1679',
      role: 'admin',
      email: 'nani@tejasc.in',
      name: 'Tejas Adinarayan (Admin)',
    });
    const now = Math.floor(Date.now() / 1000);
    const freshGoogle = makeFakeRs256Jwt({
      email: 'nani@tejasc.in',
      email_verified: true,
      sub: 'google-uid-1',
      iat: now,
      exp: now + 3600,
    });
    setAuthSession(freshGoogle, {
      sub: 'google-uid-1',
      username: 'nani',
      role: 'admin',
      email: 'nani@tejasc.in',
      name: 'Google Admin',
    }, 'google');
    // Inject leftover HMAC in sessionStorage while authMethod stays 'google'
    sStore['tejas_auth_token_v1'] = leftoverHmac;

    _setFirebaseAuthForTesting({
      currentUser: {
        uid: 'google-uid-1',
        email: 'nani@tejasc.in',
        getIdToken: async () => freshGoogle,
      },
      authStateReady: async () => {},
    });

    const resolved = await getValidAuthToken(false);
    assert.strictEqual(resolved, freshGoogle, 'Must use active Google token, not leftover HMAC');
    assert.strictEqual(getExplicitAuthMethod(), 'google', 'Auth method remains google');
  });

  // 15. Temporary network failure does NOT destroy recoverable valid sessions (Google or Password)
  await test('15. Temporary network failures preserve recoverable Google & Password sessions', async () => {
    resetAllState();
    const now = Math.floor(Date.now() / 1000);
    const expiredGoogle = makeFakeRs256Jwt({
      email: 'nani@tejasc.in',
      email_verified: true,
      sub: 'google-uid-1',
      iat: now - 7200,
      exp: now - 60,
    });
    setAuthSession(expiredGoogle, {
      sub: 'google-uid-1',
      username: 'nani',
      role: 'admin',
      email: 'nani@tejasc.in',
      name: 'Google Admin',
    }, 'google');

    _setFirebaseAuthForTesting({
      currentUser: {
        uid: 'google-uid-1',
        email: 'nani@tejasc.in',
        getIdToken: async () => {
          const err: any = new Error('Network error');
          err.code = 'auth/network-request-failed';
          throw err;
        },
      },
      authStateReady: async () => {},
    });

    const gStatus = await verifyAndRefreshAdminSession();
    assert.strictEqual(gStatus.expired, false, 'Transient network failure must NOT expire Google session');
    assert.strictEqual(getVerifiedUserRole(), 'admin', 'Google Admin UI session preserved');

    // Now simulate Password session with near-expiry HMAC + temporary 503 on /api/auth/refresh
    resetAllState();
    const nearExpiryHmac = createSignedToken({
      sub: 'admin-tejas-01',
      username: 'tejasadinarayan',
      role: 'admin',
      email: 'nani@tejasc.in',
      name: 'Admin',
    }, 30);
    setAuthSession(nearExpiryHmac, {
      sub: 'admin-tejas-01',
      username: 'tejasadinarayan',
      role: 'admin',
      email: 'nani@tejasc.in',
      name: 'Admin',
    }, 'password');

    const origFetch = global.fetch;
    global.fetch = (async () => ({ ok: false, status: 503, headers: new Map(), json: async () => ({}) })) as any;
    try {
      const pStatus = await verifyAndRefreshAdminSession();
      assert.strictEqual(pStatus.authenticated, true, 'Unexpired HMAC stays usable during temporary 503');
      assert.strictEqual(pStatus.expired, false);
      assert.strictEqual(getVerifiedUserRole(), 'admin');
    } finally {
      global.fetch = origFetch;
    }
  });

  // 16. Terminal Firebase revocation clears session cleanly without returning cached expired/revoked token
  await test('16. Terminal Firebase revocation (auth/id-token-revoked) clears session and blocks cached fallback', async () => {
    resetAllState();
    const now = Math.floor(Date.now() / 1000);
    const cachedGoogle = makeFakeRs256Jwt({
      email: 'nani@tejasc.in',
      email_verified: true,
      sub: 'google-uid-1',
      iat: now - 100,
      exp: now + 3500, // unexpired locally, but revoked server-side
    });
    setAuthSession(cachedGoogle, {
      sub: 'google-uid-1',
      username: 'nani',
      role: 'admin',
      email: 'nani@tejasc.in',
      name: 'Google Admin',
    }, 'google');

    _setFirebaseAuthForTesting({
      currentUser: {
        uid: 'google-uid-1',
        email: 'nani@tejasc.in',
        getIdToken: async (force?: boolean) => {
          if (force) {
            const err: any = new Error('Revoked');
            err.code = 'auth/id-token-revoked';
            throw err;
          }
          return cachedGoogle;
        },
      },
      authStateReady: async () => {},
    });

    assert.strictEqual(await getValidAuthToken(true), null, 'Revoked token must not use cached fallback');
    assert.strictEqual(await getValidAuthToken(false), null, 'Revoked token must stay cleared on subsequent false-force call');
    assert.strictEqual(getVerifiedUserRole(), null, 'Revoked Google session must clear cleanly');
  });

  console.log(`\n=== SUMMARY: ${passed} Passed, ${failed} Failed ===`);
  if (failed > 0) process.exitCode = 1;
}

runTests().catch(err => {
  console.error('Test runner crashed:', err);
  process.exitCode = 1;
});
