'use client';
import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Download, MoreHorizontal, Paperclip, Plus, ReceiptText, TriangleAlert } from 'lucide-react';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '../components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../components/ui/dropdown-menu';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { PageHeading, PanelHeading } from '../components/house/app-shell';
import { avatarInitials, avatarStyle } from '../components/house/initials-avatar';
import type { Comment, Detail, FinanceExport, Listing, Save } from './claims-api';
import { DateField } from './date-field';
import { Confirm, EmptyState, Field, formatDay, formatTime, stateLabel, stateTone, TextField, useLast } from './parts';
import { money } from './report-parts';

function ReportTextForm({storageKey,action,initialValue='',busy,save}:{storageKey:string;action:'title'|'comment';initialValue?:string;busy:boolean;save:Save}) {
  const form=useRef<HTMLFormElement>(null);
  const isTitle=action==='title',name=isTitle?'title':'body';
  useLayoutEffect(()=>{
    const input=form.current?.elements.namedItem(name) as HTMLInputElement|HTMLTextAreaElement|null;
    try {
      const draft=sessionStorage.getItem(storageKey);
      if(input && draft!==null)input.value=draft;
    } catch {/* Browser storage may be unavailable. */}
  },[name,storageKey]);
  function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input=event.currentTarget.elements.namedItem(name) as HTMLInputElement|HTMLTextAreaElement;
    const value=input.value;
    void save({action,[name]:value},()=>{
      try { sessionStorage.removeItem(storageKey); } catch {/* The server has saved the text. */}
      input.value=isTitle?value.trim():'';
    });
  }
  return <form ref={form} method="post" className="grid gap-3" onSubmit={submit}
    onChange={event=>{
      const value=new FormData(event.currentTarget).get(name);
      try { if(typeof value==='string')sessionStorage.setItem(storageKey,value); } catch {/* Manual entry remains available. */}
    }}>
    {isTitle?<Field label="Report title"><Input name={name} defaultValue={initialValue} maxLength={160} readOnly={busy}/></Field>
      :<Field label="Add a comment"><Textarea name={name} maxLength={4000} required rows={3} readOnly={busy}/></Field>}
    <Button type="submit" variant="outline" className="justify-self-end" disabled={busy}>{isTitle?'Rename report':'Post comment'}</Button>
  </form>;
}

function RequestChanges({disabled,submit}:{disabled:boolean;submit:(reason:string)=>Promise<boolean>}) {
  const [open,setOpen]=useState(false),[reason,setReason]=useState(''),[failed,setFailed]=useState(false);
  async function send(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!reason.trim()){setFailed(true);return;}
    if(await submit(reason.trim())){setReason('');setOpen(false);}
    else setFailed(true);
  }
  return <Dialog open={open} onOpenChange={value=>{setOpen(value);setFailed(false);if(!value)setReason('');}}>
    <DialogTrigger asChild><Button type="button" variant="outline" disabled={disabled}>Request changes</Button></DialogTrigger>
    <DialogContent><form method="post" onSubmit={send} className="grid gap-5">
      <DialogHeader><DialogTitle>Request changes</DialogTitle><DialogDescription>The submitter will see this reason with the review decision.</DialogDescription></DialogHeader>
      <Field label="Reason"><Textarea name="reason" required rows={4} maxLength={1200} value={reason} onChange={event=>{setReason(event.target.value);setFailed(false);}}/></Field>
      {failed&&<p role="alert" className="text-sm text-destructive">Check the reason and current report status before retrying. Your message is still here.</p>}
      <DialogFooter><DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose><Button type="submit" disabled={disabled||!reason.trim()}>Send request</Button></DialogFooter>
    </form></DialogContent>
  </Dialog>;
}

