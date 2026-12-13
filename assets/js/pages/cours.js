(()=>{
  const API='https://ecurie-notifications-beta.damiensiri-pro.workers.dev';
  const token=()=>localStorage.getItem('ecurie_beta_session')||'';
  const grid=document.getElementById('upcomingGrid'),planningList=document.getElementById('planningList'),weekDays=document.getElementById('weekDays'),status=document.getElementById('courseStatus');
  const weekNumber=document.getElementById('weekNumber'),weekRange=document.getElementById('weekRange'),dialog=document.getElementById('courseDialog'),dialogContent=document.getElementById('courseDialogContent');
  let riderColor=window.RiderColors.create();
  let weekStart=monday(new Date()),data=null,category='owners',upcomingLimit=3;
  const esc=value=>String(value??'').replace(/[&<>'"]/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[char]));
  const iso=date=>{const local=new Date(date.getTime()-date.getTimezoneOffset()*60000);return local.toISOString().slice(0,10)};
  function monday(date){const copy=new Date(date);copy.setHours(12,0,0,0);copy.setDate(copy.getDate()-((copy.getDay()+6)%7));return copy}
  function plus(date,days){const value=new Date(date);value.setDate(value.getDate()+days);return value}
  function formatDate(value,options){return new Intl.DateTimeFormat('fr-FR',{timeZone:'Europe/Paris',...options}).format(new Date(value))}
  function courseTime(start,end){return `${formatDate(start,{hour:'2-digit',minute:'2-digit'})} – ${formatDate(end,{hour:'2-digit',minute:'2-digit'})}`}
  function dateKey(value){const parts=new Intl.DateTimeFormat('fr-CA',{timeZone:'Europe/Paris',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(value)),read=type=>parts.find(part=>part.type===type)?.value||'';return `${read('year')}-${read('month')}-${read('day')}`}
  async function api(path,options={}){const response=await fetch(API+path,{...options,headers:{authorization:`Bearer ${token()}`,'content-type':'application/json',...(options.headers||{})},cache:'no-store'});const body=await response.json().catch(()=>({}));if(!response.ok)throw Error(body.error||'Une erreur est survenue.');return body}
  function setStatus(message='',error=false){status.textContent=message;status.classList.toggle('error',error)}
  function showPaymentConfirmation(){
    const banner=document.getElementById('coursePaymentBanner');
    banner.textContent='Paiement confirmé. Votre place est réservée.';
    setTimeout(()=>{banner.textContent=''},18000);
  }
  function weekOf(date){const target=new Date(Date.UTC(date.getFullYear(),date.getMonth(),date.getDate()));target.setUTCDate(target.getUTCDate()+4-(target.getUTCDay()||7));const yearStart=new Date(Date.UTC(target.getUTCFullYear(),0,1));return Math.ceil((((target-yearStart)/86400000)+1)/7)}
  async function load({preserveStatus=false}={}){
    const from=iso(weekStart),to=iso(plus(weekStart,6));weekNumber.textContent=`Semaine ${weekOf(weekStart)}`;weekRange.textContent=`Du ${formatDate(`${from}T12:00:00`,{day:'2-digit',month:'2-digit',year:'numeric'})} au ${formatDate(`${to}T12:00:00`,{day:'2-digit',month:'2-digit',year:'numeric'})}`;
    upcomingLimit=3;planningList.innerHTML='<p class="course-loading">Chargement du planning…</p>';if(!preserveStatus)setStatus();
    try{data=await api(`/api/courses?from=${from}&to=${to}`);riderColor=window.RiderColors.create([...(data?.planning?.riders||[]).map(item=>item.id),...(data?.lessons||[]).map(item=>item.participant_profile_id)]);renderUpcoming();renderPlanning()}catch(error){grid.innerHTML=`<p class="course-empty">${esc(error.message)}</p>`;planningList.innerHTML=`<p class="course-empty">${esc(error.message)}</p>`;setStatus(error.message,true)}
  }
  function renderUpcoming(){
    const lessons=(data?.lessons||[]).filter(item=>new Date(item.ends_at)>new Date()).sort((a,b)=>new Date(a.starts_at)-new Date(b.starts_at)),groups=new Map();
    for(const item of lessons){const key=String(item.occurrence_id||`${item.starts_at}:${item.title}`);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(item)}
    const allUpcoming=[...groups.values()],upcoming=allUpcoming.slice(0,upcomingLimit),remaining=Math.max(0,allUpcoming.length-upcoming.length);
    if(!upcoming.length){grid.innerHTML='<p class="course-empty">Aucun cours à venir.</p>';return}
    grid.innerHTML=upcoming.map(items=>{const first=items[0],details=[first.instructor_label,first.location_label].filter(Boolean).join(' · '),riders=items.map(item=>{const state=lessonState(item),cancelled=['absent','cancelled'].includes(item.status),canCancel=!cancelled&&item.absence_request_status!=='pending';return `<div class="upcoming-rider${cancelled?' is-cancelled':''}" style="--rider-color:${riderColor(item.participant_profile_id)}"><i class="rider-stripe" aria-hidden="true"></i><div class="upcoming-rider-copy"><strong>${esc(`${item.first_name} ${item.last_name}`.trim())}</strong>${item.horse_label?`<small>Cheval · ${esc(item.horse_label)}</small>`:''}</div><span class="course-state ${state.className}">${esc(state.label)}</span>${canCancel?`<button class="upcoming-action" type="button" data-enrollment="${esc(item.enrollment_id)}">Annuler</button>`:''}</div>`}).join('');return `<article class="upcoming-session"><div class="upcoming-session-head"><div><time>${esc(formatDate(first.starts_at,{weekday:'short',day:'2-digit',month:'short'}))} · ${esc(courseTime(first.starts_at,first.ends_at))}</time><h3>${esc(first.title)}</h3>${details?`<p>${esc(details)}</p>`:''}</div></div><div class="upcoming-riders">${riders}</div></article>`}).join('')+(remaining?`<button class="upcoming-more" type="button" data-upcoming-more>Charger plus <span>${remaining}</span></button>`:'');
  }
  function lessonState(item){if(item.absence_request_status==='pending')return{label:'Annulation en attente',className:'is-pending'};if(item.status==='absent')return{label:'Absent',className:'is-absent'};if(item.status==='cancelled')return{label:'Annulé',className:'is-cancelled'};if(item.status==='pending')return{label:'En attente',className:'is-pending'};return{label:'Présent',className:'is-present'}}
  function ownersOccurrence(item){return String(item.category_label||'').toLocaleLowerCase('fr-FR').includes('propri')}
  function renderPlanning(){
    let items=[...(data?.planning?.occurrences||[])].sort((a,b)=>new Date(a.starts_at)-new Date(b.starts_at));if(category==='owners')items=items.filter(ownersOccurrence);
    const groups=new Map();for(const item of items){const key=dateKey(item.starts_at);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(item)}
    const days=Array.from({length:7},(_,index)=>plus(weekStart,index));
    weekDays.innerHTML=days.map(day=>{const key=iso(day),hasCourses=groups.has(key),today=key===iso(new Date());return `<button type="button" class="week-day${hasCourses?' has-courses':''}${today?' is-today':''}" data-day="${key}" ${hasCourses?'':`aria-disabled="true"`}><span>${esc(formatDate(`${key}T12:00:00`,{weekday:'short'}).replace('.',''))}</span><strong>${esc(formatDate(`${key}T12:00:00`,{day:'2-digit'}))}</strong><i aria-hidden="true"></i></button>`}).join('');
    if(!items.length){planningList.innerHTML=`<p class="course-empty">Aucune reprise ${category==='owners'?'dans la catégorie Propriétaires ':''}cette semaine.</p>`;return}
    planningList.innerHTML=days.map(day=>{const key=iso(day),courses=groups.get(key)||[];if(!courses.length)return'';return `<section class="planning-day" id="planning-${key}"><h3><span>${esc(formatDate(`${key}T12:00:00`,{weekday:'long'}))}</span><time>${esc(formatDate(`${key}T12:00:00`,{day:'2-digit',month:'2-digit',year:'numeric'}))}</time></h3><div class="planning-day-courses">${courses.map(planningCourse).join('')}</div></section>`}).join('');
  }
  function courseAvailability(item,now=new Date()){
    const count=Number(item.participant_count||0),capacity=Number(item.capacity||0),remaining=Math.max(0,capacity-count);
    const finished=new Date(item.ends_at)<=now;
    const full=!finished&&remaining<=0;
    const deadline=new Date(new Date(item.starts_at).getTime()-Number(item.signup_deadline_hours||0)*3600000);
    const closed=!finished&&!full&&now>=deadline;
    if(finished)return{label:'Terminé',className:' is-finished',disabled:true};
    if(full)return{label:'Complet',className:' is-full',disabled:true};
    if(closed)return{label:'Fermé',className:' is-closed',disabled:true};
    return{label:`${remaining} place${remaining>1?'s':''}`,className:'',disabled:false};
  }
  function planningCourse(item){const availability=courseAvailability(item),details=[item.instructor_label,item.location_label].filter(Boolean).join(' · ');return `<button class="planning-course${availability.className}" type="button" data-occurrence="${esc(item.id)}" ${availability.disabled?'disabled aria-disabled="true"':''}><time>${esc(formatDate(item.starts_at,{hour:'2-digit',minute:'2-digit'}))}</time><span class="planning-course-copy"><strong>${esc(item.title)}</strong>${details?`<small>${esc(details)}</small>`:''}</span><span class="capacity-pill">${esc(availability.label)}</span></button>`}
  function openLesson(item){
    const name=`${item.first_name} ${item.last_name}`.trim(),pending=item.absence_request_status==='pending',absent=['absent','cancelled'].includes(item.status),hours=Math.max(0,Math.ceil((new Date(item.starts_at)-new Date())/3600000)),within=hours>Number(item.cancel_deadline_hours||0);
    dialogContent.innerHTML=`<h2>${esc(item.title)}</h2><p class="dialog-meta">${esc(formatDate(item.starts_at,{weekday:'long',day:'2-digit',month:'long',hour:'2-digit',minute:'2-digit'}))}</p><p class="dialog-rider" style="--rider-color:${riderColor(item.participant_profile_id)}">${esc(name)}</p>${pending?'<p class="dialog-message">Votre demande d’absence a bien été transmise au centre.</p>':absent?'<p class="dialog-message">Ce cavalier est déjà noté absent.</p>':`<p class="dialog-message">${within?'L’annulation sera appliquée selon les règles prévues.':'Le délai est dépassé : le centre décidera de la suite.'}</p><button class="dialog-action" type="button" data-absence="${esc(item.enrollment_id)}">${within?'Annuler ce cours':'Prévenir de mon absence'}</button>`}`;dialog.showModal();
  }
  function openSignup(item){
    const riders=data?.planning?.riders||[],credits=data?.planning?.credits||[];
    const riderOptions=riders.map(r=>`<option value="${esc(r.id)}">${esc(`${r.first_name} ${r.last_name}`.trim())}</option>`).join('');
    dialogContent.innerHTML=`<h2>${esc(item.title)}</h2><p class="dialog-meta">${esc(formatDate(item.starts_at,{weekday:'long',day:'2-digit',month:'long',hour:'2-digit',minute:'2-digit'}))}</p><label for="signupRider">Cavalier</label><select id="signupRider"><option value="">Choisir</option>${riderOptions}</select><fieldset class="signup-modes" id="signupSourceWrap" hidden><legend>Mode d’inscription</legend><div id="signupSourceChoices"></div></fieldset><p class="dialog-message" id="signupMessage"></p><button class="dialog-action" type="button" id="signupSubmit" disabled>Demander l’inscription</button>`;
    const rider=document.getElementById('signupRider'),choices=document.getElementById('signupSourceChoices'),wrap=document.getElementById('signupSourceWrap'),message=document.getElementById('signupMessage'),submit=document.getElementById('signupSubmit');
    rider.value='';choices.innerHTML='';wrap.hidden=true;
    rider.addEventListener('change',()=>{const lessonDate=String(item.starts_at).slice(0,10);
      const available=credits.filter(c=>{
        if(c.participant_profile_id!==rider.value||Number(c.balance_sessions)<=0||c.ends_on<lessonDate)return false;
        if(c.credit_type==='makeup')return Boolean(Number(item.allow_makeups));
        if(c.credit_type!=='card'||c.starts_on>lessonDate)return false;
        try{return JSON.parse(c.template_ids_json||'[]').includes(item.template_id)}catch{return false}
      }),options=[];if(item.article_type_id&&Number(item.article_price_cents)>0)options.push({value:`article:${item.article_type_id}`,title:'Pour cette reprise',detail:(Number(item.article_price_cents)/100).toLocaleString('fr-FR',{style:'currency',currency:'EUR'})});options.push(...available.map(c=>({value:`${c.credit_type}:${c.id}`,title:c.credit_type==='makeup'?'Crédit de rattrapage':c.label,detail:`${Number(c.balance_sessions)} séance${Number(c.balance_sessions)>1?'s':''} disponible${Number(c.balance_sessions)>1?'s':''}`})));choices.innerHTML=options.map(option=>`<label class="signup-mode-choice"><input type="radio" name="signupSource" value="${esc(option.value)}"><span><strong>${esc(option.title)}</strong><small>${esc(option.detail)}</small></span></label>`).join('');wrap.hidden=!rider.value||!options.length;message.textContent=rider.value&&!options.length?'Aucune carte compatible, crédit autorisé ou séance à l’unité n’est disponible pour ce cavalier.':'';submit.disabled=true});
    choices.addEventListener('change',event=>{if(event.target.name==='signupSource')submit.disabled=false});
    submit.addEventListener('click',async()=>{const selected=choices.querySelector('[name=signupSource]:checked');if(!selected){submit.disabled=true;return}const [sourceType,sourceId]=selected.value.split(':');submit.disabled=true;submit.textContent=sourceType==='article'?'Ouverture du paiement…':'Inscription…';try{const result=await api(`/api/courses/${item.id}/signup`,{method:'POST',body:JSON.stringify({participantId:rider.value,sourceType,sourceId})});if(result.checkoutUrl){sessionStorage.setItem('grandrang_course_checkout',JSON.stringify({batchId:result.batchId,title:item.title}));location.assign(result.checkoutUrl);return}dialog.close();setStatus(result.paid?'Paiement confirmé. Votre place est validée.':'Inscription enregistrée.');await load()}catch(error){message.textContent=error.message;submit.disabled=false;submit.textContent='Demander l’inscription'}});dialog.showModal();
  }
  grid.addEventListener('click',event=>{if(event.target.closest('[data-upcoming-more]')){upcomingLimit+=3;renderUpcoming();return}const button=event.target.closest('[data-enrollment]');if(!button)return;const item=(data?.lessons||[]).find(row=>row.enrollment_id===button.dataset.enrollment);if(item)openLesson(item)});
  planningList.addEventListener('click',event=>{const button=event.target.closest('[data-occurrence]');if(!button)return;const item=(data?.planning?.occurrences||[]).find(row=>row.id===button.dataset.occurrence);if(item)openSignup(item)});
  dialog.addEventListener('click',async event=>{const button=event.target.closest('[data-absence]');if(!button)return;if(!confirm('Confirmer cette absence ?'))return;button.disabled=true;button.textContent='Enregistrement…';try{const result=await api(`/api/courses/${button.dataset.absence}/absence`,{method:'POST',body:'{}'});dialog.close();setStatus(result.withinDeadline?'Absence enregistrée.':'Votre demande a été transmise au centre.');await load()}catch(error){button.disabled=false;button.textContent='Réessayer';setStatus(error.message,true)}});
  document.getElementById('previousWeek').addEventListener('click',()=>{weekStart=plus(weekStart,-7);load()});document.getElementById('nextWeek').addEventListener('click',()=>{weekStart=plus(weekStart,7);load()});
  weekDays.addEventListener('click',event=>{const button=event.target.closest('[data-day]'),target=button&&document.getElementById(`planning-${button.dataset.day}`);if(!target)return;target.scrollIntoView({behavior:'smooth',block:'start'});document.querySelectorAll('.week-day').forEach(item=>item.classList.toggle('is-selected',item===button))});
  document.querySelector('.category-filter').addEventListener('click',event=>{const button=event.target.closest('[data-category]');if(!button)return;category=button.dataset.category;document.querySelectorAll('[data-category]').forEach(item=>item.classList.toggle('active',item===button));renderPlanning()});
  async function handleCheckoutReturn(){
    const params=new URLSearchParams(location.search),state=params.get('course_payment');
    if(!state)return;
    const sessionId=params.get('session_id'),batchId=params.get('batch_id');
    history.replaceState({},'',location.pathname);
    try{
      if(state==='annule'&&batchId){
        const result=await api('/api/courses/checkout/cancel',{method:'POST',body:JSON.stringify({batchId})});
        if(result.paid)showPaymentConfirmation();
        else setStatus('Paiement annulé. La place n’a pas été validée.');
      }else if(state==='retour'&&sessionId){
        setStatus('Confirmation du paiement en cours…');
        for(let attempt=0;attempt<4;attempt++){
          const result=await api(`/api/courses/checkout/status?session_id=${encodeURIComponent(sessionId)}`);
          if(result.paid){setStatus();showPaymentConfirmation();return}
          if(attempt<3)await new Promise(resolve=>setTimeout(resolve,1000));
        }
        setStatus('La confirmation du paiement est encore en cours.');
      }
    }catch(error){setStatus(error.message,true)}
  }
  handleCheckoutReturn().finally(()=>load({preserveStatus:true}));
})();
