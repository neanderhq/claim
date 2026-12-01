# Service and data disclosure

This note describes the current Claim implementation and the configuration an
operator must provide. It is not a substitute for reviewing the selected
provider's current terms before production use.

## Receipt extraction

Receipt text extraction runs in the application using Tesseract.js 7 and its
English language data. Tesseract.js is licensed under Apache-2.0. The installed
`@tesseract.js-data/eng` package metadata declares MIT; the bundled trained-data
file has no separate licence notice in this checkout. Confirm the trained-data
licence, provenance and redistribution terms with the client before production.
OCR runs in-app; receipt images and PDFs are not sent to a separate OCR provider.
Extracted values are suggestions and remain editable by the user.

## Email and scheduled work

Neander supplies a tenant-scoped Firebase identity service, an SES sender and
an EventBridge Scheduler group with a Claim callback. Claim keeps company
membership and authorization in PostgreSQL. Email delivery enters the
transactional outbox. SES acceptance records the provider message ID
separately from inbox delivery.

The schedule wakes the runtime once a minute for reminder, delivery and OCR
batches. An authorized user can run a longer extraction when a receipt needs
more time. Claim retains the original receipt and manual entry through each
extraction outcome.

## Storage and limits

PostgreSQL stores original receipt bytes in a `bytea` column, with the size,
SHA-256 digest, MIME type and receipt metadata. A receipt must be between 1 byte
and 10 MB (10,000,000 bytes). PostgreSQL also stores generated finance export
bytes. The operator must agree retention, backup, restore, access and deletion
policies with the client and configure database backups accordingly.

## Fees and client agreement

No application fees are planned. Hosting, PostgreSQL, Firebase, SES and any future
third-party services may have charges set by their providers; the deployment
plan and any chargeable services require client agreement before activation.
The client should also approve the hosting region, receipt and report retention,
backup and deletion policy, verified email sender domain, provider terms, and
who can access production data. No external provider account is configured or
included by this source checkout. The deployment target is Neander hosting. No
paid Neander plan/domain is included or planned without the client's written
agreement. Confirm the selected hosting plan, region, capacity and any platform
charges before production use.
