const API = "https://ecurie-notifications-beta.damiensiri-pro.workers.dev/api/activity-bookings";
const activities = {longe: "Longe", liberte: "Liberté"};
const spaces = {carriere: "Carrière", manege: "Manège"};
const formatDate = new Intl.DateTimeFormat("fr-FR", {dateStyle: "long", timeZone: "UTC"});
const dateOption = new Intl.DateTimeFormat("fr-FR", {weekday: "short", day: "numeric", month: "short", timeZone: "UTC"});
const reservationsPage = "mesreservations.html?v=20261221-reservation-cheval-beta1";

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function api(path = "", options = {}) {
  const response = await fetch(API + path, {...options, cache: "no-store", headers: {
    authorization: "Bearer " + (localStorage.getItem("ecurie_beta_session") || ""),
    ...(options.body ? {"content-type": "application/json"} : {})
  }});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Planning indisponible. Réessayez dans un instant.");
  return data;
}

function slotRow(title, info) {
  const row = element("article", "", "activity-slot");
  const description = element("div");
  description.append(element("strong", title), element("small", info));
  row.append(description);
  return row;
}

function mountPlanner() {
  const params = new URLSearchParams(location.search);
  const activity = params.get("activity") === "liberte" ? "liberte" : "longe";
  if (activity === "liberte") {
    document.title = "Réserver un espace pour la liberté";
    document.getElementById("activity-title").textContent = "Planning de liberté";
    document.getElementById("activity-longe-intro").hidden = true;
    document.getElementById("activity-liberte-intro").hidden = false;
  }
  const date = document.getElementById("activity-date");
  const space = document.getElementById("activity-space");
  const horse = document.getElementById("activity-horse");
  const filters = document.getElementById("activity-filters");
  const dateStep = document.getElementById("activity-date-step");
  const horseStep = document.getElementById("activity-horse-step");
  const timetable = document.getElementById("activity-timetable");
  const list = document.getElementById("activity-slots");
  const status = document.getElementById("activity-status");
  let generation = 0;
  let saving = false;
  let canBlock = false;
  let choices = [];
  let slots = [];
  let slotNotice = "";
  const requestedSpace = params.get("space");

  function setDates(selected) {
    const dates = choices.find(entry => entry.space === space.value)?.dates || [];
    date.replaceChildren(new Option("Sélectionner une date", ""), ...dates.map(value =>
      new Option(dateOption.format(new Date(value + "T12:00:00Z")), value)));
    if (dates.includes(selected)) date.value = selected;
    dateStep.hidden = date.disabled = !space.value;
  }

  async function loadCalendar(message = "") {
    if (saving) return;
    const version = ++generation;
    status.textContent = message || "Chargement des créneaux…";
    timetable.hidden = true;
    list.replaceChildren();
    try {
      const data = await api("/calendar?activity=" + activity);
      if (version !== generation) return;
      const selectedSpace = space.value;
      const selectedDate = date.value;
      choices = data.spaces;
      const orderedChoices = [...choices].sort((a, b) => Number(b.space === requestedSpace) - Number(a.space === requestedSpace));
      space.replaceChildren(new Option("Sélectionner un lieu", ""), ...orderedChoices.map(entry =>
        new Option(spaces[entry.space], entry.space)));
      if (choices.some(entry => entry.space === selectedSpace)) space.value = selectedSpace;
      setDates(selectedDate);
      filters.hidden = !choices.length;
      await refresh(message);
    } catch (error) {
      if (version !== generation) return;
      status.textContent = error.message;
    }
  }

  function setButtons() {
    list.querySelectorAll("button").forEach(button => {button.disabled = saving || (!canBlock && !horse.value);});
  }

  async function submitSlot(slot) {
    if (saving || (canBlock ? !slot.canBlock : !horse.value)) return;
    saving = true;
    filters.disabled = true;
    setButtons();
    const blocking = canBlock;
    const payload = {activity, space: space.value, date: date.value, start: slot.start, finish: slot.finish};
    if (!blocking) payload.horseId = Number(horse.value);
    try {
      await api(blocking ? "/blocks" : "/reservations", {method: "POST", body: JSON.stringify(payload)});
    } catch (error) {
      saving = false;
      filters.disabled = false;
      await loadCalendar(error.message);
      return;
    }
    if (blocking) {
      saving = false;
      filters.disabled = false;
      await refresh("Créneau bloqué.");
      return;
    }
    location.assign(reservationsPage + "&confirmation=" + activity + "#mes-activites");
  }

  async function refresh(message = "") {
    if (saving) return;
    const version = ++generation;
    const selected = horse.value;
    slots = [];
    slotNotice = "";
    timetable.hidden = true;
    list.replaceChildren();
    horse.replaceChildren(new Option("Sélectionner un cheval", ""));
    horseStep.hidden = horse.disabled = true;
    if (!date.value) {
      status.textContent = message || (choices.length ? "" : "Aucun créneau à réserver pour le moment.");
      return;
    }
    status.textContent = message || "Chargement du planning…";
    try {
      const params = new URLSearchParams({activity, space: space.value, date: date.value});
      const data = await api("?" + params);
      if (version !== generation) return;
      canBlock = data.canBlock === true;
      slots = data.slots.filter(slot => ["available", "full"].includes(slot.state));
      if (canBlock) {
        slotNotice = message;
        renderSlots();
        return;
      }
      const bookableHorses = data.horses.filter(row => !row.alreadyBooked);
      horse.replaceChildren(new Option("Sélectionner un cheval", ""), ...data.horses.map(row => {
        const option = new Option(row.alreadyBooked ? row.name + " · déjà réservé" : row.name, row.id);
        option.disabled = Boolean(row.alreadyBooked);
        return option;
      }));
      horseStep.hidden = false;
      horse.disabled = !bookableHorses.length;
      if (bookableHorses.some(row => String(row.id) === selected)) horse.value = selected;
      slotNotice = message || (!data.horses.length ? "Aucun cheval actif n’est associé à votre compte." :
        !bookableHorses.length ? "Vos chevaux ont déjà une réservation pour ce jour." : "");
      renderSlots();
    } catch (error) {
      if (version === generation) status.textContent = error.message;
    }
  }

  function renderSlots() {
    list.replaceChildren();
    timetable.hidden = true;
    status.textContent = slotNotice;
    if (!canBlock && !horse.value) return;
    if (!slots.length) {
      status.textContent = slotNotice || "Aucun créneau ce jour pour cet espace.";
      return;
    }
    for (const slot of slots) {
      const row = list.insertRow();
      const time = element("th", `${slot.start}–${slot.finish}`);
      time.scope = "row";
      const availability = element("td");
      const label = slot.blocked ? "Réservé" : slot.state === "full" ? "Complet" :
        `${slot.remaining} place${slot.remaining > 1 ? "s" : ""}`;
      availability.append(element("span", label));
      if (slot.requested) {
        const mine = slot.requested === 1 ? "Votre réservation" : `${slot.requested} de vos réservations`;
        availability.append(element("small", mine));
      }
      const action = element("td", "", "activity-timetable-action");
      if (canBlock ? slot.canBlock : slot.state === "available") {
        const actionLabel = canBlock ? "Bloquer" : "Réserver";
        const button = element("button", actionLabel);
        button.type = "button";
        button.setAttribute("aria-label", `${actionLabel} de ${slot.start} à ${slot.finish}`);
        button.onclick = () => submitSlot(slot);
        action.append(button);
      }
      row.append(time, availability, action);
    }
    timetable.hidden = !slots.length;
    setButtons();
  }

  date.onchange = () => {
    horse.value = "";
    refresh();
  };
  space.onchange = () => {
    horse.value = "";
    setDates();
    refresh();
  };
  horse.onchange = renderSlots;
  window.addEventListener("pageshow", event => {
    if (event.persisted) {
      saving = false;
      filters.disabled = false;
      loadCalendar();
    }
  });
  document.addEventListener("visibilitychange", () => {if (!document.hidden) loadCalendar();});
  loadCalendar();
}

