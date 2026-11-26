# FlowFit Memory

## Current State
- API version is `v0.5.0`.
- Release notes endpoint (`/app-updates` and `/app-updates/latest`) serves changelog including `v0.5.0` (client archive/soft-delete, flexible subscription deletion, recurring group/single sessions without subscription, location default prices), `v0.4.5`, `v0.4.4`, `v0.4.3`, `v0.4.2`, `v0.4.1`, and `v0.4.0`.
- `Client` supports two-tier lifecycle: Archive (`isActive: false, deletedAt: null`) and Soft-Delete (`isActive: false, deletedAt: Date`) preserving financial reports and workout history.
- `Location` supports optional `defaultGroupPrice` and `defaultIndividualPrice` for automatic session price pre-fill.
- Web Push & Dual-Channel Notifications (PWA Web Push + Telegram for critical workouts) fully implemented.
- Database contains `push_subscriptions` table and `WorkoutSession` notification columns (`enable_notification`, `reminder_mode`, `is_critical`, `reminder_sent_at`).
- Release notes endpoint (`/app-updates` and `/app-updates/latest`) serves changelog including `v0.3.0`.
- UI/UX modernization is fully implemented on the client-side with Nude & Terracotta theme (#C88A72).
- API includes `updateNote` method in `ClientsService` for client note edits.
- Scheduler supports Day, Week, and Month views.
- Payment tracking (`isPaid`) has been removed entirely; `price` represents the total session cost.
- API is prepared for remote access via devtunnels endpoint (`https://2p7hpg02-4000.euw.devtunnels.ms`).
- API is configured for serverless deployment on Vercel (`api/serverless.ts`), with file logging disabled in production environments.

## Recent Changes
- Released `v0.5.0` — Client Archive & Soft-Delete, Flexible Subscription Deletion, Recurring Group/Single Sessions, and Location Default Prices:
  - Added `deletedAt` to `Client` and `defaultGroupPrice`/`defaultIndividualPrice` to `Location` in `prisma/schema.prisma`, Prisma migration `20261127000000_add_client_soft_delete_and_location_prices`, and `PrismaService.ensureTables()`.
  - Updated `ClientsController` & `ClientsService`: added `?search` & `?archived=true` filtering on `GET /clients`, `PUT /clients/:id/archive`, `PUT /clients/:id/restore`, and soft-delete on `DELETE /clients/:id` (`isActive: false, deletedAt: new Date()`).
  - Updated `PortalService` and `SchedulerService.checkSubscriptionExpirations()` to exclude archived/soft-deleted clients (`isActive: true, deletedAt: null`).
  - Updated `SubscriptionsController` & `SubscriptionsService.remove()` to support `?deleteUpcomingSessions=true`, deleting only future `UPCOMING` sessions inside a transaction and returning `deletedSessionIds`.
  - Updated `LocationsService` to validate and persist `defaultGroupPrice` and `defaultIndividualPrice`.
  - Extended `CreateRecurringSessionsDto` & `SessionsService.createRecurringSessions()` to support `GROUP` and `INDIVIDUAL` sessions without subscription or `clientId` (including `participants`, `anonymousParticipantsCount`, and notification settings) and added `dayOfWeek` to `previewRecurringSessions()`.
  - Added unit tests across `clients.service.spec.ts`, `locations.service.spec.ts`, `sessions.service.spec.ts`, `subscriptions.service.spec.ts`, and updated `app-updates.service.spec.ts` to `0.5.0`.
- Prevented duplicate workout session creation under concurrent requests or mobile double-taps:
  - Wrapped `validateTimeSlot` and `workoutSession.create` inside a `Serializable` Prisma transaction (`SessionsService.create()`) and mapped `P2034` serialization conflicts to `ConflictException`.
  - Moved `filterNonConflictingSlots` inside the Prisma transaction in `SessionsService.createRecurringSessions()` and `SubscriptionsService.createWithRecurring()`.
  - Guarded cold-start Express initialization in `api/serverless.ts` with a shared `bootstrapPromise`.
- Fixed 500 Internal Server Error on `POST /sessions` and `PUT /sessions/:id` when `reminderMode` was sent as an integer (e.g., `60`, `120`) without `ValidationPipe` in Vercel serverless runtime:
  - Added `normalizeReminderMode()` in `SessionsService` (`create()` & `update()`) to safely coerce numeric/string values to string and reset `reminderSentAt` when `reminderMode` changes.
  - Added `@Transform` in `CreateSessionDto` to coerce numeric/string `reminderMode` values before `@IsString()` validation.
  - Added unit tests in `sessions.service.spec.ts` and bumped API version to `v0.4.1` with release notes in `app-updates.data.ts`.
- Implemented Web Push and Dual-Channel Notification System for PWA:
  - Added `enable_notification`, `reminder_mode`, `is_critical`, and `reminder_sent_at` to `WorkoutSession` in Prisma schema.
  - Added `PushSubscription` model for storing user web push browser credentials.
  - Added Prisma migration `20261111123000_add_notifications_and_critical_flag`.
  - Added `NotificationsModule` and `WebPushService` using `web-push@3.6.7` (CommonJS compatible) with VAPID keys.
  - Added `NotificationsController` with endpoints `/notifications/vapid-key`, `/notifications/subscribe`, `/notifications/unsubscribe`, `/notifications/test`.
  - Updated `SchedulerService` with `sendWorkoutReminders()`: dispatches Web Push notifications and duplicates to Telegram when `isCritical` is true.
  - Updated `CreateSessionDto` and `UpdateSessionDto` and `SessionsService` to persist notification settings.
- Fixed Vercel Serverless `FUNCTION_INVOCATION_FAILED` (500):
  - Downgraded `web-push` from `4.0.0` (ESM-only) to `3.6.7` (CommonJS) to eliminate `ERR_REQUIRE_ESM` in Vercel runtime.
  - Added `binaryTargets = ["native", "rhel-openssl-1.0.x", "rhel-openssl-3.0.x"]` in `prisma/schema.prisma`.
  - Wrapped Express invocation in a response-finishing `Promise` inside `api/serverless.ts`.
  - Split `ensureTables()` statements in `PrismaService` into single DDL queries.
- Updated API version to `v0.3.0` and populated `app-updates.data.ts` with release notes for the new theming engine (presets, custom color builder, dark background tones).
- Fixed TS1272 isolatedModules type import for `AppReleaseUpdate` in `app-updates.controller.ts`.
- Added `workoutTypes` string array field to `WorkoutSession` via Prisma migration to support filtering and categorizing workouts (e.g. stretching, yoga).
- Updated `reports.controller.ts` and `reports.service.ts` to support filtering session statistics by `workoutTypes`.
- Fixed `sessions.service.ts` to actively save `workoutTypes` when creating or duplicating sessions.
- Integrated Telegram Bot for Trainers via `nestjs-telegraf`, allowing users to link their FlowFit account and receive notifications.
- Fixed Telegram Bot webhook/polling `/start` connection logic to handle double-requests and already-connected users gracefully.
- Resolved Node deprecation warnings (`DEP0169`) by migrating `url.parse()` usage to the modern WHATWG `URL` API.
- Implemented `SchedulerModule` and `SchedulerService` using `@nestjs/schedule` to run background minute-by-minute status updates for `WorkoutSession` (`UPCOMING` -> `ACTIVE` -> `COMPLETED`).
- Documented the architectural decision in `DECISIONS.md` to stick with `@nestjs/schedule` over BullMQ/Redis for MVP.
- Configured NestJS backend for Vercel Serverless Functions (`api/serverless.ts`).
- Updated `logger.config.ts` to disable file logging in production to prevent `EROFS` errors on Vercel's read-only file system.
- Added `prisma generate` to `postinstall` script in `package.json` to ensure Prisma Client is generated during Vercel builds.
- Removed `isPaid` field from `SessionParticipant` schema.
- Renamed `pricePerPerson` to `price` in `WorkoutSession` schema.
- Updated `reports.service.ts` to calculate total income based on `session.price`.
- Added `updateNote` method in `ClientsService` (API).
- Updated `environment.ts` to use devtunnel URL.
- Class-based `.dark` theme configured in `variables.scss` and `global.scss`.
- Updated `ClientsService.findOne` to include `session: { include: { location: true } }` so the client profile history has location info.

## Known Issues
- None. Build completes successfully.
