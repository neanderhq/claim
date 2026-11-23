import { build } from 'esbuild';
import { cp } from 'node:fs/promises';
for (const [entry,outfile] of [['scripts/email-worker.ts','.next/standalone/scripts/email-worker.mjs'],['db/migrate.ts','.next/standalone/db/migrate.mjs']]) {
  await build({ entryPoints:[entry],outfile,bundle:true,platform:'node',target:'node24',format:'esm',external:['pg-native'],banner:{js:"import { createRequire as claimCreateRequire } from 'node:module'; const require = claimCreateRequire(import.meta.url);"} });
}
await cp('migrations','.next/standalone/migrations',{recursive:true});

await cp('db/generated','.next/standalone/db/generated',{recursive:true});
