// The built-in PDF font has the Western European letters and the euro sign. Another letter loses its accent, or becomes a question mark.
const printable=/[\x20-\x7E\u00A1-\u00FF\u20AC\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026]/;
export function pdfText(value:unknown){
  return [...String(value??'').normalize('NFC')].map(letter=>{
    if(printable.test(letter))return letter;
    if(/\s/.test(letter))return ' ';
    return letter.normalize('NFKD').replace(/\p{M}/gu,'').replace(/[^\x20-\x7E]/g,'?')||'?';
  }).join('');
}
