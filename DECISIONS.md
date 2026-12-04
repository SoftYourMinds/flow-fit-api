# Architectural and Design Decisions (API)

This document tracks important architectural, design, and business logic decisions made during the development of the FlowFit backend API.

## 2026-12-04: Subscription Income in Reports as a Per-Session Share
- **Decision:** In `ReportsService`, a session linked to a priced subscription contributes `subscription.price / totalSessions`; for subscriptions without a session limit (DATE_RANGE), the price is divided by the number of sessions linked to it. Otherwise the session's own `price` is used.
- **Rationale:** Subscription sessions are created with `price: 0` (money lives on `ClientSubscription.price`, the whole-package price), so reports summed 0 for them and income was understated. Spreading the package over its sessions keeps period reports correct (only sessions inside the period count) and avoids double counting.
- **Implementation:** `reports.service.ts` (`getSessionIncome`, `countSessionsOfOpenEndedSubscriptions`), tests in `reports.service.spec.ts`.

## 2026-11-27: Two-Tier Client Archiving & Soft-Delete (`isActive` + `deletedAt`)
- **Decision:** Replaced hard-deletion of `Client` records with a two-tier lifecycle: **Archive** (`isActive: false, deletedAt: null`, visible and restorable in the Archive folder) and **Soft-Delete** (`isActive: false, deletedAt: Date`, completely hidden from UI and public portal).
- **Rationale:** `ReportsService` computes unique `totalClients` from `SessionParticipant.clientId`. Physically deleting a `Client` triggers `onDelete: SetNull` on `SessionParticipant` and `onDelete: Cascade` on `ClientSubscription`, which corrupts historical client counts and wipes subscription history. Soft-deletion preserves 100% reporting integrity while cleanly hiding deleted profiles from all trainer views, public portals, and `SchedulerService` expiration reminders.
- **Implementation:**
  - `prisma/schema.prisma`, migration `20261127000000_add_client_soft_delete_and_location_prices`, `PrismaService.ensureTables()`: added `deleted_at`.
  - `ClientsController` / `ClientsService`: added `PUT /clients/:id/archive`, `PUT /clients/:id/restore`, soft-delete on `DELETE /clients/:id`, and `search`/`archived` filtering on `GET /clients`.
  - `PortalService` & `SchedulerService`: guarded queries with `isActive: true` and `deletedAt: null`.

## 2026-11-27: Location Default Prices (`defaultGroupPrice` / `defaultIndividualPrice`)
- **Decision:** Added optional `defaultGroupPrice` and `defaultIndividualPrice` columns to `Location` instead of introducing a separate pricing rules table.
- **Rationale:** Trainers typically have one standard rate per studio for group workouts and one for individual sessions. Keeping two nullable floats directly on `Location` keeps schema, API, and client auto-fill simple while still allowing manual per-session overrides.
- **Implementation:** `prisma/schema.prisma`, `LocationsService.normalizeOptionalPrice()`, and `LocationsService` client helper `resolveDefaultPrice()`.

## 2026-11-14: Transactional Time-Slot Validation to Prevent Duplicate Sessions
- **Decision:** Wrapped `validateTimeSlot` and `workoutSession.create` inside a `Prisma.TransactionIsolationLevel.Serializable` transaction in `SessionsService.create()`, moved `filterNonConflictingSlots` inside `$transaction` for recurring creation, and deduplicated cold-start bootstrap in `api/serverless.ts` via a shared `bootstrapPromise`.
- **Rationale:** Without a transaction, two concurrent `POST /sessions` requests (e.g., triggered by a mobile double-tap or network retry) could both execute `validateTimeSlot` (`findFirst`) before either `INSERT` committed, resulting in two duplicate `WorkoutSession` records for the same trainer and time slot.
- **Implementation:**
  - `src/sessions/sessions.service.ts`: Executed `validateTimeSlot` + `create` in a `Serializable` transaction and converted `P2034` write conflicts to `ConflictException`.
  - `src/subscriptions/subscriptions.service.ts`: Moved `validateNoOverlappingActiveSubscription` and `filterNonConflictingSlots` inside the `$transaction` block of `createWithRecurring`.
  - `api/serverless.ts`: Cached `bootstrapPromise` during cold-start initialization.

## 2026-11-11: Defensive `reminderMode` String Coercion in Sessions Service & DTO
- **Decision:** Normalized `reminderMode` to string inside `SessionsService` (`normalizeReminderMode`) and added `@Transform` in `CreateSessionDto`, rather than enabling `ValidationPipe({ whitelist: true })` in `api/serverless.ts`.
- **Rationale:** Vercel runtime logs revealed `POST /sessions` and `PUT /sessions/:id` threw 500 errors (`Argument reminderMode: Expected String, provided Int`) when clients sent numeric offsets (`60`, `120`) because `api/serverless.ts` omits `ValidationPipe`. Enabling `ValidationPipe({ whitelist: true })` globally in `api/serverless.ts` would break `AuthController` (`LoginDto` lacks `class-validator` decorators) and raw Prisma-typed controllers, so defensive coercion in `SessionsService` + DTO `@Transform` handles both local (`main.ts`) and serverless (`api/serverless.ts`) runtimes safely, including cached older PWA clients.
- **Implementation:**
  - `src/sessions/sessions.service.ts`: Added `normalizeReminderMode()` used by `create()` and `update()`, and reset `reminderSentAt` when `reminderMode` changes.
  - `src/sessions/dto/create-session.dto.ts`: Added `@Transform` to safely stringify `number | string` values.

