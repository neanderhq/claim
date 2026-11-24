# Performance notes

## Company backup and restore

Local acceptance run with three distinct 9.9 MB JPEG receipts: the serialized
backup was 40,646,010 bytes, backup took 521 ms, and backup plus restore took
1,466 ms. Receipt bytes were stored once per receipt in the backup. This is one
synthetic local run, not a production capacity guarantee; the backup remains
limited to 64 MB.
