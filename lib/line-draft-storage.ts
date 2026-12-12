export type DraftStorage={getItem(key:string):string|null;setItem(key:string,value:string):void;removeItem(key:string):void};
export type DraftElements={namedItem(name:string):{type?:string;value?:string;checked?:boolean}|null};

function parseLineDraft(raw:string|null):Record<string,unknown>|null{
  if(!raw)return null;
  const value:unknown=JSON.parse(raw);
  return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
}

export function readLineDraft(storage:DraftStorage,key:string):Record<string,unknown>|null{
  return parseLineDraft(storage.getItem(key));
}

export function writeLineDraft(storage:DraftStorage,key:string,value:Record<string,unknown>){storage.setItem(key,JSON.stringify(value));}
export function clearLineDraft(storage:DraftStorage,key:string){storage.removeItem(key);}

export function restoreDraft(elements:DraftElements,values:Record<string,unknown>){
  for(const [name,value]of Object.entries(values)){const field=elements.namedItem(name);if(!field)continue;if(field.type==='checkbox')field.checked=value===true;else if('value'in field)field.value=String(value??'');}
}

export async function saveThenClear(save:(values:Record<string,unknown>)=>Promise<boolean>,storage:DraftStorage,key:string){
  const submitted=storage.getItem(key);
  const values=parseLineDraft(submitted);if(!values)return false;
  if(!await save(values))return false;
  try{
    if(storage.getItem(key)===submitted)clearLineDraft(storage,key);
  }catch{/* A saved report stays saved if storage cleanup is unavailable. */}
  return true;
}
