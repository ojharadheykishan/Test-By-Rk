const express = require("express");
const { z } = require("zod");
const { authenticate, requireRole } = require("../middleware/auth");
const { validate } = require("../middleware/validate");
const { HttpError } = require("../middleware/errors");
const { safeQuestion, safeTest } = require("../utils/safe-test");

const testSchema = z.object({
  examId: z.string().min(1),
  title: z.string().trim().min(2).max(200),
  description: z.string().max(10000).default(""),
  type: z.enum(["MOCK", "CHAPTER", "SUBJECT", "PREVIOUS_YEAR", "DAILY"]).default("MOCK"),
  status: z.enum(["DRAFT", "PUBLISHED", "ARCHIVED"]).default("DRAFT"),
  isFree: z.boolean().default(true),
  durationMinutes: z.number().int().min(1).max(600),
  totalMarks: z.number().min(0).max(100000).default(0),
  negativeMarking: z.number().min(0).max(100).default(0),
  startAt: z.string().datetime().nullable().optional(),
  endAt: z.string().datetime().nullable().optional(),
  questionIds: z.array(z.string().min(1)).min(1).max(1000)
}).refine(data => new Set(data.questionIds).size === data.questionIds.length, { message: "Question IDs must not repeat.", path: ["questionIds"] });

function isAvailable(test, now = new Date()) {
  return test.status === "PUBLISHED" && (!test.startAt || test.startAt <= now) && (!test.endAt || test.endAt >= now);
}

function createTestRouter(db, auth) {
  const router = express.Router();
  router.get("/", async (req, res) => {
    const where = { status: "PUBLISHED", ...(req.query.examId ? { examId: String(req.query.examId) } : {}) };
    const tests = await db.test.findMany({ where, include: { exam: { select: { id: true, slug: true, name: true } }, _count: { select: { questions: true } } }, orderBy: { createdAt: "desc" } });
    return res.json({ data: tests.filter(test => isAvailable(test)).map(test => ({ ...safeTest(test), questionCount: test._count.questions })) });
  });
  router.get("/admin", auth.authenticate, auth.requireRole("ADMIN"), async (_req, res) => {
    const tests = await db.test.findMany({ include: { exam: { select: { id: true, slug: true, name: true } }, _count: { select: { questions: true } } }, orderBy: { updatedAt: "desc" } });
    return res.json({ data: tests.map(test => ({ ...safeTest(test), status: test.status, _count: test._count })) });
  });
  router.post("/", auth.authenticate, auth.requireRole("ADMIN"), validate(testSchema), async (req, res) => {
    const { questionIds, startAt, endAt, ...data } = req.body;
    const test = await db.test.create({
      data: {
        ...data,
        startAt: startAt ? new Date(startAt) : null,
        endAt: endAt ? new Date(endAt) : null,
        questions: { create: questionIds.map((questionId, index) => ({ questionId, position: index + 1 })) }
      },
      include: { exam: true, questions: true }
    });
    await db.auditLog.create({ data: { actorId: req.user.id, action: "CREATE", entity: "Test", entityId: test.id } });
    return res.status(201).json({ data: safeTest(test) });
  });
  router.put("/:id", auth.authenticate, auth.requireRole("ADMIN"), validate(testSchema), async (req, res) => {
    const { questionIds, startAt, endAt, ...data } = req.body;
    const test = await db.$transaction(async tx => {
      await tx.testQuestion.deleteMany({ where: { testId: req.params.id } });
      return tx.test.update({
        where: { id: req.params.id },
        data: {
          ...data,
          startAt: startAt ? new Date(startAt) : null,
          endAt: endAt ? new Date(endAt) : null,
          questions: { create: questionIds.map((questionId, index) => ({ questionId, position: index + 1 })) }
        },
        include: { exam: true, questions: true }
      });
    });
    await db.auditLog.create({ data: { actorId: req.user.id, action: "UPDATE", entity: "Test", entityId: test.id } });
    return res.json({ data: safeTest(test) });
  });
  router.get("/:id/start", auth.authenticate, async (req, res) => {
    const test = await db.test.findUnique({
      where: { id: req.params.id },
      include: {
        exam: { select: { id: true, slug: true, name: true } },
        questions: { orderBy: { position: "asc" }, include: { question: { include: { options: true } } } }
      }
    });
    if (!test || !isAvailable(test)) throw new HttpError(404, "TEST_NOT_AVAILABLE", "This test is not currently available.");
    if (!test.isFree) {
      const subscription = await db.subscription.findFirst({
        where: { userId: req.user.id, status: "ACTIVE", expiresAt: { gt: new Date() } },
        select: { id: true }
      });
      if (!subscription) throw new HttpError(403, "PREMIUM_REQUIRED", "An active subscription is required for this test.");
    }
    let attempt = await db.testAttempt.findFirst({ where: { userId: req.user.id, testId: test.id, status: "IN_PROGRESS" }, include: { answers: true }, orderBy: { startedAt: "desc" } });
    if (attempt && Date.now() >= attempt.startedAt.getTime() + test.durationMinutes * 60000) {
      await db.testAttempt.update({ where: { id: attempt.id }, data: { status: "EXPIRED", submittedAt: new Date() } });
      attempt = null;
    }
    if (!attempt) {
      attempt = await db.testAttempt.create({
        data: {
          userId: req.user.id,
          testId: test.id,
          answers: { create: test.questions.map(({ question }) => ({ questionId: question.id })) }
        },
        include: { answers: true }
      });
    }
    const expiresAt = new Date(attempt.startedAt.getTime() + test.durationMinutes * 60000);
    const answerMap = new Map(attempt.answers.map(answer => [answer.questionId, answer]));
    return res.json({
      data: {
        attemptId: attempt.id,
        startedAt: attempt.startedAt,
        expiresAt,
        remainingSeconds: Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000)),
        test: { ...safeTest(test), exam: test.exam },
        questions: test.questions.map(({ question }) => ({
          ...safeQuestion(question, req.query.language || "Bilingual"),
          savedAnswer: answerMap.get(question.id)?.selected || null,
          marked: answerMap.get(question.id)?.marked || false
        }))
      }
    });
  });
  router.get("/:id", async (req, res) => {
    const test = await db.test.findUnique({ where: { id: req.params.id }, include: { exam: { select: { id: true, slug: true, name: true } }, _count: { select: { questions: true } } } });
    if (!test || !isAvailable(test)) throw new HttpError(404, "TEST_NOT_AVAILABLE", "This test is not currently available.");
    return res.json({ data: { ...safeTest(test), questionCount: test._count.questions } });
  });
  return router;
}

module.exports = { createTestRouter, testSchema };
