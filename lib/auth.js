const { createHash, createHmac, timingSafeEqual } = require("crypto");

const COOKIE_NAME = "vectra_jobs_session";
const SESSION_MAX_AGE = 7 * 24 * 60 * 60;

function sessionSecret() {
  const secret = process.env.APP_SESSION_SECRET;
  if (!secret || Buffer.byteLength(secret) < 32) throw new Error("APP_SESSION_SECRET is not configured.");
  return secret;
}

function sign(expiresAt, secret) {
  return createHmac("sha256", secret).update(String(expiresAt)).digest("base64url");
}

function serializeCookie(req, value, maxAge) {
  const secure = req.headers["x-forwarded-proto"] === "https" || Boolean(req.socket?.encrypted);
  return [`${COOKIE_NAME}=${value}`, "Path=/", "HttpOnly", "SameSite=Strict", `Max-Age=${maxAge}`, ...(secure ? ["Secure"] : [])].join("; ");
}

function sessionCookie(req) {
  const expiresAt = Math.floor(Date.now() / 1000) + SESSION_MAX_AGE;
  return serializeCookie(req, `${expiresAt}.${sign(expiresAt, sessionSecret())}`, SESSION_MAX_AGE);
}

function clearSessionCookie(req) {
  return `${serializeCookie(req, "", 0)}; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}

function isAuthenticated(req) {
  const secret = sessionSecret();
  const entry = String(req.headers.cookie || "").split(";").find((cookie) => cookie.trim().startsWith(`${COOKIE_NAME}=`));
  if (!entry) return false;
  const value = entry.trim().slice(COOKIE_NAME.length + 1);
  const separator = value.indexOf(".");
  if (separator < 1) return false;
  const expiresAt = value.slice(0, separator);
  const expiry = Number(expiresAt);
  if (!Number.isSafeInteger(expiry) || expiry <= Math.floor(Date.now() / 1000)) return false;
  const actual = Buffer.from(value.slice(separator + 1), "base64url");
  const expected = Buffer.from(sign(expiresAt, secret), "base64url");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function passwordMatches(candidate) {
  const password = process.env.APP_PASSWORD;
  if (!password) throw new Error("APP_PASSWORD is not configured.");
  const submitted = createHash("sha256").update(String(candidate || "")).digest();
  const configured = createHash("sha256").update(password).digest();
  return timingSafeEqual(submitted, configured);
}

module.exports = { clearSessionCookie, isAuthenticated, passwordMatches, sessionCookie };