function mountReservations(section) {
  const list = document.getElementById("activity-bookings-list");
  const status = document.getElementById("activity-booking-status");

  async function load(message = "") {
    try {
      const {reservations} = await api("/reservations");
      section.hidden = !reservations.length && !message;
      status.textContent = message;
      list.replaceChildren();
      for (const booking of reservations) {
        const date = formatDate.format(new Date(booking.date + "T12:00:00Z"));
        const row = slotRow(`${spaces[booking.space]} · ${booking.horse}`, `${activities[booking.activity] || "Longe"} · ${date} · ${booking.start}–${booking.finish}`);
        if (booking.backstage) row.firstElementChild.append(element("small", "Réservé par l’écurie"));
        if (booking.canCancel) {
          const button = element("button", "Annuler");
          button.type = "button";
          button.setAttribute("aria-label", `Annuler la réservation de ${booking.horse} le ${date} à ${booking.start}`);
          button.onclick = async () => {
            if (!confirm("Annuler cette réservation d’espace ?")) return;
            button.disabled = true;
            try {
              await api("/reservations/" + booking.id, {method: "DELETE"});
              await load("Réservation annulée.");
            } catch (error) {
              await load(error.message);
            }
          };
          row.append(button);
        }
        list.append(row);
      }
    } catch (error) {
      section.hidden = false;
      status.textContent = error.message;
      list.replaceChildren();
    }
  }

  const url = new URL(location.href);
  const confirmed = url.searchParams.get("confirmation") ||
    (url.searchParams.get("longe") === "confirmee" ? "longe" : "");
  if (Object.hasOwn(activities, confirmed)) {
    url.searchParams.delete("confirmation");
    url.searchParams.delete("longe");
    history.replaceState(history.state, "", url);
  }
  load(Object.hasOwn(activities, confirmed) ? `Réservation de ${activities[confirmed].toLowerCase()} confirmée.` : "").then(() => {
    if (location.hash === "#mes-activites" && !section.hidden) section.scrollIntoView({block: "start"});
  });
}

