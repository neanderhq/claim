# Limitations and evidence

Claim's delivered source was accepted under the agreed delivery threshold; this does not certify every original acceptance row or physical device.

- Receipts and OCR run locally. Extraction produces suggestions and may be uncertain; users retain original bytes and can enter or correct amounts manually.
- Receipts support JPEG, PNG and non-interactive PDF, up to 10 MB, 20 megapixels and 50 PDF pages. OCR runs in a finite child process. These bounds are intentional.
- Claim uses Neander-managed EventBridge Scheduler to trigger bounded OCR, reminder and email batches.
- Claim queues transactional email through Neander's managed email binding and tracks SES acceptance separately from inbox delivery. If an API response is lost, Claim can retry the same job with its original key and payload. Neander can make one more SES submission after an ambiguous provider response, which can produce two copies. Historical direct-provider uncertainty requires manual reconciliation. Claim excludes `.test` addresses from delivery.
- Scheduled receipt extraction has a 19-second budget. A longer scan preserves the original and entered values, then needs an authorized foreground retry with the full 60-second budget or manual entry. Further scheduled ticks leave the timed-out scan available for foreground retry.
- Existing company users retain their profile and records and sign in once to bind their password to managed identity.
- Finance export preserves immutable CSV/PDF evidence; it is not a payment processor or proof of reimbursement.
- Delivered review retained transient status/error feedback and incomplete live/physical-phone evidence. Template browser checks cover their actual tested viewports, not physical-device certification.
- The original delivery's receipt-original evidence was incomplete. This repository uses newly generated fictional receipt fixtures; no delivery accounts or real expense receipts are reused.

Template registration stores reusable images, source references and gallery metadata. It does not host one shared live app; a user's own project follows normal Publish and republish.
