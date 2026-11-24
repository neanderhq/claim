# Claim bug and platform sheet

No new confirmed code defect was established during the Batch G implementation
and local route/database checks. The rows below record open verification gaps so
they are not mistaken for bugs that were reproduced or fixed.

| Issue or unverified area | Environment / version / device | Screenshot | Fix or workaround | Status | Retest |
| --- | --- | --- | --- | --- | --- |
| Signed-in desktop UI, keyboard flow, labels, empty/loading/error states and real saves have not had a browser acceptance check. | Local checkout; Node 24.22.3 and Next 16.4.6 are pinned by project setup; browser/device not observed in this batch. | Not available. | Route/database integration tests provide backend coverage. For visual and interaction review, use the managed preview; launch details are in [README.md](../README.md). | Not run; no reproducible UI defect recorded. | Parent chat: open `http://127.0.0.1:3000` in the managed preview, sign in with preview credentials, test report list/create/edit/review and capture desktop evidence. |
| Mobile layout and phone receipt capture have not had an actual-device/browser check. | Device, OS, browser version and hosted environment not observed. | Not available. | Upload controls and capture hints are present in the Claim UI; backend receipt checks are covered by integration tests. | Not run; no reproducible mobile defect recorded. | Parent chat: use the managed preview's mobile viewport/device and record browser/device versions, screenshot, and retest outcome. |
| Neander hosted runtime/platform behavior has not been inspected during Batch G. | Neander environment, runtime version and device not available to this local check. | Not available. | Run the already-configured app through the approved managed preview; no platform changes were made. | Not run; no platform bug confirmed. | Parent chat: test the current preview and record environment/runtime version, screenshot availability, workaround and retest result. |
| Real email delivery and inbox receipt are not verified. | Local integration environment disables external delivery; provider/account and recipient device not used. | Not available. | Tests capture delivery behavior without sending mail. Configure and authorize provider delivery separately, then verify a controlled inbox. | Not run; no provider failure reproduced. | Owner/operator: perform an authorized test send and record provider response and inbox result. |
| Production capacity is not established by the synthetic timing. | Single local PostgreSQL/Node run; pinned Node 24.22.3; no production host/device. | Not available. | Use the measured local timing only as a baseline; run representative load tests on the selected hosted environment before capacity claims. | Partial; local synthetic test passed, hosted/load retest not run. | Retest under a named hosted environment with recorded database/runtime versions and load profile. |

The local integration tests prove tested route and database behavior only. They
do not prove a hosted deployment, email delivery, or browser/device acceptance.
