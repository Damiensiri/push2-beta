window.HorseDocuments = function ({host,horse,api,admin=false,canShare}) {
  host.hidden = !horse;
  host.replaceChildren();
  if (!horse) return;
  const path = '/api/'+(admin?'admin':'me')+'/horses/'+horse.id+'/documents';
  function el(tag,text) {
    const node=document.createElement(tag);
    if(text) node.textContent=text;
    return node;
  }
  const status=el('p'), list=el('div');
  status.setAttribute('role','status');
  host.append(el('h3','Documents'),status,list);
  function action(label,fn) {
    const button=el('button',label);
    button.type='button';
    button.onclick=async()=>{
      button.disabled=true;
      status.textContent='';
      try { await fn(); }
      catch(error) { status.textContent=error.message; }
      finally { button.disabled=false; }
    };
    return button;
  }
  async function view(doc) {
    status.textContent='Ouverture…';
    const blob=await api(path+'/'+doc.id,{binary:true});
    if(!status.isConnected)return;
    status.textContent='';
    const url=URL.createObjectURL(blob);
    const dialog=el('dialog'), bar=el('div'), download=el('a','Télécharger');
    dialog.className='document-preview';
    dialog.setAttribute('aria-label',doc.title);
    download.href=url;
    download.download=doc.title.replace(/[/\\]/g,'-')+({'application/pdf':'.pdf','image/jpeg':'.jpg','image/png':'.png'}[blob.type]||'');
    bar.append(download,action('Fermer',()=>dialog.close()));
    const preview=el(blob.type==='application/pdf'?'iframe':'img');
    preview.title=preview.alt=doc.title;
    preview.src=url;
    dialog.append(bar,preview);
    dialog.onclose=()=>{dialog.remove();URL.revokeObjectURL(url);};
    document.body.append(dialog);
    dialog.showModal();
  }
  async function load() {
    status.textContent='Chargement…';
    const {documents}=await api(path);
    list.replaceChildren();
    status.textContent=documents.length?'':'Aucun document partagé.';
    for(const doc of documents) {
      const row=el('div'), info=el('div');
      row.className='document-row';
      info.append(el('strong',doc.title),el('small',doc.category+' · '+new Date(doc.createdAt).toLocaleDateString('fr-FR')+' · '+Math.ceil(doc.size/1024)+' Ko'));
      row.append(info,action('Consulter',()=>view(doc)));
      if(admin) row.append(action('Supprimer',async()=>{
        if(!confirm('Supprimer définitivement « '+doc.title+' » de la fiche de '+horse.name+' ?'))return;
        await api(path+'/'+doc.id,{method:'DELETE'});
        await load();
      }));
      list.append(row);
    }
  }
  if(admin) {
    const add=el('details');
    add.innerHTML='<summary>Ajouter un document</summary><p>Le fichier sera immédiatement visible par tous les propriétaires associés à cette fiche, y compris ceux ajoutés plus tard.</p><label>Type<select><option>Compte rendu</option><option>Ordonnance</option><option>Analyse</option><option>Autre</option></select></label><label>Fichier · PDF, JPEG ou PNG · 10 Mo max.<input type="file" accept="application/pdf,image/jpeg,image/png"></label><label>Titre<input type="text" maxlength="100" placeholder="Ex. Visite vétérinaire du 12 juin"></label>';
    const [file,title]=add.querySelectorAll('input'), category=add.querySelector('select');
    file.onchange=()=>{title.value=(file.files[0]?.name||'').replace(/\.[^.]+$/,'').slice(0,100);};
    title.onkeydown=e=>{if(e.key==='Enter')e.preventDefault();};
    const feedback=el('p');
    feedback.setAttribute('role','status');
    add.append(action('Ajouter et partager',async()=>{
      feedback.textContent='';
      if(!canShare())return feedback.textContent='Enregistrez les changements de propriétaires et rouvrez la fiche avant le partage.';
      if(!file.files[0]||!title.value.trim())return feedback.textContent='Choisissez un fichier et indiquez un titre.';
      if(file.files[0].size>10485760)return feedback.textContent='Ce fichier dépasse 10 Mo.';
      const body=new FormData();
      body.set('file',file.files[0]);
      body.set('title',title.value.trim());
      body.set('category',category.value);
      feedback.textContent='Envoi…';
      try {
        await api(path,{method:'POST',headers:{'if-match':String(horse.version)},body});
      } catch(error) { feedback.textContent=error.message;return; }
      feedback.textContent=file.value=title.value='';
      add.open=false;
      await load();
      status.textContent='Document ajouté.';
    }),feedback);
    host.insertBefore(add,status);
  }
  load().catch(error=>{status.textContent=error.message;});
};
