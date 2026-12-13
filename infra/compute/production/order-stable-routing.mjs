const sleep=ms=>new Promise(r=>setTimeout(r,ms));

export async function stableRevision(origin,revision,request=fetch){
 try{
  const r=await request(origin+'/healthz',{method:'GET',redirect:'error',cache:'no-store',
   signal:AbortSignal.timeout(5000),headers:{Accept:'application/json','Cache-Control':'no-cache'}});
  const exact=r.status===200&&r.headers.get('x-tando-revision')===revision;
  await r.body?.cancel();return exact;
 }catch{return false;}
}
export async function waitForStable(origin,revision,{request=fetch,pause=sleep}={}){
 while(!await stableRevision(origin,revision,request))await pause(2000);
}