const workLinks = [...document.querySelectorAll("[data-booking-activity]")];
if (workLinks.length) {
  const availableByActivity = new Map();
  const scope = document.querySelector("[data-booking-space]");
  let requestVersion = 0;

  function renderWorkLinks() {
    const space = scope?.dataset.bookingSpace;
    for (const link of workLinks) {
      const available = availableByActivity.get(link.dataset.bookingActivity) || [];
      link.hidden = scope ? !available.includes(space) : !available.length;
      if (scope && !link.hidden) {
        const url = new URL(link.href);
        url.searchParams.set("space", space);
        link.href = url.href;
      }
    }
  }

  async function updateWorkLinks() {
    const version = ++requestVersion;
    await Promise.all([...new Set(workLinks.map(link => link.dataset.bookingActivity))].map(async activity => {
      let spaces = [];
      try {
        ({spaces} = await api("/calendar?activity=" + activity));
      } catch {}
      if (version === requestVersion) availableByActivity.set(activity, spaces.map(row => row.space));
    }));
    if (version === requestVersion) renderWorkLinks();
  }
  if (scope) new MutationObserver(renderWorkLinks).observe(scope, {attributeFilter: ["data-booking-space"]});
  window.addEventListener("pageshow", event => {if (event.persisted) updateWorkLinks();});
  document.addEventListener("visibilitychange", () => {if (!document.hidden) updateWorkLinks();});
  window.addEventListener("pwa-data-changed", event => {if (event.detail?.type === "statuses") updateWorkLinks();});
  updateWorkLinks();
}
if (document.getElementById("activity-planner")) mountPlanner();
const reservations = document.getElementById("mes-activites");
if (reservations) mountReservations(reservations);
