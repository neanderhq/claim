'use client';
import { useState, type FormEvent } from 'react';
import { Download } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { PanelHeading } from '../components/house/app-shell';
import { PendingLabel } from '../components/house/motion';
import { NoCompany } from './home';
import { Notice, TextField } from './parts';
import { SettingsFrame } from './settings-parts';
import { useWorkspace } from './workspace';

export function RecoveryScreen() {
  const {selected,membership}=useWorkspace(),[busy,setBusy]=useState<''|'backup'|'restore'>(''),[message,setMessage]=useState('');
  async function downloadBackup() {
    if(!selected)return;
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
    if(!selected)return;
    const file=new FormData(event.currentTarget).get('backup');
    if(!(file instanceof File)||!file.size){setMessage('Choose a Neander Expense Management backup file first.');return;}
    setBusy('restore');setMessage('');
    try {
      const text=await file.text();
      const response=await fetch('/api/recovery',{method:'POST',headers:{'Content-Type':'application/json','x-claim-company':selected},body:text}),body=await response.json();
      if(!response.ok)throw new Error(body.error||'Backup could not be restored.');
      setMessage(`Restored into a new company (${body.companyId}); ${body.receiptSha256Verified} receipt files passed SHA256 checks. Pending email jobs were cancelled and invitations revoked.`);
    } catch(e){setMessage((e as Error).message);}finally{setBusy('');}
  }
  if(!selected||!membership)return <NoCompany/>;
  const admin=membership.role==='admin';
  return <SettingsFrame current="recovery" admin={admin}>
    <Notice message={message} className="mb-4"/>
    {!admin?<Card className="claim-card px-6">Only an active company administrator can create or restore a backup.</Card>:<div className="grid gap-4">
      <Card className="claim-card"><PanelHeading title="Company backup" description="Includes company records and original receipt files. Keep it private.">
        <Button type="button" disabled={Boolean(busy)} onClick={()=>void downloadBackup()}><Download aria-hidden="true"/><PendingLabel busy={busy==='backup'} label="Download company backup" pending="Preparing…"/></Button></PanelHeading></Card>
      <Card className="claim-card"><PanelHeading title="Restore a backup" description="Always creates a separate company, so this one stays unchanged."/>
        <form method="post" className="grid gap-4 border-t border-(--edge) px-6 py-5" onSubmit={restore}>
          <TextField label="Backup JSON file" name="backup" type="file" accept="application/json,.json" required hint="Stored row counts, exact totals and every receipt SHA256 are checked first. Open invitations are revoked and queued messages are cancelled in the restored copy."/>
          <Button type="submit" variant="outline" className="justify-self-end" disabled={Boolean(busy)}><PendingLabel busy={busy==='restore'} label="Restore into a new company" pending="Restoring…"/></Button>
        </form></Card>
    </div>}
  </SettingsFrame>;
}
