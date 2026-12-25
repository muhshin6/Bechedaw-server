# Bechedaw.com — API Documentation

Verified against `server/src/routes/*.js`, `server/src/app.js`, `server/src/controllers/*.js`, `server/src/services/*.js`, `server/src/utils/schemas.js`, and `client/src/lib/api.js` at commit `f7eb899` (2026-12-23).

Base URL: `http://localhost:5000` (server `PORT`). All responses are JSON except Stripe's redirect handoff (`checkoutUrl` in the JSON body).

## Authentication & Conventions

- **Session auth**: BetterAuth cookie (`credentials: "include"` from the browser); resolved via `auth.api.getSession()`.
- **Bearer auth**: `Authorization: Bearer <jwt>`; verified by BetterAuth's JWT plugin (`auth.api.verifyJWT()` with JWKS, issuer/audience).
- Both paths load the user from MongoDB with `User.collection.findOne({ _id: id })` (string IDs) and reject `isBanned: true` with `403`.
- Roles: `buyer` (legacy `user` also gets buyer access), `seller` (must also have `sellerStatus: "approved"` for seller endpoints), `admin`.
- Validation: `validateBody` / `validateQuery` / `validateParams` attach parsed values to `req.validated`, `req.validatedQuery`, `req.validatedParams`; invalid input returns `400 { error: "Validation failed", issues: [{ path, message }] }`.
- Error format: `{ error: "<message>" }` (validation adds `issues`). `HttpError` / BetterAuth `APIError` status codes are preserved; unexpected errors return `500`.
- Pagination responses include `{ pagination: { page, limit, total, pages } }` unless noted.
- Middleware order (`server/src/app.js`): `corsMiddleware` → `mountAuthRoutes` → raw Stripe webhook → `express.json({ limit: "8mb" })` → `/api` router.

## 1. Authentication (BetterAuth)

Mounted at `/api/auth` via `toNodeHandler(auth)` before `express.json()`. Full BetterAuth surface is delegated to the library; the endpoints below are the ones wired into the client and tested.

| Method | Route | Purpose | Auth | Role |
| --- | --- | --- | --- | --- |
| POST | `/api/auth/sign-up/email` | Register buyer or direct seller | Public | None |
| POST | `/api/auth/sign-in/email` | Sign in | Public | None |
| POST | `/api/auth/sign-out` | Invalidate session cookie | Session | Any |
| GET | `/api/auth/get-session` | Current `{ session, user }` or `null` | Optional | None |
| POST | `/api/auth/token` | Obtain a BetterAuth JWT | Session | Any |

`sign-up/email` accepts `name`, `email`, `password`, `accountType` (`"buy"` or `"sell"`), plus `businessName`, `businessDescription`, `nidOrDocument` when `accountType === "sell"`. Password must be ≥6 chars with upper and lower case. `role`, `sellerStatus`, `isBanned` are `input: false` and derived server-side: `sell` → `role: "seller"`, `sellerStatus: "pending"` + one pending `SellerApplication`; anything else → `role: "buyer"`. Duplicate email returns 400/409 (unique `users.email` index).

**Google OAuth (Better Auth social provider):** `POST /api/auth/sign-in/social` initiates the flow (body: `{ "provider": "google", "callbackURL": "/dashboard" }`), redirecting to Google's consent screen. Google redirects back to `GET /api/auth/callback/google` (Better Auth's default `/callback/{provider}` path). Better Auth creates or links the account by email and sets the session cookie. No `GOOGLE_CLIENT_SECRET` is exposed to the frontend.

## 2. Core

| Method | Route | Purpose | Auth | Role |
| --- | --- | --- | --- | --- |
| GET | `/api/health` | Health check → `{ status: "ok", service: "bechedaw-api" }` | Public | None |
| GET | `/api/me` | Current DB profile (password stripped) → `{ user }` | Required | Any |

## 3. Public Catalog

| Method | Route | Purpose | Auth | Role |
| --- | --- | --- | --- | --- |
| GET | `/api/categories` | Active categories sorted by name → `{ categories }` | Public | None |
| GET | `/api/listings` | Browse/search approved + sold listings → `{ listings, pagination }` | Public | None |
| GET | `/api/listings/category/:id` | Active category + its listings → `{ category, listings, pagination }` | Public | None |
| GET | `/api/listings/:id/reviews` | Listing reviews + `listingRating`/`sellerRating` (`{ average, count }`) | Public | None |
| GET | `/api/listings/:id` | Listing detail; increments `views` → `{ listing }` | Public | None |

