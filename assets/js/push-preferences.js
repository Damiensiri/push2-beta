const PUSH_API="https://ecurie-notifications-beta.damiensiri-pro.workers.dev/api/push";
const INSTALLATION_KEY="ecurie_beta_push_installation";

export async function initializePushPreferences(user,token){
  if(!user?.id)return;

  const invitation=document.getElementById("pushInvitation");
  const controls=document.getElementById("pushSettings");
  const enable=document.getElementById("activatePushBtn");
  const disable=document.getElementById("deactivatePushBtn");
  const feedback=document.getElementById("pushSettingsMessage");
  const browserPermission=()=>globalThis.Notification?.permission||"default";
  let installation=localStorage.getItem(INSTALLATION_KEY);
  if(!installation){
    installation=crypto.randomUUID();
    localStorage.setItem(INSTALLATION_KEY,installation);
  }
  const key=`ecurie_beta_push_preference:${user.id}:${installation}`;
  function readLocal(){
    try{return JSON.parse(localStorage.getItem(key));}catch{return null;}
  }
  if(!invitation&&!controls&&browserPermission()!=="granted"&&!readLocal()?.pending)return;
  const preferencePath="preference?"+new URLSearchParams({installationId:installation});
  let choice=readLocal()?.choice||null;
  let choiceConfirmed=Boolean(choice);
  let choiceVersion=0;
  let sdk=null;
  let busy=false;
  let syncRequest=null;

  async function api(path,method="GET",body=null){
    if(localStorage.getItem("ecurie_beta_session")!==token)throw new Error("Session modifiée");
    const response=await fetch(`${PUSH_API}/${path}`,{
      method,cache:"no-store",
      headers:{authorization:"Bearer "+token,...(body?{"content-type":"application/json"}:{})},
      ...(body?{body:JSON.stringify(body)}:{})
    });
    if(!response.ok)throw new Error("Réglage des notifications indisponible");
    return response.json();
  }

  function storeLocal(value,pending=false){
    localStorage.setItem(key,JSON.stringify({choice:value,pending}));
    choice=value;
  }

  function syncChoice(){
    if(syncRequest)return syncRequest;
    const pending=readLocal();
    if(!pending?.pending)return Promise.resolve();
    syncRequest=api(preferencePath,"PUT",{choice:pending.choice}).then(()=>{
      const latest=readLocal();
      if(latest?.choice===pending.choice&&latest.pending)storeLocal(latest.choice);
    }).catch(()=>{}).finally(()=>{
      syncRequest=null;
      const latest=readLocal();
      if(latest?.pending&&latest.choice!==pending.choice)void syncChoice();
    });
    return syncRequest;
  }

  async function loadChoice(){
    if(readLocal()?.pending){await syncChoice();return;}
    const version=choiceVersion;
    try{
      const data=await api(preferencePath);
      if(version===choiceVersion&&!readLocal()?.pending){
        choiceConfirmed=true;
        storeLocal(data.choice);
      }
    }catch(error){}
  }

  const subscription=()=>sdk?.User?.PushSubscription;
  const permission=()=>sdk?.Notifications?.permissionNative||browserPermission();
  const supported=()=>sdk?.Notifications?.isPushSupported?.()===true;

  async function saveSubscription(id,method="PUT"){
    if(!id)return;
    await api("subscription",method,{subscriptionId:id,installationId:installation});
  }

  function updateControls(){
    if(!controls)return;
    controls.hidden=false;
    const allowed=choice==="accepted";
    const declined=choice==="declined";
    const native=permission();
    const active=allowed&&native==="granted"&&subscription()?.optedIn===true;
    enable.hidden=active;
    enable.disabled=busy||!supported()||native==="denied";
    disable.hidden=declined;
    disable.disabled=busy;
    const label=active?"Notifications actives sur cet appareil.":
      declined?"Notifications désactivées sur cet appareil.":
      native==="denied"?"Notifications bloquées dans les réglages de cet appareil.":
      !supported()?"Sur iPhone, ouvrez la PWA depuis l’écran d’accueil pour activer les notifications.":
      allowed?"Notifications à activer sur cet appareil.":"Choisissez si vous souhaitez recevoir des notifications sur cet appareil.";
    feedback.textContent=label+(readLocal()?.pending?" Choix en attente de synchronisation.":"");
  }

  async function verifySubscription(){
    updateControls();
    const current=subscription();
    if(!current)return;
    if(choice==="declined"){
      if(current.optedIn===true)await current.optOut();
      await saveSubscription(current.id,"DELETE");
    }else if(choice==="accepted"&&permission()==="granted"&&current.optedIn===true){
      await saveSubscription(current.id);
    }
    updateControls();
  }

  async function setChoice(value){
    if(busy)return;
    busy=true;
    choiceVersion++;
    choiceConfirmed=true;
    storeLocal(value,true);
    invitation?.close();
    updateControls();
    const saved=syncChoice();
    try{
      if(value==="accepted"&&supported()){
        // Invoke the native prompt in the tap handler, before awaiting the server.
        if(permission()==="default")await sdk.Notifications.requestPermission();
        if(permission()==="granted"&&subscription()?.optedIn!==true)await subscription().optIn();
      }
      await saved;
      await verifySubscription();
    }catch(error){}
    finally{busy=false;updateControls();}
  }

  function mountActions(){
    enable?.addEventListener("click",()=>setChoice("accepted"));
    disable?.addEventListener("click",()=>setChoice("declined"));
    document.getElementById("pushInviteAccept")?.addEventListener("click",()=>setChoice("accepted"));
    document.getElementById("pushInviteDecline")?.addEventListener("click",()=>setChoice("declined"));
    invitation?.addEventListener("cancel",event=>{
      event.preventDefault();
      void setChoice("declined");
    });
    window.addEventListener("online",()=>syncChoice().then(verifySubscription).catch(()=>{}));
    window.addEventListener("storage",event=>{
      if(event.key!==key)return;
      choiceVersion++;
      choice=readLocal()?.choice||null;
      if(choice)invitation?.close();
      if(!busy)verifySubscription().catch(()=>{});
    });
    document.addEventListener("visibilitychange",()=>{
      if(document.visibilityState==="visible")loadChoice().then(verifySubscription).catch(()=>{});
    });
  }

  mountActions();
  await loadChoice();
  updateControls();
  if(!invitation&&!controls&&browserPermission()!=="granted")return;
  if(invitation&&choice==="declined"&&!controls&&browserPermission()!=="granted")return;

  // Typical Site settings can inject the vendor prompt independently of our own dialog.
  const style=document.createElement("style");
  style.textContent="#onesignal-slidedown-container,.onesignal-slidedown-container,#onesignal-popover-container,.onesignal-popover-container{display:none!important}";
  document.head.appendChild(style);

  window.OneSignalDeferred=window.OneSignalDeferred||[];
  window.EcuriePushIdentity={
    async logout(){
      if(!sdk)return;
      try{await saveSubscription(subscription()?.id,"DELETE");}catch(error){}
      try{await sdk.logout();}catch(error){}
    }
  };
  window.OneSignalDeferred.push(async OneSignal=>{
    try{
      await OneSignal.init({appId:"186e6f3b-def4-4b8e-8700-650456ff93cc",notifyButton:{enable:false},welcomeNotification:{disable:true},
        serviceWorkerPath:"push2-beta/OneSignalSDKWorker.js",serviceWorkerParam:{scope:"/push2-beta/"},
        promptOptions:{slidedown:{prompts:[{type:"push",autoPrompt:false}]}}});
      await OneSignal.login(`beta-user-${user.id}`);
      sdk=OneSignal;
      subscription().addEventListener("change",()=>{if(!busy)verifySubscription().catch(()=>{});});
      sdk.Notifications.addEventListener("permissionChange",()=>{if(!busy)verifySubscription().catch(()=>{});});
      await verifySubscription().catch(()=>{});
      if(invitation&&choiceConfirmed&&choice===null&&supported())invitation.showModal();
    }catch(error){
      if(feedback)feedback.textContent="Réglages de notification indisponibles pour le moment.";
    }
  });

  if(!document.querySelector("script[data-onesignal-beta]")){
    const script=document.createElement("script");
    script.src="https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js";
    script.defer=true;
    script.dataset.onesignalBeta="";
    document.head.appendChild(script);
  }
}