function CommentItem({comment,busy,edit,remove}:{comment:Comment;busy:boolean;edit:()=>void;remove:()=>void}) {
  return <li className="flex gap-3 px-6 py-3 text-sm"><span data-avatar="small" aria-hidden="true" style={avatarStyle(comment.author_id,comment.author)}>{avatarInitials(comment.author)}</span>
    <div className="min-w-0 flex-1"><p className="flex flex-wrap items-baseline gap-x-2"><strong className="font-medium">{comment.author}</strong><span className="text-xs text-muted-foreground">{formatTime(comment.created_at)}{comment.removed_at?' · removed':comment.edited?' · edited':''}</span></p>
      <p className={`mt-0.5 whitespace-pre-wrap [overflow-wrap:anywhere] ${comment.removed_at?'text-muted-foreground':''}`}>{comment.removed_at?'This comment was removed.':comment.body}</p></div>
    {!comment.removed_at&&comment.canManage&&<DropdownMenu><DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label={`More for comment by ${comment.author}`} disabled={busy}><MoreHorizontal aria-hidden="true"/></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end"><DropdownMenuItem onSelect={edit}>Edit comment</DropdownMenuItem><DropdownMenuItem destructive onSelect={remove}>Remove comment</DropdownMenuItem></DropdownMenuContent></DropdownMenu>}
  </li>;
}

function Comments({detail,save,busy,scope,older,latest,feedback,commentPaged,pageReady}:{detail:Detail;save:Save;busy:boolean;scope:string;older:()=>void;latest:()=>void;feedback:string;commentPaged:boolean;pageReady:boolean}) {
  const [editing,setEditing]=useState<Comment|null>(null),[removing,setRemoving]=useState<Comment|null>(null),edited=useLast(editing);
  return <Card role="region" aria-label="Comments"><PanelHeading title="Comments"/>
    {(commentPaged||detail.olderCommentsBefore)&&<div className="flex flex-wrap gap-2 px-6 pb-3">
      {commentPaged&&<Button type="button" size="sm" variant="outline" disabled={busy} onClick={latest}>Latest comments</Button>}
      {detail.olderCommentsBefore&&<Button type="button" size="sm" variant="outline" disabled={busy||!pageReady} onClick={older}>Older comments</Button>}</div>}
    {detail.comments.length>0&&<ul className="divide-y divide-(--edge)">{detail.comments.map(comment=><CommentItem key={comment.id} comment={comment} busy={busy} edit={()=>setEditing(comment)} remove={()=>setRemoving(comment)}/>)}</ul>}
    <div className={detail.comments.length?'border-t border-(--edge) px-6 py-5':'px-6 pt-1 pb-5'}><ReportTextForm key={scope+':comment'} storageKey={scope+':comment'} action="comment" busy={busy} save={save}/></div>
    <Dialog open={editing!==null} onOpenChange={open=>{if(!open)setEditing(null);}}><DialogContent>
      <form key={edited?.id} method="post" className="grid gap-5" onSubmit={event=>{
        event.preventDefault();
        const body=String(new FormData(event.currentTarget).get('body')??'');
        if(body.trim())void save({action:'edit_comment',commentId:edited?.id,body}).then(saved=>{if(saved)setEditing(null);});
      }}>
        <DialogHeader><DialogTitle>Edit comment</DialogTitle><DialogDescription>Everyone on this report sees that it was edited.</DialogDescription></DialogHeader>
        <Field label="Comment"><Textarea name="body" required rows={4} maxLength={4000} defaultValue={edited?.body??''}/></Field>
        {feedback&&feedback!=='Saved.'&&<p role="alert" className="text-sm text-destructive">{feedback}</p>}
        <DialogFooter><DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose><Button type="submit" disabled={busy}>Save comment</Button></DialogFooter>
      </form></DialogContent></Dialog>
    <Confirm open={removing!==null} onOpenChange={open=>{if(!open)setRemoving(null);}} title="Remove this comment?" description="Others will see that a comment was removed." action="Remove comment" onConfirm={()=>void save({action:'remove_comment',commentId:removing?.id})}/>
  </Card>;
}

function Expenses({detail,listing,open}:{detail:Detail;listing:Listing;open:(id:string)=>void}) {
  const {lines,report,canEdit}=detail;
  const add=canEdit&&<Button type="button" variant="outline" onClick={()=>open('new')}><Plus aria-hidden="true"/>Add expense</Button>;
  return <Card><PanelHeading title="Expenses">{lines.length>0&&add}</PanelHeading>
    {!lines.length?<EmptyState compact icon={ReceiptText} title="No expenses yet" action={add}>{canEdit?'Add each cost with its receipt, then submit the report.':'This report has no expenses.'}</EmptyState>
      :<div data-table-scroll="" role="region" aria-label="Expenses" tabIndex={0} className="overflow-x-auto"><table className="w-full border-collapse"><thead><tr><th>Expense</th><th className="max-md:hidden">Date</th><th className="max-md:hidden">Category</th><th className="max-sm:hidden">Receipt</th><th className="text-right">Amount</th></tr></thead>
        <tbody>{lines.map((line,index)=>{
          const receipts=detail.receipts.filter(item=>item.line_id===line.id).length,blocked=detail.exceptions.filter(item=>item.lineId===line.id&&!item.decision);
          return <tr key={line.id} data-record-row="" className="cursor-pointer transition-colors duration-150 hover:bg-secondary" onClick={event=>{if(!(event.target as HTMLElement).closest('button'))open(line.id);}}>
            <td className="[overflow-wrap:anywhere]"><button type="button" className="cursor-pointer text-left font-medium hover:underline" aria-label={`Open expense ${index+1}, ${line.merchant||'incomplete merchant'}`} onClick={()=>open(line.id)}>{line.merchant||'Incomplete merchant'}</button>
              {line.purpose&&<span className="block text-xs text-muted-foreground">{line.purpose}</span>}
              {blocked.length>0&&<span className="mt-1 flex items-center gap-1 text-xs text-[#794705] dark:text-[#f4cb82]"><TriangleAlert aria-hidden="true" className="size-3.5 shrink-0"/>{blocked.some(item=>item.severity==='block')?'Needs review':'Possible duplicate'}</span>}</td>
            <td className="whitespace-nowrap max-md:hidden">{formatDay(line.expense_date)}</td>
            <td className="max-md:hidden">{listing.categories.find(item=>item.id===line.category_id)?.name??'—'}</td>
            <td className="max-sm:hidden">{receipts?<span className="inline-flex items-center gap-1.5"><Paperclip aria-hidden="true" className="size-4 text-muted-foreground"/>{receipts}</span>:<span className="text-muted-foreground">None</span>}</td>
            <td className="text-right whitespace-nowrap tabular-nums">{line.company_minor===null?<span className="text-muted-foreground">Incomplete</span>:money(line.company_minor,line.company_currency)}
              {line.original_amount&&line.original_currency!==line.company_currency&&<span className="block text-xs text-muted-foreground">{line.original_amount} {line.original_currency}</span>}</td></tr>;})}</tbody>
        <tfoot><tr><td colSpan={5} className="border-t border-(--edge) px-6 py-3"><span className="flex items-center justify-between text-sm font-medium"><span>Total</span><span className="tabular-nums">{money(detail.totalMinor,report.currency)}</span></span></td></tr></tfoot></table></div>}
  </Card>;
}

export function ReportDetail({detail,listing,role,busy,save,scope,openExpense,exports,createExport,downloadExport,comments,feedback}:{
  detail:Detail;listing:Listing;role:string;busy:boolean;save:Save;scope:string;openExpense:(id:string)=>void;
  exports:FinanceExport[];createExport:()=>void;downloadExport:(batch:FinanceExport,format:'csv'|'pdf')=>void;
  comments:{paged:boolean;ready:boolean;older:()=>void;latest:()=>void};feedback:string;
}) {
  const {report}=detail,{state}=report,finance=['admin','finance'].includes(role);
  const [reassigning,setReassigning]=useState<{id:string;stage:string}|null>(null),reassigned=useLast(reassigning);
  const blocked=detail.exceptions.some(item=>item.severity==='block'&&!item.decision);
  const submitReason=detail.totalIncomplete?'Complete the missing amount or exchange rate before submitting.':blocked?'An authorized reviewer must record a reason for each blocking exception before submitting.':'';
  const decide=(decision:string,reason?:string)=>save({action:'decide',revision:report.revision,stage:state==='manager_review'?'manager':'finance',decision,...(reason?{reason}:{})});
  // The next step of the report is a button. Everything rarer waits in one menu.
  const more:{label:string;run:()=>void}[]=[];
  if(!detail.canEdit&&detail.isOwner&&['submitted','manager_review','finance_review','changes_requested'].includes(state))more.push({label:'Withdraw for a new revision',run:()=>void save({action:'withdraw'})});
  if(detail.canCorrect)more.push({label:'Start authorized correction',run:()=>void save({action:'correct'})});
  if(detail.canArchive)more.push({label:'Archive exported report',run:()=>void save({action:'archive'})});
  if(detail.canRestore)more.push({label:'Restore archived report',run:()=>void save({action:'restore'})});
  if(finance)for(const approval of detail.approvals)if(approval.decision==='pending'&&!approval.active)more.push({label:`Reassign inactive ${approval.stage} reviewer`,run:()=>setReassigning(approval)});
  const primary:ReactNode[]=[];
  if(detail.canStartReview)primary.push(<Button key="start" type="button" disabled={busy} onClick={()=>void save({action:'start_review',revision:report.revision})}>Start manager review</Button>);
  if(state==='changes_requested'&&detail.isOwner)primary.push(<Button key="revise" type="button" disabled={busy} onClick={()=>void save({action:'revise'})}>Open requested changes</Button>);
  if(detail.canDecide)primary.push(<RequestChanges key="changes" disabled={busy} submit={reason=>decide('changes_requested',reason)}/>,<Button key="approve" type="button" disabled={busy} onClick={()=>void decide('approved')}>Approve</Button>);
  if(detail.canExport&&state==='approved')primary.push(<Button key="export" type="button" disabled={busy} onClick={createExport}>Create finance export batch</Button>);
  if(detail.canEdit)primary.push(<Button key="submit" type="button" disabled={busy||Boolean(submitReason)} aria-describedby={submitReason?'submit-disabled-reason':undefined} onClick={()=>void save({action:'submit'})}>Submit for approval</Button>);
  const decided=detail.approvals.filter(approval=>approval.decision!=='pending');
  return <>
    <PageHeading title={report.title} status={<Badge tone={stateTone(state)}>{stateLabel(state)}</Badge>} description={`Version ${report.version} · Total ${money(detail.totalMinor,report.currency)}${detail.totalIncomplete?' (incomplete: one or more lines needs an amount or rate)':''}`}>
      {more.length===1&&<Button type="button" variant="outline" disabled={busy} onClick={more[0].run}>{more[0].label}</Button>}
      {more.length>1&&<DropdownMenu><DropdownMenuTrigger asChild><Button type="button" variant="outline" size="icon" aria-label="More actions" disabled={busy}><MoreHorizontal aria-hidden="true"/></Button></DropdownMenuTrigger><DropdownMenuContent align="end">{more.map(item=><DropdownMenuItem key={item.label} onSelect={item.run}>{item.label}</DropdownMenuItem>)}</DropdownMenuContent></DropdownMenu>}
      {primary}
    </PageHeading>
    <div>
      {submitReason&&detail.canEdit&&<p id="submit-disabled-reason" className="-mt-2 mb-4 flex items-start gap-2 text-sm text-muted-foreground"><TriangleAlert aria-hidden="true" data-widget-icon="attention" className="mt-0.5 size-4 shrink-0"/>{submitReason}</p>}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4"><Expenses detail={detail} listing={listing} open={openExpense}/>
          <Comments detail={detail} save={save} busy={busy} scope={scope} older={comments.older} latest={comments.latest} commentPaged={comments.paged} pageReady={comments.ready} feedback={feedback}/></div>
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
          <Card className="claim-card"><PanelHeading title="Details"/>
            <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-4 gap-y-3 px-6 pt-1 pb-4 text-sm">{[['Status',stateLabel(state)],['Currency',report.currency],['Expenses',String(detail.lines.length)],['Review due',formatDay(report.due_date)],['Updated',report.updated_at?formatTime(report.updated_at):'—']].map(([label,value])=><div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd>{value}</dd></div>)}</dl>
            {detail.canEdit&&<div className="border-t border-(--edge) px-6 py-4"><ReportTextForm key={scope+':title:'+report.version} storageKey={scope+':title'} action="title" initialValue={report.title} busy={busy} save={save}/></div>}
            {finance&&<form key={report.due_date} method="post" className="grid gap-3 border-t border-(--edge) px-6 py-4" onSubmit={event=>{event.preventDefault();void save({action:'dueDate',dueDate:new FormData(event.currentTarget).get('dueDate')||null});}}>
              <DateField name="dueDate" label="Review due date" defaultValue={report.due_date?.slice(0,10)||''}/><Button type="submit" variant="outline" className="justify-self-end" disabled={busy}>Save due date</Button></form>}
          </Card>
          {decided.length>0&&<Card><PanelHeading title="Review history"/><ul data-panel-list="">{decided.map(approval=><li key={approval.id} className="flex-wrap"><span className="min-w-0 flex-1">{stateLabel(approval.stage)}</span><Badge tone={stateTone(approval.decision)}>{stateLabel(approval.decision)}</Badge>{approval.reason&&<p className="w-full text-muted-foreground [overflow-wrap:anywhere]">{approval.reason}</p>}</li>)}</ul></Card>}
          {exports.length>0&&<Card role="region" aria-label="Created finance export batches"><PanelHeading title="Finance export batches" description="An export does not mark a report as paid."/><ul data-panel-list="">{exports.map(batch=><li key={batch.id} className="flex-wrap"><span className="min-w-0 flex-1"><span className="block font-medium">Batch {batch.version}</span>{batch.totalMinor&&batch.currency&&<span className="block text-xs text-muted-foreground">{money(batch.totalMinor,batch.currency)}</span>}</span>
            {(['csv','pdf'] as const).map(format=><Button key={format} type="button" size="sm" variant="outline" aria-label={`Download ${format.toUpperCase()}`} onClick={()=>downloadExport(batch,format)}><Download aria-hidden="true"/>{format.toUpperCase()}</Button>)}</li>)}</ul></Card>}
        </div>
      </div>
    </div>
    <Dialog open={reassigning!==null} onOpenChange={open=>{if(!open)setReassigning(null);}}><DialogContent><form method="post" className="grid gap-5" onSubmit={event=>{
      event.preventDefault();
      const approverId=String(new FormData(event.currentTarget).get('approverId')??'').trim();
      if(approverId)void save({action:'reassign',approvalId:reassigned?.id,approverId}).then(saved=>{if(saved)setReassigning(null);});
    }}>
      <DialogHeader><DialogTitle>Reassign {reassigned?.stage} reviewer</DialogTitle><DialogDescription>The current reviewer is no longer active. Choose who decides instead.</DialogDescription></DialogHeader>
      <TextField name="approverId" label="Active reviewer membership ID" required/>
      {feedback&&feedback!=='Saved.'&&<p role="alert" className="text-sm text-destructive">{feedback}</p>}
      <DialogFooter><DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose><Button type="submit" disabled={busy}>Reassign</Button></DialogFooter>
    </form></DialogContent></Dialog>
  </>;
}
