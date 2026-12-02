// Register the project schedule once at startup. Its callbacks wake the web runtime.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NEXT_PHASE === 'phase-production-build' || process.env.NODE_ENV !== 'production' || !process.env.DATABASE_URL) return;
  if(!process.env.CLAIM_TICK_FUNCTION_ARN)return;
  const { registerSchedule }=await import('./server/scheduling');
  await registerSchedule();
}
