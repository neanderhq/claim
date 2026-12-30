'use client';
import { errorTitle } from '../lib/page-titles';
import { AuthFrame } from './auth-screen';
import { PageTitle } from './page-title';
export default function ErrorPage({reset}:{reset:()=>void}) {
  return <><PageTitle page={errorTitle}/><AuthFrame title={errorTitle} description="This page could not be shown. Try again."><button type="button" data-action="primary" onClick={reset}>Try again</button></AuthFrame></>;
}
