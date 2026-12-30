/** What the reports list says about one status in one currency. */
export type StatusTotal={state:string;currency:string;count:number;total_minor:string;incomplete:boolean};
export type Amount={currency:string;minor:bigint;count:number;incomplete:boolean};
export type Step={key:string;label:string;states:string[];count:number;amounts:Amount[]};

const steps=[
  {key:'changes',label:'Changes requested',states:['changes_requested']},
  {key:'drafts',label:'Drafts',states:['draft']},
  {key:'review',label:'In review',states:['submitted','manager_review','finance_review']},
  {key:'approved',label:'Approved',states:['approved']},
];

/** The four steps with their reports and money. Each currency keeps its own sum. The currency most people look for comes first: the company's own, or else the one with the most reports. */
export function homeSteps(totals:readonly StatusTotal[],companyCurrency:string):{currency:string;steps:Step[]} {
  const counted=totals.filter(row=>row.count>0&&steps.some(step=>step.states.includes(row.state))),reports=new Map<string,number>();
  for(const row of counted)reports.set(row.currency,(reports.get(row.currency)??0)+row.count);
  const order=[...reports].sort(([a,x],[b,y])=>Number(b===companyCurrency)-Number(a===companyCurrency)||y-x||a.localeCompare(b)).map(([currency])=>currency);
  return {currency:order[0]??companyCurrency,steps:steps.map(step=>{
    const rows=counted.filter(row=>step.states.includes(row.state));
    return {...step,count:rows.reduce((sum,row)=>sum+row.count,0),amounts:order.flatMap(currency=>{
      const own=rows.filter(row=>row.currency===currency);
      return own.length?[{currency,minor:own.reduce((sum,row)=>sum+BigInt(row.total_minor),0n),count:own.reduce((sum,row)=>sum+row.count,0),incomplete:own.some(row=>row.incomplete)}]:[];
    })};
  })};
}
