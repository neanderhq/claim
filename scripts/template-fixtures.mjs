import { createHash } from 'node:crypto';
export function fixtureId(key){const hex=createHash('sha256').update('claim-template:'+key).digest('hex');return `${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-a${hex.slice(17,20)}-${hex.slice(20,32)}`;}
export const companyId=fixtureId('company');
export const people=[
 {name:'Avery Chen',email:'admin@claim.test',role:'admin'},
 {name:'Maya Singh',email:'manager@claim.test',role:'manager'},
 {name:'Jordan Lee',email:'finance@claim.test',role:'finance'},
 {name:'Sam Rivera',email:'sam@claim.test',role:'employee'},
 {name:'Alex Morgan',email:'alex@claim.test',role:'employee'},
 {name:'Noor Patel',email:'noor@claim.test',role:'employee'},
].map(person=>({...person,id:fixtureId('user:'+person.email),memberId:fixtureId('member:'+person.email)}));
export const reports=[
 {title:'Client workshop',state:'draft',owner:3,merchant:'NORTH STAR COFFEE',amount:'18.40',receipt:'coffee.png'},
 {title:'Regional client visit',state:'submitted',owner:4,merchant:'CENTRAL RAIL TICKETS',amount:'89.50',receipt:'rail-text.pdf'},
 {title:'Design offsite',state:'manager_review',owner:3,merchant:'RIVER HOUSE KITCHEN',amount:'64.25',receipt:'dinner.jpg'},
 {title:'Partner planning visit',state:'finance_review',owner:5,merchant:'HARBOR VIEW HOTEL',amount:'142.80',receipt:'hotel-scan.pdf'},
 {title:'November rail travel',state:'approved',owner:3,merchant:'CENTRAL RAIL TICKETS',amount:'89.50',receipt:'rail-text.pdf'},
 {title:'Project discovery lunch',state:'changes_requested',owner:4,merchant:'NORTH STAR COFFEE',amount:'18.40',receipt:'coffee.png'},
].map((report,index)=>({...report,id:fixtureId('report:'+index),lineId:fixtureId('line:'+index),receiptId:fixtureId('receipt:'+index)}));