## 2026-11-11: Vercel Serverless Compatibility (Prisma Binary Targets & CommonJS `web-push`)
- **Decision:** Pinned `web-push` to `^3.6.7` (CommonJS), added explicit `binaryTargets = ["native", "rhel-openssl-1.0.x", "rhel-openssl-3.0.x"]` in `prisma/schema.prisma`, and awaited Express response finish in `api/serverless.ts`.
- **Rationale:** `web-push@4.0.0` converted to pure ESM (`"type": "module"`), throwing `ERR_REQUIRE_ESM` when compiled to CommonJS or invoked in Node 18/20 serverless environments on Vercel. Furthermore, Prisma requires explicit RHEL binary targets when bundled by `@vercel/node` (`@vercel/ncc`), and async serverless handlers must await the HTTP `finish`/`close` lifecycle event before returning so Vercel does not freeze the execution context mid-request.
- **Implementation:**
  - `package.json`: `"web-push": "^3.6.7"`.
  - `prisma/schema.prisma`: added `binaryTargets`.
  - `api/serverless.ts`: wrapped `server(req, res)` in a `Promise` tied to `res.on('finish')` and `res.on('close')`.

## 2026-11-11: Web Push & Dual-Channel Critical Notifications Architecture
- **Decision:** Implemented Web Push notifications (via `web-push` and VAPID keys) combined with an optional `isCritical` flag that dual-dispatches urgent workout reminders to Telegram.
- **Rationale:** PWA applications running on mobile or desktop browsers cannot rely on native device timers (`@capacitor/local-notifications`). Background push delivery requires server-side orchestration via Service Workers. For standard workouts, trainers receive native Web Push; for critical workouts (`isCritical = true`), reminders are additionally pushed to Telegram for guaranteed delivery.
- **Implementation:**
  - `WorkoutSession`: Added `enable_notification`, `reminder_mode`, `is_critical`, and `reminder_sent_at` columns.
  - `PushSubscription`: Created table to manage browser push endpoints, auth, and p256dh keys tied to users with cascade deletion.
  - `NotificationsModule` & `WebPushService`: Provides `/notifications/vapid-key`, `/notifications/subscribe`, `/notifications/unsubscribe`, and `/notifications/test`.
  - `SchedulerService.sendWorkoutReminders()`: Checks upcoming sessions with reminders enabled, calculates target notification times, dispatches Web Push and optional Telegram alerts, and records `reminder_sent_at`.

## 2026-07-16: Telegram Bot Deep-Linking & Webhook Resilience
- **Decision:** Bot connection logic in `TelegramService.startCommand` handles both `ctx.startPayload` and text splitting, and proactively checks for existing `tgChatId` links before validating deep-link tokens.
- **Rationale:** Webhooks and polling often process the `/start` command twice due to latency or network retries. By checking if the user is already connected first, we prevent false-positive "Invalid Token" errors and improve UX for users clicking the bot link multiple times.

## 2026-07-16: Background Scheduler vs BullMQ
- **Decision:** Implemented background tasks (session status updates) using `@nestjs/schedule` rather than introducing Redis and BullMQ.
- **Rationale:** For the MVP, the tasks are extremely lightweight (atomic database `updateMany` queries) and do not block the event loop. Avoiding Redis keeps local development simple and reduces production infrastructure costs. Since PostgreSQL handles the atomicity of the `updateMany` query, it is perfectly safe to run this cron job even if we horizontally scale the backend in the future.
- **Implementation:** Added `SchedulerModule` with a minute-by-minute `@Cron` job to transition session statuses (`UPCOMING` -> `ACTIVE` -> `COMPLETED`).

## 2026-07-15: Training Pricing and Payment Tracking
- **Decision:** Dropped `isPaid` boolean tracking on `SessionParticipant` and replaced `pricePerPerson` with `price` on `WorkoutSession`.
- **Rationale:** The business model shifted from tracking individual client payments for a session to tracking the total expected revenue for the session as a whole.
- **Implementation:** 
  - Prisma schema updated to reflect `price` (Float) on the session level.
  - Reports service modified to calculate income based strictly on `session.price` for `COMPLETED` sessions, rather than aggregating per-participant prices.

## 2026-07-15: Client Notes Editing
- **Decision:** Added backend support for editing client notes.
- **Rationale:** Trainers needed the ability to append or modify notes over time without deleting and recreating a client record.
- **Implementation:** Added `updateNote` endpoint and service method to `ClientsService` allowing partial updates to the `note` field.
