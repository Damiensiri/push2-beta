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

export function validateWorkReservations(input,week){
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
      date<week||date>=end||!Object.hasOwn(SPACE_NAMES,space)){
      return {error:"Choisissez un espace et un jour de cette semaine."};
    }
    if(!TIME.test(start)||!TIME.test(finish)||start>=finish){
      return {error:`Horaire invalide le ${date.split("-").reverse().join("/")} (${SPACE_NAMES[space]}).`};
    }
    clean.push({date,space,start,finish});
  }
  clean.sort((a,b)=>a.date.localeCompare(b.date)||a.space.localeCompare(b.space)||a.start.localeCompare(b.start));
  for(let i=1;i<clean.length;i++){
    const slot=clean[i],previous=clean[i-1];
    if(previous.date===slot.date&&previous.space===slot.space&&previous.finish>slot.start){
      return {error:`Des créneaux se chevauchent le ${slot.date.split("-").reverse().join("/")} (${SPACE_NAMES[slot.space]}).`};
    }
  }
  return {slots:clean,revision,publish};
}

export async function loadWorkReservationWeek(db,week,today){
  const currentWeek=reservationWeekStart(today);
  const nextWeek=followingWeek(currentWeek);
  const rows=await db.prepare("SELECT * FROM work_reservation_weeks WHERE week_start IN (?,?)")
    .bind(week,nextWeek).all();
  const row=rows.results.find(item=>item.week_start===week);
  const next=rows.results.find(item=>item.week_start===nextWeek);
  return {
    week,today,currentWeek,nextWeek,
    nextWeekNeedsValidation:!next?.published_at||next.draft_json!==next.published_json,
    slots:JSON.parse(row?.draft_json||"[]"),revision:row?.revision||0,
    publishedAt:row?.published_at||null,
    pending:Boolean(row&&row.draft_json!==row.published_json)
  };
}

export async function saveWorkReservationWeek(db,week,input,now){
  const draft=JSON.stringify(input.slots);
  if(input.revision===0){
    return db.prepare(`INSERT INTO work_reservation_weeks(week_start,draft_json,published_json,published_at)
      VALUES(?,?,?,?) ON CONFLICT(week_start) DO NOTHING RETURNING revision`)
      .bind(week,draft,input.publish?draft:null,input.publish?now:null).first();
  }
  return db.prepare(`UPDATE work_reservation_weeks
    SET draft_json=?,published_json=CASE WHEN ? THEN ? ELSE published_json END,
      published_at=CASE WHEN ? THEN ? ELSE published_at END,revision=revision+1
    WHERE week_start=? AND revision=? RETURNING revision`)
    .bind(draft,input.publish?1:0,draft,input.publish?1:0,now,week,input.revision).first();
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
