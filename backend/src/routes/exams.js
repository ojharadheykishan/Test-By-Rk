const express = require("express");
const { z } = require("zod");
const { authenticate, requireRole } = require("../middleware/auth");
const { validate } = require("../middleware/validate");

const examSchema = z.object({
  slug: z.string().trim().min(2).max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  name: z.string().trim().min(2).max(160),
  description: z.string().max(10000).default(""),
  notification: z.string().max(10000).optional(),
  syllabus: z.string().max(30000).default(""),
  pattern: z.string().max(20000).default(""),
  durationMinutes: z.number().int().positive().max(600).nullable().optional(),
  totalQuestions: z.number().int().positive().max(1000).nullable().optional(),
  totalMarks: z.number().nonnegative().max(100000).nullable().optional(),
  negativeMarking: z.number().min(0).max(100).default(0),
  status: z.enum(["DRAFT", "PUBLISHED", "ARCHIVED"]).default("DRAFT")
});

function createExamRouter(db) {
  const router = express.Router();
  router.get("/", async (_req, res) => {
    const exams = await db.exam.findMany({
      where: { status: "PUBLISHED" },
      select: {
        id: true, slug: true, name: true, description: true, notification: true,
        syllabus: true, pattern: true, durationMinutes: true, totalQuestions: true,
        totalMarks: true, negativeMarking: true,
        subjects: { select: { id: true, name: true, slug: true }, orderBy: { name: "asc" } }
      },
      orderBy: { name: "asc" }
    });
    return res.json({ data: exams });
  });
  router.get("/admin", authenticate, requireRole("ADMIN"), async (_req, res) => {
    const exams = await db.exam.findMany({ include: { _count: { select: { subjects: true, tests: true } } }, orderBy: { updatedAt: "desc" } });
    return res.json({ data: exams });
  });
  router.post("/", authenticate, requireRole("ADMIN"), validate(examSchema), async (req, res) => {
    const exam = await db.exam.create({ data: req.body });
    await db.auditLog.create({ data: { actorId: req.user.id, action: "CREATE", entity: "Exam", entityId: exam.id } });
    return res.status(201).json({ data: exam });
  });
  router.put("/:id", authenticate, requireRole("ADMIN"), validate(examSchema), async (req, res) => {
    const exam = await db.exam.update({ where: { id: req.params.id }, data: req.body });
    await db.auditLog.create({ data: { actorId: req.user.id, action: "UPDATE", entity: "Exam", entityId: exam.id } });
    return res.json({ data: exam });
  });
  router.delete("/:id", authenticate, requireRole("ADMIN"), async (req, res) => {
    const exam = await db.exam.update({ where: { id: req.params.id }, data: { status: "ARCHIVED" } });
    await db.auditLog.create({ data: { actorId: req.user.id, action: "ARCHIVE", entity: "Exam", entityId: exam.id } });
    return res.json({ data: { id: exam.id, status: exam.status } });
  });
  return router;
}

module.exports = { createExamRouter };
