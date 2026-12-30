import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {resolveDocumentMail,sendDocumentMail} from '../src/horse-document-mail.js';
import {Miniflare} from 'miniflare';

test('document partagé : envoi individuel, droits actuels, doublons et expiration',async t=>{
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:['DB'],r2Buckets:['PRODUCT_IMAGES'],compatibilityDate:'2026-07-14'});
  t.after(()=>mf.dispose());
  const env={DB:await mf.getD1Database('DB'),PRODUCT_IMAGES:await mf.getR2Bucket('PRODUCT_IMAGES'),MAILER_ENDPOINT:'https://test.invalid/'};
  await env.DB.exec(`CREATE TABLE planning_horses(id,name);
CREATE TABLE users(id,email,first_name,status,role);
CREATE TABLE horse_owners(horse_id,user_id);
INSERT INTO planning_horses VALUES (1,'Iris');
INSERT INTO horse_owners VALUES (1,1),(1,2),(1,3),(2,4);
INSERT INTO users VALUES (1,'one@test.invalid','Alice','active','client'),(2,'two@test.invalid','Bob','active','client'),(3,'three@test.invalid','C','disabled','client'),(4,'four@test.invalid','D','active','client');`);
  await env.PRODUCT_IMAGES.put('horse-documents/1/doc','private');
  const sent=[],cache=new Map();
  let payload,data;
  const ctx=vm.createContext({
    ContentService:{MimeType:{JSON:'json'},createTextOutput:text=>({setMimeType:()=>JSON.parse(text)})},
    LockService:{getScriptLock:()=>({waitLock(){},releaseLock(){}})},
    CacheService:{getScriptCache:()=>({get:k=>cache.get(k),put:(k,v)=>cache.set(k,v)})},
    MailApp:{getRemainingDailyQuota:()=>100,sendEmail:m=>sent.push(m)},
    UrlFetchApp:{fetch:(url,opt)=>{
      assert.ok(url.endsWith('/api/horse-document-mail/resolve'));
      assert.equal(JSON.parse(opt.payload).token,payload.token);
      return {getResponseCode:()=>data?200:404,getContentText:()=>JSON.stringify(data)};
    }}
  });
  vm.runInContext(await readFile(new URL('../../mailer/mailer-beta-complet.gs',import.meta.url),'utf8'),ctx);
  const post=p=>ctx.doPost({postData:{contents:JSON.stringify(p)}});
  const original=globalThis.fetch;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(url!==env.MAILER_ENDPOINT)return original(url,options);
    payload=JSON.parse(options.body);
    assert.deepEqual(Object.keys(payload),['type','token']);
    data=await resolveDocumentMail(env,payload.token);
    const result=post({...payload,email:'extra@test.invalid'});
    assert.equal(post(payload).duplicate,true);
    await env.DB.prepare('DELETE FROM horse_owners WHERE user_id=1').run();
    assert.equal((await resolveDocumentMail(env,payload.token)).recipients.length,1);
    await env.PRODUCT_IMAGES.delete('horse-documents/1/doc');
    assert.equal(await resolveDocumentMail(env,payload.token),null);
    return Response.json(result);
  });
  await sendDocumentMail(env,1,'doc');
  assert.equal(await resolveDocumentMail(env,payload.token),null);
  assert.equal(post({type:'horse_document',token:'bad'}).ok,false);
  assert.deepEqual(sent.map(m=>m.to),['one@test.invalid','two@test.invalid']);
  assert.match(sent[0].body,/Bonjour Alice,[\s\S]*Iris[\s\S]*mes-chevaux.html\?cheval=1#horseDocuments/);
  assert.ok(sent.every(m=>!m.cc&&!m.bcc&&!m.attachments));
});
