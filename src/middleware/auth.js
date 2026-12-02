const { createSessionToken, hashToken } = require('../crypto');
const { hasConfiguredOrganizer, isOrganizerParticipant } = require('../organizer');
const {
  USER_COOKIE,
  ADMIN_COOKIE,
  parseCookies,
  setAuthCookie,
  clearAuthCookie
} = require('./cookies');

function getClientIp(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function makeAuthMiddleware(store, config) {
  async function resolveSession(req, cookieName, expectedRole) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[cookieName];
    if (!token) return null;
    const session = await store.getSessionByTokenHash(hashToken(token));
    if (!session || session.role !== expectedRole) return null;
    return { ...session, rawToken: token };
  }

  async function resolveParticipantAccount(req) {
    const session = await resolveSession(req, USER_COOKIE, 'participant');
    if (!session || !session.participantId) return null;
    const participant = await store.getParticipantById(session.participantId);
    if (!participant) return null;
    return { session, participant };
  }

  async function requireParticipant(req, res, next) {
    const session = await resolveSession(req, USER_COOKIE, 'participant');
    if (!session || !session.participantId) {
      return res.status(401).json({ error: 'Сначала введите своё имя для входа.' });
    }
    const participant = await store.getParticipantById(session.participantId);
    if (!participant) {
      return res.status(401).json({ error: 'Профиль не найден. Войдите заново.' });
    }
    req.participantSession = session;
    req.participant = participant;
    next();
  }

  async function requireOrganizerParticipant(req, res, next) {
    if (!hasConfiguredOrganizer(config)) {
      return next();
    }
    const account = await resolveParticipantAccount(req);
    if (!account || !isOrganizerParticipant(account.participant, config)) {
      return res.status(403).json({
        error: 'Выдавать доступ к смене аватара может только организатор.'
      });
    }
    req.organizerParticipant = account.participant;
    next();
  }

  async function requireAdmin(req, res, next) {
    const session = await resolveSession(req, ADMIN_COOKIE, 'admin');
    if (!session) {
      return res.status(401).json({ error: 'Нужен пароль организатора.' });
    }
    req.adminSession = session;
    next();
  }

  async function issueSession(req, res, { participantId, role }) {
    const { token, tokenHash } = createSessionToken();
    const ttlDays = role === 'admin' ? config.adminSessionTtlHours / 24 : config.sessionTtlDays;
    const expiresAt = new Date(
      Date.now() + ttlDays * 24 * 60 * 60 * 1000
    ).toISOString();

    await store.createSession({
      tokenHash,
      participantId: participantId || null,
      role,
      expiresAt
    });

    const cookieName = role === 'admin' ? ADMIN_COOKIE : USER_COOKIE;
    setAuthCookie(res, req, cookieName, token, ttlDays);
  }

  async function revokeCookieSession(req, res, cookieName) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[cookieName];
    if (token) {
      await store.revokeSession(hashToken(token));
    }
    clearAuthCookie(res, req, cookieName);
  }

  return {
    getClientIp,
    resolveSession,
    resolveParticipantAccount,
    requireParticipant,
    requireOrganizerParticipant,
    requireAdmin,
    issueSession,
    revokeCookieSession
  };
}

module.exports = { makeAuthMiddleware };
