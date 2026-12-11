import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {Miniflare} from "miniflare";
import worker from "../src/worker.js";
import {applyActiveWorkReservation,loadPublicWorkReservations} from "../src/work-reservations.js";

test("les espaces affichent trois jours réservés et uniquement les semaines validées",async t=>{
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{DB:"work-test"},compatibilityDate:"2026-07-14"});
  t.after(()=>mf.dispose());
  const DB=await mf.getD1Database("DB");
  const schema=await readFile(new URL("../migrations/0033_work_reservation_weeks.sql",import.meta.url),"utf8");
  await DB.prepare(schema).run();
  await DB.prepare("INSERT INTO work_reservation_weeks(week_start,published_json,published_at) VALUES('2026-11-30','[]','2026-11-30T10:00:00Z')").run();
  const approval=await readFile(new URL("../migrations/0034_work_reservation_space_approval.sql",import.meta.url),"utf8");
  await DB.batch(approval.split(";").map(statement=>statement.trim()).filter(Boolean).map(statement=>DB.prepare(statement)));
  const legacy=await DB.prepare("SELECT carriere_published_at,manege_published_at FROM work_reservation_weeks WHERE week_start='2026-11-30'").first();
  assert.equal(legacy.carriere_published_at,"2026-11-30T10:00:00Z");
  assert.equal(legacy.manege_published_at,"2026-11-30T10:00:00Z");
  const env={DB,ADMIN_TOKEN:"admin-fixture",REALTIME_HUB:{idFromName:()=>1,get:()=>({fetch:async()=>new Response(null,{status:204})})}};
  const current="2026-12-07";
  const next="2026-12-14";
  const slot=(date,start="08:00",finish="12:00",space="manege")=>({date,space,start,finish});
  const first=[slot("2026-12-07"),slot("2026-12-09"),slot("2026-12-10"),slot("2026-12-11"),slot("2026-12-09","13:30","15:00"),
    slot("2026-12-08","09:00","10:00","carriere")];
  const later=[slot("2026-12-14"),slot("2026-12-16")];
  const call=(week,body,authorized=true,space)=>worker.fetch(new Request("https://fixture.invalid/api/admin/work-reservations?week="+week+(space?"&space="+space:""),{
    method:body?"PUT":"GET",
    headers:{...(authorized?{authorization:"Bearer admin-fixture"}:{}),...(body?{"content-type":"application/json"}:{})},
    ...(body?{body:JSON.stringify(body)}:{})
  }),env,{waitUntil(){}});
  const save=(week,slots,revision,publish)=>call(week,{slots,revision,publish});
  const days=async date=>(await loadPublicWorkReservations(DB,date)).manege.map(item=>item.date);

  assert.equal((await call(current,null,false)).status,401);
  assert.equal((await save(current,[slot("2026-12-14")],0,true)).status,400);
  assert.equal((await save(current,[slot("2026-12-07"),slot("2026-12-07","11:30","13:00")],0,true)).status,400);
  const draft=await save(current,first,0,false);
  assert.equal(draft.status,200);
  assert.equal((await draft.json()).pending,true);
  assert.deepEqual(await days("2026-12-07"),[]);
  assert.equal((await save(current,first,1,true)).status,200);
  assert.equal((await save(next,later,0,false)).status,200);
  assert.deepEqual(await days("2026-12-07"),["2026-12-07","2026-12-09","2026-12-10"]);
  assert.deepEqual(await days("2026-12-08"),["2026-12-09","2026-12-10","2026-12-11"]);
  assert.deepEqual(await days("2026-12-10"),["2026-12-10","2026-12-11"]);
  const visible=await loadPublicWorkReservations(DB,"2026-12-07");
  assert.deepEqual(visible.manege[1].slots,[{start:"08:00",finish:"12:00"},{start:"13:30",finish:"15:00"}]);
  assert.deepEqual(visible.carriere.map(item=>item.date),["2026-12-08"]);
  assert.equal((await save(next,later,1,true)).status,200);
  assert.deepEqual(await days("2026-12-10"),["2026-12-10","2026-12-11","2026-12-14"]);
  assert.equal((await save(next,[slot("2026-12-15")],2,false)).status,200);
  assert.deepEqual(await days("2026-12-14"),["2026-12-14","2026-12-16"]);
  assert.equal((await save(next,[],2,true)).status,409);
  assert.equal((await save(next,[slot("2026-12-15")],3,true)).status,200);
  assert.deepEqual(await days("2026-12-14"),["2026-12-15"]);

  const following="2026-12-21";
  const carriere=[slot(following,"10:00","11:00","carriere")];
  const manege=[slot(following)];
  const scoped=(space,slots,revision,publish)=>call(following,{slots,revision,publish},true,space);
  assert.equal((await scoped("carriere",manege,0,true)).status,400);
  const draftCarriere=await scoped("carriere",carriere,0,false);
  assert.equal(draftCarriere.status,200);
  assert.deepEqual((await draftCarriere.json()).slots,carriere);
  assert.equal((await scoped("manege",manege,1,false)).status,200);
  const publishedCarriere=await scoped("carriere",carriere,2,true);
  assert.equal(publishedCarriere.status,200);
  assert.ok((await publishedCarriere.json()).publishedAt);
  const privateManege=await call(following,null,true,"manege");
  const manegeDraft=await privateManege.json();
  assert.deepEqual(manegeDraft.slots,manege);
  assert.equal(manegeDraft.publishedAt,null);
  assert.equal(manegeDraft.pending,true);
  assert.deepEqual(await days(following),[]);
  assert.deepEqual((await loadPublicWorkReservations(DB,following)).carriere.map(item=>item.date),[following]);
  assert.equal((await scoped("manege",manege,3,true)).status,200);
  assert.deepEqual(await days(following),[following]);
  assert.equal((await scoped("carriere",[],4,true)).status,200);
  assert.deepEqual((await loadPublicWorkReservations(DB,following)).carriere,[]);
  assert.deepEqual(await days(following),[following]);
});

test("Réservé s’applique uniquement pendant le créneau et respecte les fermetures",()=>{
  const date="2026-12-11";
  const row={statut_auto:"ouvert",liberte:"oui",longe:"oui",liberte_horaire:"18:00–20:00",
    transition:{type:"closing",time:"20:00",dayOffset:0}};
  const days=[{date,slots:[{start:"18:15",finish:"19:15"}]}];
  const at=(hour,minute=0)=>hour*60+minute;
  assert.equal(applyActiveWorkReservation(row,days,date,at(18,14)),row);
  assert.deepEqual(applyActiveWorkReservation(row,days,date,at(18,15)),{
    ...row,statut_auto:"reserve",reservedUntil:"19:15",liberte:"non",longe:"non",
    liberte_horaire:"",longe_horaire:"",transition:null
  });
  assert.equal(applyActiveWorkReservation(row,days,date,at(19,15)),row);
  assert.equal(applyActiveWorkReservation(row,days,"2026-12-12",at(18,30)),row);
  for(const statut_auto of ["ferme","hors-service"]){
    const closed={...row,statut_auto};
    assert.equal(applyActiveWorkReservation(closed,days,date,at(18,30)),closed);
  }
  const adjacent=[{date,slots:[...days[0].slots,{start:"19:15",finish:"19:45"},{start:"19:50",finish:"20:00"}]}];
  assert.equal(applyActiveWorkReservation(row,adjacent,date,at(18,30)).reservedUntil,"19:45");
  assert.equal(applyActiveWorkReservation(row,adjacent,date,at(19,47)),row);
});
