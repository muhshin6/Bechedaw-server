# Bechedaw Server — Express API + BetterAuth

Backend of the Bechedaw community buy-and-sell marketplace. Built with **Express 5** (ES modules), **Mongoose 9**, **MongoDB**, **BetterAuth** (MongoDB adapter + JWT plugin), **Stripe**, and **Google Gemini**.

Serves on `http://localhost:5000` (configurable via `PORT`). Provides REST API under `/api` for the Next.js frontend.

## Tech Stack

- Node.js, Express 5 (ES modules, `"type": "module"`)
- Mongoose 9, MongoDB (native driver for BetterAuth-owned collections)
- BetterAuth (`better-auth`) with MongoDB adapter + JWT plugin; string `_id`s (`new ObjectId().toString()`)
- Stripe (Checkout sessions + signature-verified webhooks)
- Zod 4 (request validation)
- nodemailer (contact form SMTP)
- Google Gemini (AI shopping assistant)
- ImgBB (listing image upload)
- `mongodb-memory-server` (devDependency; tests boot a real in-memory MongoDB)

## Project Structure

```
server/
├── src/
│   ├── server.js     # Entry: connectDB, seed categories, createApp, start server
│   ├── app.js        # createApp(auth) factory: middleware order + /api router
│   ├── config/       # db.js (dual-driver: Mongoose + native MongoClient), betterAuth.js, env.js
│   ├── controllers/  # Route handlers
│   ├── services/     # Business logic (auth, listing, order, admin, review, etc.)
│   ├── models/       # Mongoose models (User, Category, Listing, Order, Payment, Review, SellerApplication)
│   ├── middlewares/  # validate (Zod), auth (requireAuth/requireRole/...), rate-limit, notFound, errorHandler
│   ├── routes/       # /api router: auth, me, admin, categories, listings, seller listings, buyer, seller orders, payments webhook, assistant query, contact
│   ├── scripts/      # seed-admin.js
│   └── utils/        # schemas.js (Zod), HttpError, asyncHandler
├── tests/            # Node test runner (node --test tests/*.test.mjs); mongodb-memory-server
├── docs/             # API_DOCUMENTATION.md, DATABASE_DOCUMENTATION.md
├── .env              # Backend env (gitignored; copy from .env.example)
├── .env.example      # Example env variables
├── package.json
└── README.md
```

## Environment Variables

Copy `server/.env.example` → `server/.env` and fill in real values. `env.js` throws if `MONGODB_URI` contains unsubstituted `${...}` placeholders and ignores invalid `PORT`.

Required:
- `MONGODB_URI` — MongoDB connection string (URL-encode special chars in user/pass)
- `BETTER_AUTH_SECRET` — Long random secret (≥32 chars)
- `BETTER_AUTH_URL` — API origin (must align with client `NEXT_PUBLIC_API_URL`)

