import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {Miniflare} from "miniflare";
import worker, {addIsoDays,parisNow} from "../src/worker.js";
import {reservationWeekStart} from "../src/work-reservations.js";
import {validateBookingSettings,slotsForDate} from "../src/activity-bookings.js";

test("le planning crée seulement des créneaux complets, exclut les dates bloquées et refuse les chevauchements", () => {
  const settings = {revision:0, duration:30, capacity:1, periods:[
    {day:1,start:"08:00",finish:"09:10"},{day:1,start:"10:00",finish:"10:30"}
  ], blockedDates:["2026-12-28"]};
  assert.deepEqual(slotsForDate(validateBookingSettings(settings),"2026-12-21"),[
    {start:"08:00",finish:"08:30"},{start:"08:30",finish:"09:00"},{start:"10:00",finish:"10:30"}
  ]);
  assert.deepEqual(slotsForDate(settings,"2026-12-28"),[]);
  assert.deepEqual(slotsForDate(settings,"2026-12-22"),[]);
  assert.ok(validateBookingSettings({...settings,periods:[...settings.periods,{day:1,start:"08:30",finish:"09:30"}]}).error);
  assert.ok(validateBookingSettings({...settings,blockedDates:["2027-02-29"]}).error);
});

test("une plage ponctuelle s’ajoute à la semaine et ne se répète pas", () => {
  const settings = {revision:0, duration:30, capacity:1, blockedDates:[],
    periods:[{day:1,start:"08:00",finish:"08:30"}],
    datedPeriods:[{date:"2026-12-21",start:"09:00",finish:"10:00"}]};
  const clean = validateBookingSettings(settings);
  assert.deepEqual(slotsForDate(clean,"2026-12-21").map(row => row.start),["08:00","09:00","09:30"]);
  assert.deepEqual(slotsForDate(clean,"2026-12-28").map(row => row.start),["08:00"]);
  assert.deepEqual(slotsForDate({...clean,blockedDates:["2026-12-21"]},"2026-12-21"),[]);
  assert.ok(validateBookingSettings({...settings,datedPeriods:[{date:"2026-12-21",start:"08:00",finish:"09:00"}]}).error);
  assert.ok(validateBookingSettings({...settings,datedPeriods:[{date:"2026-02-29",start:"09:00",finish:"10:00"}]}).error);
});

test("un blocage à 14h30 retire les créneaux concernés pour la date choisie", () => {
  for (const duration of [15,30]) {
    const settings = {revision:0, duration, capacity:1, blockedDates:[],
      periods:[{day:1,start:"14:00",finish:"16:00"}],
      blockedPeriods:[{date:"2026-12-21", start:"14:30",finish:"15:00"}]};
    const clean = validateBookingSettings(settings);
    const available = slotsForDate(clean,"2026-12-21");
    const configured = slotsForDate(clean,"2026-12-21",{includeBlocked:true});
    assert.equal(configured.length-available.length,30/duration);
    assert.ok(available.every(slot => slot.finish <= "14:30" || slot.start >= "15:00"));
    assert.deepEqual(slotsForDate(clean,"2026-12-28"),configured);
    assert.ok(validateBookingSettings({...settings,blockedPeriods:[{date:"2026-12-21",start:"15:00",finish:"14:30"}]}).error);
  }
});

