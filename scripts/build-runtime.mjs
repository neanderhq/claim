import { build } from 'esbuild';
import { cp } from 'node:fs/promises';
for (const [entry,outfile] of [['scripts/email-worker.ts','.next/standalone/scripts/email-worker.mjs'],['db/migrate.ts','.next/standalone/db/migrate.mjs'],['server/ocr-task.ts','.next/standalone/scripts/ocr-task.mjs']]) {
  await build({ entryPoints:[entry],outfile,bundle:true,platform:'node',target:'node24',format:'esm',external:['pg-native','sharp','tesseract.js','pdfjs-dist','@napi-rs/canvas'],banner:{js:"import { createRequire as claimCreateRequire } from 'node:module'; const require = claimCreateRequire(import.meta.url);"} });
}
await cp('migrations','.next/standalone/migrations',{recursive:true});

await cp('db/generated','.next/standalone/db/generated',{recursive:true});

// Native libraries and Tesseract workers must remain real modules, not bundled strings.
await cp('assets/ocr','.next/standalone/assets/ocr',{recursive:true});
// Copy external runtime packages with their installed dependency versions. In a
// pnpm checkout, copying only a top-level symlink leaves workers/native addons
// outside the standalone tree. Resolve each package from its own parent.
const { createRequire } = await import('node:module');
const { dirname, join } = await import('node:path');
const { readFile, mkdir } = await import('node:fs/promises');
async function copyPackage(name, parent, destination, ancestors=new Set()) {
  const require=createRequire(join(parent,'package.json'));
  let entry;
  try { entry=require.resolve(name+'/package.json'); }
  catch { entry=require.resolve(name); }
  let source=dirname(entry),manifest;
  for (;;) {
    try { const candidate=JSON.parse(await readFile(join(source,'package.json'),'utf8')); if(candidate.name===name){manifest=candidate;break;} } catch {}
    const up=dirname(source);if(up===source)throw new Error('Runtime package missing: '+name);source=up;
  }
  if(ancestors.has(source))return;
  const target=join(destination,'node_modules',name);
  await mkdir(dirname(target),{recursive:true});
  await cp(source,target,{recursive:true,dereference:true,filter:path=>!path.slice(source.length).split('/').includes('node_modules')});
  const next=new Set([...ancestors,source]);
  for(const dependency of Object.keys({...manifest.dependencies,...manifest.optionalDependencies})) {
    try { await copyPackage(dependency,source,target,next); }
    catch(error) { if(!manifest.optionalDependencies?.[dependency])throw error; }
  }
}
for(const name of ['sharp','tesseract.js','pdfjs-dist','@napi-rs/canvas'])await copyPackage(name,process.cwd(),'.next/standalone');
