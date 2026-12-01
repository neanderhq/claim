# Limitations and evidence

Claim's delivered source was accepted under the agreed delivery threshold; this does not certify every original acceptance row or physical device.

- Receipts and OCR run locally. Extraction produces suggestions and may be uncertain; users retain original bytes and can enter or correct amounts manually.
- Receipts support JPEG, PNG and non-interactive PDF, up to 10 MB, 20 megapixels and 50 PDF pages. OCR runs in a finite child process. These bounds are intentional.
- Reliable background OCR, reminders and mail need an always-on worker or authenticated external calls to `POST /api/jobs/tick`. In-process work stops while a scale-to-zero service sleeps. The template does not provision an external scheduler.
- Claim uses the Neander-provisioned SES sender. A provider acceptance receipt records submission to SES. `.test` addresses are excluded. Claim retries explicit throttles and holds ambiguous sends for reconciliation because SES does not provide a resend idempotency key.
- Scheduled receipts that exceed the callback budget require an authorized foreground retry or manual entry. Existing company users retain their profile and records and sign in once to bind their password to managed identity.
- Finance export preserves immutable CSV/PDF evidence; it is not a payment processor or proof of reimbursement.
- Delivered review retained transient status/error feedback and incomplete live/physical-phone evidence. Template browser checks cover their actual tested viewports, not physical-device certification.
- The original delivery's receipt-original evidence was incomplete. This repository uses newly generated fictional receipt fixtures; no delivery accounts or real expense receipts are reused.

Template registration stores reusable images, source references and gallery metadata. It does not host one shared live app; a user's own project follows normal Publish and republish.
