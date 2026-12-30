import { PageLoader } from './page-loader';

const labels:Record<string,string>={'/':'Loading home…','/claims':'Loading expense reports…','/exports':'Loading exports…'};
/** A page on its way. */
export function PageFallback({path}:{path:string}) {return <PageLoader label={labels[path]??'Loading settings…'}/>;}
