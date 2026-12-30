'use client';
import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Download, MoreHorizontal, Paperclip, Plus, ReceiptText, TriangleAlert } from 'lucide-react';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '../components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../components/ui/dropdown-menu';
import { Textarea } from '../components/ui/textarea';
import { PanelHeading } from '../components/house/app-shell';
import { avatarInitials, avatarStyle, InitialsAvatar } from '../components/house/initials-avatar';
import type { Comment, Detail, Exception, FinanceExport, Listing, Save } from './claims-api';
import { DateField } from './date-field';
import { EditTitle, EditValue } from './edit-in-place';
import { ExportReports } from './export-files';
import { Confirm, ConfirmDiscard, EmptyState, Field, formatDay, grouped, money, Person, roleLabel, RowMenu, SelectField, stateLabel, stateTone, useLast, When } from './parts';

function CommentForm({storageKey,busy,save}:{storageKey:string;busy:boolean;save:Save}) {
  const form=useRef<HTMLFormElement>(null);
  useLayoutEffect(()=>{
    const input=form.current?.elements.namedItem('body') as HTMLTextAreaElement|null;
    try {
      const draft=sessionStorage.getItem(storageKey);
      if(input && draft!==null)input.value=draft;
    } catch {/* Browser storage may be unavailable. */}
  },[storageKey]);
  function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input=event.currentTarget.elements.namedItem('body') as HTMLTextAreaElement;
    void save({action:'comment',body:input.value},()=>{
      try { sessionStorage.removeItem(storageKey); } catch {/* The server has saved the text. */}
      input.value='';
    });
  }
  return <form ref={form} method="post" className="grid gap-3" onSubmit={submit}
    onChange={event=>{
      const value=new FormData(event.currentTarget).get('body');
      try { if(typeof value==='string')sessionStorage.setItem(storageKey,value); } catch {/* Manual entry remains available. */}
    }}>
    <Field label="Add a comment"><Textarea name="body" maxLength={4000} required rows={3} readOnly={busy}/></Field>
    <Button type="submit" variant="outline" className="justify-self-end" disabled={busy}>Post comment</Button>
  </form>;
}

function RequestChanges({disabled,submit}:{disabled:boolean;submit:(reason:string)=>Promise<boolean>}) {
  const [open,setOpen]=useState(false),[reason,setReason]=useState(''),[failed,setFailed]=useState(false),[asking,setAsking]=useState(false);
  function close() {setOpen(false);setFailed(false);setReason('');}
  async function send(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!reason.trim()){setFailed(true);return;}
    if(await submit(reason.trim()))close();
    else setFailed(true);
  }
  return <Dialog open={open} onOpenChange={next=>{if(next)setOpen(true);else if(disabled)return;else if(reason.trim())setAsking(true);else close();}}>
    <DialogTrigger asChild><Button type="button" variant="outline" disabled={disabled}>Request changes</Button></DialogTrigger>
    <DialogContent><form method="post" onSubmit={send} className="grid gap-5">
      <DialogHeader><DialogTitle>Request changes</DialogTitle><DialogDescription>The submitter will see this reason with the review decision.</DialogDescription></DialogHeader>
      <Field label="Reason"><Textarea name="reason" required rows={4} maxLength={1200} value={reason} onChange={event=>{setReason(event.target.value);setFailed(false);}}/></Field>
      {failed&&<p role="alert" className="text-sm text-destructive">Check the reason and current report status before retrying. Your message is still here.</p>}
      <DialogFooter><DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose><Button type="submit" disabled={disabled||!reason.trim()}>Send request</Button></DialogFooter>
    </form><ConfirmDiscard open={asking} onOpenChange={setAsking} onConfirm={close}/></DialogContent>
  </Dialog>;
}