Key variables:
- `PORT` (default `5000`)
- `CORS_ORIGIN`, `CLIENT_URL` — must align with frontend
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_CURRENCY`
- `GEMINI_API_KEY`, `GEMINI_MODEL`
- `IMGBB_API_KEY`
- SMTP: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `CONTACT_TO_EMAIL`
- OAuth: `GOOGLE_CLIENT_ID/SECRET`, `GITHUB_CLIENT_ID/SECRET`
- Admin seeding: `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`
- Assistant rate limit: `ASSISTANT_RATE_LIMIT_MAX`, `ASSISTANT_RATE_LIMIT_WINDOW_MS`

Keep `NEXT_PUBLIC_API_URL`, `CLIENT_URL`, `CORS_ORIGIN`, and `BETTER_AUTH_URL` aligned across `client/.env.local` and `server/.env` so CORS and BetterAuth `trustedOrigins`/cookies work.

## Scripts

Run from `server/`:

| Script | Command | Purpose |
|---|---|---|
| `dev` | `node --watch src/server.js` | Start Express API with watch (port 5000) |
| `start` | `node src/server.js` | Start Express API (production) |
| `seed:admin` | `node src/scripts/seed-admin.js` | Seed the single platform admin (idempotent) |
| `test` | `node --test tests/*.test.mjs` | Run Node test runner (mongodb-memory-server; Stripe/ImgBB/Gemini/SMTP stubbed) |

## Getting Started

```bash
cd server
npm install
# copy env
cp .env.example .env
# fill in .env values (MONGODB_URI, BETTER_AUTH_SECRET, BETTER_AUTH_URL, Stripe, etc.)
npm run dev
```

Open `http://localhost:5000/api/health` to verify the server is running.

### Initial Admin Setup

```bash
cd server
npm run seed:admin
```

Requires `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` in `server/.env`. Idempotent; refuses to promote an existing non-admin email. Public sign-up never grants `admin`.

## Middleware Ordering (`src/app.js`)

1. `trust proxy`
2. `corsMiddleware`
3. `mountAuthRoutes(app, auth)` — BetterAuth raw handler at `/api/auth`
4. `express.raw()` for `/api/payments/webhook` (Stripe signature verification)
5. `express.json({ limit: "8mb" })` + `express.urlencoded()`
6. `/api` router → `notFound` → `errorHandler`

BetterAuth and Stripe consume raw bodies, so they mount **before** `express.json()`.

## Authentication & Authorization

BetterAuth owns `users`, `sessions`, `accounts`, `verifications`, `jwks` and generates **string** `_id`s. The Mongoose `User` model shares the `users` collection (`profileImage` maps to `image`).

**String-ID gotcha:** Mongoose `.findById()` / `.populate("sellerId")` can fail or return `null` on string `_id`s. Look up users via the native driver: `User.collection.findOne({ _id: id })` / `User.collection.find(...)`.

RBAC middlewares (`middlewares/auth.middleware.js`):
- `requireAuth(auth)` — accepts BetterAuth session cookie or `Authorization: Bearer <jwt>` (verified via `auth.api.verifyJWT()`), loads user from MongoDB, blocks `isBanned` accounts
- `requireRole(...roles)`, `requireBuyer`, `requireAdmin`, `requireApprovedSeller` (used after `requireAuth`)

Server-derived roles (set at sign-up via `databaseHooks.user.create.before`): `accountType === "sell"` → `role: "seller"`, `sellerStatus: "pending"`; otherwise `role: "buyer"`. Legacy `role: "user"` accounts are treated as buyers by `requireRole`.

## Database Models

7 Mongoose collections exported from `src/models/index.js`:

| Collection | Model |
|---|---|
| `users` | `User` (shared with BetterAuth) |
| `categories` | `Category` |
| `listings` | `Listing` |
| `orders` | `Order` |
| `payments` | `Payment` |
| `reviews` | `Review` |
| `sellerApplications` | `SellerApplication` |

BetterAuth additionally owns `accounts`, `sessions`, `verifications`, `jwks`.

## Validation

Use `validateBody(schema)`, `validateQuery(schema)`, `validateParams(schema)` with Zod schemas from `utils/schemas.js`. Validated values attach to `req.validated`, `req.validatedQuery`, `req.validatedParams`. Invalid input returns `400 { error: "Validation failed", issues: [...] }`.

## Async & Errors

Wrap async controllers with `asyncHandler(...)` and throw `new HttpError(status, message)`. Error format: `{ error: "<message>" }` (validation adds `issues`). Unexpected errors return `500`.

## Testing

```bash
cd server
npm test
```

94 tests run with `mongodb-memory-server` (no external MongoDB required). All tests boot the real app via `createApp(auth)`. Stripe, ImgBB, Gemini, and SMTP are stubbed.

## Documentation

- `docs/API_DOCUMENTATION.md` — Full endpoint reference (54 endpoints across auth, core, catalog, seller listings/images, buyer, seller orders, admin, assistant, webhook)
- `docs/DATABASE_DOCUMENTATION.md` — Collection schemas, indexes, and consistency rules

## Notes

- `lint`/`typecheck` scripts do not exist. Prefer `npm test` to verify changes.
- Never commit real credentials to `.env`.
- The JWT plugin generates its JWKS key pair automatically and stores it in MongoDB.