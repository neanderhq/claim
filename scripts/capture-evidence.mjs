import fs from 'node:fs/promises';
import { chromium } from '@playwright/test';
const origin=process.argv[2]||'http://127.0.0.1:4001';
const out='docs/evidence/screenshots';await fs.mkdir(out,{recursive:true});
const browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}});const errors=[];page.on('pageerror',error=>errors.push(error.message));
await page.goto(origin,{waitUntil:'networkidle'});await page.screenshot({path:`${out}/landing-desktop.png`,fullPage:true});
await page.getByRole('link',{name:'Sign in'}).click();await page.getByLabel('Email').fill('employee@claim.local');await page.getByLabel('Password').fill('ChangeMe-LocalOnly!');await page.getByRole('button',{name:'Sign in'}).click();await page.waitForURL(origin+'/');await page.screenshot({path:`${out}/dashboard-desktop.png`,fullPage:true});
await page.setViewportSize({width:390,height:844});await page.reload({waitUntil:'networkidle'});await page.screenshot({path:`${out}/dashboard-phone.png`,fullPage:true});
await fs.writeFile('docs/evidence/browser-console.json',JSON.stringify({origin,errors,phoneWidth:390,desktopWidth:1440},null,2));await browser.close();console.log(JSON.stringify({screenshots:3,errors}));
