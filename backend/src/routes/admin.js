const express = require("express");
const { z } = require("zod");
const { validate } = require("../middleware/validate");
const { HttpError } = require("../middleware/errors");

const optionSchema = z.object({
  label: z.enum(["A", "B", "C", "D"]),
  textHindi: z.string().max(2000).default(""),
  textEnglish: z.string().max(2000).default("")
});
const questionSchema = z.object({
  subjectId: z.string().min(1).nullable().optional(),
  chapterId: z.string().min(1).nullable().optional(),
  textHindi: z.string().max(10000).default(""),
  textEnglish: z.string().max(10000).default(""),
  explanationHindi: z.string().max(20000).default(""),
  explanationEnglish: z.string().max(20000).default(""),
  difficulty: z.enum(["EASY", "MODERATE", "HARD"]).default("MODERATE"),
  imageUrl: z.string().url().max(2000).nullable().optional(),
  correctOption: z.enum(["A", "B", "C", "D"]),
  marks: z.number().min(0).max(100).default(1),
  negativeMarks: z.number().min(0).max(100).default(0),
  options: z.array(optionSchema).length(4)
}).refine(data => new Set(data.options.map(option => option.label)).size === 4, {
  message: "Options must have unique labels A, B, C and D.",
  path: ["options"]
}).refine(data => data.textHindi.trim() || data.textEnglish.trim(), {
  message: "Provide a Hindi or English question.",
  path: ["textEnglish"]
});

