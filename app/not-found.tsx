import Link from 'next/link';
import { notFoundTitle } from '../lib/page-titles';
import { AuthFrame } from './auth-screen';
import { PageTitle } from './page-title';
export const metadata = { title:notFoundTitle };
export default function NotFound() {
  return <><PageTitle page={notFoundTitle}/><AuthFrame title={notFoundTitle} description="The address may be wrong, or the page has moved."><Link data-action="primary" href="/">Go to Home</Link></AuthFrame></>;
}
