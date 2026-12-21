const API = "https://ecurie-notifications-beta.damiensiri-pro.workers.dev/api/activity-bookings";
const spaces = {carriere: "Carrière", manege: "Manège"};
const formatDate = new Intl.DateTimeFormat("fr-FR", {dateStyle: "long", timeZone: "UTC"});
const todayInParis = new Intl.DateTimeFormat("en-CA", {year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Europe/Paris"});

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
  const date = document.getElementById("activity-date");
  const space = document.getElementById("activity-space");
  const horse = document.getElementById("activity-horse");
  const filters = document.getElementById("activity-filters");
  const list = document.getElementById("activity-slots");
  const status = document.getElementById("activity-status");
  let generation = 0;
  let saving = false;

  const today = Object.fromEntries(todayInParis.formatToParts(new Date()).map(({type, value}) => [type, value]));
  date.min = `${today.year}-${today.month}-${today.day}`;
  date.value = date.min;
  const requestedSpace = new URLSearchParams(location.search).get("space");
  if (Object.hasOwn(spaces, requestedSpace)) space.value = requestedSpace;

  function setButtons() {
    list.querySelectorAll("button").forEach(button => {button.disabled = saving || !horse.value;});
  }

  async function book(slot) {
    if (saving || !horse.value) return;
    saving = true;
    filters.disabled = true;
    setButtons();
    let message;
    try {
      await api("/reservations", {method: "POST", body: JSON.stringify({
        activity: "longe", space: space.value, date: date.value, start: slot.start, finish: slot.finish, horseId: Number(horse.value)
      })});
      message = "Réservation confirmée.";
    } catch (error) {
      message = error.message;
    } finally {
      saving = false;
      filters.disabled = false;
      await refresh(message);
    }
  }

  async function refresh(message = "") {
    if (saving) return;
    const version = ++generation;
    const selected = horse.value;
    status.textContent = message || "Chargement des créneaux…";
    list.replaceChildren();
    if (!date.value || !date.validity.valid) {
      status.textContent = "Choisissez une date dans la période proposée.";
      return;
    }
    try {
      const params = new URLSearchParams({activity: "longe", space: space.value, date: date.value});
      const data = await api("?" + params);
      if (version !== generation) return;
      date.min = data.today;
      date.max = data.lastDate;
      horse.replaceChildren(new Option("Choisir un cheval", ""), ...data.horses.map(row => new Option(row.name, row.id)));
      if (data.horses.some(row => String(row.id) === selected)) horse.value = selected;
      else if (data.horses.length === 1) horse.value = String(data.horses[0].id);
      const slots = data.slots.filter(slot => slot.state !== "past");
      status.textContent = message || (!slots.length ? "Aucun créneau ce jour pour cet espace." :
        !data.horses.length ? "Aucun cheval actif n’est associé à votre compte." : "");
      for (const slot of slots) {
        const labels = {full: "Complet", unavailable: "Indisponible", available: `${slot.remaining} place${slot.remaining > 1 ? "s" : ""} disponible${slot.remaining > 1 ? "s" : ""}`};
        const mine = slot.requested ? `${slot.requested > 1 ? slot.requested + " de vos réservations" : "Votre réservation"} · ` : "";
        const row = slotRow(`${slot.start}–${slot.finish}`, mine + labels[slot.state]);
        if (slot.state === "available") {
          const button = element("button", "Réserver");
          button.type = "button";
          button.setAttribute("aria-label", `Réserver de ${slot.start} à ${slot.finish}`);
          button.onclick = () => book(slot);
          row.append(button);
        }
        list.append(row);
      }
      setButtons();
    } catch (error) {
      if (version === generation) status.textContent = error.message;
    }
  }

  date.onchange = space.onchange = () => refresh();
  horse.onchange = setButtons;
  document.addEventListener("visibilitychange", () => {if (!document.hidden) refresh();});
  refresh();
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
        const row = slotRow(`${spaces[booking.space]} · ${booking.horse}`, `${date} · ${booking.start}–${booking.finish}`);
        if (booking.canCancel) {
          const button = element("button", "Annuler");
          button.type = "button";
          button.setAttribute("aria-label", `Annuler la réservation de ${booking.horse} le ${date} à ${booking.start}`);
          button.onclick = async () => {
            if (!confirm("Annuler cette réservation de longe ?")) return;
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

  load();
}

if (document.getElementById("activity-planner")) mountPlanner();
const reservations = document.getElementById("mes-activites");
if (reservations) mountReservations(reservations);