function createAdminRouter(db, auth) {
  const router = express.Router();
  router.use(auth.authenticate, auth.requireRole("ADMIN"));

  router.get("/overview", async (_req, res) => {
    const [students, exams, tests, questions, attempts, activeSubscriptions] = await Promise.all([
      db.user.count({ where: { role: { name: "STUDENT" } } }),
      db.exam.count(),
      db.test.count(),
      db.question.count({ where: { isActive: true } }),
      db.testAttempt.count(),
      db.subscription.count({ where: { status: "ACTIVE", expiresAt: { gt: new Date() } } })
    ]);
    return res.json({ data: { students, exams, tests, questions, attempts, activeSubscriptions } });
  });

  router.get("/questions", async (req, res) => {
    const page = Math.max(1, Math.min(10000, Number(req.query.page) || 1));
    const pageSize = Math.max(1, Math.min(100, Number(req.query.pageSize) || 25));
    const search = String(req.query.search || "").trim();
    const where = {
      isActive: req.query.includeArchived === "true" ? undefined : true,
      ...(req.query.subjectId ? { subjectId: String(req.query.subjectId) } : {}),
      ...(search ? { OR: [{ textHindi: { contains: search, mode: "insensitive" } }, { textEnglish: { contains: search, mode: "insensitive" } }] } : {})
    };
    const [items, total] = await Promise.all([
      db.question.findMany({ where, include: { options: true, subject: true, chapter: true }, orderBy: { updatedAt: "desc" }, skip: (page - 1) * pageSize, take: pageSize }),
      db.question.count({ where })
    ]);
    return res.json({ data: items, pagination: { page, pageSize, total, pages: Math.ceil(total / pageSize) } });
  });

  router.post("/questions", validate(questionSchema), async (req, res) => {
    const { options, ...data } = req.body;
    const question = await db.question.create({ data: { ...data, options: { create: options } }, include: { options: true } });
    await db.auditLog.create({ data: { actorId: req.user.id, action: "CREATE", entity: "Question", entityId: question.id } });
    return res.status(201).json({ data: question });
  });

  router.put("/questions/:id", validate(questionSchema), async (req, res) => {
    const { options, ...data } = req.body;
    const question = await db.$transaction(async tx => {
      await tx.questionOption.deleteMany({ where: { questionId: req.params.id } });
      return tx.question.update({
        where: { id: req.params.id },
        data: { ...data, options: { create: options } },
        include: { options: true }
      });
    });
    await db.auditLog.create({ data: { actorId: req.user.id, action: "UPDATE", entity: "Question", entityId: question.id } });
    return res.json({ data: question });
  });

  router.delete("/questions/:id", async (req, res) => {
    const question = await db.question.update({ where: { id: req.params.id }, data: { isActive: false } });
    await db.auditLog.create({ data: { actorId: req.user.id, action: "ARCHIVE", entity: "Question", entityId: question.id } });
    return res.json({ data: { id: question.id, isActive: question.isActive } });
  });

  router.post("/questions/import-csv", async (req, res) => {
    const parsedBody = z.object({ csv: z.string().min(1).max(2_000_000) }).safeParse(req.body);
    if (!parsedBody.success) throw new HttpError(400, "VALIDATION_ERROR", "Provide a CSV string up to 2 MB.");
    const rows = parseCsv(parsedBody.data.csv);
    if (rows.length < 2) throw new HttpError(400, "CSV_EMPTY", "CSV must include a header row and at least one question.");
    const headers = rows[0].map(header => header.trim());
    const required = ["textHindi", "textEnglish", "optionAHindi", "optionAEnglish", "optionBHindi", "optionBEnglish", "optionCHindi", "optionCEnglish", "optionDHindi", "optionDEnglish", "correctOption"];
    const missing = required.filter(header => !headers.includes(header));
    if (missing.length) throw new HttpError(400, "CSV_HEADERS_MISSING", `Missing CSV headers: ${missing.join(", ")}`);
    const records = rows.slice(1).filter(row => row.some(value => value.trim()));
    if (records.length > 1000) throw new HttpError(413, "CSV_TOO_LARGE", "Import at most 1,000 questions per request.");
    const issues = [], valid = [];
    records.forEach((row, index) => {
      const record = Object.fromEntries(headers.map((header, i) => [header, row[i]?.trim() || ""]));
      const options = ["A", "B", "C", "D"].map(label => ({ label, textHindi: record[`option${label}Hindi`] || "", textEnglish: record[`option${label}English`] || "" }));
      const candidate = {
        subjectId: record.subjectId || undefined,
        chapterId: record.chapterId || undefined,
        textHindi: record.textHindi,
        textEnglish: record.textEnglish,
        explanationHindi: record.explanationHindi || "",
        explanationEnglish: record.explanationEnglish || "",
        difficulty: record.difficulty?.toUpperCase() || "MODERATE",
        imageUrl: record.imageUrl || undefined,
        correctOption: record.correctOption.toUpperCase(),
        marks: record.marks ? Number(record.marks) : 1,
        negativeMarks: record.negativeMarks ? Number(record.negativeMarks) : 0,
        options
      };
      const parsed = questionSchema.safeParse(candidate);
      if (!parsed.success) issues.push({ row: index + 2, errors: parsed.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`) });
      else valid.push(parsed.data);
    });
    if (issues.length) return res.status(422).json({ error: { code: "CSV_VALIDATION_FAILED", message: `${issues.length} row(s) need correction.` }, data: { imported: 0, issues } });
    const normalized = value => value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
    const uniqueRows = [], seen = new Set();
    for (const row of valid) {
      const key = normalized(row.textEnglish || row.textHindi);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      uniqueRows.push(row);
    }
    const existing = uniqueRows.length ? await db.question.findMany({ where: { OR: uniqueRows.flatMap(row => [{ textEnglish: row.textEnglish }, { textHindi: row.textHindi }]) }, select: { textHindi: true, textEnglish: true } }) : [];
    const existingKeys = new Set(existing.flatMap(row => [normalized(row.textHindi), normalized(row.textEnglish)]).filter(Boolean));
    const importRows = uniqueRows.filter(row => ![normalized(row.textEnglish), normalized(row.textHindi)].filter(Boolean).some(key => existingKeys.has(key)));
    if (importRows.length) await db.$transaction(importRows.map(({ options, ...data }) => db.question.create({ data: { ...data, options: { create: options } } })));
    await db.auditLog.create({ data: { actorId: req.user.id, action: "BULK_IMPORT", entity: "Question", metadata: { imported: importRows.length, duplicatesSkipped: valid.length - importRows.length } } });
    return res.status(201).json({ data: { imported: importRows.length, duplicatesSkipped: valid.length - importRows.length, issues: [] } });
  });

  router.get("/students", async (req, res) => {
    const page = Math.max(1, Math.min(10000, Number(req.query.page) || 1));
    const pageSize = Math.max(1, Math.min(100, Number(req.query.pageSize) || 25));
    const search = String(req.query.search || "").trim();
    const where = { role: { name: "STUDENT" }, ...(search ? { OR: [{ name: { contains: search, mode: "insensitive" } }, { email: { contains: search, mode: "insensitive" } }] } : {}) };
    const [items, total] = await Promise.all([
      db.user.findMany({ where, select: { id: true, name: true, email: true, phone: true, status: true, createdAt: true, _count: { select: { attempts: true } } }, orderBy: { createdAt: "desc" }, skip: (page - 1) * pageSize, take: pageSize }),
      db.user.count({ where })
    ]);
    return res.json({ data: items, pagination: { page, pageSize, total, pages: Math.ceil(total / pageSize) } });
  });

  router.patch("/students/:id/status", async (req, res) => {
    const body = z.object({ status: z.enum(["ACTIVE", "INACTIVE", "SUSPENDED"]) }).parse(req.body);
    const student = await db.user.update({ where: { id: req.params.id, role: { name: "STUDENT" } }, data: { status: body.status }, select: { id: true, status: true } });
    await db.auditLog.create({ data: { actorId: req.user.id, action: "STATUS_CHANGE", entity: "User", entityId: student.id, metadata: { status: student.status } } });
    return res.json({ data: student });
  });

  return router;
}

function parseCsv(input) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field === "") quoted = true;
    else if (char === ",") { row.push(field); field = ""; }
    else if (char === "\n") { row.push(field.replace(/\r$/, "")); rows.push(row); row = []; field = ""; }
    else field += char;
  }
  if (quoted) throw new HttpError(400, "CSV_MALFORMED", "CSV contains an unclosed quoted field.");
  if (field.length || row.length) { row.push(field.replace(/\r$/, "")); rows.push(row); }
  return rows;
}

module.exports = { createAdminRouter, parseCsv };
