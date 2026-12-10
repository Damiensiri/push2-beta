import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {Miniflare} from "miniflare";
import worker from "../src/worker.js";
import {loadActivityReport,pruneActivity,savePageVisit} from "../src/pwa-activity.js";

test("les ouvertures sont liées à la session et visibles uniquement dans Backstage",async t=>{
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{DB:"activity-test"},compatibilityDate:"2026-07-14"});
  t.after(()=>mf.dispose());
  const DB=await mf.getD1Database("DB");
  for(const name of ["0001_users.sql","0007_user_approvals.sql","0032_pwa_activity.sql"]){
    const sql=await readFile(new URL(`../migrations/${name}`,import.meta.url),"utf8");
    await DB.batch(sql.split(";").map(line=>line.trim()).filter(Boolean).map(line=>DB.prepare(line)));
  }
  const lastLoginAt=new Date(Date.now()-60_000).toISOString();
  await DB.prepare(`INSERT INTO users(id,email,first_name,last_name,password_hash,password_salt,password_iterations,created_at,updated_at,last_login_at)
    VALUES(1,'client@example.invalid','Camille','Martin','x','x',1,?,?,?),(2,'autre@example.invalid','Alex','Dupont','x','x',1,?,?,NULL)`)
    .bind(lastLoginAt,lastLoginAt,lastLoginAt,lastLoginAt,lastLoginAt).run();
  const clientToken="client-activity-fixture";
  const hash=Buffer.from(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(clientToken))).toString("base64");
  await DB.prepare("INSERT INTO user_sessions(user_id,token_hash,created_at,expires_at) VALUES(1,?,?,'2099-01-01')").bind(hash,lastLoginAt).run();

  const env={DB,ADMIN_TOKEN:"activity-admin-fixture"};
  const call=(path,{token,body}={})=>worker.fetch(new Request("https://example.invalid"+path,{
    method:body?"POST":"GET",
    headers:{...(token?{authorization:`Bearer ${token}`}:{}),...(body?{"content-type":"application/json"}:{})},
    ...(body?{body:JSON.stringify(body)}:{})
  }),env,{waitUntil(){}});
  const visit={visitId:crypto.randomUUID(),page:"mes-chevaux",activeSeconds:0};
  assert.equal((await call("/api/activity",{body:visit})).status,401);
  assert.equal((await call("/api/activity",{token:clientToken,body:{...visit,page:"profil?id=9"}})).status,400);
  assert.equal((await call("/api/admin/activity",{token:clientToken})).status,401);
  for(const activeSeconds of [0,30,15,30]){
    const response=await call("/api/activity",{token:clientToken,body:{...visit,activeSeconds,userId:2}});
    assert.equal(response.status,204,await response.text());
  }
  assert.equal((await call("/api/activity",{token:clientToken,body:{...visit,page:"profil",activeSeconds:40}})).status,204);
  const oldDate=new Date(Date.now()-31*86_400_000);
  await savePageVisit(DB,1,{...visit,visitId:crypto.randomUUID()},oldDate);
  const report=await call("/api/admin/activity?days=30",{token:env.ADMIN_TOKEN});
  assert.equal(report.status,200);
  const {accounts}=await report.json();
  assert.equal(accounts[0].name,"Camille Martin");
  assert.equal(accounts[0].lastLoginAt,lastLoginAt);
  assert.ok(accounts[0].lastSeenAt>=lastLoginAt);
  assert.equal(accounts[0].visits,1);
  assert.deepEqual(accounts[0].pages,[{name:"Mes chevaux",visits:1,activeSeconds:30}]);
  assert.equal(accounts.length,1);
  const now=new Date();
  const recentLogin=new Date(now.getTime()-90_000).toISOString();
  await DB.prepare("UPDATE users SET last_login_at=? WHERE id=2").bind(recentLogin).run();
  const recent=await loadActivityReport(DB,1,now);
  assert.deepEqual(recent.accounts.map(account=>account.id),[1,2]);
  assert.equal(recent.accounts[1].visits,0);
  const newestLogin=new Date(now.getTime()+60_000);
  await DB.prepare("UPDATE users SET last_login_at=? WHERE id=2").bind(newestLogin.toISOString()).run();
  const recentlySignedIn=await loadActivityReport(DB,1,newestLogin);
  assert.deepEqual(recentlySignedIn.accounts.map(account=>account.id),[2,1]);
  const tomorrow=new Date(now.getTime()+86_400_000+30_000);
  assert.deepEqual((await loadActivityReport(DB,1,tomorrow)).accounts.map(account=>account.id),[2]);
  assert.equal((await loadActivityReport(DB,1,new Date(tomorrow.getTime()+60_000))).accounts.length,0);
  assert.equal((await call("/api/admin/activity?days=31",{token:env.ADMIN_TOKEN})).status,400);
  await pruneActivity(DB,new Date());
  assert.equal((await DB.prepare("SELECT COUNT(*) AS count FROM pwa_page_visits").first()).count,1);
  await DB.prepare("DELETE FROM users WHERE id=1").run();
  assert.equal((await DB.prepare("SELECT COUNT(*) AS count FROM pwa_page_visits").first()).count,0);
});