`GET /api/listings` query (`listingQuerySchema`): `q` (title/description regex, escaped), `categoryId`, `condition` (`new|like-new|used|refurbished`), `location` (regex), `minPrice`, `maxPrice` (`minPrice <= maxPrice`), `sort` (`newest|price_asc|price_desc|views`, default `newest`), `page` (default 1), `limit` (1–50, default 12). Filter is `status: { $in: ["approved", "sold"] }` (no pending/rejected listings). `GET /api/listings/:id/reviews` returns up to 50 recent reviews and 404 if the listing is not approved/sold. `enrichListings` adds `id`, `availabilityStatus` (`available|reserved|sold|pending|rejected|active`), `category`, and `seller`.

## 4. Seller Listings & Images

Router `/api/seller/listings` and `/api/seller/images`: `requireAuth` + `requireApprovedSeller` (`role === "seller"` and `sellerStatus === "approved"`).

| Method | Route | Purpose | Auth | Role |
| --- | --- | --- | --- | --- |
| GET | `/api/seller/listings` | Own listings; `status`, `page`, `limit` → `{ listings, pagination }` | Required | Approved seller |
| POST | `/api/seller/listings` | Create listing (forced `status: "pending"`, `sellerId` from session) → `201 { listing }` | Required | Approved seller |
| GET | `/api/seller/listings/:id` | Own listing detail → `{ listing }` | Required | Approved seller |
| PATCH | `/api/seller/listings/:id` | Partial update of own unreserved listing → `{ listing }` | Required | Approved seller |
| DELETE | `/api/seller/listings/:id` | Delete own unreserved listing → `{ message: "Listing deleted" }` | Required | Approved seller |
| POST | `/api/seller/images` | Upload JPEG/PNG/GIF/WebP (≤5 MB) to ImgBB → `201 { image: { url } }` | Required | Approved seller |

Create/patch body: `title` (3–120), `description` (≤2000, default `""`), `images` (≤10 HTTPS URLs ≤2048 chars without credentials, default `[]`), `price` (>0), `categoryId` (24-hex active category), `condition`, `location` (≤120, default `""`). PATCH requires ≥1 field and checks active `categoryId`. Updates/deletes require `reservedOrderId: null` so a listing with an open checkout cannot be mutated. Image upload body: `{ image: "<base64>", name?: string }` (base64 ≤7,000,000 chars; magic-byte type detection). **Fix status:** an env-key typo (`env.IMGBB_API_KEY` instead of `env.imgbbApiKey`) was corrected in the working tree on 2026-12-23, upstream ImgBB failures return a generic `502 "Image upload failed. Please try again later."`, missing configuration returns `503 "Image uploads are temporarily unavailable."`, returned URLs must be valid HTTPS without credentials, and raw/URL-encoded/JSON-encoded secrets are redacted in server logs. `server/tests/image-upload.test.mjs` (11 tests) covers these paths. Changes remain uncommitted.

## 5. Buyer

Router `/api/buyer`: `requireAuth` + `requireBuyer` (also accepts legacy `role: "user"`). Sellers and admins receive `403`.

| Method | Route | Purpose | Auth | Role |
| --- | --- | --- | --- | --- |
| GET | `/api/buyer/applications/current` | Latest seller application or `null` → `{ application }` | Required | Buyer |
| DELETE | `/api/buyer/applications/current` | Cancel own still-pending application → `{ cancelled, applicationId }` | Required | Buyer |
| POST | `/api/buyer/applications` | Submit seller application → `201 { application }` | Required | Buyer |
| GET | `/api/buyer/orders` | Buyer order history; `status`, `paymentStatus`, `page`, `limit` | Required | Buyer |
| POST | `/api/buyer/orders` | Reserve approved listing + create Stripe Checkout → `201 { order, checkoutUrl }` | Required | Buyer |
| POST | `/api/buyer/orders/:id/cancel` | Expire unpaid Stripe session, release reservation → `{ order }` | Required | Buyer |
| POST | `/api/buyer/orders/:id/checkout` | Resume or recreate unpaid checkout → `{ order, checkoutUrl, alreadyPaid? }` | Required | Buyer |
| DELETE | `/api/buyer/orders/:id/history` | Remove explicitly cancelled checkout order + failed payment → `{ removed: true }` | Required | Buyer |
| GET | `/api/buyer/orders/:id/review` | `{ eligible, review }` for own order | Required | Buyer |
| POST | `/api/buyer/orders/:id/review` | Submit `{ rating: 1..5, comment?: string }` → `201 { review }` | Required | Buyer |
| GET | `/api/buyer/wishlist` | Saved listings → `{ listings }` | Required | Buyer |
| POST | `/api/buyer/wishlist/:id` | Add approved listing to wishlist → `{ added: true }` | Required | Buyer |
| DELETE | `/api/buyer/wishlist/:id` | Remove listing from wishlist → `{ removed: true }` | Required | Buyer |
| GET | `/api/buyer/orders/:id` | Own order details + checkout state → `{ order }` | Required | Buyer |

