// The public Apps Script endpoint receives only a temporary reference.
// It cannot choose an address or read a file through this callback.
export async function sendDocumentMail(env,horseId,documentId){
  if(!env.MAILER_ENDPOINT)return;
  const token=crypto.randomUUID();
  const key='horse-document-mail/'+token;
  await env.PRODUCT_IMAGES.put(key,JSON.stringify({horseId,documentId}));
  try {
    const response=await fetch(env.MAILER_ENDPOINT,{
      method:'POST',headers:{'content-type':'text/plain;charset=UTF-8'},
      body:JSON.stringify({type:'horse_document',token}),signal:AbortSignal.timeout(22000)
    });
    const data=await response.json();
    if(!response.ok||!data.ok||!(data.sent||data.noRecipient||data.duplicate))
      throw Error('Envoi non confirmé');
  } finally {
    await env.PRODUCT_IMAGES.delete(key);
  }
}

export async function resolveDocumentMail(env,token){
  if(typeof token!=='string'||!/^([a-f0-9]{8})-([a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(token))return null;
  const ticket=await env.PRODUCT_IMAGES.get('horse-document-mail/'+token);
  if(!ticket||Date.now()-ticket.uploaded.getTime()>60000)return null;
  const {horseId,documentId}=await ticket.json();
  if(!await env.PRODUCT_IMAGES.head('horse-documents/'+horseId+'/'+documentId))return null;
  const {results}=await env.DB.prepare(`SELECT u.email,u.first_name AS firstName,h.name AS horse
    FROM horse_owners o JOIN users u ON u.id=o.user_id JOIN planning_horses h ON h.id=o.horse_id
    WHERE o.horse_id=? AND u.status='active' AND u.role='client' AND trim(u.email)<>''
    ORDER BY u.id`).bind(horseId).all();
  return {horseId,horse:results[0]?.horse,recipients:results.map(({email,firstName})=>({email,firstName}))};
}
