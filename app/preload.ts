// The reads behind the pages, shared by the pages and by loading ahead on hover or focus.
import { api } from './api-client';
import { claimsApi, type Detail, type Listing } from './claims-api';
import { warm } from './kept';

export type Filters={mine:boolean;status:string;category:string;from:string;to:string;q:string};
/** The home page links to a part of the list. Reviewers start with what waits for them. */
export function startFilters(params:URLSearchParams,role?:string):Filters {
  const queue=params.get('queue'),status=params.get('status')??'';
  return {mine:queue?queue==='mine':!status&&['manager','finance'].includes(String(role)),status,category:'',from:'',to:'',q:''};
}
export function listQuery(filters:Filters,page=0) {
  const query=new URLSearchParams({page:String(page),size:'25'});
  if(filters.status)query.set('status',filters.status);
  if(filters.category)query.set('category',filters.category);
  if(filters.q)query.set('q',filters.q);
  if(filters.from)query.set('from',filters.from);
  if(filters.to)query.set('to',filters.to);
  if(filters.mine)query.set('queue','mine');
  return query.toString();
}

export type HomeData={recent:Listing;queue:Listing};
export async function readHome(company:string,member:string):Promise<HomeData> {
  const read=(query:string)=>claimsApi(company,member,'?'+query) as Promise<Listing>;
  const [recent,queue]=await Promise.all([read('page=0&size=6'),read('page=0&size=6&queue=mine')]);
  return {recent,queue};
}
export const readReport=(company:string,member:string,id:string):Promise<Detail>=>claimsApi(company,member,'?'+new URLSearchParams({id}));
export const readList=(company:string,member:string,query:string):Promise<Listing>=>claimsApi(company,member,'?'+query);
export const keys={
  home:(member:string)=>`${member}:home`,list:(member:string,query:string)=>`${member}:list:${query}`,
  report:(member:string,id:string)=>`${member}:report:${id}`,settings:(member:string)=>`${member}:settings`,exports:(member:string)=>`${member}:exports`,sessions:'sessions',
};

let scope:{company:string;member:string;role:string}|null=null;
/** Says whose pages may be loaded ahead. Nothing is loaded before someone is signed in. */
export function setPreloadScope(next:typeof scope) {scope=next;}
export function warmPage(href:string) {
  if(!scope)return;
  const {company,member,role}=scope,url=new URL(href,window.location.origin),id=url.searchParams.get('id');
  if(url.pathname==='/')void warm(keys.home(member),()=>readHome(company,member));
  else if(url.pathname==='/claims'&&id)void warm(keys.report(member,id),()=>readReport(company,member,id));
  else if(url.pathname==='/claims') {
    const query=listQuery(startFilters(url.searchParams,role));
    void warm(keys.list(member,query),()=>readList(company,member,query));
  } else if(url.pathname==='/settings') {
    void warm(keys.settings(member),()=>api('/api/settings',undefined,company));
    if(url.searchParams.get('section')==='devices')void warm(keys.sessions,()=>api('/api/auth/list-sessions'));
  }
  else if(url.pathname==='/exports')void warm(keys.exports(member),()=>api('/api/export',undefined,company));
}
