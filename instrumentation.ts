// Run durable email, reminder, and OCR jobs from the production web process.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NEXT_PHASE === 'phase-production-build' || process.env.NODE_ENV !== 'production' || !process.env.DATABASE_URL) return;
  const state = globalThis as typeof globalThis & {claimScheduler?:ReturnType<typeof setInterval>};
  if (state.claimScheduler) return;
  const { runTick } = await import('./server/automation');
  let running = false;
  state.claimScheduler = setInterval(async () => { if (running) return; running=true; try {await runTick();} catch {console.error('Claim scheduler tick failed');} finally {running=false;} },60000);
  state.claimScheduler.unref();
}
