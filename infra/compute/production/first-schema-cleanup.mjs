const need=(ok,code)=>{if(!ok)throw Error(code);};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export async function stopOwnedVersion(sdk,id,serviceId,{attempts=5,pause=sleep,expectedLive=null}={}){
 let verified=false;
 for(let attempt=0;attempt<attempts;attempt++){
  const app=await sdk.showApp({appId:serviceId}).catch(()=>null);
  const version=await sdk.showDeployment({deploymentId:id}).catch(()=>null);
  if(app?.isOk()&&version?.isOk()){
   need(app.value.id===serviceId&&(app.value.latestDeploymentId??null)===expectedLive&&id!==expectedLive&&
     version.value.id===id&&version.value.serviceId===serviceId,'version_stop_refused');
   if(version.value.status==='stopped')return;
   verified=true;break;
  }
  await pause(2000);
 }
 need(verified,'version_stop_unverified');
 const stopped=await sdk.stopDeployment({deploymentId:id});
 if(stopped.isErr())throw Error('version_stop_failed');
 for(let attempt=0;attempt<30;attempt++){
  // A transient rejected GET must not discard the remaining readback polls.
  const state=await sdk.showDeployment({deploymentId:id}).catch(()=>null);
  if(state?.isOk()){
   need(state.value.id===id&&state.value.serviceId===serviceId,'version_stop_refused');
   if(state.value.status==='stopped')return;
  }
  await pause(2000);
 }
 throw Error('version_stop_unverified');
}
