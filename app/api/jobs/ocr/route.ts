import { boundedText, handle, HttpError } from '../../../../server/http';
import { runOcrJobs } from '../../../../server/ocr';
import { matchesTick, ocrTickToken } from '../../../../server/scheduling';

export const dynamic = 'force-dynamic';

export function POST(request: Request) {
  return handle(async () => {
    const token = ocrTickToken();
    if (!token) throw new HttpError(503, 'Neander Expense Management job authentication is not configured.');
    if (!matchesTick(request.headers.get('authorization') ?? '', token)) {
      throw new HttpError(401, 'Scheduler authentication failed.');
    }
    await boundedText(request, 1024);
    return Response.json(await runOcrJobs(1));
  });
}
