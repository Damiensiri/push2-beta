import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {Miniflare} from "miniflare";
import worker from "../src/worker.js";

test("une commande manuelle crédite une seule fois les mises et rejoint la facturation après validation",async t=>{
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',
    d1Databases:{DB:"manual-card-test"},compatibilityDate:"2026-07-14"});
  t.after(()=>mf.dispose());
  const DB=await mf.getD1Database("DB");
  const schema=await readFile(new URL("../schema.sql",import.meta.url),"utf8");
  const statements=schema.replace(/--[^\n]*/g,"").match(/\s*CREATE TRIGGER[\s\S]*?END;|[^;]+;/g)||[];
  await DB.batch(statements.map(sql=>DB.prepare(sql.trim())));
  await DB.batch([
    DB.prepare(`INSERT INTO users(id,email,first_name,last_name,password_hash,password_salt,password_iterations,created_at,updated_at)
      VALUES(1,'client@example.invalid','Camille','Test','x','x',1,'now','now')`),
    DB.prepare("INSERT INTO paddock_card_product(id,name,price_cents,units,updated_at) VALUES(1,'Carte de mise en liberté',4000,10,'now')"),
    DB.prepare("INSERT INTO paddock_cards(user_id,total,remaining,created_at,updated_at) VALUES(1,8,2,'now','now')")
  ]);
  const env={DB,ADMIN_TOKEN:"test-admin",REALTIME_HUB:{idFromName:()=>({}),get:()=>({fetch:async()=>new Response(null,{status:204})})}};
  async function call(path,method="GET",body){
    const response=await worker.fetch(new Request("https://test.invalid/api/admin/"+path,{method,
      headers:{authorization:"Bearer test-admin","content-type":"application/json"},
      ...(body?{body:JSON.stringify(body)}:{})}),env,{waitUntil(){}});
    return {status:response.status,data:await response.json()};
  }
  const input={userId:1,items:[{productId:"paddock-card",quantity:1}]};
  const created=await call("orders","POST",input);
  assert.equal(created.status,201,JSON.stringify(created.data));
  assert.equal(created.data.order.status,"pending");
  assert.equal(created.data.order.manualCardUnits,10);
  assert.equal((await call("orders","POST",input)).status,409);
  assert.deepEqual((await call("billing")).data.customers,[]);
  assert.equal((await DB.prepare("SELECT remaining FROM paddock_cards WHERE user_id=1").first()).remaining,2);
  const path="orders/"+created.data.order.id;
  assert.equal((await call(path,"PATCH",{billed:true})).status,409);
  await DB.prepare("UPDATE paddock_card_product SET units=20,price_cents=7000 WHERE id=1").run();
  const [first,second]=await Promise.all([call(path,"PATCH",{status:"validated"}),call(path,"PATCH",{status:"validated"})]);
  assert.ok([first,second].some(result=>result.status===200),JSON.stringify({first,second}));
  assert.ok([first,second].every(result=>[200,409].includes(result.status)),JSON.stringify({first,second}));
  assert.equal((await call(path,"PATCH",{status:"validated"})).status,200);
  assert.equal((await DB.prepare("SELECT remaining FROM paddock_cards WHERE user_id=1").first()).remaining,12);
  const billing=(await call("billing")).data.customers[0];
  assert.equal(billing.orders.length,1);
  assert.equal(billing.orderDue,40);
  assert.equal((await call(path,"PATCH",{status:"cancelled"})).status,409);
  assert.equal((await call(path,"PATCH",{billed:true})).status,200);
  assert.deepEqual((await call("billing")).data.customers,[]);
});
