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
    const pdfFile=blob.type==='application/pdf';
    const tools=el('nav'), area=el('section'), notice=el('p','Ouverture…');
    area.className='document-scroll';
    area.tabIndex=0;
    notice.setAttribute('role','status');
    let zoom=1, pdf, task, render, timer, pageNumber=1, revision=0, pinch;
    let surface=el(pdfFile?'canvas':'img');
    function control(text,label,fn) {
      const button=el('button',text);
      button.type='button';
      button.setAttribute('aria-label',label);
      button.onclick=fn;
      return button;
    }
    const minus=control('−','Réduire',()=>resize(zoom-.5));
    const reset=control('100 %','Ajuster à la largeur',()=>resize(1));
    const plus=control('+','Agrandir',()=>resize(zoom+.5));
    const previous=control('‹','Page précédente',()=>turn(-1));
    const next=control('›','Page suivante',()=>turn(1));
    const counter=el('span');
    counter.setAttribute('aria-live','polite');
    tools.append(minus,reset,plus);
    tools.hidden=true;
    function resize(value,x=area.clientWidth/2,y=area.clientHeight/2) {
      const old=zoom;
      zoom=Math.min(5,Math.max(1,value));
      const left=(area.scrollLeft+x)*zoom/old-x;
      const top=(area.scrollTop+y)*zoom/old-y;
      surface.style.width=zoom*100+'%';
      area.scrollTo(left,top);
      reset.textContent=Math.round(zoom*100)+' %';
      minus.disabled=zoom<=1;
      plus.disabled=zoom>=5;
      if(pdf) {
        clearTimeout(timer);
        timer=setTimeout(draw,160);
      }
    }
    function turn(delta) {
      pageNumber+=delta;
      clearTimeout(timer);
      area.scrollTo(0,0);
      surface.hidden=true;
      draw();
    }
    function failed() {
      notice.textContent='Aperçu indisponible. Téléchargez le document pour le consulter.';
    }
    async function draw() {
      const version=++revision;
      render?.cancel();
      previous.disabled=pageNumber===1;
      next.disabled=pageNumber===pdf.numPages;
      counter.textContent=pageNumber+' / '+pdf.numPages;
      if(surface.hidden)notice.textContent='Ouverture…';
      try {
        const page=await pdf.getPage(pageNumber);
        if(version!==revision)return;
        const {width,height}=page.getViewport({scale:1});
        // Limit the backing bitmap on phones, independently of the visible zoom.
        const scale=Math.min(area.clientWidth*zoom*Math.min(devicePixelRatio,2)/width,
          Math.sqrt(6000000/(width*height)),4096/Math.max(width,height));
        const viewport=page.getViewport({scale});
        const canvas=el('canvas');
        canvas.width=Math.ceil(viewport.width);
        canvas.height=Math.ceil(viewport.height);
        canvas.setAttribute('aria-label',doc.title+' · page '+pageNumber);
        render=page.render({canvasContext:canvas.getContext('2d'),viewport});
        await render.promise;
        if(version!==revision)return;
        canvas.style.width=zoom*100+'%';
        surface.replaceWith(canvas);
        surface.width=surface.height=0;
        surface=canvas;
        notice.textContent='';
        tools.hidden=false;
      } catch(error) {
        if(version===revision)failed();
      }
    }
    function distance([a,b]) {return Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);}
    area.addEventListener('touchstart',event=>{
      if(event.touches.length!==2)return;
      event.preventDefault();
      const [a,b]=event.touches, rect=area.getBoundingClientRect();
      pinch={ratio:zoom/Math.max(1,distance(event.touches)),
        x:(a.clientX+b.clientX)/2-rect.left,y:(a.clientY+b.clientY)/2-rect.top};
    },{passive:false});
    area.addEventListener('touchmove',event=>{
      if(!pinch||event.touches.length!==2)return;
      event.preventDefault();
      resize(distance(event.touches)*pinch.ratio,pinch.x,pinch.y);
    },{passive:false});
    area.ontouchend=area.ontouchcancel=()=>{pinch=null;};
    area.append(surface);
    dialog.append(bar,tools,notice,area);
    dialog.onclose=()=>{
      revision++;
      clearTimeout(timer);
      render?.cancel();
      task?.destroy();
      dialog.remove();
      URL.revokeObjectURL(url);
    };
    document.body.append(dialog);
    dialog.showModal();
    resize(1);
    if(!pdfFile) {
      surface.alt=doc.title;
      surface.onload=()=>{notice.textContent='';tools.hidden=false;};
      surface.onerror=failed;
      surface.src=url;
      return;
    }
    surface.hidden=true;
    try {
      const base=new URL('assets/vendor/pdfjs-6.5.438/',document.baseURI).href;
      const lib=await import(base+'pdf.min.mjs');
      const data=await blob.arrayBuffer();
      if(!dialog.open)return;
      lib.GlobalWorkerOptions.workerSrc=base+'pdf.worker.min.mjs';
      task=lib.getDocument({data,standardFontDataUrl:base+'standard_fonts/',wasmUrl:base+'wasm/',
        cMapUrl:base+'cmaps/',cMapPacked:true,isEvalSupported:false});
      pdf=await task.promise;
      if(!dialog.open)return;
      if(pdf.numPages>1)tools.append(previous,counter,next);
      await draw();
    } catch(error) {failed();}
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
