import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
const dbPath=process.env.CLAIM_DB_PATH||path.join(process.cwd(),'.data','claim.db');
const storagePath=process.env.CLAIM_STORAGE_PATH||path.join(process.cwd(),'.data','uploads');
const target=process.argv[2]||path.join(process.cwd(),'.data','backup');
await fs.rm(target,{recursive:true,force:true});await fs.mkdir(target,{recursive:true});
await fs.copyFile(dbPath,path.join(target,'claim.db'));try{await fs.cp(storagePath,path.join(target,'uploads'),{recursive:true});}catch(error){if(error.code!=='ENOENT')throw error;await fs.mkdir(path.join(target,'uploads'),{recursive:true});}
async function files(root){const result=[];async function walk(dir){for(const entry of await fs.readdir(dir,{withFileTypes:true})){const full=path.join(dir,entry.name);if(entry.isDirectory())await walk(full);else{const data=await fs.readFile(full);result.push({path:path.relative(root,full),sha256:createHash('sha256').update(data).digest('hex'),bytes:data.byteLength});}}}await walk(root);return result;}
const manifest={createdAt:new Date().toISOString(),source:{dbPath,storagePath},files:[...(await files(target))]};await fs.writeFile(path.join(target,'manifest.json'),JSON.stringify(manifest,null,2));console.log(JSON.stringify({target,files:manifest.files.length}));
