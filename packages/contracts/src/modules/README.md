# Module contracts (Developer B)

Developer B owns the contracts in this folder: one sub-folder per module
(`media/`, `website/`, `domains/`, `forms/`, `blog/`, `whatsapp/`, `email/`, `automation/`,
`social/`, module dashboards). Developer A reviews changes that use shared services.

Shared contracts (auth, businesses, Brain, AI, contacts, approvals, activity, notifications,
task registry, vault, events, Meta) live in `../shared/` and are owned by Developer A.

Every contract uses the one API format in `../shared/api.ts`: errors are
`{ error: { code, message, details?, requestId } }`, lists are `{ data, nextCursor }`, and a single
item is the object itself. Error codes are `ERROR_CODES` in `../shared/api.ts`.
