'use client';
import { errorTitle, pageTitle } from '../lib/page-titles';
import { AuthFrame } from './auth-screen';
import './globals.css';
/** Shown when even the frame of the app fails, so it brings its own document. */
export default function GlobalError({reset}:{reset:()=>void}) {
  return <html lang="en"><head><title>{pageTitle(errorTitle)}</title></head><body><AuthFrame title={errorTitle} description="This page could not be shown. Try again."><button type="button" data-action="primary" onClick={reset}>Try again</button></AuthFrame></body></html>;
}
