import { Client } from "pg";

let ready = false;
let checking = false;
let retryAfter = 0;

async function checkStartup() {
  const database = new Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 2000,
    statement_timeout: 2000,
    query_timeout: 2500,
  });
  try {
    await database.connect();
    // Verify the application's migrated schema without reading records.
    await database.query(`
      SELECT expense_reports.id, delivery_jobs.managed_request
      FROM expense_reports, delivery_jobs
      LIMIT 0
    `);
  } finally {
    await database.end();
  }
}

export function GET() {
  // Share one startup check across probes and keep its first successful result.
  if (!ready && !checking && process.env.DATABASE_URL && Date.now() >= retryAfter) {
    checking = true;
    void checkStartup()
      .then(
        () => { ready = true; },
        () => { retryAfter = Date.now() + 1000; },
      )
      .finally(() => { checking = false; });
  }

  return new Response(null, {
    status: ready ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
