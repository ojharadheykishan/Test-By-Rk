const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { z } = require("zod");
const { validate } = require("../middleware/validate");
const { HttpError } = require("../middleware/errors");
const { authenticate } = require("../middleware/auth");

const registerSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(254).transform(value => value.toLowerCase()),
  phone: z.string().trim().regex(/^[0-9+() -]{7,20}$/).optional(),
  password: z.string().min(10).max(128)
});
const loginSchema = z.object({ email: z.string().trim().email().transform(value => value.toLowerCase()), password: z.string().min(1).max(128) });

function createAuthRouter(db) {
  const router = express.Router();
  router.post("/register", validate(registerSchema), async (req, res) => {
    const role = await db.role.findUnique({ where: { name: "STUDENT" } });
    if (!role) throw new HttpError(503, "SETUP_INCOMPLETE", "Student role is not provisioned. Run the database seed command.");
    const { password, ...profile } = req.body;
    const passwordHash = await bcrypt.hash(password, 12);
    const user = await db.user.create({
      data: { ...profile, passwordHash, roleId: role.id },
      include: { role: { select: { name: true } } }
    });
    return res.status(201).json({ data: issueToken(user) });
  });
  router.post("/login", validate(loginSchema), async (req, res) => {
    const user = await db.user.findUnique({ where: { email: req.body.email }, include: { role: { select: { name: true } } } });
    if (!user || user.status !== "ACTIVE" || !(await bcrypt.compare(req.body.password, user.passwordHash))) {
      throw new HttpError(401, "INVALID_CREDENTIALS", "Email or password is incorrect.");
    }
    return res.json({ data: issueToken(user) });
  });
  router.get("/me", authenticate, async (req, res) => {
    const user = await db.user.findUnique({
      where: { id: req.user.id },
      select: { id: true, name: true, email: true, phone: true, status: true, dailyGoal: true, createdAt: true, role: { select: { name: true } } }
    });
    return res.json({ data: user });
  });
  return router;
}

function issueToken(user) {
  const token = jwt.sign(
    { role: user.role.name },
    process.env.JWT_SECRET,
    { subject: user.id, expiresIn: process.env.JWT_EXPIRES_IN || "12h", issuer: "testbook-pro-api", audience: "testbook-pro-client" }
  );
  return {
    token,
    user: { id: user.id, name: user.name, email: user.email, role: user.role.name }
  };
}

module.exports = { createAuthRouter };