- `POST /api/buyer/applications` body (`createSellerApplicationSchema`): `businessName` (2–120), `businessDescription` (10–2000), `nidOrDocument` (3–120). One pending application per user (partial unique index); duplicates return `409`. The applicant's role stays `buyer` while pending.
- `POST /api/buyer/orders` body: `{ listingId, shippingAddress }` (address 10–500). Server snapshots listing price/title/image, creates `Order` (`pending`/`unpaid`) + `Payment` (`pending`, `method: "stripe"`), atomically reserves the listing for 35 minutes, and creates a Stripe Checkout session with `metadata.orderId` and `client_reference_id`. Client-supplied amounts are ignored; self-purchase returns `400`.
- Buyer order responses add `listing`, `buyer`, `seller`, plus `dashboardPaymentStatus`, `dashboardOrderStatus`, `canCancelCheckout`, `canContinuePayment` (from `getDashboardCheckoutState`).
- Reviews are allowed only when `order.status === "delivered"` and `order.paymentStatus === "paid"`; one review per order (`unique orderId`).

## 6. Seller Orders

Router `/api/seller/orders`: `requireAuth` + `requireApprovedSeller`. Every query filters by `sellerId` from the session.

| Method | Route | Purpose | Auth | Role |
| --- | --- | --- | --- | --- |
| GET | `/api/seller/orders` | Own listing orders; `status`, `paymentStatus`, `page`, `limit` | Required | Approved seller |
| GET | `/api/seller/orders/:id` | Own order detail → `{ order }` | Required | Approved seller |
| PATCH | `/api/seller/orders/:id/status` | Advance paid order `{ status: "shipped" \| "delivered" }` → `{ order }` | Required | Approved seller |

Transitions are atomic via `findOneAndUpdate`: `confirmed` + `paymentStatus: "paid"` → `shipped`; `shipped` → `delivered`. Invalid transitions return `409`; orders not owned by the seller return `404`.

## 7. Admin

Router `/api/admin`: `requireAuth` + `requireAdmin` applied to every route.

| Method | Route | Purpose | Auth | Role |
| --- | --- | --- | --- | --- |
| GET | `/api/admin/status` | Verify admin access → `{ status: "ok", admin }` | Required | Admin |
| GET | `/api/admin/categories` | Categories; `isActive=true\|false`, `page`, `limit`; includes `listingCount` | Required | Admin |
| POST | `/api/admin/categories` | Create `{ name, description?, image? }` → `201 { category }` | Required | Admin |
| PATCH | `/api/admin/categories/:id` | Partial update of category → `{ category }` | Required | Admin |
| PATCH | `/api/admin/categories/:id/status` | Activate/deactivate `{ isActive: boolean }` → `{ category }` | Required | Admin |
| DELETE | `/api/admin/categories/:id` | Delete unreferenced category → `{ message, category }` | Required | Admin |
| GET | `/api/admin/sellers` | Registered sellers; `status`, `q`, `page`, `limit` → `{ sellers, pagination }` | Required | Admin |
| GET | `/api/admin/users` | Search users; `role`, `q`, `page`, `limit` → `{ users, pagination }` | Required | Admin |
| GET | `/api/admin/users/:id` | Safe user profile → `{ user }` | Required | Admin |
| PATCH | `/api/admin/users/:id/status` | Ban/unban `{ isBanned: boolean }` → `{ user }` | Required | Admin |
| GET | `/api/admin/analytics` | Aggregated totals, paid revenue, top 5 listings/sellers | Required | Admin |
| GET | `/api/admin/applications` | Seller applications; `status`, `q`, `page`, `limit` | Required | Admin |
| GET | `/api/admin/applications/:id` | Application detail → `{ application }` | Required | Admin |
| PATCH | `/api/admin/applications/:id/review` | Review `{ status: "approved" \| "rejected" }` → `{ application }` | Required | Admin |
| GET | `/api/admin/listings` | Listings; `status`, `page`, `limit` → `{ listings, pagination }` | Required | Admin |
| GET | `/api/admin/listings/:id` | Any-status listing detail → `{ listing }` | Required | Admin |
| PATCH | `/api/admin/listings/:id/review` | Review pending listing `{ status: "approved" \| "rejected" }` → `{ listing }` | Required | Admin |

