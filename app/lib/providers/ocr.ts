import { config } from '../config';
export type OcrResult = { status: 'complete'|'uncertain'|'failed'|'blocked'; fields?: Record<string, string|number|null>; error?: string };
export async function runOcr(data: Uint8Array, mime: string): Promise<OcrResult> {
  if (!config.ocrUrl) return { status: 'blocked', error: 'OCR provider is not configured; manual review is required.' };
  try {
    const response = await fetch(config.ocrUrl, { method: 'POST', headers: { 'content-type': mime }, body: Buffer.from(data) });
    if (!response.ok) return { status: 'failed', error: `OCR provider returned HTTP ${response.status}` };
    const fields = await response.json() as Record<string, string|number|null>;
    return { status: 'complete', fields };
  } catch (error) { return { status: 'failed', error: error instanceof Error ? error.message : 'OCR provider request failed' }; }
}
