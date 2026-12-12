import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {Miniflare} from "miniflare";
import worker,{sendRequestedPush} from "../src/worker.js";

test("le consentement push appartient au compte et à une seule installation",async t=>{
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{DB:"push-test"},compatibilityDate:"2026-07-14"});
  t.after(()=>mf.dispose());
  const DB=await mf.getD1Database("DB");
  async function migration(name){
    const sql=await readFile(new URL(`../migrations/${name}`,import.meta.url),"utf8");
    await DB.batch(sql.split(";").map(statement=>statement.trim()).filter(Boolean).map(statement=>DB.prepare(statement)));
  }
  for(const name of ["0001_users.sql","0009_paddock_push_reminders.sql","0010_backstage_push.sql","0011_push_installations.sql"])await migration(name);
  for(const [id,name] of [[1,"Pierre"],[2,"Camille"]]){
    await DB.prepare(`INSERT INTO users(id,email,first_name,last_name,password_hash,password_salt,password_iterations,created_at,updated_at)
      VALUES(?,?,?,'Test','x','x',1,'now','now')`).bind(id,`test${id}@example.invalid`,name).run();
    const hash=Buffer.from(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(`fixture-${id}`))).toString("base64");
    await DB.prepare("INSERT INTO user_sessions(user_id,token_hash,created_at,expires_at) VALUES(?,?,'now','2099-01-01')").bind(id,hash).run();
  }
  const [a,b,c,subscriptionA,subscriptionB]=Array.from({length:5},()=>crypto.randomUUID());
  await DB.prepare("INSERT INTO user_push_subscriptions(subscription_id,user_id,installation_id,created_at,updated_at) VALUES(?,1,?,'now','now')")
    .bind(subscriptionA,a).run();
  await migration("0035_push_preferences.sql");

  const call=(path,{body,userId=1}={})=>worker.fetch(new Request("https://test.invalid/api/push/"+path,{
    method:body?"PUT":"GET",headers:{...(userId?{authorization:`Bearer fixture-${userId}`}:{}),...(body?{"content-type":"application/json"}:{})},
    ...(body?{body:JSON.stringify(body)}:{})
  }),{DB},{waitUntil(){}});
  const preference=(installationId,body,userId)=>call("preference?"+new URLSearchParams({installationId}),{body,userId});
  assert.equal((await preference(a,null,0)).status,401);
  assert.deepEqual(await (await preference(a)).json(),{choice:"accepted"});
  assert.deepEqual(await (await preference(a,null,2)).json(),{choice:null});
  assert.deepEqual(await (await call("subscription",{body:{installationId:b,subscriptionId:subscriptionB}})).json(),{registered:true});
  assert.deepEqual(await (await preference(b,{choice:"declined"})).json(),{choice:"declined"});
  assert.deepEqual(await (await preference(c)).json(),{choice:null});
  assert.deepEqual(await (await call("subscription",{body:{installationId:b,subscriptionId:subscriptionB}})).json(),{registered:false});
  assert.deepEqual((await DB.prepare("SELECT subscription_id FROM user_push_subscriptions ORDER BY subscription_id").all()).results,
    [{subscription_id:subscriptionA}]);
  await preference(b,{choice:"accepted"});
  assert.deepEqual(await (await call("subscription",{body:{installationId:b,subscriptionId:subscriptionB}})).json(),{registered:true});
  await DB.prepare("INSERT INTO admin_push_subscriptions(subscription_id,created_at,updated_at) VALUES(?,'now','now')")
    .bind(subscriptionB).run();
  const originalFetch=globalThis.fetch;
  const deliveries=[];
  globalThis.fetch=async(_url,options)=>{
    deliveries.push(JSON.parse(options.body));
    return Response.json({id:"message-simulé",recipients:1});
  };
  try{
    const env={DB,PUSH_ENABLED:"true",ONESIGNAL_APP_ID:"fixture",ONESIGNAL_REST_API_KEY:"fixture"};
    const alert={id:1,titre:"Alerte simulée",message:"Test",active:"oui",push_requested:1};
    assert.equal((await sendRequestedPush(env,alert)).status,"sent");
    assert.deepEqual(deliveries.map(payload=>payload.include_subscription_ids),[[subscriptionA]]);
    assert.ok(deliveries.every(payload=>!("included_segments" in payload)));
    await preference(a,{choice:"declined"});
    assert.equal((await sendRequestedPush(env,alert)).error,"Aucun appareil client abonné");
    assert.equal(deliveries.length,1);
  }finally{globalThis.fetch=originalFetch;}
});
