import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {Miniflare} from "miniflare";
import worker from "../src/worker.js";
import {loadPublicWorkReservations} from "../src/work-reservations.js";

test("les espaces affichent trois jours réservés et uniquement les semaines validées",async t=>{
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{DB:"work-test"},compatibilityDate:"2026-07-14"});
  t.after(()=>mf.dispose());
  const DB=await mf.getD1Database("DB");
  const schema=await readFile(new URL("../migrations/0033_work_reservation_weeks.sql",import.meta.url),"utf8");
  await DB.prepare(schema).run();
  const env={DB,ADMIN_TOKEN:"admin-fixture",REALTIME_HUB:{idFromName:()=>1,get:()=>({fetch:async()=>new Response(null,{status:204})})}};
  const current="2026-12-07";
  const next="2026-12-14";
  const slot=(date,start="08:00",finish="12:00",space="manege")=>({date,space,start,finish});
  const first=[slot("2026-12-07"),slot("2026-12-09"),slot("2026-12-10"),slot("2026-12-11"),slot("2026-12-09","13:30","15:00"),
    slot("2026-12-08","09:00","10:00","carriere")];
  const later=[slot("2026-12-14"),slot("2026-12-16")];
  const call=(week,body,authorized=true)=>worker.fetch(new Request("https://fixture.invalid/api/admin/work-reservations?week="+week,{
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
});
