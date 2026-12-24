window.WorkReservationPreview=(()=>{
  const dateFormat=new Intl.DateTimeFormat("fr-FR",{weekday:"short",day:"numeric",month:"short",timeZone:"UTC"});

  const noteText="Susceptible à changement sans préavis";

  function reservedDetail(until){
    return until?`Jusqu’à ${until.replace(":","h")}`:"";
  }

  function lines(days){
    return (days||[]).map(({date,slots})=>({
      date:dateFormat.format(new Date(date+"T12:00:00Z")),
      times:slots.map(({start,finish})=>`${start}–${finish}`)
    }));
  }

  function render(target,days){
    target.replaceChildren();
    target.hidden=!days?.length;
    if(target.hidden)return;
    const heading=document.createElement("strong");
    heading.className="work-reservation-heading";
    heading.textContent="Réservations";
    const list=document.createElement("dl");
    for(const {date,times} of lines(days)){
      const term=document.createElement("dt");
      term.textContent=date;
      const description=document.createElement("dd");
      for(const time of times){
        const range=document.createElement("span");
        range.textContent=time;
        description.append(range);
      }
      list.append(term,description);
    }
    const note=document.createElement("p");
    note.className="work-reservation-note";
    note.textContent=noteText;
    target.append(heading,list,note);
  }

  function renderActivityStatus(target, space, activity){
    if(space.statut_auto==="prevision"){
      target.textContent="—";
      target.className="work-activity-status work-activity-neutral";
      return;
    }
    const labels={libre:"Accès libre",reservation:"Sur réservation",non:"Non"};
    const mode=space.activityAccess?.[activity]||
      (space[activity]==="oui"&&!["ferme","hors-service","reserve"].includes(space.statut_auto)?"libre":"non");
    target.textContent=labels[mode];
    target.className="work-activity-status work-activity-"+mode;
  }

  return {lines,render,noteText,reservedDetail,renderActivityStatus};
})();
