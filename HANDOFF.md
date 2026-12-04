# FlowFit API Handoff

## Last Session Summary

**Date:** 2026-12-04
**Session focus:** v0.5.1 — subscription income in reports

### ✅ Accomplished
- `ReportsService`: each session linked to a subscription now contributes `subscription.price / totalSessions` (or `/ linked sessions` for DATE_RANGE) instead of its own `price` (which is 0 for subscription sessions). No double counting when a subscription session also has a price.
- Tests: `reports.service.spec.ts` 6 cases + fixed `reports.controller.spec.ts`; `app-updates.service.spec.ts` expects `0.5.1`.
- Bumped API to `0.5.1` with release notes.

### ⚠️ Pending / Known Issues
- Owner's report showed «0 клієнтів» with 64 sessions. `totalClients` counts only participants with `clientId`; not reproduced locally (no prod DB). Check whether sessions store clients as `customName` only.
- Client «Поліна», subscription #13 has price 400 for 4 sessions; the price should be the whole package (1600). Data fix is up to the owner.

### 🚀 Immediate Next Steps
1. Deploy API so the new report math reaches production.

## Previous Session Summary

**Date:** 2026-11-27
**Session focus:** v0.5.0 — Client Archive/Soft-Delete, Flexible Subscription Deletion, Recurring Group Sessions, and Location Default Prices

### ✅ Accomplished
- **Database Schema & Migration:**
  - Added `Client.deletedAt` (`deleted_at`) and `Location.defaultGroupPrice` / `Location.defaultIndividualPrice` (`default_group_price`, `default_individual_price`) in `prisma/schema.prisma`, migration `20261127000000_add_client_soft_delete_and_location_prices`, and `PrismaService.ensureTables()`.
- **Clients Archive, Soft-Delete & Search (`ClientsController`, `ClientsService`, `PortalService`, `SchedulerService`):**
  - Added `GET /clients?search=...&archived=true`, `PUT /clients/:id/archive`, `PUT /clients/:id/restore`, and `DELETE /clients/:id` (soft-delete).
  - Excluded archived/soft-deleted clients from public portal links and Telegram subscription expiration reminders.
- **Flexible Subscription Deletion (`SubscriptionsController`, `SubscriptionsService`):**
  - Added `?deleteUpcomingSessions=true` to `DELETE /subscriptions/:id` to atomically delete future `UPCOMING` sessions and return `deletedSessionIds`.
- **Recurring Group / One-Off Sessions (`SessionsService`, `CreateRecurringSessionsDto`):**
  - Generalized `POST /sessions/recurring` & `/preview` to support `GROUP` & `INDIVIDUAL` sessions without `clientId` or subscription, preserving `participants`, `anonymousParticipantsCount`, and notification settings, plus returning `dayOfWeek` in preview.
- **Location Default Prices (`LocationsService`):**
  - Added validation and persistence for `defaultGroupPrice` and `defaultIndividualPrice`.
- **Release & Verification:**
  - Bumped API to `0.5.0`, added release notes in `app-updates.data.ts`, and verified `npx nest build` (0 errors) and 56/56 unit tests across all 6 touched modules.

### ⚠️ Pending / Known Issues
- Pre-existing boilerplate controller/service specs (7 unrelated scaffolded suites) still fail due to missing mocked providers in Nest test modules.

### 🚀 Immediate Next Steps
1. Deploy API to Vercel so the new Prisma migration and `ensureTables()` columns apply in production.
