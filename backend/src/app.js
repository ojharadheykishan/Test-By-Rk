const express = require("express");
const helmet = require("helmet");
const cors = require("cors");
const rateLimit = require("express-rate-limit");
const crypto = require("node:crypto");
const prisma = require("./config/prisma");
const { readEnvironment } = require("./config/env");
const { createAuthMiddleware } = require("./middleware/auth");
const { notFound, errorHandler } = require("./middleware/errors");
const { createAuthRouter } = require("./routes/auth");
const { createExamRouter } = require("./routes/exams");
const { createTestRouter } = require("./routes/tests");
const { createAttemptRouter } = require("./routes/attempts");
const { createAdminRouter } = require("./routes/admin");
const { createPaymentRouter, createWebhookRouter } = require("./routes/payments");

function createApp({ db = prisma, env = readEnvironment() } = {}) {
  const app = express();
  const auth = createAuthMiddleware(db, env.JWT_SECRET);
  app.disable("x-powered-by");
  app.use((req, res, next) => { req.id = crypto.randomUUID(); res.setHeader("X-Request-Id", req.id); next(); });
  app.use(helmet());
  app.use(cors({
    origin(origin, callback) {
      if (!origin || env.corsOrigins.includes(origin)) return callback(null, true);
      return callback(new Error("Origin is not allowed by CORS."));
    },
    credentials: true
  }));
  app.use(express.json({
    limit: "2mb",
    verify(req, _res, buffer) { req.rawBody = Buffer.from(buffer); }
  }));
  app.use("/api", rateLimit({ windowMs: 15 * 60 * 1000, limit: 600, standardHeaders: "draft-8", legacyHeaders: false }));
  app.get("/health", async (_req, res) => {
    await db.$queryRaw`SELECT 1`;
    return res.json({ status: "ok", service: "testbook-pro-api", timestamp: new Date().toISOString() });
  });
  app.use("/api/v1/auth", rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false }), createAuthRouter(db));
  app.use("/api/v1/exams", createExamRouter(db));
  app.use("/api/v1/tests", createTestRouter(db, auth));
  app.use("/api/v1/attempts", auth.authenticate, createAttemptRouter(db));
  app.use("/api/v1/admin", createAdminRouter(db, auth));
  app.use("/api/v1/payments", auth.authenticate, createPaymentRouter(db, env));
  app.use("/api/v1/webhooks/razorpay", createWebhookRouter(db, env));
  app.use(notFound);
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
