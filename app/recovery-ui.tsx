'use client';
import { useState, type FormEvent } from 'react';
import { Download } from 'lucide-react';
import { Button } from '../components/ui/button';
import { PendingLabel } from '../components/house/motion';
import { SettingRow, SettingRows } from '../components/house/setting-row';
import { Notice } from './parts';
import { SettingsPart } from './settings-parts';
import { FileField } from './file-field';
import { useWorkspace } from './workspace';

/** The backup part of the settings. */
export function Recovery({company:selected}:{company:string}) {
  const {load}=useWorkspace(),[busy,setBusy]=useState<''|'backup'|'restore'>(''),[message,setMessage]=useState('');
  async function downloadBackup() {
    setBusy('backup');setMessage('');
    try {
      const response=await fetch('/api/recovery',{headers:{'x-claim-company':selected}}),body=await response.json();
      if(!response.ok)throw new Error(body.error||'Backup could not be created.');
      const file=new Blob([JSON.stringify(body)],{type:'application/json'}),url=URL.createObjectURL(file),a=document.createElement('a');
      a.href=url;a.download=`claim-backup-${body.companyId}.json`;a.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
      setMessage('Backup downloaded. Store it securely; it contains company data and original receipts.');
    } catch(e){setMessage((e as Error).message);}finally{setBusy('');}
  }
  async function restore(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const file=new FormData(event.currentTarget).get('backup');
    if(!(file instanceof File)||!file.size){setMessage('Choose a Neander Expense Management backup file first.');return;}
    setBusy('restore');setMessage('');
    try {
      const text=await file.text();
      const response=await fetch('/api/recovery',{method:'POST',headers:{'Content-Type':'application/json','x-claim-company':selected},body:text}),body=await response.json();
      if(!response.ok)throw new Error(body.error||'Backup could not be restored.');
      setMessage(`Restored into a new company. ${body.receiptSha256Verified} receipt ${body.receiptSha256Verified===1?'file was':'files were'} checked. Choose the company at the top of the side panel.`);
      await load(undefined,true);
    } catch(e){setMessage((e as Error).message);}finally{setBusy('');}
  }
  return <SettingsPart title="Backup" description="A copy of this company’s records and original receipt files."><Notice message={message} className="mb-4"/>
    <SettingRows>
      <SettingRow id="backup" label="Company backup" help="One file with everything in it. Keep it private.">
        <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={()=>void downloadBackup()}><Download aria-hidden="true"/><PendingLabel busy={busy==='backup'} label="Download backup" pending="Preparing…"/></Button></SettingRow>
      <SettingRow id="restore" control="wide" label="Restore a backup" help="Always creates a separate company, so this one stays unchanged.">
        <form method="post" className="grid gap-4" onSubmit={restore}>
          <FileField label="Backup file" name="backup" accept="application/json,.json" kinds="a backup file" required hint="The file you downloaded. Its records and receipts are checked first. Open invitations and waiting messages are not carried over."/>
          <Button type="submit" variant="outline" className="justify-self-end" disabled={Boolean(busy)}><PendingLabel busy={busy==='restore'} label="Restore into a new company" pending="Restoring…"/></Button>
        </form></SettingRow>
    </SettingRows></SettingsPart>;
}
