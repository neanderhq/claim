import assert from 'node:assert/strict';
import test from 'node:test';
import { emailKindForEvent } from '../server/automation.ts';
import { renderEmail } from '../server/email-template.ts';

const reportUrl = 'https://claim.example/claims?id=report-123';
const queuedKinds = [
  { kind: 'verification', event: 'verification:account', message: { verification: true, subject: 'Verify your email · Neander Expense Management', text: `Verify your email: https://claim.example/verify` } },
  { kind: 'reset', event: 'reset:account', message: { resetIdentifier: 'reset-token', subject: 'Reset your password · Neander Expense Management', text: 'Reset your password: https://claim.example/reset' } },
  { kind: 'invitation', event: 'invitation:invite', message: { subject: 'Your invitation · Neander Expense Management', text: 'Accept your invitation: https://claim.example/invitation' } },
  { kind: 'manager_review', event: 'approval:manager', message: { subject: 'A Neander Expense Management report is ready for review', text: `Assigned for manager review: ${reportUrl}` } },
  { kind: 'finance_review', event: 'approval:finance', message: { subject: 'A Neander Expense Management report is ready for finance review', text: `Assigned for finance review: ${reportUrl}` } },
  { kind: 'changes_requested', event: 'decision:changes', message: { subject: 'Changes were requested on your Neander Expense Management report', text: `Please review the feedback: ${reportUrl}` } },
  { kind: 'approved', event: 'decision:approved', message: { subject: 'Your Neander Expense Management report was approved', text: `Your report was approved: ${reportUrl}` } },
  { kind: 'comment', event: 'report-comment:comment', message: { subject: 'Comment on report · Neander Expense Management', text: `A comment was added: ${reportUrl}` } },
  { kind: 'reminder', event: 'report-due:report', message: { subject: 'Neander Expense Management report due date reminder', text: `Your report is due soon: ${reportUrl}` } },
  { kind: 'report_update', event: 'older-hashed-key', message: { subject: 'Neander Expense Management report update', text: `Review the report: ${reportUrl}` } }
];

test('every queued email kind gets matching copy and only verification says Verify', () => {
  for (const queued of queuedKinds) {
    const kind = emailKindForEvent(queued.message, queued.event);
    assert.equal(kind, queued.kind);
    const rendered = renderEmail({ kind, company: 'Acme Ltd', ...queued.message });
    const combined = `${rendered.html}\n${rendered.text}`;
    assert.equal(combined.includes('Verify'), kind === 'verification', `${kind} should ${kind === 'verification' ? '' : 'not '}contain Verify`);
    if (['manager_review', 'finance_review', 'changes_requested', 'approved', 'comment', 'reminder', 'report_update'].includes(kind)) assert.match(combined, /Open report/);
    if (['manager_review', 'finance_review', 'changes_requested', 'approved', 'comment', 'reminder', 'report_update'].includes(kind)) {
      assert.match(combined, /https:\/\/claim\.example\/claims\?id=report-123/);
    }
    assert.match(combined, /Sent by Acme Ltd/);
    assert.doesNotMatch(combined, /on behalf of Claim/);
  }
});

test('the company logo shows in emails only from a safe address', () => {
  const base = { kind: 'approved', subject: 'Approved', text: `Your report was approved: ${reportUrl}`, company: 'Acme <Ltd>' };
  assert.match(renderEmail({ ...base, logo: 'https://claim.example/api/logo?v=ab' }).html, /<img src="https:\/\/claim\.example\/api\/logo\?v=ab" alt="Acme &lt;Ltd&gt;"/);
  for (const logo of [null, undefined, 'javascript:alert(1)', 'http://claim.example/api/logo?v=ab']) assert.doesNotMatch(renderEmail({ ...base, logo }).html, /<img/);
});

test('report links stay on Claim and long user copy remains text', () => {
  const kind = 'comment', templateOrigin = 'https://claim.example';
  const source = 'Mira <img src=x> & Río updated “https://evil.example and 会議”. Sign in to view it';
  const action = reportUrl + '&detail=1';
  const result = renderEmail({kind,templateOrigin,subject:'Comment · Claim',text:`${source}: ${action}`});
  assert.ok(result.text.includes(source));
  assert.ok(result.text.includes(`Open report: ${action}`));
  assert.ok(result.html.includes('Mira &lt;img src=x&gt; &amp; Río'));
  assert.ok(result.html.includes(`href="${reportUrl}&amp;detail=1"`));
  assert.doesNotMatch(result.html, /<img src=x>|href="https:\/\/evil/);

  for (const unsafe of ['https://evil.example/claims?id=report',templateOrigin + '/reset-password?token=unrelated']) {
    const unlinked = renderEmail({kind,templateOrigin,subject:'Comment · Claim',text:`${source}: ${unsafe}`});
    assert.doesNotMatch(unlinked.html,/href=/);
    assert.ok(unlinked.text.includes(source));
  }
});

test('reminder headings follow the actual due state without losing the title or action', () => {
  for (const [status,heading] of [['due today','is due today'],['9 days overdue','is overdue'],['due in 7 days','has a due date']]) {
    const text = `Your Neander Expense Management report “Travel is due today” is ${status}. Sign in to review it: ${reportUrl}`;
    const result = renderEmail({kind:'reminder',templateOrigin:'https://claim.example',subject:'Your report',text});
    assert.ok(result.html.includes(`A Neander Expense Management report ${heading}</h1>`));
    assert.ok(result.text.includes(`“Travel is due today” is ${status}`));
    assert.ok(result.html.includes(`href="${reportUrl}"`));
  }
});
