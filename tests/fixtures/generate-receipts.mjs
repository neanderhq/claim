// Synthetic receipts only. Regenerate deliberately; committed bytes are the test inputs.
import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { writeFile } from 'node:fs/promises';
import sharp from 'sharp';
const receipts=[
 {file:'coffee.png',merchant:'NORTH STAR COFFEE',date:'23/11/2026',amount:'18.40',currency:'EUR',items:['2 Cappuccino                  8.40','2 Breakfast rolls            10.00']},
 {file:'dinner.jpg',merchant:'RIVER HOUSE KITCHEN',date:'11/22/2026',amount:'64.25',currency:'USD',items:['Business dinner              54.25','Service                      10.00']},
 {file:'hotel-scan.pdf',merchant:'HARBOR VIEW HOTEL',date:'21.11.2026',amount:'142.80',currency:'GBP',items:['One night stay              120.00','Breakfast                    22.80']}
];
for(const receipt of receipts){
 const canvas=createCanvas(1100,1100),ctx=canvas.getContext('2d');ctx.fillStyle='#fffdf7';ctx.fillRect(0,0,1100,1100);ctx.fillStyle='#171717';ctx.font='bold 43px Arial';ctx.fillText(receipt.merchant,65,100);ctx.font='30px Arial';
 const lines=['45 Market Street','Receipt # 2386',receipt.date,'',...receipt.items,'-------------------------------------',`TOTAL ${receipt.currency} ${receipt.amount}`,'Card payment - thank you','','SYNTHETIC TEST RECEIPT'];
 lines.forEach((line,index)=>ctx.fillText(line,65,170+index*65));
 const png=canvas.toBuffer('image/png');let bytes=png;
 if(receipt.file.endsWith('.jpg'))bytes=await sharp(png).jpeg({quality:88}).toBuffer();
 if(receipt.file.endsWith('.pdf')){const doc=await PDFDocument.create(),page=doc.addPage([396,396]),image=await doc.embedPng(png);page.drawImage(image,{x:0,y:0,width:396,height:396});bytes=await doc.save();}
 await writeFile(new URL(receipt.file,import.meta.url),bytes);
}
const pdf=await PDFDocument.create(),page=pdf.addPage([396,500]),font=await pdf.embedFont(StandardFonts.Helvetica);
['CENTRAL RAIL TICKETS','Receipt # 7832','2026-11-20','Intercity business travel','TOTAL EUR 89.50','SYNTHETIC TEST RECEIPT'].forEach((line,index)=>page.drawText(line,{x:30,y:450-index*48,size:16,font}));
await writeFile(new URL('rail-text.pdf',import.meta.url),await pdf.save());
await writeFile(new URL('receipts.json',import.meta.url),JSON.stringify([...receipts.map(({file,merchant,date,amount,currency})=>({file,merchant,date,amount,currency})),{file:'rail-text.pdf',merchant:'CENTRAL RAIL TICKETS',date:'2026-11-20',amount:'89.50',currency:'EUR'}],null,2)+'\n');
