import { createHash, randomBytes } from 'node:crypto';
import type { Request, Response, Express } from 'express';
import * as oidc from 'openid-client';
import type { Store } from './db.ts';

export type AuthMode = 'demo' | 'oidc';
const sessionCookie = 'corelab_session';
const loginCookie = 'corelab_login';
const sessionTTL = 8 * 60 * 60 * 1000;
const loginTTL = 10 * 60 * 1000;
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const token = () => randomBytes(32).toString('hex');

function cookie(req: Request, name: string) {
  return req.headers.cookie?.split(';').map((item) => item.trim())
    .find((item) => item.startsWith(name + '='))?.slice(name.length + 1) ?? '';
}

export function registerAuth(app: Express, store: Store, mode: AuthMode) {
  const origin = process.env.CORELAB_ORIGIN ? new URL(process.env.CORELAB_ORIGIN) : undefined;
  const issuer = process.env.CORELAB_OIDC_ISSUER;
  const clientId = process.env.CORELAB_OIDC_CLIENT_ID;
  const clientSecret = process.env.CORELAB_OIDC_CLIENT_SECRET;
  if (mode === 'oidc' && (!origin || origin.protocol !== 'https:' || !issuer || new URL(issuer).protocol !== 'https:' || !clientId || !clientSecret)) {
    throw new Error('OIDC requires CORELAB_ORIGIN (HTTPS), CORELAB_OIDC_ISSUER, CORELAB_OIDC_CLIENT_ID and CORELAB_OIDC_CLIENT_SECRET.');
  }

  const cookieOptions = { httpOnly: true, secure: mode === 'oidc' || origin?.protocol === 'https:', sameSite: 'lax' as const, path: '/' };
  const revoke = (req: Request) => {
    store.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(digest(cookie(req, sessionCookie)));
  };
  const issue = (req: Request, res: Response, userId: string) => {
    const value = token();
    const now = Date.now();
    store.tx(() => {
      revoke(req);
      store.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
      store.db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(digest(value), userId, now + sessionTTL);
    });
    res.cookie(sessionCookie, value, { ...cookieOptions, maxAge: sessionTTL });
  };

  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const requestOrigin = req.header('origin');
    const validOrigin = origin ? requestOrigin === origin.origin
      : requestOrigin === 'http://localhost:5174' || requestOrigin === 'http://127.0.0.1:5174' ||
        requestOrigin === 'http://localhost:3001' || requestOrigin === 'http://127.0.0.1:3001';
    if (req.method !== 'GET' && req.method !== 'HEAD' &&
        ((requestOrigin && !validOrigin) || req.header('sec-fetch-site') === 'cross-site')) {
      res.status(403).json({ error: 'Cross-site write refused.' });
      return;
    }
    next();
  });

  app.get('/api/session', (req, res) => {
    const user = resolveUser(req);
    res.json({ user, demo: mode === 'demo', users: mode === 'demo' ? store.all('users') : [] });
  });
  app.post('/api/session/logout', (req, res) => {
    revoke(req);
    res.clearCookie(sessionCookie, cookieOptions).json({ ok: true });
  });

  if (mode === 'demo') {
    app.post('/api/session/switch', (req, res) => {
      const user = typeof req.body?.userId === 'string' ? store.get('users', req.body.userId) : undefined;
      if (!user) {
        res.status(401).json({ error: 'Choose a demo account.' });
        return;
      }
      issue(req, res, user.id);
      res.json({ user });
    });
  } else {
    const redirectUri = new URL('/api/session/callback', origin);
    let discovery: Promise<oidc.Configuration> | undefined;
    const config = () => discovery ??= oidc.discovery(new URL(issuer!), clientId!, clientSecret!)
      .catch((error) => { discovery = undefined; throw error; });

    app.get('/api/session/login', async (_req, res) => {
      const verifier = oidc.randomPKCECodeVerifier();
      const state = oidc.randomState();
      const nonce = oidc.randomNonce();
      const requestToken = token();
      const url = oidc.buildAuthorizationUrl(await config(), {
        redirect_uri: redirectUri.href,
        scope: 'openid',
        state,
        nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
      });
      store.db.prepare('DELETE FROM oidc_requests WHERE expires_at <= ?').run(Date.now());
      store.db.prepare('INSERT INTO oidc_requests VALUES (?, ?, ?, ?, ?)').run(digest(requestToken), state, nonce, verifier, Date.now() + loginTTL);
      res.cookie(loginCookie, requestToken, { ...cookieOptions, maxAge: loginTTL }).redirect(url.href);
    });

    app.get('/api/session/callback', async (req, res) => {
      const request = store.db.prepare('DELETE FROM oidc_requests WHERE token_hash = ? AND expires_at > ? RETURNING state, nonce, verifier')
        .get(digest(cookie(req, loginCookie)), Date.now());
      res.clearCookie(loginCookie, cookieOptions);
      if (!request) { res.status(400).send('Sign-in expired. Return to CoreLab and try again.'); return; }
      const callback = new URL(req.originalUrl, redirectUri.origin);
      const response = await oidc.authorizationCodeGrant(await config(), callback, {
        pkceCodeVerifier: String(request.verifier), expectedState: String(request.state), expectedNonce: String(request.nonce),
      });
      const claims = response.claims();
      const identity = claims && store.db.prepare('SELECT user_id FROM identities WHERE issuer = ? AND subject = ?').get(claims.iss, claims.sub);
      if (!identity) { res.status(403).send('Your institutional account has no CoreLab membership.'); return; }
      issue(req, res, String(identity.user_id));
      res.redirect('/');
    });
  }

  function resolveUser(req: Request) {
    const session = store.db.prepare('SELECT user_id FROM sessions WHERE token_hash = ? AND expires_at > ?')
      .get(digest(cookie(req, sessionCookie)), Date.now());
    return session ? store.get('users', String(session.user_id)) : undefined;
  }

  return resolveUser;
}
