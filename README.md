# GK with RK — TestBook Pro

Responsive Hindi/English mock-test frontend plus a Node.js/Express API and a
PostgreSQL/Prisma schema. Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
before deployment.

## Status and boundaries

This repository contains the API foundation for database-backed accounts,
exam/test/question management, server-side test scoring, CSV import, and
Razorpay order verification. It requires a real PostgreSQL database and
deployment secrets to serve real users. The browser-only PDF/OCR helpers are
personal tools; their locally generated questions are not published to the
shared test bank unless an administrator adds them through the server.

Do not treat browser-local admin credentials, local scores, sample data or
client-side state as production authentication or results. The server does
not ship a default administrator account.

## Local setup (Hindi)

### 1. ज़रूरी चीज़ें

- Node.js 20 या उससे नया
- PostgreSQL 14 या उससे नया
- `npm`

### 2. Database और environment तैयार करें

```bash
cp .env.example .env
```

`.env` में `DATABASE_URL` को अपने PostgreSQL database के अनुसार बदलें और
`JWT_SECRET` में कम-से-कम 32 अक्षरों का नया, random secret रखें। असली secrets
को Git में commit न करें।

उदाहरण database और user बनाने के लिए PostgreSQL में:

```sql
CREATE USER testbook_user WITH PASSWORD 'replace_this_password';
CREATE DATABASE testbook_pro OWNER testbook_user;
```

### 3. Dependencies, schema और roles

```bash
npm ci
npm run db:generate
npm run db:deploy
npm run db:seed
```

`db:deploy` repository में शामिल PostgreSQL migration लागू करता है।
Development में schema बदलने के बाद नई migration बनाने के लिए
`npm run db:migrate --workspace backend -- --name <migration-name>` चलाएँ।
`db:seed` केवल `STUDENT` और `ADMIN` roles बनाता है; यह public/default admin
account नहीं बनाता।

### 4. सुरक्षित Admin बनाएं

`.env` में `ADMIN_EMAIL`, `ADMIN_PASSWORD` (कम-से-कम 12 characters) और
`ADMIN_NAME` भरकर चलाएँ:

```bash
npm run admin:create
```

Production में admin credentials को environment/secret manager से दें और
बाद में rotate करें।

### 5. API चलाएँ

```bash
npm run dev
```

API: `http://localhost:4000`; health check: `http://localhost:4000/health`.
`public/index.html` को local HTTP server से चलाएँ; फिर Sign in के API settings
में `http://localhost:4000/api/v1` दर्ज करें। Cross-origin development के लिए
ज़रूरत के अनुसार `CORS_ORIGINS` में frontend origin जोड़ें।

## मुख्य API routes

Base path: `/api/v1`. Authenticated requests में
`Authorization: Bearer <JWT>` भेजें।

| Route | उद्देश्य |
| --- | --- |
| `POST /auth/register`, `POST /auth/login`, `GET /auth/me` | Student account/session |
| `GET /exams`, `GET /tests` | Published exam/test catalog |
| `GET /tests/:id/start` | सुरक्षित test payload और resumable attempt |
| `PUT /attempts/:id/answers` | Server पर autosave |
| `POST /attempts/:id/submit` | Server-side score, rank estimate, solutions |
| `GET /attempts/history/me`, `GET /attempts/:id/result` | Test history और review |
| `GET /admin/overview`, `/admin/questions`, `/admin/students` | Admin dashboard/data |
| `POST /admin/questions`, `/admin/questions/import-csv` | Bilingual question bank/CSV |
| `GET /exams/admin`, `POST /exams`, `POST /tests` | Admin exam/test management |
| `GET /payments/plans`, `POST /payments/orders`, `POST /payments/verify` | Server-mediated subscription payments |
| `POST /webhooks/razorpay` | Signed payment event reconciliation |

Question CSV UTF-8 होना चाहिए; headers में `textHindi`, `textEnglish`,
`optionAHindi`, `optionAEnglish` ... `optionDHindi`, `optionDEnglish`,
`correctOption` आवश्यक हैं। Optional columns: `explanationHindi`,
`explanationEnglish`, `difficulty`, `marks`, `negativeMarks`, `subjectId`,
`chapterId`, `imageUrl`. एक request में अधिकतम 1,000 questions आते हैं।

## Tests

```bash
npm test
npm run db:generate
DATABASE_URL='postgresql://...' npm exec --workspace backend -- prisma validate
```

Integration testing के लिए PostgreSQL चलना चाहिए। Razorpay की वास्तविक payment
जाँच के लिए test/live keys और webhook secret आवश्यक हैं; credentials के बिना
payment API जानबूझकर `PAYMENTS_NOT_CONFIGURED` लौटाती है।

## Render deployment

1. PostgreSQL database बनाकर internal connection string सुरक्षित रखें।
2. Node Web Service को repository root से deploy करें; build command
   `npm ci && npm run db:generate && npm run db:deploy`, start command
   `npm start` रखें।
3. API service में `DATABASE_URL`, `JWT_SECRET`, `JWT_EXPIRES_IN`,
   `CORS_ORIGINS` environment variables configure करें।
4. एक बार `npm run db:seed` और secret-provisioned `npm run admin:create`
   चलाएँ; migration deploy step schema को update करता है।
5. Frontend static site को अलग deploy करें और API settings/config में API origin
   दें। CORS allow-list में उस frontend origin को ही रखें।
6. Razorpay integration के लिए key ID, key secret और webhook secret केवल
   backend secrets में रखें; provider webhook को `/api/v1/webhooks/razorpay`
   पर configure करें।
7. Private file storage, HTTPS, database backups, log monitoring और secret
   rotation की व्यवस्था करें।

## Vercel deployment (frontend और API एक ही project में)

Repository root को Vercel project का Root Directory रखें। Vercel `app.js` से
Express API deploy करेगा और `public/index.html` को static frontend के रूप में
serve करेगा। `vercel.json` build के दौरान Prisma Client generate करता है।

Vercel Project Settings → Environment Variables में ये values configure करें:

- `DATABASE_URL`: Supabase PostgreSQL connection string (Prisma के लिए)
- `JWT_SECRET`: कम-से-कम 32 characters का random secret
- `CORS_ORIGINS`: Vercel site का exact origin, जैसे
  `https://your-project.vercel.app` (बिना path या trailing slash)
- `JWT_EXPIRES_IN`: optional; default `12h`
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`:
  optional; केवल payments चालू करने पर

Variables बदलने के बाद redeploy करें। Production database पर migration एक बार
चलाएँ: `npm run db:deploy`। Frontend और API एक ही origin पर होंगे, इसलिए API
base URL `https://your-project.vercel.app/api/v1` होगा। Preview deployments
के origins को भी `CORS_ORIGINS` में जोड़ें, यदि उन पर API इस्तेमाल करनी है।

## अभी आवश्यक production विस्तार

इस आधार में file/object storage provider, email/OTP recovery, full website
content editor, all dashboard widgets, pagination UX, refund operations,
certificate generation, scheduled notifications, privacy/terms pages और
automated deployment pipelines शामिल नहीं हैं। इन्हें live launch से पहले
requirements और provider credentials के साथ पूरा करना आवश्यक है। Local OCR
के लिए network और Hindi/English language data download चाहिए।
