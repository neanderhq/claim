import { calendarDate } from '../lib/expense-money';
export type OcrWord={text:string;confidence:number};
export type OcrLine={text:string;words:OcrWord[]};
export type Candidate={value:string|null;confidence:number;state:'ok'|'uncertain'|'failed';source:string;method:string};
export type Extraction={merchant:Candidate;date:Candidate;amount:Candidate;currency:Candidate;locale:string};
function candidate(value:string|null,line?:OcrLine,matched?:string,method='matched words'):Candidate {
  const words=line?.words.filter(w=>!matched || matched.toLowerCase().includes(w.text.toLowerCase().trim()) || w.text.toLowerCase().includes(matched.toLowerCase()))??[];
  const confidence=value&&words.length?Math.round(words.reduce((sum,w)=>sum+w.confidence,0)/words.length):0;
  return {value,confidence,state:!value||confidence<50?'failed':confidence<80?'uncertain':'ok',source:line?.text??'',method};
}
function parsedDate(raw:string,locale:string) {
  const months=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  let year:string,month:string,day:string;
  const iso=raw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/),numeric=raw.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/),named=raw.match(/^(\d{1,2})\s+([a-z]{3,9})\s+(\d{4})$/i);
  if(iso)[,year,month,day]=iso;
  else if(numeric){year=numeric[3].length===2?'20'+numeric[3]:numeric[3];[day,month]=locale==='en-US'?[numeric[2],numeric[1]]:[numeric[1],numeric[2]];}
  else if(named){day=named[1];month=String(months.indexOf(named[2].slice(0,3).toLowerCase())+1);year=named[3];}
  else return null;
  try{return calendarDate(`${year}-${month.padStart(2,'0')}-${day.padStart(2,'0')}`);}catch{return null;}
}
export function extractReceipt(lines:OcrLine[],locale='en-GB',companyCurrency='USD'):Extraction {
  const merchant=lines.find(l=>/[a-z]{3}/i.test(l.text)&&!/(synthetic|development|receipt|invoice|tax invoice|welcome|thank you|scontrino|beleg)/i.test(l.text));
  let date=candidate(null),currency=candidate(null),amount=candidate(null);
  const amounts:{value:string;units:bigint;line:OcrLine;raw:string;total:boolean}[]=[];
  for(const line of lines){
    const rawDate=line.text.match(/\b(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.](?:\d{4}|\d{2})|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})\b/);
    if(rawDate && !date.value)date=candidate(parsedDate(rawDate[0],locale),line,rawDate[0],`calendar date (${locale})`);
    const isoCodes=Intl.supportedValuesOf('currency');
    const code=[...line.text.matchAll(/\b[A-Z]{3}\b/g)].find(m=>isoCodes.includes(m[0]));
    const symbol=line.text.match(/[€£¥$]/);
    if(code)currency=candidate(code[0],line,code[0]);
    else if(symbol&&!currency.value){const map:Record<string,string>={'€':'EUR','£':'GBP','¥':'JPY','$':['USD','CAD','AUD','NZD','SGD','HKD'].includes(companyCurrency)?companyCurrency:'USD'};currency=candidate(map[symbol[0]],line,symbol[0],'symbol inference');if(['¥','$'].includes(symbol[0])){currency.confidence=Math.min(currency.confidence,79);currency.state='uncertain';}}
    // Date and receipt numbers are excluded. Locale decimal punctuation is
    // normalized as text; comparison uses a fixed 3-digit integer scale.
    if(rawDate)continue;
    for(const m of line.text.matchAll(/(?<![\d/.])\b(\d{1,9}(?:[.,]\d{2,3})?)\b(?![\d/.])/g)){
      const raw=m[1],value=raw.replace(',','.'),[w,f='']=value.split('.');
      if(!/[.,]/.test(raw)&&!/(TOTAL|TOTALE|AMOUNT DUE|SUMME|JPY)/i.test(line.text))continue;
      amounts.push({value,units:BigInt(w)*1000n+BigInt(f.padEnd(3,'0')),line,raw,total:/(?:\bTOTAL\b|\bTOTALE\b|AMOUNT DUE|\bSUMME\b)/i.test(line.text)&&!/SUB\s*TOTAL/i.test(line.text)});
    }
  }
  const labelled=amounts.filter(a=>a.total),pool=labelled.length?labelled:amounts;
  const chosen=pool.sort((a,b)=>a.units>b.units?-1:a.units<b.units?1:0)[0];
  if(chosen)amount=candidate(chosen.value,chosen.line,chosen.raw,chosen.total?'total label':'largest monetary amount');
  return {merchant:candidate(merchant?.text.trim()??null,merchant),date,amount,currency,locale};
}
