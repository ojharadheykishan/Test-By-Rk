const { HttpError } = require("../middleware/errors");

function makeSolutions(attempt) {
  const answerByQuestion = new Map(attempt.answers.map(answer => [answer.questionId, answer]));
  return attempt.test.questions.map(link => {
    const question = link.question;
    const selected = answerByQuestion.get(question.id)?.selected || null;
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
}

async function rankResult(tx, attempt, result) {
  const [higherScores, totalResults] = await Promise.all([
    tx.result.count({ where: { attempt: { testId: attempt.testId }, score: { gt: result.score } } }),
    tx.result.count({ where: { attempt: { testId: attempt.testId } } })
  ]);
  const rank = higherScores + 1;
  const percentile = totalResults <= 1 ? 100 : Math.round((totalResults - rank) / (totalResults - 1) * 100);
  return { ...result, rank, percentile: Math.max(0, percentile), solutions: makeSolutions(attempt), testId: attempt.testId };
}

async function submitAttempt(db, attemptId, userId) {
  return db.$transaction(async tx => {
    const claim = await tx.testAttempt.updateMany({
      where: { id: attemptId, userId, status: "IN_PROGRESS" },
      data: { status: "SUBMITTED", submittedAt: new Date() }
    });

    if (!claim.count) {
      const existing = await tx.testAttempt.findFirst({
        where: { id: attemptId, userId },
        include: {
          result: true,
          test: { include: { questions: { include: { question: { include: { options: true, subject: true } } } } } },
          answers: true
        }
      });
      if (existing?.result) return { result: await rankResult(tx, existing, existing.result), alreadySubmitted: true };
      throw new HttpError(409, "ATTEMPT_NOT_ACTIVE", "This test attempt is no longer active.");
    }

    const attempt = await tx.testAttempt.findUnique({
      where: { id: attemptId },
      include: {
        test: { include: { questions: { include: { question: { include: { options: true, subject: true } } } } } },
        answers: true
      }
    });
    if (!attempt) throw new HttpError(404, "ATTEMPT_NOT_FOUND", "Test attempt was not found.");
    const answerByQuestion = new Map(attempt.answers.map(answer => [answer.questionId, answer]));
    let correct = 0, incorrect = 0, attempted = 0, maxMarks = 0, score = 0;
    for (const link of attempt.test.questions) {
      const question = link.question;
      const selected = answerByQuestion.get(question.id)?.selected || null;
      const marks = Number(link.marks ?? question.marks);
      const negative = Number(link.negative ?? question.negativeMarks);
      maxMarks += marks;
      if (selected !== null) {
        attempted++;
        if (selected === question.correctOption) { correct++; score += marks; }
        else { incorrect++; score -= negative; }
      }
    }
    const totalQuestions = attempt.test.questions.length;
    const unattempted = totalQuestions - attempted;
    const durationSeconds = attempt.test.durationMinutes * 60;
    const elapsed = Math.max(0, Math.floor((Date.now() - attempt.startedAt.getTime()) / 1000));
    const timeTakenSec = Math.min(durationSeconds, elapsed);
    const result = await tx.result.create({
      data: {
        attemptId,
        totalQuestions,
        attempted,
        correct,
        incorrect,
        unattempted,
        score,
        maxMarks,
        accuracy: attempted ? correct / attempted * 100 : 0,
        timeTakenSec
      }
    });
    return {
      result: await rankResult(tx, attempt, result),
      alreadySubmitted: false
    };
  });
}

module.exports = { submitAttempt };
