/** A calendar day as YYYY-MM-DD, whatever was stored. A revision may hold the day as a moment: midnight where it was written, in universal time.
 *  The nearest midnight gives the day back for every zone within twelve hours. */
export function storedDay(value:unknown) {
  if(value===null||value===undefined||value==='')return '';
  const text=value instanceof Date?value.toISOString():String(value);
  if(!/^\d{4}-\d{2}-\d{2}T/.test(text))return text;
  const moment=Date.parse(text);
  return Number.isNaN(moment)?text:new Date(moment+12*60*60*1000).toISOString().slice(0,10);
}