function CommentItem({comment,busy,edit,remove}:{comment:Comment;busy:boolean;edit:()=>void;remove:()=>void}) {
  return <li className="flex gap-3 px-6 py-3 text-sm"><span data-avatar="small" aria-hidden="true" style={avatarStyle(comment.author_id,comment.author)}>{avatarInitials(comment.author)}</span>
    <div className="min-w-0 flex-1"><p className="flex flex-wrap items-baseline gap-x-2"><strong className="font-medium">{comment.author}</strong><span className="text-xs text-muted-foreground"><When at={comment.created_at}/>{comment.removed_at?' · removed':comment.edited?' · edited':''}</span></p>
      <p className={`mt-0.5 whitespace-pre-wrap [overflow-wrap:anywhere] ${comment.removed_at?'text-muted-foreground':''}`}>{comment.removed_at?'This comment was removed.':comment.body}</p></div>
    {!comment.removed_at&&comment.canManage&&<DropdownMenu><DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label={`More for comment by ${comment.author}`} disabled={busy}><MoreHorizontal aria-hidden="true"/></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end"><DropdownMenuItem onSelect={edit}>Edit comment</DropdownMenuItem><DropdownMenuItem destructive onSelect={remove}>Remove comment</DropdownMenuItem></DropdownMenuContent></DropdownMenu>}
  </li>;
}

function Comments({detail,save,busy,scope,older,latest,feedback,commentPaged,pageReady}:{detail:Detail;save:Save;busy:boolean;scope:string;older:()=>void;latest:()=>void;feedback:string;commentPaged:boolean;pageReady:boolean}) {
  const [editing,setEditing]=useState<Comment|null>(null),[removing,setRemoving]=useState<Comment|null>(null),edited=useLast(editing);
  const text=useRef<HTMLTextAreaElement>(null),[asking,setAsking]=useState(false);
  return <Card role="region" aria-label="Comments"><PanelHeading title="Comments"/>
    {(commentPaged||detail.olderCommentsBefore)&&<div className="flex flex-wrap gap-2 px-6 pb-3">
      {commentPaged&&<Button type="button" size="sm" variant="outline" disabled={busy} onClick={latest}>Latest comments</Button>}
      {detail.olderCommentsBefore&&<Button type="button" size="sm" variant="outline" disabled={busy||!pageReady} onClick={older}>Older comments</Button>}</div>}
    {detail.comments.length>0&&<ul className="divide-y divide-(--edge)">{detail.comments.map(comment=><CommentItem key={comment.id} comment={comment} busy={busy} edit={()=>setEditing(comment)} remove={()=>setRemoving(comment)}/>)}</ul>}
    <div className={detail.comments.length?'border-t border-(--edge) px-6 py-5':'px-6 pt-1 pb-5'}><CommentForm key={scope+':comment'} storageKey={scope+':comment'} busy={busy} save={save}/></div>
    <Dialog open={editing!==null} onOpenChange={open=>{if(open||busy)return;if(text.current&&text.current.value.trim()!==(editing?.body??'').trim())setAsking(true);else setEditing(null);}}><DialogContent>
      <form key={edited?.id} method="post" className="grid gap-5" onSubmit={event=>{
        event.preventDefault();
        const body=String(new FormData(event.currentTarget).get('body')??'');
        if(body.trim())void save({action:'edit_comment',commentId:edited?.id,body}).then(saved=>{if(saved)setEditing(null);});
      }}>
        <DialogHeader><DialogTitle>Edit comment</DialogTitle><DialogDescription>Everyone on this report sees that it was edited.</DialogDescription></DialogHeader>
        <Field label="Comment"><Textarea ref={text} name="body" required rows={4} maxLength={4000} defaultValue={edited?.body??''}/></Field>
        {feedback&&feedback!=='Saved.'&&<p role="alert" className="text-sm text-destructive">{feedback}</p>}
        <DialogFooter><DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose><Button type="submit" disabled={busy}>Save comment</Button></DialogFooter>
      </form><ConfirmDiscard open={asking} onOpenChange={setAsking} onConfirm={()=>setEditing(null)}/></DialogContent></Dialog>
    <Confirm open={removing!==null} onOpenChange={open=>{if(!open)setRemoving(null);}} title="Remove this comment?" description="Others will see that a comment was removed." action="Remove comment" onConfirm={()=>void save({action:'remove_comment',commentId:removing?.id})}/>
  </Card>;
}

// What is wrong with an expense, in the fewest words. What its owner can fix comes first.
const kinds:[string,string][]=[['missing_fields','Incomplete'],['missing_receipt','Receipt missing'],['category_threshold','Above the limit'],['identical_receipt','Receipt used before']];
const warning=(items:Exception[])=>items.every(item=>item.here)?'Same receipt twice':kinds.find(([type])=>items.some(item=>item.type===type))?.[1]??(items.some(item=>item.severity==='block')?'Needs review':'Possible duplicate');

/** Why a draft cannot be sent yet, and who can change that. */
function whatIsMissing(detail:Detail) {
  if(!detail.lines.length)return 'Add an expense before you submit.';
  const open=detail.exceptions.filter(item=>item.severity==='block'&&!item.decision),has=(type:string)=>open.some(item=>item.type===type);
  if(has('missing_fields')||detail.totalIncomplete)return 'Complete the expenses marked “Incomplete” before you submit.';
  if(!open.length)return '';
  if(open.every(item=>item.here))return 'The same receipt is on an expense more than once. Open the marked expense and delete one.';
  const alone=detail.canOverride;
  if(detail.reasonAsked)return 'A reviewer has been asked for a reason. You get an email as soon as you can submit.';
  if(has('missing_receipt'))return alone?'Add the missing receipt, or open the expense and record why there is none.':'Add the missing receipt. If you have none, ask a reviewer for a reason.';
  return alone?'Open the marked expense and record a reason before you submit.':'A reviewer must give a reason for the marked expense before you submit.';
}

function Expenses({detail,listing,open}:{detail:Detail;listing:Listing;open:(id:string)=>void}) {
  const {lines,report,canEdit}=detail;
  const add=canEdit&&<Button type="button" variant="outline" onClick={()=>open('new')}><Plus aria-hidden="true"/>Add expense</Button>;
  return <Card><PanelHeading title="Expenses">{lines.length>0&&add}</PanelHeading>
    {!lines.length?<EmptyState compact icon={ReceiptText} title="No expenses yet" action={add}>{canEdit?'Add each cost with its receipt, then submit the report.':'This report has no expenses.'}</EmptyState>
      :<div data-table-scroll="" role="region" aria-label="Expenses" tabIndex={0} className="overflow-x-auto"><table className="w-full border-collapse"><thead><tr><th>Expense</th><th className="max-md:hidden">Date</th><th className="max-md:hidden">Category</th><th className="max-sm:hidden">Receipt</th><th className="text-right!">Amount</th></tr></thead>
        <tbody>{lines.map((line,index)=>{
          const receipts=detail.receipts.filter(item=>item.line_id===line.id).length,blocked=detail.exceptions.filter(item=>item.lineId===line.id&&!item.decision);
          return <tr key={line.id} data-record-row="" className="cursor-pointer transition-colors duration-150 hover:bg-secondary" onClick={event=>{if(!(event.target as HTMLElement).closest('button'))open(line.id);}}>
            <td className="[overflow-wrap:anywhere]"><button type="button" className="cursor-pointer text-left font-medium hover:underline" aria-label={`Open expense ${index+1}, ${line.merchant||'incomplete merchant'}`} onClick={()=>open(line.id)}>{line.merchant||'Incomplete merchant'}</button>
              {line.purpose&&<span className="block text-xs text-muted-foreground">{line.purpose}</span>}
              {blocked.length>0&&<span className="mt-1 flex items-center gap-1 text-xs text-[#794705] dark:text-[#f4cb82]"><TriangleAlert aria-hidden="true" className="size-3.5 shrink-0"/>{warning(blocked)}</span>}</td>
            <td className="whitespace-nowrap max-md:hidden">{formatDay(line.expense_date)}</td>
            <td className="max-md:hidden">{listing.categories.find(item=>item.id===line.category_id)?.name??'—'}</td>
            <td className="max-sm:hidden">{receipts?<span className="inline-flex items-center gap-1.5"><Paperclip aria-hidden="true" className="size-4 text-muted-foreground"/>{receipts}</span>:<span className="text-muted-foreground">None</span>}</td>
            <td className="text-right whitespace-nowrap tabular-nums">{line.company_minor===null?<span className="text-muted-foreground">Incomplete</span>:money(line.company_minor,line.company_currency)}
              {line.original_amount&&line.original_currency!==line.company_currency&&<span className="block text-xs text-muted-foreground">{line.original_currency} {grouped(line.original_amount)}</span>}</td></tr>;})}</tbody>
        <tfoot><tr><td colSpan={5} className="border-t border-(--edge) px-6 py-3"><span className="flex items-center justify-between text-sm font-medium"><span>Total</span><span className="tabular-nums">{money(detail.totalMinor,report.currency)}</span></span></td></tr></tfoot></table></div>}
  </Card>;
}

function History({detail}:{detail:Detail}) {
  const decided=detail.approvals.filter(approval=>approval.decision!=='pending');
  if(!decided.length&&!detail.removedReceipts.length)return null;
  return <Card><PanelHeading title="Review history"/><ul data-panel-list="" aria-label="Review history">{decided.map(approval=>{const own=approval.decision==='approved'&&approval.approver_id===detail.report.owner_id,told=/^Approved by the owner/.test(approval.reason??'');return <li key={approval.id} className="items-start! py-4!">
    <InitialsAvatar id={approval.approver_id} name={approval.approver_name} size="small"/>
    {/* One below the other at every width, so a badge never squeezes the name. */}
    <div className="min-w-0 flex-1 [overflow-wrap:anywhere]"><p className="font-medium">{approval.approver_name}</p>
      <p className="text-xs text-muted-foreground">{stateLabel(approval.stage)}{approval.decided_at&&<> · <span className="whitespace-nowrap"><When at={approval.decided_at}/></span></>}</p>
      <p className="mt-2 flex"><Badge tone={own?'warning':stateTone(approval.decision)}>{own&&!told?'Approved by the owner':stateLabel(approval.decision)}</Badge></p>
      {approval.reason&&<p className="mt-2 whitespace-pre-line text-muted-foreground">{approval.reason}</p>}</div></li>;})}
    {detail.removedReceipts.map(item=><li key={item.id} className="items-start! py-4!"><InitialsAvatar id={detail.report.owner_id} name={detail.report.owner_name} size="small"/>
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]"><p className="font-medium">{detail.report.owner_name}</p><p className="text-xs text-muted-foreground">Receipt deleted · <span className="whitespace-nowrap"><When at={item.created_at}/></span></p>
        <p className="mt-2 text-muted-foreground">{item.filename}</p></div></li>)}</ul></Card>;
}

