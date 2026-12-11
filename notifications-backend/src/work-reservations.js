const SPACE_NAMES={carriere:"Carrière",manege:"Manège"};
const TIME=/^(?:[01]\d|2[0-3]):[0-5]\d$/;

function isoDate(date){
  return date.toISOString().slice(0,10);
}

export function reservationWeekStart(day){
  const date=new Date(day+"T12:00:00Z");
  date.setUTCDate(date.getUTCDate()-(date.getUTCDay()+6)%7);
  return isoDate(date);
}

function followingWeek(week){
  const date=new Date(week+"T12:00:00Z");
  date.setUTCDate(date.getUTCDate()+7);
  return isoDate(date);
}

export function isWorkReservationSpace(space){
  return Object.hasOwn(SPACE_NAMES,space);
}

function sortSlots(slots){
  return slots.sort((a,b)=>a.date.localeCompare(b.date)||a.space.localeCompare(b.space)||a.start.localeCompare(b.start));
}

export function validateWorkReservations(input,week,scope=null){
  const {slots,revision,publish}=input||{};
  if(!Array.isArray(slots)||!Number.isSafeInteger(revision)||revision<0||typeof publish!=="boolean"){
    return {error:"Programmation invalide."};
  }
  const end=followingWeek(week);
  const clean=[];
  for(const slot of slots){
    const {date,space,start,finish}=slot||{};
    const parsed=new Date(date+"T12:00:00Z");
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(parsed.getTime())||isoDate(parsed)!==date||
      date<week||date>=end||!isWorkReservationSpace(space)||(scope&&space!==scope)){
      return {error:"Choisissez un espace et un jour de cette semaine."};
    }
    if(!TIME.test(start)||!TIME.test(finish)||start>=finish){
      return {error:`Horaire invalide le ${date.split("-").reverse().join("/")} (${SPACE_NAMES[space]}).`};
    }
    clean.push({date,space,start,finish});
  }
  sortSlots(clean);
  for(let i=1;i<clean.length;i++){
    const slot=clean[i],previous=clean[i-1];
    if(previous.date===slot.date&&previous.space===slot.space&&previous.finish>slot.start){
      return {error:`Des créneaux se chevauchent le ${slot.date.split("-").reverse().join("/")} (${SPACE_NAMES[slot.space]}).`};
    }
  }
  return {slots:clean,revision,publish};
}

function slotsFor(row,field,space=null){
  const slots=JSON.parse(row?.[field]||"[]");
  return space?slots.filter(slot=>slot.space===space):slots;
}

function spaceState(row,space){
  const slots=slotsFor(row,"draft_json",space);
  const publishedAt=(space?row?.[`${space}_published_at`]:row?.published_at)||null;
  const pending=JSON.stringify(slots)!==JSON.stringify(slotsFor(row,"published_json",space));
  return {slots,publishedAt,pending};
}

function mergeSlots(row,field,space,slots){
  const untouched=space?slotsFor(row,field).filter(slot=>slot.space!==space):[];
  return JSON.stringify(sortSlots([...untouched,...slots]));
}

export async function loadWorkReservationWeek(db,week,today,space=null){
  const currentWeek=reservationWeekStart(today);
  const nextWeek=followingWeek(currentWeek);
  const rows=await db.prepare("SELECT * FROM work_reservation_weeks WHERE week_start IN (?,?)")
    .bind(week,nextWeek).all();
  const row=rows.results.find(item=>item.week_start===week);
  const next=spaceState(rows.results.find(item=>item.week_start===nextWeek),space);
  return {week,today,currentWeek,nextWeek,space,
    nextWeekNeedsValidation:!next.publishedAt||next.pending,
    revision:row?.revision||0,...spaceState(row,space)
  };
}

export async function saveWorkReservationWeek(db,week,input,now,space=null){
  const existing=input.revision
    ?await db.prepare("SELECT * FROM work_reservation_weeks WHERE week_start=? AND revision=?").bind(week,input.revision).first()
    :null;
  if(input.revision&&!existing)return null;
  const draft=mergeSlots(existing,"draft_json",space,input.slots);
  const published=input.publish?mergeSlots(existing,"published_json",space,input.slots):existing?.published_json??null;
  const publishedAt=input.publish?now:existing?.published_at??null;
  const carrierePublishedAt=input.publish&&(!space||space==="carriere")?now:existing?.carriere_published_at??null;
  const manegePublishedAt=input.publish&&(!space||space==="manege")?now:existing?.manege_published_at??null;
  if(input.revision===0){
    return db.prepare(`INSERT INTO work_reservation_weeks
      (week_start,draft_json,published_json,published_at,carriere_published_at,manege_published_at)
      VALUES(?,?,?,?,?,?) ON CONFLICT(week_start) DO NOTHING RETURNING revision`)
      .bind(week,draft,published,publishedAt,carrierePublishedAt,manegePublishedAt).first();
  }
  return db.prepare(`UPDATE work_reservation_weeks
    SET draft_json=?,published_json=?,published_at=?,carriere_published_at=?,manege_published_at=?,revision=revision+1
    WHERE week_start=? AND revision=? RETURNING revision`)
    .bind(draft,published,publishedAt,carrierePublishedAt,manegePublishedAt,week,input.revision).first();
}

export function applyActiveWorkReservation(row,days,today,minutes){
  if(["ferme","hors-service"].includes(row.statut_auto))return row;
  const slots=days?.find(day=>day.date===today)?.slots;
  if(!slots?.length)return row;
  const time=`${String(Math.floor(minutes/60)).padStart(2,"0")}:${String(minutes%60).padStart(2,"0")}`;
  const active=slots.findIndex(slot=>slot.start<=time&&slot.finish>time);
  if(active===-1)return row;
  let reservedUntil=slots[active].finish;
  for(let i=active+1;i<slots.length&&slots[i].start===reservedUntil;i++){
    reservedUntil=slots[i].finish;
  }
  return {...row,statut_auto:"reserve",reservedUntil,liberte:"non",longe:"non",
    liberte_horaire:"",longe_horaire:"",transition:null};
}

export async function loadPublicWorkReservations(db,today){
  const week=reservationWeekStart(today);
  const rows=await db.prepare(`SELECT published_json FROM work_reservation_weeks
    WHERE week_start IN (?,?) AND published_json IS NOT NULL ORDER BY week_start`)
    .bind(week,followingWeek(week)).all();
  const result={carriere:new Map(),manege:new Map()};
  for(const row of rows.results){
    for(const {date,space,start,finish} of JSON.parse(row.published_json)){
      if(date<today)continue;
      const days=result[space];
      if(!days.has(date)&&days.size>=3)continue;
      if(!days.has(date))days.set(date,[]);
      days.get(date).push({start,finish});
    }
  }
  return Object.fromEntries(Object.entries(result).map(([space,days])=>[
    space,[...days].map(([date,slots])=>({date,slots}))
  ]));
}
