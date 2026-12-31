(function(){
  const paddocks=[{id:'maison',label:'Maison'},{id:'grande',label:'Grande Voie'},{id:'beudot',label:'Beudot'}];
  const mins=value=>{const [h,m]=String(value||'').split(':').map(Number);return Number.isFinite(h)&&Number.isFinite(m)?h*60+m:null};
  const clockValue=value=>`${String(Math.floor(value/60)).padStart(2,'0')}:${String(value%60).padStart(2,'0')}`;
  const dayName=date=>new Date(date+'T12:00:00').toLocaleDateString('fr-FR',{weekday:'long'}).toLowerCase();
  function hoursForDate(date,paddock){
    const hours=state.paddockHoursByDate?.[date]??state.paddockHours;
    return hours?.[paddock]?.[dayName(date)];
  }
  function isAvailable(config,start){
    if(!config||config.closed||start===null)return false;
    const open=mins(config.open),close=mins(config.close),end=start+60;
    if(open===null||close===null||start<open||end>close)return false;
    return !(config.closedIntervals||[]).some(interval=>{
      const from=mins(interval.open),to=mins(interval.close);
      return from!==null&&to!==null&&(from<to?start<to&&end>from:from>to&&(start<to||end>from));
    });
  }
  function slots(config,items){
    const times=new Set();
    if(config&&!config.closed){
      const open=mins(config.open),close=mins(config.close);
      if(open!==null&&close!==null){
        for(let start=open;start<close;start+=60){
          if(isAvailable(config,start))times.add(clockValue(start));
        }
      }
    }
    for(const item of items)times.add(item.time);
    return [...times].sort((a,b)=>mins(a)-mins(b));
  }
  const originalTaskHtml=taskHtml;
  taskHtml=function(task){const taskDate=add(week,task.dayIndex),late=!task.completedAt&&taskDate<iso(new Date());return originalTaskHtml(task).replace('class="task ',`class="task ${late?'overdue ':''}`);};
  function updateTaskScrollCue(){
    const scroller=board.querySelector('.daily-tasks-scroll'),cue=board.querySelector('.task-scroll-cue');
    if(!scroller||!cue)return;
    const hasMore=scroller.scrollHeight>scroller.clientHeight+2&&scroller.scrollTop+scroller.clientHeight<scroller.scrollHeight-8;
    cue.classList.toggle('visible',hasMore);
  }
  function bindTaskScrollCue(){
    const scroller=board.querySelector('.daily-tasks-scroll');
    if(!scroller)return;
    scroller.addEventListener('scroll',updateTaskScrollCue,{passive:true});
    requestAnimationFrame(updateTaskScrollCue);
  }
  function paddockBoard(date){
    const columns=paddocks.map(p=>{
      const config=hoursForDate(date,p.id);
      const hours=config?.status==='hors-service'?'Hors service':config?.closed?'Fermé':config?.open&&config?.close?`${config.open} – ${config.close}`:'Horaires indisponibles';
      const items=(state.paddockReservations||[]).filter(item=>item.date===date&&item.paddock===p.id);
      const rows=slots(config,items).map(time=>{
        const item=items.find(booking=>booking.time===time);
        if(item){const blocked=String(item.name).toLowerCase().startsWith('blocage');return `<div class="slot ${blocked?'blocked':'booked'}"><div class="slot-time">${esc(time)}</div><div><div class="slot-name">${esc(item.name)}</div><div class="slot-meta">${Number(item.duration)} min · jusqu’à ${clockValue(mins(item.time)+Number(item.duration))}</div></div></div>`}
        const start=mins(time);
        if(items.some(booking=>{
          const bookedStart=mins(booking.time);
          return start<bookedStart+Number(booking.duration||60)&&start+60>bookedStart;
        }))return '';
        return `<div class="slot free"><div class="slot-time">${esc(time)}</div><div class="slot-name">Libre</div></div>`;
      }).join('');
      return `<article class="paddock-column"><div class="paddock-top"><div class="paddock-title"><span class="paddock-icon" aria-hidden="true">♞</span>${p.label}</div><div class="paddock-hours">${hours}</div></div><div class="slot-list">${rows||'<div class="no-task">Aucun créneau visible</div>'}</div></article>`;
    }).join('');
    return `<div class="paddock-board">${columns}</div>`;
  }
  let allPaddocks=false;
  function dailyAgenda(date){
    const reservations=(state.activityReservations||[]).filter(r=>r.date===date).map(r=>({
      start:r.start,finish:r.finish,name:r.horse,space:r.space,
      kind:r.activity,label:r.activity==='longe'?'Longe':'Liberté'
    }));
    if(!allPaddocks){
      for(const r of state.paddockReservations||[]){
        if(r.date!==date)continue;
        const blocked=/^blocage/i.test(r.name);
        reservations.push({start:r.time,finish:clockValue(mins(r.time)+Number(r.duration||60)),
          name:r.name,space:paddocks.find(p=>p.id===r.paddock)?.label||r.paddock,
          kind:blocked?'blocked':'paddock',label:blocked?'Bloqué':'Paddock'});
      }
    }
    reservations.sort((a,b)=>a.start.localeCompare(b.start)||a.name.localeCompare(b.name,'fr'));
    return reservations.map(r=>`<li class="agenda-row agenda-${esc(r.kind)}">
      <span class="agenda-time">${esc(r.start)}<small>${esc(r.finish)}</small></span>
      <span class="agenda-who"><strong>${esc(r.name)}</strong><small>${esc(r.space)}</small></span>
      <span class="agenda-kind">${esc(r.label)}</span>
    </li>`).join('');
  }
  function reservationPanel(date){
    const rows=dailyAgenda(date);
    const count=(state.paddockRequests||[]).filter(item=>item.date===date).length;
    if(!rows&&!count&&!allPaddocks)return '';
    const reminder=count?`<div class="request-reminder"><span class="request-count">${count}</span>Demande${count>1?'s':''} de mise au paddock</div>`:'';
    return `<section class="paddock-wrap">
      <div class="panel-heading"><h2 class="paddock-board-title">Réservations</h2></div>
      <div class="agenda-scroll">${reminder}${rows?`<ul class="agenda-list">${rows}</ul>`:''}
      ${allPaddocks?paddockBoard(date):''}</div></section>`;
  }
  function renderDay(tasks){
    const di=dayIndex();
    const active=state.horses.map(horse=>({horse,tasks:tasks.filter(t=>t.horseId===horse.id&&t.dayIndex===di)}))
      .filter(item=>item.tasks.length);
    const panel=reservationPanel(selected);
    const cards=active.map(({horse,tasks})=>`<article class="horse-card">
      <div class="horse-card-title"><span class="horse-avatar" aria-hidden="true">🐴</span><h2>${esc(horse.name)}</h2></div>
      ${tasks.map(taskHtml).join('')}</article>`).join('');
    const old=board.querySelector('.daily-layout');
    const keep=old?.dataset.date===selected;
    const offsets=['.daily-tasks-scroll','.agenda-scroll'].map(selector=>keep?board.querySelector(selector)?.scrollTop||0:0);
    board.innerHTML=`<div class="daily-layout${panel?'':' tasks-only'}" data-date="${selected}">
      <section class="daily-tasks-panel">
        <div class="panel-heading"><h2 class="daily-tasks-title"><span class="panel-icon" aria-hidden="true">✓</span>Tâches des chevaux</h2>
          <span class="panel-meta">${active.length} ${active.length>1?'chevaux':'cheval'}</span>
          <button type="button" class="paddock-switch" aria-pressed="${allPaddocks}">${allPaddocks?'Vue compacte':'Tous les paddocks'}</button>
        </div>
        <div class="daily-tasks-scroll"><div class="daily">${cards||'<p class="empty">Aucune tâche prévue ce jour.</p>'}</div></div>
        <div class="task-scroll-cue" aria-hidden="true"></div>
      </section>${panel}</div>`;
    board.querySelector('.daily-tasks-scroll').scrollTop=offsets[0];
    const scroll=board.querySelector('.agenda-scroll');
    if(scroll)scroll.scrollTop=offsets[1];
    board.querySelector('.paddock-switch').onclick=()=>{
      allPaddocks=!allPaddocks;
      render();
      const agenda=board.querySelector('.agenda-scroll');
      if(agenda)agenda.scrollTop=allPaddocks?(agenda.querySelector('.paddock-board').offsetTop):0;
    };
    bindTaskScrollCue();
  }
  render=function(){const tasks=[...state.tasks,...(state.events||[]).filter(event=>event.source==='activity_booking')];dayMode.classList.toggle('active',mode==='day');weekMode.classList.toggle('active',mode==='week');board.classList.toggle('day-board',mode==='day');if(mode==='day'){const date=new Date(selected+'T12:00:00');period.textContent=date.toLocaleDateString('fr-FR',{weekday:'long',day:'numeric',month:'long',year:'numeric'});renderDay(tasks)}else{period.textContent='Semaine du '+new Date(week+'T12:00:00').toLocaleDateString('fr-FR',{day:'2-digit',month:'2-digit',year:'numeric'});let html='<div class="week-grid"><div></div>'+days.map(d=>`<div class="head">${d}</div>`).join('');for(const h of state.horses){html+=`<div class="horse">${esc(h.name)}</div>`;for(let d=0;d<7;d++)html+=`<div class="cell">${tasks.filter(t=>t.horseId===h.id&&t.dayIndex===d).map(taskHtml).join('')}</div>`}board.innerHTML=html+'</div>'}board.querySelectorAll('.task[data-id]:not(.done)').forEach(el=>el.onclick=()=>complete(Number(el.dataset.id)))};
  window.addEventListener('resize',updateTaskScrollCue,{passive:true});
  if(state?.horses)render();
})();