test("l’API bêta empêche les doubles prises, contrôle le cheval et applique la disponibilité de l’espace", async t => {
  const mf = new Miniflare({modules:true, script:'export default {fetch(){return new Response("ok")}}',
    d1Databases:{DB:"activity-test"}, compatibilityDate:"2026-07-14"});
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database("DB");
  const schema = await readFile(new URL("../schema.sql",import.meta.url),"utf8");
  const statements = schema.replace(/--[^\n]*/g,"").match(/\s*CREATE TRIGGER[\s\S]*?END;|[^;]+;/g) || [];
  await DB.batch(statements.map(sql => DB.prepare(sql.trim())));
  await DB.batch([
    DB.prepare("CREATE TABLE planning_horses(id INTEGER PRIMARY KEY,name TEXT,status TEXT)"),
    DB.prepare("CREATE TABLE horse_owners(horse_id INTEGER,user_id INTEGER)"),
    DB.prepare("INSERT INTO planning_horses VALUES (1,'Alezan','active'),(2,'Pie','active')"),
    DB.prepare("INSERT INTO horse_owners VALUES (1,1),(2,2)"),
    DB.prepare(`INSERT INTO users(id,email,first_name,last_name,password_hash,password_salt,password_iterations,created_at,updated_at)
      VALUES (1,'a@example.test','A','A','','',1,'',''),(2,'b@example.test','B','B','','',1,'','')`),
    DB.prepare("INSERT INTO spaces(slug,label,position,longe,updated_at) VALUES('manege','Manège',1,'oui','')")
  ]);
  await Promise.all(["a","b"].map(async (key,i) => {
    const hash = Buffer.from(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(key))).toString("base64");
    await DB.prepare("INSERT INTO user_sessions(user_id,token_hash,created_at,expires_at) VALUES(?,?,'','2099-01-01')").bind(i+1,hash).run();
  }));
  const date = addIsoDays(parisNow().date,1);
  const day = new Date(date+"T12:00:00Z").getUTCDay() || 7;
  await DB.prepare("INSERT INTO space_schedules(space_slug,day,opens_at,closes_at) VALUES ('manege',?,'08:00','20:00')").bind(day).run();
  const env = {DB,ENVIRONMENT:"beta",ADMIN_TOKEN:"admin-fixture"};
  const root = "/api/activity-bookings";
  const config = "/api/admin/activity-bookings?space=manege";
  const call = (path, key, method = "GET", data, bindings = env) => worker.fetch(new Request("https://fixture.invalid"+path,{
    method, headers: {authorization:"Bearer "+key, "content-type":"application/json"}, ...(data ? {body:JSON.stringify(data)} : {})
  }),bindings,{waitUntil(){}});
  const settings = {revision:0, duration:30, capacity:1, periods:[{day,start:"08:00",finish:"10:00"}], blockedDates:[]};
  const item = {activity:"longe",space:"manege",date,start:"08:00",finish:"08:30",horseId:1};

  assert.equal((await call(config,"a","PUT",settings)).status,401);
  assert.equal((await call(config,"admin-fixture","PUT",settings)).status,200);
  assert.equal((await call(config,"admin-fixture","PUT",settings)).status,409);
  assert.equal((await call(root+"?space=manege&date="+date,"a","GET",undefined,{...env,ENVIRONMENT:"prod"})).status,404);
  assert.equal((await call(root+"/reservations","b","POST",item)).status,409);

  const attempts = await Promise.all([
    call(root+"/reservations","a","POST",item),
    call(root+"/reservations","b","POST",{...item,horseId:2})
  ]);
  assert.deepEqual(attempts.map(row => row.status).sort(),[201,409]);
  const winner = attempts[0].status === 201 ? "a" : "b";
  const loser = winner === "a" ? "b" : "a";
  const {id} = await attempts.find(row => row.status === 201).json();
  const query = root+"?space=manege&date="+date;
  let dayData = await (await call(query,winner)).json();
  assert.equal(dayData.slots[0].state,"full");
  assert.equal(dayData.slots[0].requested,1);
  assert.equal((await call(root+"/reservations/"+id,loser,"DELETE")).status,404);
  assert.equal((await call(root+"/reservations/"+id,winner,"DELETE")).status,200);
  assert.equal((await (await call(query,winner)).json()).slots[0].state,"available");

  await DB.prepare("UPDATE spaces SET longe='non' WHERE slug='manege'").run();
  assert.ok((await (await call(query,winner)).json()).slots.every(row => row.state === "unavailable"));
  await DB.prepare("UPDATE spaces SET longe='oui' WHERE slug='manege'").run();
  await DB.prepare("INSERT INTO work_reservation_weeks(week_start,published_json) VALUES(?,?)")
    .bind(reservationWeekStart(date),JSON.stringify([{space:"manege",date,start:"08:20",finish:"08:40"}])).run();
  await DB.prepare(`INSERT INTO hour_exceptions(date,scope,target_slug,manual_status,opens_at,closes_at,created_at,updated_at)
    VALUES(?,'work','manege','ferme','09:10','09:30','','')`).bind(date).run();
  dayData = await (await call(query,winner)).json();
  assert.deepEqual(dayData.slots.map(row => row.state),["unavailable","unavailable","unavailable","available"]);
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
  assert.equal((await call(config,"admin-fixture","PUT",{...settings,revision:2,periods:[afternoon],blockedDates:[date]})).status,200);
  assert.deepEqual((await (await call(query,winner)).json()).slots,[]);
  const remaining = (await (await call(calendar,winner)).json()).spaces;
  assert.ok(!remaining.some(entry=>entry.space==="carriere"));
  assert.ok(!remaining.some(entry=>entry.dates.includes(date)));
  const datedOnly = {...settings,revision:3,periods:[],datedPeriods:[{date,start:"17:00",finish:"18:00"}]};
  const updated = await call(config,"admin-fixture","PUT",datedOnly);
  assert.equal(updated.status,200);
  assert.deepEqual((await updated.json()).settings.datedPeriods,datedOnly.datedPeriods);
  assert.deepEqual((await (await call(calendar,winner)).json()).spaces,[{space:"manege",dates:[date]}]);
  assert.deepEqual((await (await call(query,winner)).json()).slots.map(row=>row.start),["17:00","17:30"]);
  const {datedPeriods, ...legacyBody} = datedOnly;
  const legacySave = await call(config,"admin-fixture","PUT",{...legacyBody,revision:4});
  assert.equal(legacySave.status,200);
  assert.deepEqual((await legacySave.json()).settings.datedPeriods,datedPeriods);

  await DB.prepare("UPDATE spaces SET liberte='oui' WHERE slug='manege'").run();
  const libertyConfig = config + "&activity=liberte";
  const libertyDefault = await (await call(libertyConfig,"admin-fixture")).json();
  assert.equal(libertyDefault.settings.duration,15);
  assert.equal(libertyDefault.settings.capacity,1);
  assert.equal((await call(libertyConfig,"admin-fixture","PUT",{
    ...libertyDefault.settings,datedPeriods:[{date,start:"17:00",finish:"17:30"}]
  })).status,200);

  const libertyCalendar = calendar+"?activity=liberte";
  const libertyQuery = query+"&activity=liberte";
  assert.deepEqual((await (await call(libertyCalendar,"b")).json()).spaces,[{space:"manege",dates:[date]}]);
  const libertySlots = (await (await call(libertyQuery,"b")).json()).slots;
  assert.deepEqual(libertySlots.map(({start,finish})=>[start,finish]),[["17:00","17:15"],["17:15","17:30"]]);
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

  const winnerOfRound = competingActivities[0].status === 201 ? "a" : "b";
  const updatedSettings = [];
  for (const [endpoint, activity] of [[config,"longe"],[libertyConfig,"liberte"]]) {
    const preview = await (await call(endpoint+"&date="+date,"admin-fixture")).json();
    assert.ok(preview.slots.some(row => row.start === "17:00"));
    const {settings:original} = await (await call(endpoint,"admin-fixture")).json();
    const settings = {...original,blockedPeriods:[{date,start:"17:15",finish:"17:30"}]};
    const response = await call(endpoint,"admin-fixture","PUT",settings);
    assert.equal(response.status,200);
    const {reservations,settings:saved} = await response.json();
    assert.equal(reservations.some(row=>row.blocked),activity===(winnerOfRound==="a"?"longe":"liberte"));
    updatedSettings.push(saved);
    const previewWithBlock = await (await call(endpoint+"&date="+date,"admin-fixture")).json();
    assert.deepEqual(previewWithBlock.slots,preview.slots);
  }
  assert.equal((await (await call(root+"/reservations",winnerOfRound)).json()).reservations[0].blocked,true);
  assert.equal((await call(root+"/reservations","b","POST",{...item,activity:"liberte",start:"17:15",finish:"17:30",horseId:2})).status,409);
  assert.equal((await call(root+"/reservations","a","POST",{...item,start:"17:00",finish:"17:30"})).status,409);
  const {blockedPeriods:ignored,...bodyWithoutBlocks}=updatedSettings[0];
  const savedAgain=await call(config,"admin-fixture","PUT",bodyWithoutBlocks);
  assert.equal(savedAgain.status,200);
  assert.deepEqual((await savedAgain.json()).settings.blockedPeriods,ignored);
});
