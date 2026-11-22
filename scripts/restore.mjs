import fs from 'node:fs/promises';
import path from 'node:path';
const source=process.argv[2];if(!source)throw new Error('Usage: node scripts/restore.mjs BACKUP_DIR');
const dbPath=process.env.CLAIM_DB_PATH||path.join(process.cwd(),'.data','claim.db');const storagePath=process.env.CLAIM_STORAGE_PATH||path.join(process.cwd(),'.data','uploads');
const manifest=JSON.parse(await fs.readFile(path.join(source,'manifest.json'),'utf8'));await fs.mkdir(path.dirname(dbPath),{recursive:true});await fs.copyFile(path.join(source,'claim.db'),dbPath);await fs.rm(storagePath,{recursive:true,force:true});await fs.cp(path.join(source,'uploads'),storagePath,{recursive:true});console.log(JSON.stringify({restoredFrom:source,files:manifest.files.length}));
