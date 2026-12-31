import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {Miniflare} from "miniflare";
import worker, {addIsoDays,loadPublicStatuses,parisNow} from "../src/worker.js";
import {reservationWeekStart} from "../src/work-reservations.js";
import {loadPlanningActivityBookings,validateBookingSettings,slotsForDate} from "../src/activity-bookings.js";

test("le planning crée seulement des créneaux complets et refuse les chevauchements", () => {
  const settings = {revision:0, duration:30, capacity:1, periods:[
    {day:1,start:"08:00",finish:"09:10"},{day:1,start:"10:00",finish:"10:30"}
  ]};
  assert.deepEqual(slotsForDate(validateBookingSettings(settings),"2026-12-21"),[
    {start:"08:00",finish:"08:30"},{start:"08:30",finish:"09:00"},{start:"10:00",finish:"10:30"}
  ]);
  assert.deepEqual(slotsForDate(settings,"2026-12-22"),[]);
  assert.ok(validateBookingSettings({...settings,periods:[...settings.periods,{day:1,start:"08:30",finish:"09:30"}]}).error);
});

test("une date précise remplace les plages habituelles uniquement pour ce jour", () => {
  const settings = {revision:0, duration:30, capacity:1,
    periods:[{day:4,start:"08:30",finish:"20:00"}],
    datedPeriods:[{date:"2026-12-24",start:"12:00",finish:"16:00"}]};
  const clean = validateBookingSettings(settings);
  assert.equal(clean.error, undefined);
  const holiday = slotsForDate(clean,"2026-12-24");
  assert.equal(holiday.length,8);
  assert.equal(holiday[0].start,"12:00");
  assert.equal(holiday.at(-1).finish,"16:00");
  const regular = slotsForDate(clean,"2026-12-31");
  assert.equal(regular[0].start,"08:30");
  assert.equal(regular.at(-1).finish,"20:00");
  assert.ok(validateBookingSettings({...settings,datedPeriods:[
    ...settings.datedPeriods,{date:"2026-12-24",start:"15:30",finish:"17:00"}
  ]}).error);
  assert.ok(validateBookingSettings({...settings,datedPeriods:[{date:"2026-02-29",start:"09:00",finish:"10:00"}]}).error);
});

test("deux plages programmées laissent 14h30–15h00 sans créneau", () => {
  for (const duration of [15,30]) {
    const settings = {revision:0, duration, capacity:1, periods:[
      {day:1,start:"14:00",finish:"14:30"}, {day:1,start:"15:00",finish:"16:00"}
    ]};
    const slots = slotsForDate(validateBookingSettings(settings),"2026-12-21");
    assert.equal(slots.length,90/duration);
    assert.ok(slots.every(slot => slot.finish <= "14:30" || slot.start >= "15:00"));
  }
});

test("les marges avant et après une réservation dépendent du battement entre les réservations", () => {
  const date = "2026-12-21";
  const settings = {duration:30,periods:[{day:1,start:"13:00",finish:"20:00"}]};
  const reserved = [{start:"14:00",finish:"17:00"},{start:"18:00",finish:"19:00"}];
  assert.deepEqual(slotsForDate(settings,date,reserved),[
    {start:"13:00",finish:"13:30"},{start:"17:15",finish:"17:45"},{start:"19:15",finish:"19:45"}
  ]);
  assert.ok(slotsForDate({...settings,duration:15},date,reserved)
    .some(slot => slot.start === "17:45" && slot.finish === "18:00"));
  assert.deepEqual(slotsForDate(settings,date,[reserved[0],{start:"18:15",finish:"19:00"}]),[
    {start:"13:00",finish:"13:30"},{start:"17:15",finish:"17:45"},{start:"19:15",finish:"19:45"}
  ]);
  assert.deepEqual(slotsForDate(settings,date,[reserved[0],{start:"17:00",finish:"19:00"}]),[
    {start:"13:00",finish:"13:30"},{start:"19:15",finish:"19:45"}
  ]);
  assert.deepEqual(slotsForDate({...settings,periods:[{day:1,start:"19:30",finish:"20:00"}]},date,reserved),[
    {start:"19:30",finish:"20:00"}
  ]);
  assert.deepEqual(slotsForDate({...settings,periods:[{day:1,start:"23:00",finish:"23:59"}]},date,[
    {start:"22:00",finish:"23:50"}
  ]),[]);
});