- Duplicate category names return `409`; deleting a category referenced by any listing returns `409`.
- Application review: only `pending` → `approved`/`rejected` (else `409`); records `reviewedBy`/`reviewedAt` and synchronizes the applicant's `role`/`sellerStatus` via the native `users` collection. Approval sets `role: "seller"`, `sellerStatus: "approved"`; rejection sets `sellerStatus: "rejected"` and leaves `role` unchanged.
- `setUserBanned` blocks self-bans and any modification of an `admin` account with `409`; `requireAuth` then blocks banned accounts with `403`.
- `GET /api/admin/analytics` shape: `{ totals: { users, buyers, sellers, listings, soldListings, orders, successfulRevenue, successfulPayments }, topSellingListings: [{ listingId, title, sellerId, sellerName, unitsSold, revenue }], topSellingSellers: [{ sellerId, name, email, unitsSold, revenue }] }`. Revenue counts only `Payment.status === "paid"` whose linked `Order.paymentStatus === "paid"`.

## 8. AI Shopping Assistant

| Method | Route | Purpose | Auth | Role |
| --- | --- | --- | --- | --- |
| POST | `/api/assistant/query` | Natural-language product recommendations grounded in real MongoDB listings → `{ answer, listings, contextCount }` | Public | None |

Request body (`assistantQuerySchema`): `{ "message": "<2..500 characters>" }`; invalid input returns `400 { error: "Validation failed", issues }`.

Response `listings` items contain only verified catalog fields: `id`, `title`, `price`, `currency`, `image`, `url` (`/listings/<id>`), `condition`, `location`, `category`, `sellerName`. Gemini never supplies prices, images, URLs, or listing IDs directly — its returned `listingIds` are filtered against the exact catalog sent from MongoDB (approved, unreserved listings only, max 12 context items, max 5 recommendations), and URLs are stripped from `answer`.

**Rate limiting:** this route alone uses a dependency-free in-memory fixed-window limiter (`middlewares/rate-limit.middleware.js`), keyed by client IP (`trust proxy` → `X-Forwarded-For`). Defaults: **20 requests / 60,000 ms** per IP, configurable via `ASSISTANT_RATE_LIMIT_MAX` and `ASSISTANT_RATE_LIMIT_WINDOW_MS`. Allowed requests receive `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`. Exceeded quota returns `429 { error: "Too many assistant requests. Please wait a moment and try again.", retryAfterSeconds }` with a `Retry-After` header, before Gemini is called. In-memory buckets reset after the window and are per API instance (use a shared store for multi-instance deployments). No other API route is affected.

Errors: `503 "AI shopping assistant is temporarily unavailable."` when `GEMINI_API_KEY` is unset; `502` with the same generic message on Gemini network/HTTP/malformed-response failures. The key is sent from the server in an `x-goog-api-key` header (never in URLs, responses, or logs). With no approved listings in MongoDB, returns `200` with a grounded "no approved listings" answer and `listings: []` without calling Gemini.

## 9. Payments Webhook

| Method | Route | Purpose | Auth | Role |
| --- | --- | --- | --- | --- |
| POST | `/api/payments/webhook` | Stripe Checkout event handler | Stripe signature header | None |

**Total explicit endpoints documented: 54** (5 BetterAuth + 2 core + 5 public catalog + 6 seller listings/images + 14 buyer + 3 seller orders + 17 admin + 1 assistant + 1 webhook).

Registered before `express.json()` with `express.raw({ type: "application/json" })`. Requires `Stripe-Signature` and verifies it against the raw body using `STRIPE_WEBHOOK_SECRET` (`stripe.webhooks.constructEvent`); invalid signature → `400`. Handles `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired`, `checkout.session.async_payment_failed`. Validates session ID, `metadata.orderId`/`client_reference_id`, amount and currency before marking `Order` paid/confirmed and `Payment` paid, and releases reservations on expired/failed events. Repeats are idempotent; unmatched events return `{ received: true, ignored: true }`.
