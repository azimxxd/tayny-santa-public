const USER_COOKIE = 'santa_user';
const ADMIN_COOKIE = 'santa_admin';

function parseCookies(cookieHeader) {
  const result = Object.create(null);
  if (!cookieHeader || typeof cookieHeader !== 'string') return result;

  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const rawValue = part.slice(eq + 1).trim();
    if (!name) continue;
    try {
      result[name] = decodeURIComponent(rawValue);
    } catch {
      result[name] = rawValue;
    }
  }
  return result;
}

function setAuthCookie(res, req, name, value, ttlDays) {
  res.cookie(name, value, {
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(req.secure),
    path: '/',
    maxAge: ttlDays * 24 * 60 * 60 * 1000
  });
}

function clearAuthCookie(res, req, name) {
  res.clearCookie(name, {
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(req.secure),
    path: '/'
  });
}

module.exports = {
  USER_COOKIE,
  ADMIN_COOKIE,
  parseCookies,
  setAuthCookie,
  clearAuthCookie
};
