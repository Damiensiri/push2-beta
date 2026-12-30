const limit = 10 * 1024 * 1024;
const types = {
  'application/pdf': [37,80,68,70,45],
  'image/jpeg': [255,216,255],
  'image/png': [137,80,78,71,13,10,26,10]
};

export async function horseDocuments(request, bucket, horse, admin, id, json, cors, onDocumentAdded) {
  const headers = {...cors, 'cache-control':'private, no-store'};
  const error = (message,status=400) => json({error:message},status,headers);
  const prefix = 'horse-documents/'+horse.id+'/';
  const method = request.method;
  if (!id && method === 'GET') {
    const documents = [];
    let cursor;
    do {
      const page = await bucket.list({prefix,cursor,include:['customMetadata']});
      for (const object of page.objects) {
        const {category,title} = object.customMetadata;
        documents.push({id:object.key.slice(prefix.length),category,title,size:object.size,createdAt:object.uploaded.toISOString()});
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    documents.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
    return json({documents},200,headers);
  }
  if (id && method === 'GET') {
    const object = await bucket.get(prefix+id);
    if (!object) return error('Document introuvable.',404);
    return new Response(object.body,{headers:{...headers,'content-type':object.httpMetadata.contentType,
      'x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; sandbox"}});
  }
  if (!admin) return error('Lecture uniquement',403);
  if (id && method === 'DELETE') {
    await bucket.delete(prefix+id);
    return json({ok:true},200,headers);
  }
  if (!id && method === 'POST') {
    if (request.headers.get('if-match') !== String(horse.version)) return error('Fiche modifiée. Rouvrez-la avant de partager.',409);
    if (Number(request.headers.get('content-length')) > limit+16384) return error('Maximum 10 Mo.',413);
    const form = await request.formData().catch(()=>null);
    const category = form?.get('category');
    const title = String(form?.get('title')||'').trim();
    const file = form?.get('file');
    if (!['Compte rendu','Ordonnance','Analyse','Autre'].includes(category) || !title || title.length>100)
      return error('Indiquez un type et un titre de 100 caractères maximum.');
    if (!file?.size || !Object.hasOwn(types,file.type)) return error('Choisissez un PDF, un JPEG ou un PNG.',415);
    if (file.size>limit) return error('Maximum 10 Mo.',413);
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!types[file.type].every((v,i)=>bytes[i]===v)) return error('Format du fichier incorrect.',415);
    const key = crypto.randomUUID();
    await bucket.put(prefix+key,bytes,{customMetadata:{category,title},
      httpMetadata:{contentType:file.type,cacheControl:'private, no-store'}});
    onDocumentAdded?.(horse,key);
    return json({id:key},201,headers);
  }
  return error('Méthode non autorisée',405);
}
