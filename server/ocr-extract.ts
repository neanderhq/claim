import { calendarDate, exponent } from '../lib/expense-money';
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
const totalLine=(s:string)=>/(?:\bTOTAL\b|\bTOTALE\b|AMOUNT DUE|\bSUMME\b)/i.test(s)&&!/SUB\s*TOTAL/i.test(s);
const moneyPattern=/\d{1,3}(?:[.,' ]\d{3})+(?:[.,]\d{1,3})?|\d+(?:[.,]\d{1,3})?/g;
function parseAmount(raw:string,currency:string){
 let text=raw.replace(/[ ']/g,''),ambiguous=false;
 const dot=text.lastIndexOf('.'),comma=text.lastIndexOf(',');
 if(dot>=0&&comma>=0){const decimal=Math.max(dot,comma),sep=text[decimal],group=sep==='.'?',':'.';text=text.split(group).join('');const idx=text.lastIndexOf(sep);text=text.slice(0,idx).split(sep).join('')+'.'+text.slice(idx+1);}
 else if(dot>=0||comma>=0){const sep=dot>=0?'.':',',idx=text.lastIndexOf(sep),digits=text.length-idx-1;const exp=exponent(currency);if(digits===3){if(exp===3){ambiguous=true;text=text.slice(0,idx)+'.'+text.slice(idx+1);}else text=text.slice(0,idx)+text.slice(idx+1);}else text=text.slice(0,idx)+'.'+text.slice(idx+1);}
 const [whole,fraction='']=text.split('.');
 const normalized=`${BigInt(whole)}${fraction?'.'+fraction:''}`;
 return {value:normalized,ambiguous};
}
export function extractReceipt(lines:OcrLine[],locale='en-GB',companyCurrency='USD'):Extraction {
 const merchant=lines.find(l=>/[a-z]{3}/i.test(l.text)&&!/(synthetic|development|receipt|invoice|tax invoice|welcome|thank you|scontrino|beleg)/i.test(l.text));
 let date=candidate(null),currency=candidate(null),amount=candidate(null);
 const amounts:{raw:string;line:OcrLine;total:boolean}[]=[];
 const isoCodes=Intl.supportedValuesOf('currency');
 for(const line of lines){
  const rawDate=line.text.match(/\b(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.](?:\d{4}|\d{2})|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})\b/);
  if(rawDate&&!date.value)date=candidate(parsedDate(rawDate[0],locale),line,rawDate[0],`calendar date (${locale})`);
  if(rawDate)continue;
  for(const m of line.text.matchAll(moneyPattern))amounts.push({raw:m[0],line,total:totalLine(line.text)});
 }
 const totals=amounts.filter(a=>a.total),currencySource=totals.length?totals.map(a=>a.line):lines;
 for(const line of currencySource){
  const codeMatch=line.text.match(/\b([A-Z]{3})\s?\d|\d\s?([A-Z]{3})\b/)??(totalLine(line.text)?line.text.match(/\b([A-Z]{3})\b/):null);
  const code=codeMatch?.[1]??codeMatch?.[2];
  if(code&&isoCodes.includes(code)){currency=candidate(code,line,code);break;}
  const symbol=line.text.match(/[€£¥$]/);if(symbol){const map:Record<string,string>={'€':'EUR','£':'GBP','¥':'JPY','$':['USD','CAD','AUD','NZD','SGD','HKD'].includes(companyCurrency)?companyCurrency:'USD'};currency=candidate(map[symbol[0]],line,symbol[0],'symbol inference');if(['¥','$'].includes(symbol[0])){currency.confidence=Math.min(currency.confidence,79);currency.state='uncertain';}break;}
 }
 const usedCurrency=currency.value??companyCurrency,labelled=amounts.filter(a=>a.total),pool=labelled.length?labelled:amounts,chosen=pool[0];
 if(chosen){const parsed=parseAmount(chosen.raw,usedCurrency);amount=candidate(parsed.value,chosen.line,chosen.raw,chosen.total?'total label':'largest monetary amount');if(parsed.ambiguous)amount.state='uncertain';}
 return {merchant:candidate(merchant?.text.trim()??null,merchant),date,amount,currency,locale};
}
