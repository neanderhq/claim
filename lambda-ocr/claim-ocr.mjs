// Only this declared handler needs enough time for a full OCR attempt.
export async function handler(event) {
  if (!process.env.CLAIM_OCR_URL || typeof event?.token !== 'string' || !/^[a-f0-9]{64}$/.test(event.token)) {
    throw new Error('Invalid Claim OCR scheduler invocation');
  }
  const response = await fetch(process.env.CLAIM_OCR_URL, {
    method: 'POST',
    headers: {Authorization: 'Bearer ' + event.token},
    signal: AbortSignal.timeout(70000),
    redirect: 'error',
  });
  if (!response.ok) throw new Error('Claim OCR scheduler callback failed (' + response.status + ')');
  return response.json();
}
