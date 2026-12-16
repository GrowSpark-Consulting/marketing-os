# Contract request: Approvals, Notifications, and Activity Log

From: Developer B (web) · To: Developer A (contracts and API) · Status: **open**, 16 Dec 2026

The Week 1 Frontend Plan (day 6) needs:

- Approvals inbox
- Notification bell & notification panel
- Activity log

`packages/contracts/src/shared/` currently has no schemas for Approvals, Notifications, or Activity. Until these contracts are merged, the web app implements only callback-driven presentation components (`apps/web/src/components/approvals/`, `apps/web/src/components/notifications/`, `apps/web/src/components/activity/`) and defers API bindings (`apps/web/src/lib/api/endpoints.ts`), shell wiring, and MSW handlers.

**Nothing below is a committed API shape.** Every question is **pending Dev A confirmation**.

---

## 1. Approvals Inbox

1. **Endpoint paths & HTTP methods:** What are the exact routes for listing approvals, viewing an approval detail (if separate), approving, and rejecting (e.g. `GET /api/v1/businesses/{businessId}/approvals`, `POST .../approvals/{approvalId}/approve`, `POST .../approvals/{approvalId}/reject`)? — _Pending Dev A confirmation_
2. **Request & response structures:** What are the exact Zod schemas for an approval item (ID, status, title/summary, detail payload, requestedBy, createdAt, decidedAt, decidedBy, note) and list response (`{ data, nextCursor }`)? — _Pending Dev A confirmation_
3. **Approval statuses & lifecycle:** What is the exact status enum (e.g. pending, approved, rejected, expired, cancelled)? — _Pending Dev A confirmation_
4. **Reject note requirement:** Is a rejection note required, optional, or conditionally required, and what are its min/max length constraints? Does approve also accept an optional note? — _Pending Dev A confirmation_
5. **Pagination & filtering:** Does the list endpoint support cursor pagination (`cursor`, `limit`) and/or status filtering (`?status=...`), and does the server return pending items first by default? — _Pending Dev A confirmation_
6. **Idempotency requirements:** Is `Idempotency-Key` required or accepted on approve and reject mutations, and how does replay behave on double-click / network retry? — _Pending Dev A confirmation_
7. **Permissions & tenant context:** Which roles (`Owner`, `Admin`, `Editor`, `Viewer`) can view approvals vs approve/reject, and does unauthorized business access return `404 NOT_FOUND` (rule 4)? — _Pending Dev A confirmation_
8. **Error codes & details:** Which error codes (`VALIDATION_ERROR`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT` for already-decided items, `RATE_LIMITED`, `SERVICE_UNAVAILABLE`) can be returned and what `details` do they carry? — _Pending Dev A confirmation_

---

## 2. Notifications

9. **Endpoint paths & HTTP methods:** What are the exact routes for listing notifications, getting unread count (if separate), and marking one or all notifications as read? — _Pending Dev A confirmation_
10. **Unread count delivery:** Is `unreadCount` returned alongside the notification list response, or from a dedicated endpoint? — _Pending Dev A confirmation_
11. **Response structure & notification types:** What is the exact notification schema (ID, title, body/summary, read/unread state or `readAt`, `createdAt`, resource type/ID or link target)? What notification types exist? — _Pending Dev A confirmation_
12. **Mark-as-read support & idempotency:** Does the API support marking individual notifications as read, "mark all as read", or both? Is `Idempotency-Key` used on mark-as-read mutations? — _Pending Dev A confirmation_
13. **Pagination & filtering:** Does listing support `cursor`/`limit` or unread-only filtering? — _Pending Dev A confirmation_
14. **Permissions, tenant context & error codes:** Are notifications scoped to `(userId, businessId)` or user-wide, and what error codes apply (including deleted/unavailable target resources)? — _Pending Dev A confirmation_

---

## 3. Activity Log

15. **Endpoint path & HTTP method:** What is the exact route for listing business activity (e.g. `GET /api/v1/businesses/{businessId}/activity`)? — _Pending Dev A confirmation_
16. **Activity entry schema:** What fields are returned per entry (ID, actor `{ type, id, name/label }`, action, target/resource `{ type, id, label }`, reason for AI actions per rule 18, `createdAt`, metadata)? — _Pending Dev A confirmation_
17. **Supported filters:** Which filter query parameters are supported (e.g. actor type, action, resource type, date range `from`/`to`)? — _Pending Dev A confirmation_
18. **Pagination format:** Does it use standard cursor pagination (`{ data, nextCursor }`, `cursor`, `limit`)? — _Pending Dev A confirmation_
19. **Timestamp & timezone rules:** Are `createdAt` timestamps ISO 8601 UTC formatted in the business's timezone on the client (CLAUDE.md rule 15), and how are date-range filters interpreted? — _Pending Dev A confirmation_
20. **Permissions & error codes:** Which roles can view the activity log, and what error codes apply (`NOT_FOUND` for other businesses, `FORBIDDEN`, `VALIDATION_ERROR`, `SERVICE_UNAVAILABLE`)? — _Pending Dev A confirmation_

---

## What the web app will do once these contracts land

- Add the official endpoints and Zod schemas to `apps/web/src/lib/api/endpoints.ts`.
- Add MSW handlers in `apps/web/src/mocks/` validated against the official schemas.
- Wire `/b/{businessId}/approvals`, `/b/{businessId}/activity`, and the shell `NotificationBell` in `BusinessFrame` (`topBarEnd`) and `navigation.ts`.
