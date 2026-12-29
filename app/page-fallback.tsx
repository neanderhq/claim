import { PageHeading } from '../components/house/app-shell';
import { PageSkeleton, Shimmer } from '../components/house/motion';
import { ReportTable } from './report-parts';
import { listDescription } from './reports-list';

/** A page on its way, in the shape it will have: its real title and shimmer for the rest. */
export function PageFallback({path}:{path:string}) {
  if(path==='/claims')return <PageSkeleton label="Loading expense reports…"><PageHeading title="Expense reports" description={listDescription}/><div className="mb-4 flex flex-wrap gap-2"><Shimmer className="h-9 flex-1 rounded-lg max-md:h-11"/><Shimmer className="h-9 w-80 max-w-full rounded-lg max-md:h-11"/></div><div data-table-frame="" className="overflow-clip"><ReportTable label="Expense reports"/></div></PageSkeleton>;
  if(path==='/')return <PageSkeleton label="Loading home…"><div className="mb-6 grid gap-2"><Shimmer className="h-8 w-56 rounded-lg"/><Shimmer className="h-5 w-72 max-w-full rounded"/></div>
    <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">{[0,1,2,3].map(item=><Shimmer key={item} className="h-[94px] rounded-[14px]"/>)}</div><Shimmer className="h-72 rounded-[14px]"/></PageSkeleton>;
  if(path==='/exports')return <PageSkeleton label="Loading exports…"><PageHeading title="Exports" description="The files made for your accounts. Exported does not mean paid."/><Shimmer className="h-64 rounded-[14px]"/></PageSkeleton>;
  return <PageSkeleton label="Loading settings…"><PageHeading title="Settings"/>
    <div className="flex min-w-0 flex-col gap-6 min-[901px]:flex-row min-[901px]:gap-10"><Shimmer className="h-11 rounded-lg min-[901px]:h-96 min-[901px]:w-52"/>
      <div className="min-w-0 flex-1"><Shimmer className="mb-4 h-12 w-64 max-w-full rounded-lg"/><Shimmer className="h-56 rounded-[14px]"/></div></div></PageSkeleton>;
}
