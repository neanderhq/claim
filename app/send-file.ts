/** Sends one file and says how much of it has gone. */
export function sendFile(url:string,file:File,headers:Record<string,string>,progress:(percent:number)=>void,signal:AbortSignal) {
  return new Promise<void>((resolve,reject)=>{
    const request=new XMLHttpRequest(),stop=()=>request.abort();
    request.open('POST',url);
    for(const [name,value] of Object.entries(headers))request.setRequestHeader(name,value);
    request.upload.onprogress=event=>{if(event.lengthComputable)progress(Math.round(event.loaded/event.total*100));};
    request.onload=()=>{
      if(request.status<300)return resolve();
      let message='The receipt could not be saved. Try again.';
      try{message=JSON.parse(request.responseText).error||message;}catch{/* The answer was not from the app. */}
      reject(new Error(message));
    };
    request.onerror=()=>reject(new Error('The connection was lost. Check it and try again.'));
    request.onabort=()=>reject(new Error('Stopped.'));
    request.onloadend=()=>signal.removeEventListener('abort',stop);
    signal.addEventListener('abort',stop);
    request.send(file);
  });
}
