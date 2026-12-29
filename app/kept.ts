// What each page showed last, so a page that was open before is there at once while it refreshes.
// It lives in this tab's memory only. The server still checks access on every request.
const kept=new Map<string,unknown>(),asking=new Set<string>();
const most=80;
let round=0;

export const recall=<T,>(key:string)=>kept.get(key) as T|undefined;
/** The same for a page being drawn. Without a key there is nothing to show. */
export const useKept=<T,>(key:string|null)=>key===null?undefined:recall<T>(key);
export function keep(key:string,value:unknown) {
  kept.delete(key);kept.set(key,value);
  if(kept.size>most)kept.delete(kept.keys().next().value!);
}
/** For sign-out, another account and lost access. Answers still on their way are dropped too. */
export function forgetAll() {kept.clear();asking.clear();round++;}
/** Loads something ahead. It stays silent: the page itself reports what goes wrong. */
export async function warm(key:string,read:()=>Promise<unknown>) {
  if(kept.has(key)||asking.has(key))return;
  const started=round;
  asking.add(key);
  try {const value=await read();if(started===round&&!kept.has(key))keep(key,value);}
  catch {/* The page asks again when it opens. */}
  finally {if(started===round)asking.delete(key);}
}
