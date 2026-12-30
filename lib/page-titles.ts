export const appName='Neander Expense Management';
/** What the browser tab says: "Page title · App name". Spaces as the browser stores them, so the two can be compared. */
export const pageTitle=(page:string)=>`${page} · ${appName}`.replace(/[\t\n\f\r ]+/g,' ').trim();

/** The signed-in pages, with the words of the side panel. */
export const pages:Record<string,string>={'/':'Home','/claims':'Expense reports','/exports':'Exports','/settings':'Settings'};
export const authTitles={ 'sign-in':'Sign in','sign-up':'Create account','forgot-password':'Reset password','reset-password':'New password',invitation:'Invitation',setup:'Company setup' };
export const notFoundTitle='Page not found',errorTitle='Something went wrong';