test("l’API bêta empêche les doubles prises, contrôle le cheval et applique la disponibilité de l’espace", async t => {
  const mf = new Miniflare({modules:true, script:'export default {fetch(){return new Response("ok")}}',
    d1Databases:{DB:"activity-test"}, compatibilityDate:"2026-07-14"});
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database("DB");
  const schema = await readFile(new URL("../schema.sql",import.meta.url),"utf8");
  const legacySchema = schema.replace(/(CREATE TABLE IF NOT EXISTS activity_bookings \([\s\S]*?user_id INTEGER) REFERENCES users/, "$1 NOT NULL REFERENCES users")
    .replace(",\n  planning_task_id INTEGER REFERENCES planning_tasks(id) ON DELETE CASCADE","")
    .replace("CREATE UNIQUE INDEX IF NOT EXISTS activity_booking_blocks_task ON activity_booking_blocks(planning_task_id);","");
  const statements = legacySchema.replace(/--[^\n]*/g,"").match(/\s*CREATE TRIGGER[\s\S]*?END;|[^;]+;/g) || [];
  await DB.batch(statements.map(sql => DB.prepare(sql.trim())));
  await DB.batch([
    DB.prepare("CREATE TABLE planning_horses(id INTEGER PRIMARY KEY,name TEXT,status TEXT)"),
    DB.prepare("CREATE TABLE horse_owners(horse_id INTEGER,user_id INTEGER)"),
    DB.prepare("CREATE TABLE planning_week_horses(week_start TEXT,horse_id INTEGER,position INTEGER DEFAULT 0)"),
    DB.prepare("INSERT INTO planning_horses VALUES (1,'Alezan','active'),(2,'Pie','active'),(3,'Tornado','active')"),
    DB.prepare("INSERT INTO horse_owners VALUES (1,1),(2,2)"),
    DB.prepare(`INSERT INTO users(id,email,first_name,last_name,password_hash,password_salt,password_iterations,created_at,updated_at)
      VALUES (1,'a@example.test','A','A','','',1,'',''),(2,'b@example.test','B','B','','',1,'','')`),
    DB.prepare("INSERT INTO spaces(slug,label,position,longe,liberte,updated_at) VALUES('manege','Manège',1,'oui','oui','')")
  ]);
  await Promise.all(["a","b"].map(async (key,i) => {
    const hash = Buffer.from(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(key))).toString("base64");
    await DB.prepare("INSERT INTO user_sessions(user_id,token_hash,created_at,expires_at) VALUES(?,?,'','2099-01-01')").bind(i+1,hash).run();
  }));
  await DB.prepare(`INSERT INTO activity_bookings(id,activity,space,date,start,finish,user_id,horse_id,created_at)
    VALUES(42,'longe','manege','2000-01-01','08:00','08:30',1,1,'')`).run();
  const migration = await readFile(new URL("../migrations/0037_staff_activity_bookings.sql",import.meta.url),"utf8");
  await DB.batch(migration.split(";").map(sql=>sql.trim()).filter(Boolean).map(sql=>DB.prepare(sql)));
  const confirmationMigration = await readFile(new URL("../migrations/0039_activity_booking_confirmation.sql",import.meta.url),"utf8");
  await DB.prepare(confirmationMigration.trim()).run();
  for (const name of ["0015_stable_planning","0018_planning_task_employees","0024_horse_planning",
    "0025_paddock_booking_horses","0028_planning_pwa_visibility","0040_activity_booking_employee","0041_planning_longe_slot"]) {
    const sql = await readFile(new URL(`../migrations/${name}.sql`,import.meta.url),"utf8");
    await DB.batch(sql.replace(/--[^\n]*/g,"").split(";").map(text=>text.trim()).filter(Boolean).map(text=>DB.prepare(text)));
  }
  assert.equal((await DB.prepare("SELECT user_id FROM activity_bookings WHERE id=42").first()).user_id,1);
  const date = addIsoDays(parisNow().date,1);
  const day = new Date(date+"T12:00:00Z").getUTCDay() || 7;
  await DB.prepare("INSERT INTO space_schedules(space_slug,day,opens_at,closes_at) VALUES ('manege',?,'08:00','20:00')").bind(day).run();
  const env = {DB,ENVIRONMENT:"beta",ADMIN_TOKEN:"admin-fixture",MAILER_ENDPOINT:"https://mail.fixture.invalid",
    ONESIGNAL_APP_ID:"fixture-app",ONESIGNAL_REST_API_KEY:"fixture-key",PUSH_ENABLED:"true"};
  await DB.prepare("INSERT INTO admin_push_subscriptions(subscription_id,created_at,updated_at) VALUES('fixture-device','','')").run();
  const planningBroadcasts = [];
  env.REALTIME_HUB = {idFromName:()=>1,get:()=>({fetch:async (_url,request)=>{
    planningBroadcasts.push(JSON.parse(request.body).type);
    return new Response(null,{status:204});
  }})};
  const deviceHash = Buffer.from(await crypto.subtle.digest("SHA-256",new TextEncoder().encode("tablet-fixture"))).toString("base64");
  await DB.prepare("INSERT INTO planning_kiosk_devices(label,token_hash,created_at,updated_at) VALUES('Tablette',?,'','')").bind(deviceHash).run();
  await DB.prepare("INSERT INTO staff_employees(id,name,created_at,updated_at) VALUES(1,'Salarié présent','',''),(2,'Salarié absent','','')").run();
  await DB.prepare("INSERT INTO staff_shifts(employee_id,work_date,status,created_at,updated_at) VALUES(1,?,'work','',''),(2,?,'rest','','')").bind(date,date).run();
  const waits = [];
  const pushEvents = [];
  const emails = [];
  const fetchOriginal = globalThis.fetch;
  t.after(() => {globalThis.fetch = fetchOriginal;});
  globalThis.fetch = async (target,options) => {
    if (target === "https://api.onesignal.com/notifications") {
      pushEvents.push(JSON.parse(options.body));
      return Response.json({id:"mock-push"});
    }
    if (target === env.MAILER_ENDPOINT) {
      const job = JSON.parse(options.body);
      const confirmation = job.type === "activity_booking_confirmation";
      const response = await call("/api/activity-mail/resolve","", "POST",{id:job.notificationId,token:job.token,type:job.type});
      if (confirmation && response.status === 404) return Response.json({ok:false});
      assert.equal(response.status,200);
      const data = await response.json();
      emails.push({job,data});
      return Response.json(data.recipients.length ? {ok:true,sent:true} : {ok:true,noRecipient:true});
    }
    return fetchOriginal(target,options);
  };
  const root = "/api/activity-bookings";
  const config = "/api/admin/activity-bookings?space=manege";
  const call = (path, key, method = "GET", data, bindings = env) => worker.fetch(new Request("https://fixture.invalid"+path,{
    method, headers: {authorization:"Bearer "+key, "content-type":"application/json"}, ...(data ? {body:JSON.stringify(data)} : {})
  }),bindings,{waitUntil(promise){waits.push(promise);}});
  await t.test("centre de contrôle bêta : cours localisé, créneaux publiés et accès admin",async()=>{
    const url="/api/admin/control-day?date="+date;
    assert.equal((await call(url,"a")).status,401);
    const monday=reservationWeekStart(date);
    await DB.prepare("INSERT INTO work_reservation_weeks(week_start,draft_json,published_json) VALUES(?,?,?)")
      .bind(monday,"[]",JSON.stringify([{date,space:"manege",start:"15:00",finish:"16:00"}])).run();
    await DB.prepare("INSERT INTO planning_tasks(week_start,horse_id,day_index,type,description,starts_at,ends_at,created_at,updated_at) VALUES(?,1,?,'cours','[Manège] leçon','15:00','16:00','','')").bind(monday,day-1).run();
    try{
      const response=await call(url,"admin-fixture");
      const data=await response.json();
      assert.equal(response.status,200,JSON.stringify(data));
      assert.ok(data.hours.manege.some(r=>r.kind===0&&r.start===480&&r.end===1200));
      assert.ok(data.events.some(e=>e.type==="cours"&&e.space==="manege"&&e.horse==="Alezan"&&e.start===900));
      assert.ok(data.events.some(e=>e.type==="reserve"&&e.end===960));
      assert.ok(!JSON.stringify(data).includes("@example.test"));
    }finally{
      await DB.prepare("DELETE FROM planning_tasks WHERE type='cours'").run();
      await DB.prepare("DELETE FROM work_reservation_weeks WHERE week_start=?").bind(monday).run();
    }
  });
  const settings = {revision:0, duration:30, capacity:1, periods:[{day,start:"08:00",finish:"10:00"}]};
  const item = {activity:"longe",space:"manege",date,start:"08:00",finish:"08:30",horseId:1};

  assert.equal((await call(config,"a","PUT",settings)).status,401);
  assert.equal((await call(config,"admin-fixture","PUT",settings)).status,200);
  assert.equal((await call(config,"admin-fixture","PUT",settings)).status,409);
  assert.equal((await call(root+"?space=manege&date="+date,"a","GET",undefined,{...env,ENVIRONMENT:"prod"})).status,404);
  assert.equal((await call(root+"/reservations","b","POST",item)).status,409);
  const dayAfter = addIsoDays(date,1);
  assert.equal((await call(root+"?space=manege&date="+dayAfter,"a")).status,400);
  assert.equal((await call(root+"/reservations","a","POST",{...item,date:dayAfter})).status,400);
  const statusTime = new Date(date+"T10:00:00Z");
  const access = async () => (await loadPublicStatuses(env,statusTime,date,true)).find(row=>row.espace==="manege").activityAccess;
  assert.deepEqual(await access(),{longe:"reservation",liberte:"libre"});
  const allowedDates = (await (await call(root+"/calendar","a")).json()).spaces[0].dates;
  assert.deepEqual(allowedDates,[date]);

  const attempts = await Promise.all([
    call(root+"/reservations","a","POST",item),
    call(root+"/reservations","b","POST",{...item,horseId:2})
  ]);
  assert.deepEqual(attempts.map(row => row.status).sort(),[201,409]);
  const winner = attempts[0].status === 201 ? "a" : "b";
  const loser = winner === "a" ? "b" : "a";
  const {id} = await attempts.find(row => row.status === 201).json();
  await Promise.all(waits);
  const agendaPath="/api/planning?agenda=1&activityBookings=1&week="+reservationWeekStart(date);
  const agenda=async()=> (await (await call(agendaPath,"tablet-fixture")).json()).activityReservations;
  assert.equal((await call(agendaPath,winner)).status,401);
  assert.deepEqual((await agenda()).filter(r=>r.date===date&&r.start==="08:00"),[
    {date,start:"08:00",finish:"08:30",horse:winner==="a"?"Alezan":"Pie",activity:"longe",space:"Manège"}
  ]);
  assert.ok(planningBroadcasts.includes("planning"));
  const confirmations = emails.filter(({job})=>job.type==="activity_booking_confirmation");
  assert.equal(confirmations.length,1);
  assert.equal(confirmations[0].data.recipients[0].email,winner+"@example.test");
  assert.equal(confirmations[0].data.activity,"longe");
  const {job} = confirmations[0];
  assert.equal((await call("/api/activity-mail/resolve","", "POST",{
    id:job.notificationId,token:job.token,type:job.type
  })).status,404);
  const query = root+"?space=manege&date="+date;
  let dayData = await (await call(query,winner)).json();
  assert.equal(dayData.slots[0].state,"full");
  assert.equal(dayData.slots[0].requested,1);
  assert.equal(dayData.horses[0].alreadyBooked,true);
  assert.deepEqual(await access(),{longe:"reservation",liberte:"libre"});
  const secondForSameHorse = await call(root+"/reservations",winner,"POST",{
    ...item, horseId:winner==="a"?1:2, start:"09:00", finish:"09:30"
  });
  assert.equal(secondForSameHorse.status,409);
  assert.match((await secondForSameHorse.json()).error,/déjà une réservation/);
  assert.equal((await call(root+"/reservations/"+id,loser,"DELETE")).status,404);
  assert.equal((await call(root+"/reservations/"+id,winner,"DELETE")).status,200);
  assert.equal((await (await call(query,winner)).json()).slots[0].state,"available");
  const perHorse = await Promise.all([
    call(root+"/reservations","a","POST",{...item,start:"09:00",finish:"09:30"}),
    call(root+"/reservations","a","POST",{...item,start:"09:30",finish:"10:00"})
  ]);
  assert.deepEqual(perHorse.map(response=>response.status).sort(),[201,409]);
  const {id:secondRound} = await perHorse.find(response=>response.status===201).json();
  assert.equal((await call(root+"/reservations/"+secondRound,"a","DELETE")).status,200);

  await DB.prepare("UPDATE spaces SET longe='non' WHERE slug='manege'").run();
  assert.ok((await (await call(query,winner)).json()).slots.every(row => row.state === "unavailable"));
  assert.deepEqual(await access(),{longe:"non",liberte:"libre"});
  await DB.prepare("UPDATE spaces SET longe='oui' WHERE slug='manege'").run();
  await DB.prepare("INSERT INTO work_reservation_weeks(week_start,published_json) VALUES(?,?)")
    .bind(reservationWeekStart(date),JSON.stringify([{space:"manege",date,start:"08:20",finish:"08:40"}])).run();
  await DB.prepare(`INSERT INTO hour_exceptions(date,scope,target_slug,manual_status,opens_at,closes_at,created_at,updated_at)
    VALUES(?,'work','manege','ferme','09:10','09:25','','')`).bind(date).run();
  dayData = await (await call(query,winner)).json();
  assert.deepEqual(dayData.slots.map(({start,state}) => [start,state]),[["08:55","unavailable"],["09:25","available"]]);
  const resumed = await call(root+"/reservations","a","POST",{...item,start:"09:25",finish:"09:55"});
  assert.equal(resumed.status,201);
  assert.equal((await call(root+"/reservations/"+(await resumed.json()).id,"a","DELETE")).status,200);
  assert.equal((await call(root+"/reservations","a","POST",item)).status,409);
  await DB.prepare(`INSERT INTO hour_exceptions(date,scope,target_slug,manual_status,opens_at,closes_at,created_at,updated_at)
    VALUES(?,'work','manege','ferme','14:00','17:00','','')
    ON CONFLICT(date,scope,target_slug) DO UPDATE SET opens_at='14:00',closes_at='17:00'`).bind(date).run();
  const afternoon = {day,start:"13:30",finish:"17:30"};
  assert.equal((await call(config,"admin-fixture","PUT",{...settings,revision:1,periods:[afternoon]})).status,200);
  dayData = await (await call(query,winner)).json();
  assert.equal(dayData.slots[0].state,"available");
  assert.ok(dayData.slots.slice(1,-1).every(row => row.state === "unavailable"));
  assert.equal(dayData.slots.at(-1).state,"available");
  const calendar = root+"/calendar";
  assert.ok((await (await call(calendar,winner)).json()).spaces[0].dates.includes(date));
  assert.equal((await call(config,"admin-fixture","PUT",{...settings,revision:2,periods:[]})).status,200);
  assert.deepEqual((await (await call(query,winner)).json()).slots,[]);
  const remaining = (await (await call(calendar,winner)).json()).spaces;
  assert.ok(!remaining.some(entry=>entry.space==="carriere"));
  assert.ok(!remaining.some(entry=>entry.dates.includes(date)));
  const datedOnly = {...settings,revision:3,periods:[{day,start:"16:30",finish:"19:00"}],
    datedPeriods:[{date,start:"17:00",finish:"18:00"}]};
  const updated = await call(config,"admin-fixture","PUT",datedOnly);
  assert.equal(updated.status,200);
  assert.deepEqual((await updated.json()).settings.datedPeriods,datedOnly.datedPeriods);
  assert.deepEqual((await (await call(calendar,winner)).json()).spaces,[{space:"manege",dates:[date]}]);
  assert.deepEqual((await (await call(query,winner)).json()).slots.map(row=>row.start),["17:00","17:30"]);
  assert.equal((await call(root+"/reservations","a","POST",{...item,start:"18:00",finish:"18:30"})).status,409);
  const exceptionalDay = await (await call(config+"&date="+date,"admin-fixture")).json();
  assert.deepEqual(exceptionalDay.slots.map(row=>row.start),["17:00","17:30"]);
  const {datedPeriods, ...legacyBody} = datedOnly;
  const legacySave = await call(config,"admin-fixture","PUT",{...legacyBody,revision:4});
  assert.equal(legacySave.status,200);
  assert.deepEqual((await legacySave.json()).settings.datedPeriods,datedPeriods);

  await DB.prepare("UPDATE spaces SET liberte='auto' WHERE slug='manege'").run();
  await DB.batch([
    DB.prepare(`INSERT INTO activity_programs(id,name,starts_on,enabled,created_at,updated_at)
      VALUES(1,'Auto NON pour la liberté',?,'oui','','')`).bind(date),
    DB.prepare(`INSERT INTO activity_program_entries(program_id,space_slug,day,activity,enabled)
      VALUES(1,'manege',?,'liberte','non')`).bind(day)
  ]);
  const libertyConfig = config + "&activity=liberte";
  const libertyDefault = await (await call(libertyConfig,"admin-fixture")).json();
  assert.equal(libertyDefault.settings.duration,15);
  assert.equal(libertyDefault.settings.capacity,1);
  const libertyCalendar = calendar+"?activity=liberte";
  const libertyQuery = query+"&activity=liberte";
  const libertyWeekly = {...libertyDefault.settings,periods:[{day,start:"17:00",finish:"17:30"}]};
  assert.equal((await call(libertyConfig,"admin-fixture","PUT",libertyWeekly)).status,200);
  assert.ok((await (await call(libertyQuery,"b")).json()).slots.every(row=>row.state==="unavailable"));
  assert.deepEqual((await (await call(libertyCalendar,"b")).json()).spaces,[]);
  assert.equal((await access()).liberte,"non");

  assert.equal((await call(libertyConfig,"admin-fixture","PUT",{
    ...libertyWeekly,revision:1,datedPeriods:[{date,start:"16:45",finish:"17:30"}]
  })).status,200);
  assert.deepEqual((await (await call(libertyCalendar,"b")).json()).spaces,[{space:"manege",dates:[date]}]);
  assert.equal((await access()).liberte,"reservation");
  const libertySlots = (await (await call(libertyQuery,"b")).json()).slots;
  assert.deepEqual(libertySlots.map(({start,finish,state})=>[start,finish,state]),[
    ["16:45","17:00","unavailable"],["17:00","17:15","available"],["17:15","17:30","available"]
  ]);
  await DB.prepare("UPDATE spaces SET liberte='non' WHERE slug='manege'").run();
  assert.ok((await (await call(libertyQuery,"b")).json()).slots.every(row=>row.state==="unavailable"));
  assert.equal((await access()).liberte,"non");
  await DB.prepare("UPDATE spaces SET liberte='auto' WHERE slug='manege'").run();
  assert.equal((await call(libertyConfig,"admin-fixture","PUT",{
    ...libertyWeekly,revision:2,datedPeriods:[{date,start:"17:00",finish:"17:30"}]
  })).status,200);
  const competingActivities = await Promise.all([
    call(root+"/reservations","a","POST",{...item,start:"17:00",finish:"17:30"}),
    call(root+"/reservations","b","POST",{...item,activity:"liberte",start:"17:15",finish:"17:30",horseId:2})
  ]);
  assert.deepEqual(competingActivities.map(row => row.status).sort(),[201,409]);
  if(competingActivities[0].status===201){
    assert.deepEqual((await (await call(libertyCalendar,"b")).json()).spaces,[]);
  }else{
    assert.deepEqual((await (await call(query,"a")).json()).slots.map(row=>row.state),["unavailable","available"]);
    const stored = await (await call(root+"/reservations","b")).json();
    assert.equal(stored.reservations[0].activity,"liberte");
  }

  const longePreview = await (await call(config+"&date="+date,"admin-fixture")).json();
  const libertyPreview = await (await call(libertyConfig+"&date="+date,"admin-fixture")).json();
  const longeWon = competingActivities[0].status === 201;
  assert.equal(longePreview.slots[0].bookings,longeWon ? 1 : 0);
  assert.equal(longePreview.slots[0].otherActivity,!longeWon);
  assert.equal(libertyPreview.slots.find(row=>row.start==="17:15").bookings,longeWon ? 0 : 1);
  assert.equal(libertyPreview.slots.find(row=>row.start==="17:15").otherActivity,longeWon);
  if (!longeWon) {
    const secondActivity = await call(root+"/reservations","b","POST",{
      ...item, horseId:2, start:"17:30", finish:"18:00"
    });
    assert.equal(secondActivity.status,409);
    assert.match((await secondActivity.json()).error,/déjà une réservation/);
  }
  await DB.prepare(`INSERT INTO activity_bookings(activity,space,date,start,finish,user_id,horse_id,created_at)
    VALUES('longe','manege',?,'18:30','19:00',1,1,'')`).bind(dayAfter).run();
  const existing = (await (await call(root+"/reservations","a")).json()).reservations;
  assert.ok(existing.some(row=>row.date===dayAfter));

  const staff = "/api/admin/activity-bookings/reservations";
  const reason = {reason:"Entretien du sol"};
  const staffCancel = id => call(staff+"/"+id,"admin-fixture","DELETE",reason);
  const staffSlot = {space:"manege",date,start:"17:30",finish:"18:00"};
  const noOwner = {...staffSlot,horseId:3};
  assert.equal((await call(staff,"a","POST",noOwner)).status,401);
  assert.equal((await call(staff,"admin-fixture","POST",{...noOwner,date:addIsoDays(parisNow().date,-1)})).status,400);
  const laterDate = addIsoDays(date,14);
  const {settings: staffSettings} = await (await call(config,"admin-fixture")).json();
  assert.equal((await call(config,"admin-fixture","PUT",{
    ...staffSettings,datedPeriods:[...staffSettings.datedPeriods,{date:laterDate,start:"17:30",finish:"18:00"}]
  })).status,200);
  const later = await (await call(staff+`?space=manege&date=${laterDate}&horseId=3`,"admin-fixture")).json();
  assert.deepEqual(later.slots.map(({start,finish})=>[start,finish]),[["17:30","18:00"]]);
  assert.equal((await call(root+"/reservations","a","POST",{...staffSlot,activity:"longe",horseId:1,date:laterDate})).status,400);
  const futureBooking = await call(staff,"admin-fixture","POST",{...noOwner,date:laterDate});
  assert.equal(futureBooking.status,201);
  const weekLater = reservationWeekStart(laterDate);
  await DB.prepare("INSERT INTO planning_week_horses(week_start,horse_id) VALUES (?,?)").bind(weekLater,3).run();
  assert.ok((await loadPlanningActivityBookings(DB,weekLater,[3],parisNow())).some(row=>row.date===laterDate));
  const available = await (await call(staff+`?space=manege&date=${date}&horseId=3`,"admin-fixture")).json();
  assert.ok(available.slots.some(row=>row.start==="17:30"));
  assert.equal((await call(staff,"admin-fixture","POST",{...noOwner,employeeId:2})).status,409);
  const staffCreated = await call(staff,"admin-fixture","POST",{...noOwner,employeeId:1});
  assert.equal(staffCreated.status,201);
  const {id:staffId} = await staffCreated.json();
  assert.equal((await DB.prepare("SELECT user_id FROM activity_bookings WHERE id=?").bind(staffId).first()).user_id,null);
  assert.equal((await call(staff,"admin-fixture","POST",noOwner)).status,409);
  const week = reservationWeekStart(date);
  await DB.prepare("INSERT INTO planning_week_horses(week_start,horse_id) VALUES (?,?)").bind(week,3).run();
  const events = await loadPlanningActivityBookings(DB,week,[3],parisNow());
  assert.equal(events.length,1);
  assert.equal(events[0].sourceId,staffId);
  assert.equal(events[0].canCancel,true);
  assert.equal(events[0].canAssign,true);
  assert.equal(events[0].employeeId,1);
  const kioskPath = "/api/planning?activityBookings=1&week="+week;
  const tabletEvents = async () => {
    const response = await call(kioskPath,"tablet-fixture");
    const data = await response.json();
    assert.equal(response.status,200,JSON.stringify(data));
    return data.events.filter(row=>row.source==="activity_booking");
  };
  assert.equal((await call(kioskPath,"a")).status,401);
  assert.deepEqual((await tabletEvents()).map(row=>[row.sourceId,row.type,row.employeeName]),[[staffId,"longe","Salarié présent"]]);
  assert.equal((await call(staff+"/"+staffId,"a","PATCH",{employeeId:null})).status,401);
  assert.equal((await call(staff+"/"+staffId,"admin-fixture","PATCH",{employeeId:2})).status,409);
  assert.equal((await call(staff+"/"+staffId,"admin-fixture","PATCH",{employeeId:null})).status,200);
  assert.equal((await tabletEvents())[0].employeeId,null);
  assert.equal((await call(staff+"/"+staffId,"admin-fixture","PATCH",{employeeId:1})).status,200);
  assert.equal((await tabletEvents())[0].employeeId,1);
  await Promise.all(waits);
  assert.ok(planningBroadcasts.includes("planning"));
  assert.equal((await staffCancel(staffId)).status,200);
  assert.deepEqual(await tabletEvents(),[]);
  const tasksPath="/api/admin/planning/tasks";
  const taskInput={weekStart:week,dayIndex:day-1,horseId:3,type:"longe",description:"Demande de longe",
    longeSpace:"manege",startsAt:staffSlot.start,endsAt:staffSlot.finish,employeeId:1,pwaVisible:false};
  const planningSlots=async taskId=>await (await call(
    `/api/admin/planning/longe-slots?space=manege&week=${week}&dayIndex=${day-1}${taskId?"&taskId="+taskId:""}`,
    "admin-fixture")).json();
  assert.ok((await planningSlots()).slots.some(slot=>slot.start===staffSlot.start));
  const autoSlots=await (await call(`/api/admin/planning/longe-slots?week=${week}&days=${day-1}`,"admin-fixture")).json();
  assert.equal(autoSlots.required,true);
  assert.ok(autoSlots.spaces.some(entry=>entry.space==="manege"&&entry.slots.some(slot=>slot.start===staffSlot.start)));
  const manualTask={...taskInput,longeSpace:null};
  assert.equal((await call(tasksPath,"admin-fixture","POST",manualTask)).status,409);
  assert.equal((await call(tasksPath+"/batch","admin-fixture","POST",{...manualTask,dayIndexes:[day-1]})).status,409);

  const results=await Promise.all([call(tasksPath,"admin-fixture","POST",taskInput),
    call(tasksPath,"admin-fixture","POST",taskInput)]);
  assert.deepEqual(results.map(result=>result.status).sort(),[201,409]);
  const {task:plannedLonge}=await results.find(result=>result.status===201).json();
  assert.equal(plannedLonge.longeSpace,"manege");
  assert.equal((await agenda()).filter(r=>r.horse==="Tornado"&&r.date===date&&r.start===staffSlot.start).length,1);
  const taskBlock=await DB.prepare("SELECT id,planning_task_id FROM activity_booking_blocks WHERE planning_task_id=?").bind(plannedLonge.id).first();
  assert.equal(taskBlock.planning_task_id,plannedLonge.id);
  assert.equal(await DB.prepare("SELECT COUNT(*) AS n FROM planning_tasks WHERE type='longe'").first("n"),1);
  assert.equal((await call("/api/admin/activity-bookings/blocks/"+taskBlock.id,"admin-fixture","DELETE")).status,404);
  assert.ok(!(await planningSlots()).slots.some(slot=>slot.start===staffSlot.start));
  const noFreeSlot=await (await call(`/api/admin/planning/longe-slots?week=${week}&days=${day-1}`,"admin-fixture")).json();
  assert.equal(noFreeSlot.required,true);
  assert.ok(noFreeSlot.spaces.every(entry=>entry.slots.length===0));
  assert.equal((await call(tasksPath+"/"+plannedLonge.id,"admin-fixture","PATCH",{longeSpace:null})).status,409);
  const outsideInput={...manualTask,startsAt:"19:00",endsAt:"19:30",longeOutsideSlot:true};
  const outsideResponse=await call(tasksPath,"admin-fixture","POST",outsideInput);
  assert.equal(outsideResponse.status,201);
  const {task:outsideTask}=await outsideResponse.json();
  assert.equal(outsideTask.startsAt,"19:00");
  assert.equal(outsideTask.longeSpace,null);
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM activity_booking_blocks WHERE planning_task_id=?").bind(outsideTask.id).first()).n,0);
  assert.equal((await call(tasksPath+"/"+outsideTask.id,"admin-fixture","PATCH",{description:"Longe hors créneau",longeOutsideSlot:true})).status,200);
  assert.equal((await call(tasksPath+"/"+outsideTask.id,"admin-fixture","DELETE")).status,200);
  assert.equal((await call(tasksPath+"/batch","admin-fixture","POST",{...outsideInput,dayIndexes:[day-1]})).status,201);
  const batchTask=await DB.prepare("SELECT id FROM planning_tasks WHERE type='longe' AND id<>?").bind(plannedLonge.id).first();
  assert.equal((await call(tasksPath+"/"+batchTask.id,"admin-fixture","DELETE")).status,200);


  assert.ok((await planningSlots(plannedLonge.id)).slots.some(slot=>slot.start===staffSlot.start));
  const publicSlot=await call(root+`?space=manege&date=${date}`,"a");
  assert.ok((await publicSlot.json()).slots.some(slot=>slot.start===staffSlot.start&&slot.blocked&&slot.remaining===0));
  const tabletPlan=await (await call(kioskPath,"tablet-fixture")).json();
  assert.deepEqual(tabletPlan.tasks.map(task=>[task.id,task.longeSpace,task.employeeName]),
    [[plannedLonge.id,"manege","Salarié présent"]]);
  assert.equal((await call(`/api/planning/tasks/${plannedLonge.id}/complete`,"tablet-fixture","POST")).status,200);
  assert.equal((await call(tasksPath+"/"+plannedLonge.id,"admin-fixture","PATCH",{completed:false,description:"Corrigée"})).status,200);
  assert.equal((await call(tasksPath+"/"+plannedLonge.id,"admin-fixture","PATCH",{startsAt:"18:05",endsAt:"18:35"})).status,409);
  assert.equal((await call(tasksPath+"/"+plannedLonge.id,"admin-fixture","DELETE")).status,200);
  assert.ok((await planningSlots()).slots.some(slot=>slot.start===staffSlot.start));

  const manualWeek=reservationWeekStart(dayAfter),manualDay=(new Date(dayAfter+"T12:00:00Z").getUTCDay()+6)%7;
  const noProgram=await (await call(`/api/admin/planning/longe-slots?week=${manualWeek}&days=${manualDay}`,"admin-fixture")).json();
  assert.deepEqual(noProgram,{required:false,spaces:[]});
  const freeTask=await call(tasksPath,"admin-fixture","POST",{
    ...manualTask,weekStart:manualWeek,dayIndex:manualDay,employeeId:null
  });
  assert.equal(freeTask.status,201);
  const {task:unblockedTask}=await freeTask.json();
  assert.equal(unblockedTask.longeSpace,null);
  assert.equal((await call(tasksPath+"/"+unblockedTask.id,"admin-fixture","DELETE")).status,200);

  const horseId = longeWon ? 2 : 1;
  const owner = longeWon ? "b" : "a";
  const stranger = longeWon ? "a" : "b";
  const staffForOwner = await call(staff,"admin-fixture","POST",{...staffSlot,horseId});
  assert.equal(staffForOwner.status,201);
  const {id:ownerBooking} = await staffForOwner.json();
  const owned = (await (await call(root+"/reservations",owner)).json()).reservations.find(row=>row.id===ownerBooking);
  assert.equal(owned.backstage,true);
  assert.equal(owned.canCancel,false);
  assert.equal((await call(root+"/reservations/"+ownerBooking,owner,"DELETE")).status,404);
  assert.ok(!(await (await call(root+"/reservations",stranger)).json()).reservations.some(row=>row.id===ownerBooking));
  assert.equal((await staffCancel(ownerBooking)).status,200);

  const management = "/api/admin/activity-bookings/management";
  const blocks = "/api/admin/activity-bookings/blocks";
  assert.equal((await call(management,"a")).status,401);
  const history = await (await call(management+"?view=history&space=manege","admin-fixture")).json();
  assert.ok(history.entries.some(row=>row.id===42 && row.kind==="booking" && !row.removable));
  assert.ok(history.entries.some(row=>row.kind==="cancelled" && row.horse && row.reason===reason.reason));
  const ownedClientId = (await competingActivities.find(response=>response.status===201).json()).id;
  assert.equal((await call(staff+"/"+ownedClientId,"admin-fixture","DELETE",{})).status,400);
  const cancelledClient = await staffCancel(ownedClientId);
  assert.equal(cancelledClient.status,200);
  assert.equal((await cancelledClient.json()).email,"sent");
  const email = emails.filter(({job})=>job.type==="activity_booking_cancelled").at(-1);
  assert.equal(email.data.reason,reason.reason);
  assert.equal(email.data.recipients[0].email,longeWon ? "a@example.test" : "b@example.test");
  assert.equal((await call("/api/activity-mail/resolve","", "POST",{id:email.job.notificationId,token:email.job.token})).status,404);
  assert.equal((await staffCancel(ownedClientId)).status,404);
  await Promise.all(waits);
  assert.ok(pushEvents.some(event=>event.url.endsWith("administration.html?section=activities") &&
    event.app_id==="fixture-app" && event.include_subscription_ids.includes("fixture-device")));
  assert.equal((await staffCancel(42)).status,404);

  const liberty = {...staffSlot,activity:"liberte",start:"17:00",finish:"17:15",horseId:3};
  const createdLiberty = await call(staff,"admin-fixture","POST",liberty);
  assert.equal(createdLiberty.status,201);
  const {id:libertyId} = await createdLiberty.json();
  const isLiberty=r=>r.date===date&&r.horse==="Tornado"&&r.activity==="liberte";
  assert.ok((await agenda()).some(isLiberty));
  const listed = await (await call(management+"?space=manege&activity=liberte","admin-fixture")).json();
  assert.deepEqual(listed.entries.map(row=>[row.id,row.kind,row.activity]),[[libertyId,"booking","liberte"]]);

  const blockInput = {...staffSlot,activity:"longe",start:"17:00",finish:"17:30"};
  assert.equal((await call(blocks,"a","POST",blockInput)).status,401);
  assert.equal((await call(blocks,"admin-fixture","POST",blockInput)).status,409);
  assert.equal((await staffCancel(libertyId)).status,200);
  assert.ok(!(await agenda()).some(isLiberty));
  const listedSlots = await (await call(blocks+"?"+new URLSearchParams({activity:"longe",space:"manege",date}),"admin-fixture")).json();
  assert.ok(listedSlots.slots.some(row=>row.start==="17:00"));
  const blocked = await call(blocks,"admin-fixture","POST",blockInput);
  assert.equal(blocked.status,201);
  const {id:blockId} = await blocked.json();
  assert.equal((await call(blocks,"admin-fixture","POST",blockInput)).status,409);
  assert.ok((await (await call(libertyQuery,"b")).json()).slots.every(row=>row.state==="full" && row.blocked));
  assert.equal((await call(root+"/reservations","b","POST",{...liberty,horseId:2})).status,409);
  assert.ok((await (await call(management+"?activity=liberte","admin-fixture")).json()).entries
    .some(row=>row.id===blockId && row.kind==="block"));
  assert.equal((await call(blocks+"/"+blockId,"admin-fixture","DELETE")).status,200);
  assert.ok((await (await call(libertyQuery,"b")).json()).slots.every(row=>row.state==="available"));

  const partial = {space:"manege",date,scope:"time",start:"17:08",finish:"17:21"};
  const allDay = {space:"manege",date,scope:"day"};
  assert.equal((await call(blocks,"admin-fixture","POST",{...partial,finish:"17:08"})).status,400);
  const partialResponse = await call(blocks,"admin-fixture","POST",partial);
  assert.equal(partialResponse.status,201);
  const {id:partialId} = await partialResponse.json();
  assert.ok((await (await call(libertyQuery,"b")).json()).slots.every(row=>row.state==="full" && row.blocked));
  assert.deepEqual((await (await call(query,"b")).json()).slots.map(row=>row.state),["full","available"]);
  assert.equal((await call(blocks,"admin-fixture","POST",allDay)).status,409);
  assert.equal((await call(blocks+"/"+partialId,"admin-fixture","DELETE")).status,200);

  const fullResponse = await call(blocks,"admin-fixture","POST",allDay);
  assert.equal(fullResponse.status,201);
  const {id:fullId} = await fullResponse.json();
  for (const url of [query,libertyQuery]) {
    assert.ok((await (await call(url,"b")).json()).slots.every(row=>row.state==="full" && row.blocked));
  }
  const visible = await (await call(management+"?space=manege","admin-fixture")).json();
  assert.ok(visible.entries.some(row=>row.id===fullId && row.kind==="block" && row.start==="00:00" && row.finish==="24:00"));
  assert.equal((await call(blocks+"/"+fullId,"admin-fixture","DELETE")).status,200);
  assert.equal((await call(blocks,"admin-fixture","POST",{...allDay,date:addIsoDays(laterDate,2)})).status,201);
  const clientBlocks = root + "/blocks";
  assert.equal((await call(clientBlocks,"a","POST",blockInput)).status,403);
  await DB.prepare("UPDATE users SET role='admin' WHERE id IN (1,2)").run();
  assert.equal((await call(clientBlocks,"b","POST",blockInput)).status,403);
  await DB.prepare("UPDATE users SET email='damiensiri.pro@hotmail.fr' WHERE id=1").run();
  await DB.prepare("DELETE FROM horse_owners WHERE user_id=1").run();
  const adminPlanner = await (await call(query,"a")).json();
  assert.equal(adminPlanner.canBlock,true);
  assert.deepEqual(adminPlanner.horses,[]);
  assert.equal(adminPlanner.slots.find(row=>row.start==="17:00").canBlock,true);
  assert.equal((await call(clientBlocks,"a","POST",{...blockInput,scope:"day"})).status,400);
  assert.equal((await call(clientBlocks,"a","POST",{...blockInput,start:"17:10"})).status,409);
  const adminBlock = await call(clientBlocks,"a","POST",blockInput);
  assert.equal(adminBlock.status,201);
  const reloaded = await (await call(query,"a")).json();
  assert.ok(reloaded.slots.some(row=>row.start==="17:00" && row.blocked && !row.canBlock));
  assert.equal((await call(clientBlocks,"a","POST",blockInput)).status,409);

});
