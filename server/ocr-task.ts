// A separate finite process bounds PDF parsing, rasterization and Tesseract.
// The parent kills this process after 60 seconds, including its worker threads.
import sharp from 'sharp';
import { createWorker } from 'tesseract.js';
import { resolve } from 'node:path';
import { extractReceipt, type OcrLine } from './ocr-extract';
import { MAX_PIXELS } from './receipts';
async function run(bytes:Buffer,mime:string,locale:string,companyCurrency:string) {
  let input=bytes;
  if(mime==='application/pdf'){
    const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loadingTask=getDocument({data:new Uint8Array(bytes),useSystemFonts:true,useWorkerFetch:false});
    const doc=await loadingTask.promise;
    try{
      const page=await doc.getPage(1),text=await page.getTextContent();
      const rows=new Map<number,string[]>();
      for(const item of text.items)if('str' in item){const y=Math.round(item.transform[5]);rows.set(y,[...(rows.get(y)??[]),item.str]);}
      const lines=[...rows.entries()].sort((a,b)=>b[0]-a[0]).map(([,parts])=>parts.join(' ')).filter(s=>s.trim());
      if(lines.join('').length>=20)return extractReceipt(lines.map(text=>({text,words:text.split(/\s+/).map(text=>({text,confidence:100}))})),locale,companyCurrency);
      const {createCanvas}=await import('@napi-rs/canvas');
      const viewport=page.getViewport({scale:200/72});
      if(viewport.width*viewport.height>MAX_PIXELS)throw new Error('PDF page exceeds raster limit');
      const canvas=createCanvas(Math.ceil(viewport.width),Math.ceil(viewport.height));
      await page.render({canvas:canvas as never,canvasContext:canvas.getContext('2d') as never,viewport}).promise;
      input=canvas.toBuffer('image/png');
    }finally{await loadingTask.destroy();}
  }else input=await sharp(input,{limitInputPixels:MAX_PIXELS}).rotate().flatten({background:'#fff'}).png().toBuffer();
  const worker=await createWorker('eng',1,{langPath:resolve('assets/ocr'),gzip:true,cacheMethod:'none',errorHandler:()=>{}});
  const timer=setTimeout(()=>{void worker.terminate();},58000);
  try{
    const {data}=await worker.recognize(input,{}, {blocks:true,text:true});
    const lines:OcrLine[]=data.blocks?.flatMap(b=>b.paragraphs.flatMap(p=>p.lines.map(l=>({text:l.text,words:l.words.map(w=>({text:w.text,confidence:w.confidence}))}))))??[];
    return extractReceipt(lines,locale,companyCurrency);
  }finally{clearTimeout(timer);await worker.terminate();}
}
let raw='';process.stdin.setEncoding('utf8');
process.stdin.on('data',chunk=>{raw+=chunk;if(raw.length>14000000)process.exit(1);});
process.stdin.on('end',async()=>{try{const {bytes,mime,locale,companyCurrency}=JSON.parse(raw);const result=await run(Buffer.from(bytes,'base64'),mime,locale,companyCurrency);process.stdout.write(JSON.stringify(result));}catch{process.stderr.write('Receipt extraction failed; enter fields manually or retry.');process.exitCode=1;}});