function PassOn({detail,open,close,busy,save,feedback}:{detail:Detail;open:boolean;close:()=>void;busy:boolean;save:Save;feedback:string}) {
  const shown=useLast(open?detail:null)?.approvals.find(approval=>approval.decision==='pending'),reviewers=useLast(open?detail.reviewers:null);
  return <Dialog open={open} onOpenChange={next=>{if(!next)close();}}><DialogContent><form method="post" className="grid gap-5" onSubmit={event=>{
      event.preventDefault();
      const approverId=new FormData(event.currentTarget).get('approverId');
      if(approverId)void save({action:'reassign',approvalId:shown?.id,approverId}).then(saved=>{if(saved)close();});
    }}>
      <DialogHeader><DialogTitle>Pass on this review</DialogTitle><DialogDescription>{shown?.active?`The ${shown.stage} review waits for ${shown.approver_name}.`:`${shown?.approver_name} is no longer active.`} The new reviewer gets an email.</DialogDescription></DialogHeader>
      <SelectField name="approverId" label="New reviewer" required placeholder="Choose a person" options={(reviewers??[]).map(person=>({value:person.id,label:`${person.name} (${roleLabel(person.role)})`,person}))}/>
      {feedback&&feedback!=='Saved.'&&<p role="alert" className="text-sm text-destructive">{feedback}</p>}
      <DialogFooter><DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose><Button type="submit" disabled={busy}>Pass on</Button></DialogFooter>
    </form></DialogContent></Dialog>;
}

