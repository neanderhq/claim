export function errorResponse(error: unknown) {
  const message = error instanceof Error ? error.message : 'Request failed';
  const status = message === 'UNAUTHENTICATED' ? 401 : message === 'FORBIDDEN' ? 403 : /not found/i.test(message) ? 404 : 400;
  return Response.json({ error: message }, { status });
}
export async function body(request: Request) { const value = await request.json(); if (!value || typeof value !== 'object') throw new Error('JSON object required'); return value as Record<string, any>; }
