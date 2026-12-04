const jwt = require("jsonwebtoken");
const prisma = require("../config/prisma");
const { HttpError } = require("./errors");

function createAuthMiddleware(db = prisma, secret = process.env.JWT_SECRET) {
  async function authenticate(req, _res, next) {
    const header = req.get("authorization") || "";
    const match = header.match(/^Bearer\s+(.+)$/i);
    if (!match) return next(new HttpError(401, "AUTH_REQUIRED", "Sign in to continue."));
    let payload;
    try {
      payload = jwt.verify(match[1], secret, { issuer: "testbook-pro-api", audience: "testbook-pro-client" });
    } catch {
      return next(new HttpError(401, "INVALID_TOKEN", "Your session is invalid or has expired."));
    }
    const user = await db.user.findUnique({
      where: { id: payload.sub },
      include: { role: { select: { name: true } } }
    });
    if (!user || user.status !== "ACTIVE") return next(new HttpError(401, "ACCOUNT_UNAVAILABLE", "This account is unavailable."));
    req.user = { id: user.id, name: user.name, email: user.email, role: user.role.name };
    return next();
  }

  function requireRole(...roles) {
    return (req, _res, next) => {
      if (!req.user || !roles.includes(req.user.role)) return next(new HttpError(403, "FORBIDDEN", "You do not have permission to perform this action."));
      return next();
    };
  }

  return { authenticate, requireRole };
}

const middleware = createAuthMiddleware();
module.exports = { ...middleware, createAuthMiddleware };
