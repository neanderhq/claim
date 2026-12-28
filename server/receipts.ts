import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { PDFDocument, PDFName, PDFDict, PDFArray } from 'pdf-lib';
import { HttpError } from './http';
export const MAX_RECEIPT_BYTES=10000000;
export const MAX_PIXELS=20000000;
const MAX_CONCURRENT_RECEIPT_UPLOADS=2;
const RECEIPT_BODY_TIMEOUT_MS=30_000;
const MAX_CONCURRENT_RECEIPT_DECODES=2;
const receiptBusyMessage='Receipt processing is busy. Try again shortly.';
let activeReceiptUploads=0;
let activeReceiptDecodes=0;

export async function withReceiptUpload<T>(work:()=>Promise<T>):Promise<T> {
  if(activeReceiptUploads>=MAX_CONCURRENT_RECEIPT_UPLOADS)throw new HttpError(503,receiptBusyMessage);
  activeReceiptUploads++;
  try {
    return await work();
  } finally {
    activeReceiptUploads--;
  }
}

// PDF safety checks adapted from team_esignature/server/pdf.ts. Preserve the
// original bytes; rejecting active content is preferable to rewriting evidence.
export async function inspectReceipt(bytes:Buffer,mime:string,filename:string) {
  if(!bytes.length || bytes.length>MAX_RECEIPT_BYTES) throw new HttpError(413,'Receipts must be between 1 byte and 10 MB.');
  const png=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  const jpeg=bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
  const pdf=bytes.subarray(0,5).toString()==='%PDF-';
  const actual=png?'image/png':jpeg?'image/jpeg':pdf?'application/pdf':'';
  const extensions:Record<string,RegExp>={ 'image/png':/\.png$/i,'image/jpeg':/\.jpe?g$/i,'application/pdf':/\.pdf$/i };
  const ext=extensions[actual];
  if(!actual || actual!==mime || !ext?.test(filename))throw new HttpError(415,'Choose a JPEG, PNG or PDF whose file type matches its contents.');
  // Both decoders use resources in this web process. Reject excess work without queueing it.
  if(activeReceiptDecodes>=MAX_CONCURRENT_RECEIPT_DECODES)throw new HttpError(503,receiptBusyMessage);
  activeReceiptDecodes++;
  try {
    if(pdf) {
      const doc=await PDFDocument.load(bytes,{ignoreEncryption:false,throwOnInvalidObject:true,updateMetadata:false});
      if(doc.isEncrypted || doc.getPageCount()<1 || doc.getPageCount()>50)throw new Error();
      const seen=new Set<unknown>();
      function scan(obj:unknown) {
        if(seen.has(obj))return;seen.add(obj);
        if(obj instanceof PDFDict){for(const key of ['JS','JavaScript','OpenAction','AA','EmbeddedFiles','XFA','Launch','RichMedia','A','AcroForm'])if(obj.has(PDFName.of(key)))throw new Error();for(const [,v]of obj.entries())scan(v);}
        else if(obj instanceof PDFArray)for(const v of obj.asArray())scan(v);
      }
      for(const [,obj]of doc.context.enumerateIndirectObjects())scan(obj);
      for(const page of doc.getPages()){
        if(page.node.lookupMaybe(PDFName.of('Annots'),PDFArray)?.size() || page.node.has(PDFName.of('UserUnit')))throw new Error();
        const {width,height}=page.getSize();
        if(width<72||height<72||width>2000||height>2000||Math.ceil(width*200/72)*Math.ceil(height*200/72)>MAX_PIXELS)throw new Error();
      }
    } else {
      await sharp(bytes,{limitInputPixels:MAX_PIXELS,failOn:'warning'}).rotate().png().toBuffer();
    }
  }catch {throw new HttpError(415,'Receipt cannot be decoded safely. Use an unencrypted, non-interactive PDF (up to 50 pages) or an image up to 20 megapixels.');}
  finally {activeReceiptDecodes--;}
  return {mime:actual,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
}
export async function receiptBody(request:Request) {
  if(Number(request.headers.get('content-length'))>MAX_RECEIPT_BYTES)throw new HttpError(413,'Receipt exceeds 10 MB.');
  const signal=AbortSignal.any([request.signal,AbortSignal.timeout(RECEIPT_BODY_TIMEOUT_MS)]);
  const interrupted=()=>new HttpError(408,request.signal.aborted?'Receipt upload was cancelled.':'Receipt upload timed out.');
  if(signal.aborted)throw interrupted();

  const reader=request.body?.getReader();
  if(!reader)throw new HttpError(400,'Choose a receipt.');
  // Cancel the pending read without waiting for the stream's cleanup.
  const cancel=()=>{void reader.cancel(signal.reason).catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  let size=0;
  const chunks:Uint8Array[]=[];
  try {
    while(true){
      const {done,value}=await reader.read();
      signal.throwIfAborted();
      if(done)break;
      size+=value.byteLength;
      if(size>MAX_RECEIPT_BYTES){
        cancel();
        throw new HttpError(413,'Receipt exceeds 10 MB.');
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks,size);
  } catch(error) {
    if(signal.aborted)throw interrupted();
    throw error;
  } finally {
    signal.removeEventListener('abort',cancel);
    reader.releaseLock();
  }
}
