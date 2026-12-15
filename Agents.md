# Aster v2 MVP maintainer instructions

Reference specifications: [aster_architecture_by_claude.md](aster_architecture_by_claude.md), [aster_schema_by_claude.md](aster_schema_by_claude.md), and [ER_diagram_by_claude.md](ER_diagram_by_claude.md).

## Product rules
- Customer-owned inventory is grouped. Store the combined group weight (`job.net_weight_kg`) once. Never add a weight column to `job_component`.
- Preserve component identities and piece counts through processing, certification, and return.
- Packaging type and container count (`job_package.container_count`, `returned_count`) are separate from component quantity.
- A furnace load (`furnace_batch`) may contain multiple customers. Preserve every `batch_allocation` row.
- Quality must pass (`qc_status = 'PASSED'`) before `DISPATCHED`. The server computes `within_spec` and inspection `result`—never trust client pass/fail. Enforce permitted weight variance on both the server and DB `CHECK` constraint.
- A test certificate (ERPMET formats) covers every component explicitly listed in its group (`certificate_component`). Individual part serial numbers, when required, are entered manually in `remarks`.
- Never infer individual part weights from a combined measurement.
- Support two inward channels (`PRIMARY` and `SECONDARY`) on a single job core:
  - `PRIMARY`: regular account customers, challan/credit terms, `REGULAR`, `FREE_TRIAL`, `REWORK`, and `DELAYED_CHALLAN` inward kinds.
  - `SECONDARY`: walk-in / quick-turnaround jobs; pickup requires verification (OTP/token scan) and zero unpaid balance.
- Cancellation and regeneration of Delivery Challans and Sales Invoices with the same document number and original date (`regeneration_of_id`) requires explicit authorization, a `cancel_reason`, and an `audit_log` entry.
- Unprocessed material returns (`RETURN_UNPROCESSED`) and standalone tray returns (`TRAY_RETURN`) are distinct from `DISPATCHED` and `RETURNED_NC`, never issue a certificate, and feed the dedicated return reports.
- Cash payments require an open `cash_session`. UPI UTRs can only be used once. Customer payments, advances, part payments, and TDS deductions (`tds_minor`) are tracked via `payment` and `payment_allocation`.

## Architecture & Security
- **Stack:** TypeScript modular monolith (Fastify 5, Zod, Drizzle ORM, pg-boss, React 19 + Vite + Tailwind + shadcn/ui PWA) on PostgreSQL 18 and `StorageAdapter` (local filesystem on-prem, S3-compatible in SaaS).
- **Deployment:** One codebase and container image for both `DEPLOYMENT_MODE=saas` and `DEPLOYMENT_MODE=onprem`.
- **Module boundaries:** Modules (`identity`, `tenancy`, `masters`, `inward`, `production`, `quality`, `dispatch`, `billing`, `payments`, `notifications`, `documents`, `files`, `reporting`) may only import another module's public `service.ts` or `events.ts`—never its `repo/` or tables. Cross-module side effects use the `domain_event` outbox.
- **Plugins:** Payment (`UPI_DIRECT`, gateways, `STRIPE`), messaging (`META_WHATSAPP`, `GUPSHUP`, `MSG91_SMS`, `SMTP`), storage (`FS`, `S3`), and accounting (`TALLY_XML`) sit behind interfaces in `@aster/core`.
- **Tenant isolation:** Enforced in 3 layers—server session context (`set_config('app.tenant_id', ..., true)`), PostgreSQL RLS (`aster_app` has `NOBYPASSRLS`), and composite `(tenant_id, ...)` foreign keys.
- **Auth & Audit:** Server-side `__Host-` sessions (SHA-256 hashed), password + TOTP MFA for admin/accounts, OTP for customer portal, role-based permissions + step-up auth for sensitive actions, and hash-chained `audit_log`.
- **Concurrency & Idempotency:** Use `version` compare-and-swap (409 on conflict) and `Idempotency-Key` on mutating endpoints.
- **Files:** Strip EXIF metadata on upload, validate content type/size, and check tenant + entity ownership before serving.
- **Secrets:** Never commit `.env`, integration secrets, customer reference documents, or runtime files to source control.

## Phase 2 extension provisions (preserve these hooks)
- Keep `inward.sales_order_id` and `job.sales_order_line_id` nullable `uuid` hooks intact for future **Sales Order Management**.
- Keep `TALLY_XML` exporter and `tax_rate` / `audit_log` clean for future **Purchase Management** (`purchase` module).

## Change workflow
Whenever a change affects the data model, update [aster_schema_by_claude.md](aster_schema_by_claude.md) and [ER_diagram_by_claude.md](ER_diagram_by_claude.md) in the same change. Keep entities, fields, relationships, cardinalities, and RLS/grants aligned with the code.

1. Read the requested change and relevant module/schema files.
2. State acceptance criteria and identify impacted modules/workflows.
3. Make a bounded change in an isolated branch.
4. Run TypeScript checks, build, and regression tests (against real Postgres via Testcontainers).
5. Inspect desktop and mobile/tablet layouts for UI changes.
6. Present the diff, validation results, and remaining limits.

## Checks
- `pnpm typecheck` (`tsc --noEmit`)
- `pnpm lint` (including module-boundary rules)
- `pnpm build`
- `pnpm test` (Vitest + Testcontainers covering RLS isolation, Primary/Secondary inward, shared batches, QC pass/fail, dispatch weight tolerance, duplicate dispatch/DC/UTR guards, same-number DC/Invoice regeneration, TDS/part-payment allocations, optimistic concurrency `409`, and auth/permission checks).
- `pnpm test:e2e` (Playwright desktop and phone/tablet viewports).

## Current MVP scope & limits
- **In MVP:** Full-group dispatch, HV/HRC/case-depth QC checks, ERPMET test certificate PDFs, `PRIMARY` & `SECONDARY` inward, `UPI_DIRECT` + `cash_session` + TDS/part-payment allocations, WhatsApp/Email alerts & overdue follow-up, Tally XML export, same-number DC/Invoice regeneration, and unprocessed/tray return reports.
- **Deferred to Phase 2 / 3:** Sales Order Management, Purchase Management, QR pre-inward, automated gateway UPI webhooks, customer OTP portal, Stripe/multi-currency, passkeys/tablet PINs, e-invoice IRN, and partial dispatch.
- **Out of scope:** Digital PDF signatures (DSC/eSign) and full general-ledger accounting (handled via Tally XML export).
