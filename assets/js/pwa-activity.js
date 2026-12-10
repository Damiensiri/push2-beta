const ENDPOINT="https://ecurie-notifications-beta.damiensiri-pro.workers.dev/api/activity";
const REPORT_INTERVAL=30_000;
const IDLE_TIMEOUT=120_000;
const MAX_ACTIVE_SECONDS=8*60*60;

export function trackPageActivity(token){
  const filename=location.pathname.split("/").pop()||"index.html";
  const page=filename.replace(/\.html$/,"");
  if(page==="admin"||!crypto.randomUUID)return;

  const visitId=crypto.randomUUID();
  let tick=performance.now();
  let idleAt=tick+IDLE_TIMEOUT;
  let visible=!document.hidden;
  let visited=visible;
  let activeMilliseconds=0;
  let acknowledgedSeconds=-1;

  function accrue(){
    const now=performance.now();
    if(visible)activeMilliseconds+=Math.max(0,Math.min(now,idleAt)-tick);
    tick=now;
    return now;
  }

  function report(keepalive=false){
    accrue();
    if(!visited||localStorage.getItem("ecurie_beta_session")!==token)return;
    const activeSeconds=Math.min(MAX_ACTIVE_SECONDS,Math.floor(activeMilliseconds/1000));
    if(activeSeconds<=acknowledgedSeconds)return;
    fetch(ENDPOINT,{
      method:"POST",keepalive,
      headers:{authorization:"Bearer "+token,"content-type":"application/json"},
      body:JSON.stringify({visitId,page,activeSeconds})
    }).then(response=>{
      if(response.ok)acknowledgedSeconds=Math.max(acknowledgedSeconds,activeSeconds);
    }).catch(()=>{});
  }

  function resume(){
    if(document.hidden)return;
    idleAt=accrue()+IDLE_TIMEOUT;
    visible=true;
    if(!visited){
      visited=true;
      report();
    }
  }

  function pause(){
    accrue();
    visible=false;
    report(true);
  }

  for(const event of ["pointerdown","touchstart","keydown","scroll"]){
    window.addEventListener(event,()=>{
      if(visible)idleAt=accrue()+IDLE_TIMEOUT;
    },{passive:true,capture:true});
  }
  document.addEventListener("visibilitychange",()=>document.hidden?pause():resume());
  window.addEventListener("pagehide",pause);
  window.addEventListener("pageshow",event=>{if(event.persisted)resume();});
  window.addEventListener("online",()=>report());
  setInterval(()=>{if(visible)report();},REPORT_INTERVAL);
  report();
}
