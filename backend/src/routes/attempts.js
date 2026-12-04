const express = require("express");
const { z } = require("zod");
const { validate } = require("../middleware/validate");
const { HttpError } = require("../middleware/errors");
const { submitAttempt } = require("../services/attempts");

const answerSchema = z.object({
  answers: z.array(z.object({
    questionId: z.string().min(1),
    selected: z.enum(["A", "B", "C", "D"]).nullable(),
    marked: z.boolean().default(false)
  })).min(1).max(1000)
}).refine(data => new Set(data.answers.map(answer => answer.questionId)).size === data.answers.length, { message: "Each question may appear only once per save.", path: ["answers"] });

function createAttemptRouter(db) {
  const router = express.Router();
  router.put("/:id/answers", validate(answerSchema), async (req, res) => {
    const attempt = await db.testAttempt.findFirst({
      where: { id: req.params.id, userId: req.user.id, status: "IN_PROGRESS" },
      include: { test: { select: { durationMinutes: true } } }
    });
    if (!attempt) throw new HttpError(404, "ACTIVE_ATTEMPT_NOT_FOUND", "No active attempt was found.");
    if (Date.now() >= attempt.startedAt.getTime() + attempt.test.durationMinutes * 60000) {
      await db.testAttempt.update({ where: { id: attempt.id }, data: { status: "EXPIRED", submittedAt: new Date() } });
      throw new HttpError(409, "ATTEMPT_EXPIRED", "Time is up. This attempt can no longer be changed.");
    }
    const allowed = await db.testQuestion.findMany({
      where: { testId: attempt.testId, questionId: { in: req.body.answers.map(answer => answer.questionId) } },
      select: { questionId: true }
    });
    if (allowed.length !== req.body.answers.length) throw new HttpError(400, "QUESTION_NOT_IN_TEST", "One or more answers reference a question outside this test.");
    await db.$transaction(req.body.answers.map(answer => db.studentAnswer.upsert({
      where: { attemptId_questionId: { attemptId: attempt.id, questionId: answer.questionId } },
      create: { attemptId: attempt.id, questionId: answer.questionId, selected: answer.selected, marked: answer.marked, answeredAt: answer.selected ? new Date() : null },
      update: { selected: answer.selected, marked: answer.marked, answeredAt: answer.selected ? new Date() : null }
    })));
    return res.json({ data: { saved: req.body.answers.length, savedAt: new Date().toISOString() } });
  });
  router.post("/:id/submit", async (req, res) => {
    const outcome = await submitAttempt(db, req.params.id, req.user.id);
    const attempt = await db.testAttempt.findFirst({ where: { id: req.params.id, userId: req.user.id }, include: { test: { select: { title: true } } } });
    return res.json({ data: { attemptId: req.params.id, testTitle: attempt?.test.title, ...outcome.result, alreadySubmitted: outcome.alreadySubmitted } });
  });
  router.get("/:id/result", async (req, res) => {
    const attempt = await db.testAttempt.findFirst({
      where: { id: req.params.id, userId: req.user.id, result: { isNot: null } },
      include: {
        test: { include: { questions: { orderBy: { position: "asc" }, include: { question: { include: { options: true, subject: true } } } } } },
        answers: true,
        result: true
      }
    });
    if (!attempt) throw new HttpError(404, "RESULT_NOT_FOUND", "A submitted result was not found.");
    const answerMap = new Map(attempt.answers.map(answer => [answer.questionId, answer]));
    const solutions = attempt.test.questions.map(({ question }) => {
      const selected = answerMap.get(question.id)?.selected || null;
      const correctOption = question.options.find(option => option.label === question.correctOption);
      return {
        questionId: question.id,
        subject: question.subject?.name || "Uncategorized",
        textHindi: question.textHindi,
        textEnglish: question.textEnglish,
        options: [...question.options].sort((a, b) => a.label.localeCompare(b.label)).map(option => ({ label: option.label, textHindi: option.textHindi, textEnglish: option.textEnglish })),
        selected,
        correctOption: question.correctOption,
        correctOptionTextHindi: correctOption?.textHindi || "",
        correctOptionTextEnglish: correctOption?.textEnglish || "",
        explanationHindi: question.explanationHindi,
        explanationEnglish: question.explanationEnglish,
        isCorrect: selected === question.correctOption
      };
    });
    const [higher, total] = await Promise.all([
      db.result.count({ where: { attempt: { testId: attempt.testId }, score: { gt: attempt.result.score } } }),
      db.result.count({ where: { attempt: { testId: attempt.testId } } })
    ]);
    const rank = higher + 1;
    const percentile = total <= 1 ? 100 : Math.max(0, Math.round((total - rank) / (total - 1) * 100));
    return res.json({ data: { attemptId: attempt.id, testId: attempt.testId, testTitle: attempt.test.title, ...attempt.result, rank, percentile, solutions } });
  });
  router.get("/history/me", async (req, res) => {
    const attempts = await db.testAttempt.findMany({
      where: { userId: req.user.id, result: { isNot: null } },
      include: { test: { select: { id: true, title: true, exam: { select: { name: true } } } }, result: true },
      orderBy: { submittedAt: "desc" },
      take: 100
    });
    return res.json({ data: attempts.map(attempt => ({ id: attempt.id, test: attempt.test, submittedAt: attempt.submittedAt, result: attempt.result })) });
  });
  return router;
}

module.exports = { createAttemptRouter };
