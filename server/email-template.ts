// One layout for every transactional email: product header, clear heading, short details,
// a prominent action button, a small footer, and a matching plain-text fallback.
export const PRODUCT_NAME = "Neander Expense Management";

const escapeHtml = (v: string) => v.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

const copy: Record<string, { heading: string; action: string }> = {
  reset: { heading: 'Reset your Neander Expense Management password', action: 'Reset password' },
  invitation: { heading: 'Join your company on Neander Expense Management', action: 'Open invitation' },
  verification: { heading: 'Verify your Neander Expense Management email', action: 'Verify email' },
  manager_review: { heading: 'A Neander Expense Management report is ready for your review', action: 'Open report' },
  finance_review: { heading: 'A Neander Expense Management report is ready for finance review', action: 'Open report' },
  changes_requested: { heading: 'Changes were requested on your Neander Expense Management report', action: 'Open report' },
  approved: { heading: 'Your Neander Expense Management report was approved', action: 'Open report' },
  reason_needed: { heading: 'A Neander Expense Management report needs your reason', action: 'Open report' },
  reason_given: { heading: 'Your Neander Expense Management report can be sent', action: 'Open report' },
  comment: { heading: 'There is a new comment on a Neander Expense Management report', action: 'Open report' },
  reminder: { heading: 'A Neander Expense Management report has a due date', action: 'Open report' },
  report_update: { heading: 'There is an update to a Neander Expense Management report', action: 'Open report' }
};

function legacyContent(text: string) {
  const url = text.match(/https?:\/\/\S+/)?.[0] ?? null;
  const raw = (url ? text.replace(url, "") : text).trim();
  const sentences = raw.split(/(?<=[.!?])\s+/);
  const body = (raw.endsWith(":") && sentences.length > 1 ? sentences.slice(0, -1).join(" ") : raw).replace(/[\s:]+$/, "").trim();
  return { url, body };
}

const actionPaths: Record<string, string> = {
  reset: "/reset-password",
  invitation: "/invitation",
  verification: "/api/auth/verify-email"
};

function actionContent(text: string, kind: string, origin: string) {
  // Producers append the authorized action after the message, which can itself contain URLs.
  const match = /: (https?:\/\/\S+)\s*$/.exec(text);
  if (match) {
    const parsed = URL.parse(match[1]);
    if (parsed?.origin === origin && !parsed.username && !parsed.password &&
      (parsed.pathname === (actionPaths[kind] ?? "/claims") || (kind === "verification" && parsed.pathname === "/sign-up" && parsed.searchParams.has("token")))) {
      return { url: match[1], body: text.slice(0, match.index) };
    }
  }
  return { url: null, body: text };
}

export function renderEmail(v: { kind: string; subject: string; text: string; company?: string; brandColor?: string | null; logo?: string | null; templateOrigin?: string }) {
  const updated = Boolean(v.templateOrigin);
  const { url, body } = v.templateOrigin ? actionContent(v.text, v.kind, v.templateOrigin) : legacyContent(v.text);
  const c = copy[v.kind] ?? { heading: v.subject, action: "Open" };
  const dueState = updated && v.kind === "reminder"
    ? /” is (due today|\d+ days overdue)\. Sign in to review it$/.exec(body)?.[1]
    : undefined;
  const heading = dueState ? "A Neander Expense Management report is " + (dueState === "due today" ? dueState : "overdue") : c.heading;
  const company = v.company?.trim() || PRODUCT_NAME;
  const color = /^#[0-9a-fA-F]{6}$/.test(v.brandColor ?? "") ? v.brandColor! : updated ? "#244f3e" : "#2563eb";
  const logo = v.logo && /^(https:|data:image\/(png|jpeg|webp);base64,)/.test(v.logo) ? `<img src="${escapeHtml(v.logo)}" alt="${escapeHtml(company)}" height="32" style="display:block;height:32px;margin:0 0 16px"/>` : "";
  const footer = `Sent by ${company}. This link is personal: please do not forward this email. If you were not expecting it, you can ignore it.`;
  const focus = updated ? '<style>a:focus{outline:3px solid #244f3e;outline-offset:3px}</style>' : "";
  const background = updated ? "#f5f6f3" : "#f4f5f7";
  const fixed = updated ? ";table-layout:fixed" : "";
  const wrap = updated ? ";overflow-wrap:anywhere;word-break:break-word;white-space:pre-wrap" : "";
  const actionHeight = updated ? ";line-height:20px" : "";
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(v.subject)}</title>${focus}</head>
<body style="margin:0;padding:0;background:${background};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#1f2937">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${background};padding:32px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;border-top:4px solid ${color}${fixed}">
<tr><td style="padding:28px 32px 8px">${logo}<div style="font-size:13px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:${color}">${PRODUCT_NAME}</div></td></tr>
<tr><td style="padding:8px 32px 0"><h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;color:#111827${wrap}">${escapeHtml(heading)}</h1>

<p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#374151${wrap}">${escapeHtml(body)}</p></td></tr>
${url ? `<tr><td style="padding:0 32px 28px"><a href="${escapeHtml(url)}" style="display:inline-block;background:${color};color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 22px;border-radius:8px${actionHeight}">${escapeHtml(c.action)}</a>
<p style="margin:16px 0 0;font-size:12px;line-height:1.5;color:#6b7280">If the button does not work, copy this link into your browser:<br><span style="word-break:break-all;color:#374151">${escapeHtml(url)}</span></p></td></tr>` : ""}
<tr><td style="padding:16px 32px 24px;border-top:1px solid #e5e7eb;font-size:12px;line-height:1.5;color:#6b7280${wrap}">${escapeHtml(footer)}</td></tr>
</table></td></tr></table></body></html>`;
  const text = [PRODUCT_NAME, "", heading, "", body, "", url ? `${c.action}: ${url}` : "", "", "--", footer].filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n").trim();
  return { html, text };
}
