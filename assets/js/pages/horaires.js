/* ===== CONFIG ===== */

const SHEET_URL="https://ecurie-notifications-beta.damiensiri-pro.workers.dev/api/schedules";

const REFRESH=60000;
const FRESHNESS=60000;
const CACHE_KEY="horaires_effectifs_v3";
const CACHE_CONFIRMED_AT_KEY="horaires_confirmed_at";

let syncPending=false;
let syncState="";
let backgroundedAt=null;

/* ===== FORMAT JOUR ===== */

const dayFormatter=new Intl.DateTimeFormat("fr-FR",{
  timeZone:"UTC",weekday:"long",day:"numeric",month:"short"
});

function formatDay(jour,date){
  const label=date ? dayFormatter.format(new Date(date+"T00:00:00Z")).replace(/\.$/,"") : jour;
  return label.charAt(0).toUpperCase()+label.slice(1);
}

/* ===== FORMAT HEURE ===== */

function formatTime(val){

  if(!val) return "--:--";

  let d=new Date(val);

  if(!isNaN(d)){
    return d.toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"});
  }

  return String(val).substring(0,5);

}

function rollingDates(date=new Date()){
  const parts={};
  new Intl.DateTimeFormat("en-CA",{
    timeZone:"Europe/Paris",year:"numeric",month:"2-digit",day:"2-digit"
  }).formatToParts(date).forEach(part=>{
    if(part.type!=="literal") parts[part.type]=part.value;
  });
  const current=new Date(Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day),12));
  const names=["lundi","mardi","mercredi","jeudi","vendredi","samedi","dimanche"];
  const todayIndex=(current.getUTCDay()+6)%7;
  const dates={};
  names.forEach((name,index)=>{
    const day=new Date(current);
    const offset=(index-todayIndex+7)%7;
    day.setUTCDate(current.getUTCDate()+offset);
    dates[day.toISOString().slice(0,10)]=name;
  });
  return dates;
}

/* ===== RENDER ===== */

function renderHoraires(data){

  const list=document.getElementById("list");
  list.innerHTML="";

  data.forEach(row=>{

    if(!row.jour) return;

    const card=document.createElement("div");
    card.className="card";

    let contenu;

    if(row.statut==="ferme"){
      contenu="Fermé";
    }else if(row.statut==="hors-service"){
      contenu="Hors service";
    }else{
      contenu=`${formatTime(row.ouvert)} - ${formatTime(row.ferme)}`;
    }

    card.innerHTML=`
      <img src="image/time.svg">
      <div class="day">${formatDay(row.jour,row.date)}</div>
      <div class="time">${contenu}</div>
    `;

    list.appendChild(card);

  });

  if(syncPending) setSyncState(syncState);

}

/* ===== SYNCHRONISATION ===== */

function getSyncCards(){
  return document.querySelectorAll(".card");
}

function setSyncState(state){
  syncState=state;
  getSyncCards().forEach(card=>{
    card.classList.toggle("is-syncing",state==="syncing");
    card.classList.toggle("is-sync-waiting",state==="waiting");
  });
}

function requireSync(){
  syncPending=true;
  setSyncState("syncing");
}

function confirmSync(){
  syncPending=false;
  setSyncState("");
}

function cacheIsFresh(){
  try{
    const cachedHoraires=localStorage.getItem(CACHE_KEY);
    const confirmedAt=Number(localStorage.getItem(CACHE_CONFIRMED_AT_KEY));
    return Boolean(cachedHoraires) &&
      Number.isFinite(confirmedAt) &&
      Date.now()-confirmedAt<FRESHNESS;
  }catch(e){
    return false;
  }
}

function fetchJson(url){
  const separator=url.includes("?")?"&":"?";
  return fetch(url+separator+"t="+Date.now(),{cache:"no-store"}).then(response=>{
    if(!response.ok) throw new Error("Réponse réseau invalide");
    return response.json();
  });
}

/* ===== LOAD ===== */

function loadHoraires(){

const weekDates=rollingDates();
const schedulesUrl=`${SHEET_URL}?dates=${encodeURIComponent(Object.keys(weekDates).join(","))}`;

fetchJson(schedulesUrl)
.then(horaires=>{

  try{
    localStorage.setItem(CACHE_KEY,JSON.stringify(horaires));
    localStorage.setItem(CACHE_CONFIRMED_AT_KEY,String(Date.now()));
  }catch(e){}

  renderHoraires(resolveWeeklyHoraires(horaires,weekDates));

  if(syncPending) confirmSync();

})
.catch(()=>{
  if(syncPending) setSyncState("waiting");
});

}

function resolveWeeklyHoraires(payload,weekDates){
  const days=Object.entries(weekDates);
  if(Array.isArray(payload)){
    const datesByDay=new Map(days.map(([date,jour])=>[jour,date]));
    return payload.map(row=>({...row,date:datesByDay.get(row.jour?.toLowerCase())}));
  }
  return days.map(([date,jour])=>{
    const rows=payload?.[date]||[];
    const schedule=rows.find(row=>row.jour===jour);
    return {...schedule,jour,date};
  });
}

/* ===== CACHE INSTANT ===== */

try{
  const cachedHoraires=localStorage.getItem(CACHE_KEY);
  if(cachedHoraires) renderHoraires(resolveWeeklyHoraires(JSON.parse(cachedHoraires),rollingDates()));
}catch(e){}

if(!cacheIsFresh()) requireSync();

/* ===== REFRESH ===== */

loadHoraires();
setInterval(loadHoraires,REFRESH);

document.addEventListener("visibilitychange",()=>{

  if(document.visibilityState==="hidden"){
    backgroundedAt=Date.now();
    return;
  }

  if(backgroundedAt===null) return;

  const timeAway=Date.now()-backgroundedAt;
  backgroundedAt=null;

  if(timeAway>=FRESHNESS && !cacheIsFresh()){
    requireSync();
    loadHoraires();
  }

});

window.addEventListener("online",()=>{
  if(syncPending) loadHoraires();
});

window.addEventListener("pwa-data-changed",loadHoraires);
