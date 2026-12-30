const { clearSessionCookie, isAuthenticated, passwordMatches, sessionCookie } = require("../lib/auth");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (req.method === "GET") {
      const authenticated = isAuthenticated(req);
      return res.status(authenticated ? 200 : 401).json({ authenticated });
    }
    if (req.method === "POST") {
      if (!passwordMatches(req.body && req.body.password)) {
        return res.status(401).json({ error: "Incorrect password." });
      }
      res.setHeader("Set-Cookie", sessionCookie(req));
      return res.status(200).json({ authenticated: true });
    }
    if (req.method === "DELETE") {
      res.setHeader("Set-Cookie", clearSessionCookie(req));
      return res.status(200).json({ authenticated: false });
    }
    res.setHeader("Allow", "GET, POST, DELETE");
    return res.status(405).json({ error: "Method not allowed" });
  } catch (error) {
    console.error("Session request failed:", error);
    return res.status(500).json({ error: "Unable to process sign-in request." });
  }
};
