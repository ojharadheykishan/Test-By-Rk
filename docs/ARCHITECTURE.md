# GK with RK / TestBook Pro — Architecture

## Delivery boundary

This repository starts as a browser-only prototype. The target product is a
server-backed exam platform. The implementation is split into deployable
frontend and API layers; a browser bundle is never the authority for identity,
permissions, answer keys, scores, subscriptions, or payment status.

The current milestone establishes the architecture and relational schema, then
implements the API foundation. A PostgreSQL instance and production secrets
must be supplied by the deployer before the service can run against real data.
Razorpay credentials and webhook configuration are likewise environment
specific; no payment is treated as successful based on a client redirect.

## System overview

```text
Browser (responsive TestBook Pro UI)
  ├─ Static frontend (Vercel public/ or Render Static Site)
  ├─ Authenticated REST calls: Authorization: Bearer <JWT>
  ├─ CBT client stores transient answers and syncs them to the API
  └─ Local PDF/OCR and personal study helpers; never authoritative results
             │ HTTPS / JSON
             ▼
Node.js + Express API (Vercel Function or Render Web Service)
  ├─ Helmet, CORS allow-list, JSON limits, request rate limits
  ├─ Zod request validation, JWT authentication, role-based authorization
  ├─ Services calculate test results on the server
  ├─ Razorpay order/signature verification on the server
  └─ Prisma ORM
             │ parameterized queries / transactions
             ▼
PostgreSQL (managed database)
```

Uploaded PDFs/images should move to private object storage (for example S3 or
Cloudinary) with access-controlled, short-lived URLs. The first release can
accept browser-local OCR without uploading study files. Never store uploaded
files in a public static directory.

## Application modules

| Module | Responsibility |
| --- | --- |
| Auth / Users | Registration, password hashing, JWTs, roles, activation |
| Exams | Exam catalog, syllabus, pattern, notification metadata |
| Question bank | Bilingual question/option content, subject/chapter, difficulty |
| Tests | Publication, dates, free/premium access, ordered question selection |
| Attempts / Results | Server-owned answer key, autosave, submit, score and analysis |
| Dashboard / Analytics | History, weak subjects, daily goal and rank aggregates |
| Study material | Categorized notes/current affairs metadata and protected downloads |
| Plans / Payments | Subscription lifecycle and verified Razorpay transactions |
| Website / Contact | Public announcements/settings and validated contact messages |
| Admin | RBAC-protected management endpoints and audit events |

## Database relationship summary

- `User` belongs to a `Role`; student and admin access is decided by the API.
- `Exam` owns `Subject`s; a `Subject` owns `Chapter`s; questions can be
  categorized by subject/chapter.
- `Test` belongs to an `Exam`; `TestQuestion` links ordered questions and
  optional per-test marks. The linked `Question` and answer key are never
  returned by public test endpoints.
- `TestAttempt` belongs to a user and test. `StudentAnswer` is unique per
  attempt/question. `Result` is written by the server when an attempt submits.
- `Plan`, `Subscription`, and `Payment` record subscription and verified
  payment lifecycle. Browser state cannot activate a subscription.
- Bookmarks, study materials, notifications, announcements, contact messages,
  settings, and audit logs are separate relational entities.

See `backend/prisma/schema.prisma` for keys, indexes, constraints and fields.

## REST API conventions

- Prefix: `/api/v1`; JSON errors have `{ "error": { "code", "message" } }`.
- Public routes expose only published, in-date tests and public site content.
- Protected routes require a valid Bearer JWT. Admin mutations require the
  `ADMIN` role and are recorded in the audit log.
- Attempt start returns question text/options without correct answers. Answers
  are validated and saved against an active attempt; only submit returns the
  server-calculated result and solutions.
- Pagination is cursor/page bounded. All inputs are schema validated.
- Payment success requires server-side Razorpay signature verification and,
  for production, webhook reconciliation.

## Security boundaries

- Passwords use bcrypt hashes; JWT and database/payment secrets are environment
  variables. Do not commit `.env`.
- Use TLS in deployment, strict CORS origins, Helmet, bounded request bodies,
  rate limits, role checks and Prisma parameterized operations.
- Answer keys and scoring logic never belong in the student test payload.
- Razorpay order creation, signature verification, refunds and subscription
  activation are server-only. Configure webhook signature validation before
  accepting asynchronous payment updates.
- Admin credentials are provisioned out-of-band; there is no default admin
  password in source.
- Local storage may hold UI preferences or draft text, not authorization,
  answer keys, verified payment state or authoritative scores.

## Deployment

1. Provision PostgreSQL and set `DATABASE_URL`, `JWT_SECRET`, and
   `CORS_ORIGINS` on the API host. `PORT` is only needed for a long-running
   server, not a Vercel Function.
2. From the repository root, run `npm ci` and `npm run db:generate`; apply
   committed migrations with `npm run db:deploy`.
3. For one Vercel project, export the Express app from root `app.js` and put
   the static frontend in `public/`; Vercel serves the API and frontend on one
   origin. For separate hosts, configure the frontend API base URL explicitly.
4. Add Razorpay key ID/secret and webhook secret only in the API environment.
5. Configure private file storage and backups before accepting user uploads.
6. Enable HTTPS, restrict CORS, rotate secrets, and verify database backups.

## Phased implementation

1. Architecture, PostgreSQL schema and initial migration.
2. API foundation: auth/RBAC, catalog, question/test management, server-owned
   attempts and result calculation.
3. Frontend API integration: catalog, account session, CBT autosave/submit,
   result review and core admin workflows.
4. Remaining production work: study-material and bookmark APIs, complete
   dashboard/analytics, content-management screens, deployment hardening and
   external service integrations.

The browser-only prototype's sample tests are suitable for local UI preview,
not evidence of a deployed database-backed service.
