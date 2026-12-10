const DAY_MS=86_400_000;
const RETENTION_DAYS=30;
const MAX_ACTIVE_SECONDS=8*60*60;
const PAGE_NAMES=new Map(Object.entries({
  index:"Accueil",
  cours:"Cours",
  concours:"Concours",
  detail:"Détail",
  horaires:"Horaires",
  laverie:"Laverie",
  "mes-chevaux":"Mes chevaux",
  "mes-commandes":"Mes commandes",
  mesreservations:"Mes réservations",
  meteo:"Météo",
  notifications:"Notifications",
  paddocks:"Paddocks",
  panier:"Panier",
  plan:"Plan interactif",
  planningpaddock:"Réservation paddocks",
  profil:"Mon profil",
  service:"Services",
  soins:"Soins",
  travail:"Espaces travail",
  confirmation:"Confirmation"
}));

export function validatePageVisit(input){
  const {visitId,page,activeSeconds}=input||{};
  if(typeof visitId!=="string"||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(visitId))return null;
  if(!PAGE_NAMES.has(page)||!Number.isInteger(activeSeconds)||activeSeconds<0||activeSeconds>MAX_ACTIVE_SECONDS)return null;
  return {visitId:visitId.toLowerCase(),page,activeSeconds};
}

export async function savePageVisit(db,userId,visit,now=new Date()){
  const timestamp=now.toISOString();
  await db.prepare(`
    INSERT INTO pwa_page_visits(user_id,visit_id,page,started_at,last_seen_at,active_seconds)
    VALUES(?,?,?,?,?,MIN(?,45))
    ON CONFLICT(user_id,visit_id) DO UPDATE SET
      last_seen_at=MAX(pwa_page_visits.last_seen_at,excluded.last_seen_at),
      active_seconds=MAX(pwa_page_visits.active_seconds,
        MIN(?,MAX(0,unixepoch(excluded.last_seen_at)-unixepoch(pwa_page_visits.started_at))+45))
    WHERE pwa_page_visits.page=excluded.page
      AND pwa_page_visits.started_at>=?
  `).bind(userId,visit.visitId,visit.page,timestamp,timestamp,visit.activeSeconds,visit.activeSeconds,
    new Date(now.getTime()-RETENTION_DAYS*DAY_MS).toISOString()).run();
}

export async function loadActivityReport(db,days,now=new Date()){
  const since=new Date(now.getTime()-days*DAY_MS).toISOString();
  const [accountsResult,pagesResult]=await Promise.all([
    db.prepare(`SELECT id,first_name,last_name,email,last_login_at FROM users
      WHERE COALESCE(approval_status,'approved')='approved' ORDER BY last_name COLLATE NOCASE,first_name COLLATE NOCASE`).all(),
    db.prepare(`SELECT user_id,page,COUNT(*) AS visits,
      SUM(MIN(active_seconds,MAX(0,unixepoch(last_seen_at)-unixepoch(?)))) AS active_seconds,
      MAX(last_seen_at) AS last_seen_at
      FROM pwa_page_visits WHERE started_at>=? AND last_seen_at>=? GROUP BY user_id,page`)
      .bind(since,new Date(now.getTime()-RETENTION_DAYS*DAY_MS).toISOString(),since).all()
  ]);
  const accounts=new Map(accountsResult.results.map(row=>[row.id,{
    id:row.id,name:[row.first_name,row.last_name].join(" "),email:row.email,lastLoginAt:row.last_login_at,
    lastSeenAt:null,visits:0,activeSeconds:0,pages:[]
  }]));
  for(const row of pagesResult.results){
    const account=accounts.get(row.user_id);
    if(!account)continue;
    account.visits+=row.visits;
    account.activeSeconds+=row.active_seconds;
    if(!account.lastSeenAt||row.last_seen_at>account.lastSeenAt)account.lastSeenAt=row.last_seen_at;
    account.pages.push({name:PAGE_NAMES.get(row.page)||row.page,visits:row.visits,activeSeconds:row.active_seconds});
  }
  const sinceTime=Date.parse(since);
  const recentTime=account=>Math.max(Date.parse(account.lastLoginAt)||0,Date.parse(account.lastSeenAt)||0);
  const recentAccounts=[...accounts.values()].filter(account=>recentTime(account)>=sinceTime);
  for(const account of recentAccounts){
    account.pages.sort((a,b)=>b.activeSeconds-a.activeSeconds||b.visits-a.visits||a.name.localeCompare(b.name,"fr"));
  }
  recentAccounts.sort((a,b)=>recentTime(b)-recentTime(a));
  return {accounts:recentAccounts};
}

export function pruneActivity(db,now){
  const cutoff=new Date(now.getTime()-RETENTION_DAYS*DAY_MS).toISOString();
  return db.prepare("DELETE FROM pwa_page_visits WHERE started_at<?").bind(cutoff).run();
}
