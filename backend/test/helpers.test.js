const test = require("node:test");
const assert = require("node:assert/strict");
const { parseCsv } = require("../src/routes/admin");
const { safeQuestion, safeTest } = require("../src/utils/safe-test");
const { safeEqualHex } = require("../src/routes/payments");
const { submitAttempt } = require("../src/services/attempts");

test("CSV parser preserves quoted commas, newlines and escaped quotes", () => {
  assert.deepEqual(parseCsv('text,explanation\r\n"राजस्थान, भारत","Line 1\nLine ""2"""'), [
    ["text", "explanation"],
    ["राजस्थान, भारत", 'Line 1\nLine "2"']
  ]);
});

test("CSV parser rejects an unclosed quoted field", () => {
  assert.throws(() => parseCsv('text\n"unfinished'), { code: "CSV_MALFORMED" });
});

test("student-safe test serializers do not expose correct answer keys", () => {
  const question = safeQuestion({
    id: "q1",
    textHindi: "राजधानी?",
    textEnglish: "Capital?",
    correctOption: "B",
    explanationHindi: "secret",
    options: [{ label: "A", textHindi: "अ", textEnglish: "A" }]
  });
  assert.equal(question.textEnglish, "Capital?");
  assert.equal(Object.hasOwn(question, "correctOption"), false);
  assert.equal(Object.hasOwn(question, "explanationHindi"), false);
  const test = safeTest({ id: "t1", title: "Test", questions: [{}, {}], status: "PUBLISHED" });
  assert.equal(test.questionCount, 2);
  assert.equal(Object.hasOwn(test, "questions"), false);
});

test("safe question options are returned in A-D order", () => {
  const question = {
    id: "q1",
    textHindi: "प्रश्न",
    textEnglish: "Question",
    options: ["D", "B", "A", "C"].map(label => ({ label, textHindi: label, textEnglish: label }))
  };
  assert.deepEqual(safeQuestion(question).options.map(option => option.label), ["A", "B", "C", "D"]);
});

test("attempt scoring uses server answer keys and returns ordered solutions", async () => {
  const attempt = {
    id: "attempt-1",
    testId: "test-1",
    startedAt: new Date(Date.now() - 60_000),
    answers: [
      { questionId: "q1", selected: "A" },
      { questionId: "q2", selected: "D" },
      { questionId: "q3", selected: null }
    ],
    test: {
      durationMinutes: 20,
      questions: ["q1", "q2", "q3"].map((id, index) => ({
        marks: 2,
        negative: 0.5,
        question: {
          id,
          textHindi: `प्रश्न ${index + 1}`,
          textEnglish: `Question ${index + 1}`,
          correctOption: index === 1 ? "B" : "A",
          marks: 1,
          negativeMarks: 0.25,
          subject: null,
          options: ["D", "C", "B", "A"].map(label => ({ label, textHindi: label, textEnglish: label }))
        }
      }))
    }
  };
  const db = {
    $transaction: callback => callback({
      testAttempt: {
        updateMany: async () => ({ count: 1 }),
        findUnique: async () => attempt
      },
      result: {
        create: async ({ data }) => ({ id: "result-1", ...data }),
        count: async ({ where }) => where.score?.gt === undefined ? 1 : 0
      }
    })
  };

  const outcome = await submitAttempt(db, "attempt-1", "student-1");

  assert.equal(outcome.result.correct, 1);
  assert.equal(outcome.result.incorrect, 1);
  assert.equal(outcome.result.unattempted, 1);
  assert.equal(outcome.result.score, 1.5);
  assert.deepEqual(outcome.result.solutions[0].options.map(option => option.label), ["A", "B", "C", "D"]);
  assert.equal(outcome.result.solutions[0].isCorrect, true);
});

test("Razorpay signature comparison rejects malformed and mismatched signatures", () => {
  const expected = "a".repeat(64);
  assert.equal(safeEqualHex(expected, expected), true);
  assert.equal(safeEqualHex(expected, "b".repeat(64)), false);
  assert.equal(safeEqualHex(expected, "not-a-signature"), false);
});
