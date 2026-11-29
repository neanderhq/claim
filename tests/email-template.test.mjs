import assert from 'node:assert/strict';
import test from 'node:test';
import { emailKindForEvent } from '../server/automation.ts';
import { renderEmail } from '../server/email-template.ts';

const reportUrl = 'https://claim.example/claims?id=report-123';
const queuedKinds = [
  { kind: 'verification', event: 'verification:account', message: { verification: true, subject: 'Verify your email · Claim', text: `Verify your email: https://claim.example/verify` } },
  { kind: 'reset', event: 'reset:account', message: { resetIdentifier: 'reset-token', subject: 'Reset your password · Claim', text: 'Reset your password: https://claim.example/reset' } },
  { kind: 'invitation', event: 'invitation:invite', message: { subject: 'Your invitation · Claim', text: 'Accept your invitation: https://claim.example/invitation' } },
  { kind: 'manager_review', event: 'approval:manager', message: { subject: 'A Claim report is ready for review', text: `Assigned for manager review: ${reportUrl}` } },
  { kind: 'finance_review', event: 'approval:finance', message: { subject: 'A Claim report is ready for finance review', text: `Assigned for finance review: ${reportUrl}` } },
  { kind: 'changes_requested', event: 'decision:changes', message: { subject: 'Changes were requested on your Claim report', text: `Please review the feedback: ${reportUrl}` } },
  { kind: 'approved', event: 'decision:approved', message: { subject: 'Your Claim report was approved', text: `Your report was approved: ${reportUrl}` } },
  { kind: 'comment', event: 'report-comment:comment', message: { subject: 'Comment on report · Claim', text: `A comment was added: ${reportUrl}` } },
  { kind: 'reminder', event: 'report-due:report', message: { subject: 'Claim report due date reminder', text: `Your report is due soon: ${reportUrl}` } },
  { kind: 'report_update', event: 'older-hashed-key', message: { subject: 'Claim report update', text: `Review the report: ${reportUrl}` } }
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
