# Provider and Neander blockers

| Requirement | Status | Evidence / next action |
|---|---|---|
| Neander repository import | Blocked | No Neander connector or authenticated browser session is available in this chat. Import the already pushed private repository through the client's Neander workspace. |
| Neander hosted database and credits | Blocked | No workspace connection or credit status is visible. Do not assume a paid plan or create one. |
| Published URL and secure role accounts | Blocked | Requires the client's Neander publish flow and approved account emails. |
| OCR provider | Blocked | `CLAIM_OCR_URL` adapter is implemented. Configure an approved OCR endpoint, upload a real receipt, and retain the returned OCR review evidence. |
| Email sender/DNS | Blocked | `CLAIM_SMTP_URL` adapter and durable invitation/reset/approval/reminder jobs are implemented. Configure an approved sender endpoint before sending real mail. |
| Published phone test | Blocked | Local responsive smoke is available; published URL/device evidence awaits Neander access. |

No provider account, domain, paid plan, credit top-up, or external charge was created.