export function ReportDetail({detail,listing,company,role,busy,save,rename,scope,openExpense,downloadExport,exported,comments,feedback}:{
  detail:Detail;listing:Listing;company:string;role:string;busy:boolean;save:Save;rename:(title:string)=>Promise<string>;scope:string;openExpense:(id:string)=>void;
  downloadExport:(batch:FinanceExport,format:'csv'|'pdf')=>void;exported:(message:string)=>void;
  comments:{paged:boolean;ready:boolean;older:()=>void;latest:()=>void};feedback:string;
}) {
  const {report}=detail,{state}=report,finance=['admin','finance'].includes(role),exports=detail.financeExports??[];
  const [passing,setPassing]=useState(false),[deleting,setDeleting]=useState(false);
  const missing=detail.canEdit?whatIsMissing(detail):'';
  const decide=(decision:string,reason?:string)=>save({action:'decide',revision:report.revision,stage:state==='manager_review'?'manager':'finance',decision,...(reason?{reason}:{})});
  const pending=['submitted','manager_review','finance_review'].includes(state)?detail.approvals.find(approval=>approval.decision==='pending'):undefined;
  // The next step of the report is a button. Everything rarer waits in one menu.
  const more:{label:string;run:()=>void;destructive?:boolean}[]=[];
  if(!detail.canEdit&&detail.isOwner&&['submitted','manager_review','finance_review','changes_requested'].includes(state))more.push({label:'Withdraw',run:()=>void save({action:'withdraw'})});
  if(detail.canReassign)more.push({label:'Pass on this review',run:()=>setPassing(true)});
  if(detail.canCorrect)more.push({label:'Reopen for a correction',run:()=>void save({action:'correct'})});
  if(detail.canArchive)more.push({label:'Archive',run:()=>void save({action:'archive'})});
  if(detail.canRestore)more.push({label:'Restore',run:()=>void save({action:'restore'})});
  if(detail.canDelete)more.push({label:'Delete draft',run:()=>setDeleting(true),destructive:true});
  const primary:ReactNode[]=[];
  if(detail.canStartReview)primary.push(<Button key="start" type="button" disabled={busy} onClick={()=>void save({action:'start_review',revision:report.revision})}>Start manager review</Button>);
  if(state==='changes_requested'&&detail.isOwner)primary.push(<Button key="revise" type="button" disabled={busy} onClick={()=>void save({action:'revise'})}>Make changes</Button>);
  if(detail.canDecide)primary.push(<RequestChanges key="changes" disabled={busy} submit={reason=>decide('changes_requested',reason)}/>,<Button key="approve" type="button" disabled={busy} onClick={()=>void decide('approved')}>Approve</Button>);
  if(detail.canExport&&state==='approved')primary.push(<ExportReports key="export" company={company} done={exported}/>);
  if(detail.canAskReason)primary.push(<Button key="ask" type="button" variant="outline" disabled={busy} onClick={()=>void save({action:'ask_reason'})}>Ask for a reason</Button>);
  if(detail.canEdit)primary.push(<Button key="submit" type="button" disabled={busy||Boolean(missing)} aria-describedby={missing?'submit-disabled-reason':undefined} onClick={()=>void save({action:'submit'})}>Submit for approval</Button>);
  const note=missing||(!detail.isOwner&&state==='draft'&&detail.reasonAsked&&detail.canOverride?`${report.owner_name} asks for your reason. Open the marked expense and record it.`:'');
  const facts:[string,ReactNode][]=[['Employee',<Person key="owner" id={report.owner_id} name={report.owner_name}/>],['Status',stateLabel(state)]];
  if(pending)facts.push(['Waiting for',<Person key="waiting" id={pending.approver_id} name={!pending.active?`${pending.approver_name}, who is no longer active`:pending.stage==='finance'&&pending.approver_id!==report.owner_id?`${pending.approver_name} or another finance reviewer`:pending.approver_name}/>]);
  facts.push(['Currency',report.currency],['Expenses',String(detail.lines.length)],['Review due',finance?<EditValue label="Edit review due date" value={formatDay(report.due_date)} busy={busy} save={form=>save({action:'dueDate',dueDate:form.get('dueDate')||null})}>
    <DateField bare name="dueDate" label="Review due date" defaultValue={report.due_date?.slice(0,10)||''}/></EditValue>:formatDay(report.due_date)],['Updated',<When key="updated" at={report.updated_at}/>]);
  return <>
    <div data-page-heading=""><div className="max-w-full"><div data-title-row="">{detail.canEdit?<EditTitle key={scope} title={report.title} name="Report title" maxLength={160} storageKey={scope+':title'} busy={busy} save={rename}/>:<h1>{report.title}</h1>}<Badge tone={stateTone(state)}>{stateLabel(state)}</Badge></div>
      <p>{detail.isOwner?'Your report':`By ${report.owner_name}`} · Total {money(detail.totalMinor,report.currency)}{detail.totalIncomplete&&' so far'}</p></div>
      {(more.length>0||primary.length>0)&&<div data-heading-actions="">
        {more.length===1&&!more[0].destructive&&<Button type="button" variant="outline" disabled={busy} onClick={more[0].run}>{more[0].label}</Button>}
        {(more.length>1||more[0]?.destructive)&&<DropdownMenu><DropdownMenuTrigger asChild><Button type="button" variant="outline" size="icon" aria-label="More actions" disabled={busy}><MoreHorizontal aria-hidden="true"/></Button></DropdownMenuTrigger><DropdownMenuContent align="end">{more.map(item=><DropdownMenuItem key={item.label} destructive={item.destructive} onSelect={item.run}>{item.label}</DropdownMenuItem>)}</DropdownMenuContent></DropdownMenu>}
        {primary}</div>}
    </div>
    <div>
      {note&&<p id="submit-disabled-reason" className="-mt-2 mb-4 flex items-start gap-2 text-sm text-muted-foreground"><TriangleAlert aria-hidden="true" data-widget-icon="attention" className="mt-0.5 size-4 shrink-0"/>{note}</p>}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4"><Expenses detail={detail} listing={listing} open={openExpense}/>
          <Comments detail={detail} save={save} busy={busy} scope={scope} older={comments.older} latest={comments.latest} commentPaged={comments.paged} pageReady={comments.ready} feedback={feedback}/></div>
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
          <Card className="claim-card"><PanelHeading title="Details"/>
            <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-4 gap-y-3 px-6 pt-1 pb-5 text-sm">{facts.map(([label,value])=><div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd className="[overflow-wrap:anywhere]">{value}</dd></div>)}</dl>
          </Card>
          <History detail={detail}/>
          {exports.length>0&&<Card role="region" aria-label="Exports of this report"><PanelHeading title="Exports"/><ul data-panel-list="">{exports.map(batch=><li key={batch.id}><span className="min-w-0 flex-1 font-medium">Export {batch.version}</span>
            <RowMenu label={`More for export ${batch.version}`}>{(['csv','pdf'] as const).map(format=><DropdownMenuItem key={format} onSelect={()=>downloadExport(batch,format)}><Download aria-hidden="true"/>Download {format.toUpperCase()}</DropdownMenuItem>)}</RowMenu></li>)}</ul></Card>}
        </div>
      </div>
    </div>
    <PassOn detail={detail} open={passing&&detail.canReassign} close={()=>setPassing(false)} busy={busy} save={save} feedback={feedback}/>
    <Confirm open={deleting} onOpenChange={setDeleting} title={`Delete “${report.title}”?`} description="Its expenses, receipts and comments are deleted too. This cannot be undone." action="Delete draft" onConfirm={()=>void save({action:'delete'})}/>
  </>;
}
