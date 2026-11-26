# Performance notes

## Company backup and restore

Local acceptance run with three distinct 9.9 MB JPEG receipts: the serialized
backup was 40,646,010 bytes, backup took 521 ms, and backup plus restore took
1,466 ms. Receipt bytes were stored once per receipt in the backup. This is one
synthetic local run, not a production capacity guarantee; the backup remains
limited to 64 MB.

## Batch G synthetic company

The fresh-database integration test seeded one isolated company with exactly 200
active people and 200 synthetic reports, plus a second isolated company. The
report set covers draft, submitted, manager review, finance review, changes
requested, approved, exported and archived states; 175 submitted reports have
revision/audit history, with a representative comment. An administrator read
all 200 reports in eight pages of 25; concurrent manager and finance sessions
read their own pending approval queues. Three page requests (pages 1, 2 and 8)
took 19.1 ms in this local route/database run. This is a single synthetic run,
not a production capacity guarantee or a browser/network timing.

The same fresh-database run backed up and restored three 9.9 MB JPEG receipts:
the serialized backup was 40,646,936 bytes, backup took 602 ms, and backup plus
restore took 1,817 ms. Receipt bytes were stored once per receipt. This later
run supersedes the earlier sample above for comparison only; neither sample is
a production capacity guarantee.

The reusable synthetic seed now creates exactly 200 active people (including
eight team managers and two finance reviewers), 200 reports with two to five
expense lines each, and one distinct fixture receipt per report. It submits 175
reports through the application, then exercises manager and finance review,
changes requested, export and archive states. In a fresh-database local run,
the backup was 11,033,473 bytes; creating it took 1,295 ms and restoring it took
670 ms. The backup stayed below the 64 MiB limit. This is one synthetic run,
not a production capacity guarantee.
