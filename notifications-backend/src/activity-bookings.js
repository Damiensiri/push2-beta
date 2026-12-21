import {bookingHorseOptions} from "./paddock-horses.js";

const BOOKABLE_ACTIVITIES = {longe: 30, liberte: 15};
export const ACTIVITY_SPACES = {carriere: "Carrière", manege: "Manège"};
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const BOOKING_DAYS = 2;

function minute(time) {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

function clock(value) {
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

export function validBookingDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T12:00:00Z");
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
}

function weekday(date) {
  return new Date(date + "T12:00:00Z").getUTCDay() || 7;
}

export function validateBookingSettings(input) {
  const {revision, duration, capacity, periods, datedPeriods = []} = input || {};
  if (!Number.isSafeInteger(revision) || revision < 0 ||
      !Number.isInteger(duration) || duration < 10 || duration > 180 ||
      !Number.isInteger(capacity) || capacity < 1 || capacity > 20 ||
      !Array.isArray(periods) || periods.length > 56 || !Array.isArray(datedPeriods) || datedPeriods.length > 200) {
    return {error: "Vérifiez la durée (10 à 180 min), le nombre de places (1 à 20) et les plages."};
  }

  const validRange = (start, finish) => typeof start === "string" && typeof finish === "string" &&
    TIME.test(start) && TIME.test(finish) && minute(finish) - minute(start) >= duration;
  const clean = [];
  for (const {day, start, finish} of periods.map(period => period || {})) {
    if (!Number.isInteger(day) || day < 1 || day > 7 || !validRange(start, finish)) {
      return {error: "Chaque plage doit pouvoir accueillir au moins un créneau complet."};
    }
    clean.push({day, start, finish});
  }
  clean.sort((a, b) => a.day - b.day || a.start.localeCompare(b.start));
  if (clean.some((row, i) => row.day === clean[i - 1]?.day && row.start < clean[i - 1].finish)) {
    return {error: "Deux plages horaires se chevauchent sur la même journée."};
  }
  const byDate = [];
  for (const {date, start, finish} of datedPeriods.map(period => period || {})) {
    if (!validBookingDate(date) || !validRange(start, finish)) {
      return {error: "Vérifiez la date et la durée de chaque plage ponctuelle."};
    }
    byDate.push({date, start, finish});
  }
  byDate.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
  for (const [i, period] of byDate.entries()) {
    const previous = byDate[i - 1];
    if (previous?.date === period.date && overlaps(previous, period)) {
      return {error: `Deux plages se chevauchent le ${period.date.split("-").reverse().join("/")}.`};
    }
  }
  return {revision, duration, capacity, periods: clean, datedPeriods: byDate};
}

export async function bookingSettings(db, activity, space) {
  const row = await db.prepare("SELECT settings_json,revision FROM activity_booking_settings WHERE activity=? AND space=?")
    .bind(activity, space).first();
  if (!row) return {revision: 0, duration: BOOKABLE_ACTIVITIES[activity], capacity: 1, periods: [], datedPeriods: []};
  const {duration, capacity, periods, datedPeriods = []} = JSON.parse(row.settings_json);
  return {duration, capacity, periods, datedPeriods, revision: row.revision};
}

export async function saveBookingSettings(db, activity, space, {revision, ...settings}) {
  const value = JSON.stringify(settings);
  return revision === 0
    ? db.prepare(`INSERT INTO activity_booking_settings(activity,space,settings_json)
        VALUES(?,?,?) ON CONFLICT(activity,space) DO NOTHING RETURNING revision`).bind(activity, space, value).first()
    : db.prepare(`UPDATE activity_booking_settings SET settings_json=?,revision=revision+1
        WHERE activity=? AND space=? AND revision=? RETURNING revision`).bind(value, activity, space, revision).first();
}

function overlaps(a, b) {
  return a.start < b.finish && b.start < a.finish;
}

export function hasActivityDateException(settings, date) {
  return (settings.datedPeriods || []).some(row => row.date === date);
}

export function slotsForDate(settings, date) {
  const day = weekday(date);
  const exception = (settings.datedPeriods || []).filter(row => row.date === date);
  const periods = (exception.length ? exception : settings.periods.filter(row => row.day === day))
    .sort((a, b) => a.start.localeCompare(b.start));
  const slots = [];
  for (const period of periods) {
    for (let start = minute(period.start); start + settings.duration <= minute(period.finish); start += settings.duration) {
      slots.push({start: clock(start), finish: clock(start + settings.duration)});
    }
  }
  return slots;
}

const BOOKING_COLUMNS = "b.id,b.activity,b.space,b.date,b.start,b.finish,b.horse_id AS horseId,h.name AS horse";
const BOOKING_FROM = "FROM activity_bookings b JOIN planning_horses h ON h.id=b.horse_id";

export function listActivityBookings(db, viewerId, date) {
  return db.prepare(`SELECT ${BOOKING_COLUMNS},b.user_id IS NULL AS backstage ${BOOKING_FROM}
    WHERE b.date>=? AND (b.user_id=? OR (b.user_id IS NULL AND EXISTS(
      SELECT 1 FROM horse_owners o WHERE o.horse_id=b.horse_id AND o.user_id=?
    ))) ORDER BY b.date,b.start,b.id`).bind(date, viewerId, viewerId).all();
}

export function listSpaceActivityBookings(db, activity, space, date) {
  return db.prepare(`SELECT ${BOOKING_COLUMNS} ${BOOKING_FROM} WHERE b.activity=? AND b.space=? AND b.date>=? ORDER BY b.date,b.start,b.id`)
    .bind(activity, space, date).all();
}

export async function loadPlanningActivityBookings(db, week, horseIds, now) {
  const horseFilter=horseIds?.length?" AND b.horse_id IN (SELECT value FROM json_each(?))":"";
  const result=await db.prepare(`SELECT b.id,b.activity,b.space,b.date,b.start,b.finish,b.horse_id,
    b.user_id IS NULL AS backstage,CAST(julianday(b.date)-julianday(?1) AS INTEGER) AS day_index
    FROM activity_bookings b JOIN planning_week_horses wh ON wh.horse_id=b.horse_id AND wh.week_start=?1
    WHERE b.date BETWEEN ?1 AND date(?1,'+6 days')${horseFilter} ORDER BY b.date,b.start,b.id`)
    .bind(week,...(horseIds?.length?[JSON.stringify(horseIds)]:[])).all();
  return result.results.map(row=>({
    id:`activity:${row.id}`,sourceId:row.id,source:"activity_booking",horseId:row.horse_id,dayIndex:row.day_index,
    type:row.activity,date:row.date,startsAt:row.start,endsAt:row.finish,space:ACTIVITY_SPACES[row.space],
    backstage:Boolean(row.backstage),canCancel:Boolean(row.backstage)&&row.activity==="longe"&&
      (row.date>now.date||(row.date===now.date&&row.start>now.time))
  }));
}

export async function activityDay(env, activity, space, date, now, viewerId, allowsSlot) {
  const [settings, booked, canUseSpace] = await Promise.all([
    bookingSettings(env.DB, activity, space),
    env.DB.prepare(`SELECT b.activity,b.start,b.finish, b.user_id=?1 OR (b.user_id IS NULL AND EXISTS(
        SELECT 1 FROM horse_owners o WHERE o.horse_id=b.horse_id AND o.user_id=?1)) AS requested
      FROM activity_bookings b WHERE b.space=?2 AND b.date=?3`).bind(viewerId, space, date).all(),
    allowsSlot(env, space, activity, date)
  ]);
  const dateException = hasActivityDateException(settings, date);
  const slots = slotsForDate(settings, date).map(slot => {
    const sameActivity = booked.results.filter(row => row.activity === activity && overlaps(row, slot));
    const requested = sameActivity.filter(row => row.requested && row.start === slot.start && row.finish === slot.finish).length;
    const available = date > now.date || slot.start > now.time;
    const remaining = Math.max(0, settings.capacity - sameActivity.length);
    const incompatible = booked.results.some(row => row.activity !== activity && overlaps(row, slot));
    return {...slot, remaining, requested, state: !available ? "past" :
      !canUseSpace(slot, dateException) || incompatible ? "unavailable" : remaining ? "available" : "full"};
  });
  return {slots, revision: settings.revision, capacity: settings.capacity};
}

async function activityHorses(env, userId, date) {
  const [horses, bookings] = await Promise.all([
    bookingHorseOptions(env, userId),
    env.DB.prepare(`SELECT DISTINCT b.horse_id FROM activity_bookings b JOIN horse_owners o ON o.horse_id=b.horse_id
      WHERE o.user_id=? AND b.date=?`).bind(userId, date).all()
  ]);
  const alreadyBooked = new Set(bookings.results.map(row => row.horse_id));
  return horses.map(horse => ({...horse, alreadyBooked: alreadyBooked.has(horse.id)}));
}

function horseDayBooking(db, userId, horseId, date) {
  return db.prepare(`SELECT 1 FROM activity_bookings b JOIN horse_owners o ON o.horse_id=b.horse_id
    WHERE o.user_id=? AND b.horse_id=? AND b.date=? LIMIT 1`).bind(userId, horseId, date).first();
}

export async function insertActivityBooking(db, {activity, space, date, start, finish, userId, horseId, now, revision, capacity}) {
  // D1 serializes these writes. Capacity, horse availability and the configuration revision
  // are checked in the same statement that takes the place.
  return db.prepare(`INSERT INTO activity_bookings(activity,space,date,start,finish,user_id,horse_id,created_at)
    SELECT ?1,?2,?3,?4,?5,?6,?7,?8
    WHERE EXISTS(SELECT 1 FROM activity_booking_settings WHERE activity=?1 AND space=?2 AND revision=?9)
      AND EXISTS(SELECT 1 FROM planning_horses h WHERE h.id=?7 AND h.status='active'
        AND (?6 IS NULL OR EXISTS(SELECT 1 FROM horse_owners o WHERE o.user_id=?6 AND o.horse_id=h.id)))
      AND NOT EXISTS(SELECT 1 FROM activity_bookings b WHERE b.date=?3 AND (
        b.horse_id=?7 OR (b.space=?2 AND b.activity<>?1 AND b.start<?5 AND b.finish>?4)))
      AND (SELECT COUNT(*) FROM activity_bookings b WHERE b.activity=?1 AND b.space=?2
        AND b.date=?3 AND b.start<?5 AND b.finish>?4) < ?10
    RETURNING id`).bind(activity, space, date, start, finish, userId, horseId, now, revision, capacity).first();
}

export function cancelActivityBooking(db, id, viewerId, now) {
  return db.prepare(`DELETE FROM activity_bookings WHERE id=? AND user_id=?
    AND (date>? OR (date=? AND start>?)) RETURNING id`).bind(id, viewerId, now.date, now.date, now.time).first();
}

async function handleStaffLonge(request, url, env, context, now, cancellation) {
  const {json, cors, isAdmin, readJson, allowsSlot} = context;
  const reply = (data, status = 200) => json(data, status, cors);
  const fail = (error, status) => reply({error}, status);
  if (!isAdmin(request, env)) return fail("Non autorisé", 401);

  const {method} = request;
  if (cancellation && method === "DELETE") {
    const deleted = await env.DB.prepare(`DELETE FROM activity_bookings WHERE id=? AND user_id IS NULL AND activity='longe'
      AND (date>? OR (date=? AND start>?)) RETURNING id`).bind(Number(cancellation[1]), now.date, now.date, now.time).first();
    return deleted ? reply({deleted:true}) : fail("Réservation Backstage introuvable ou déjà commencée.", 404);
  }
  if (cancellation || !["GET","POST"].includes(method)) return fail("Méthode indisponible.", 405);

  const body = method === "POST" ? await readJson(request).catch(() => null) || {} : Object.fromEntries(url.searchParams);
  const {space, date, start, finish} = body;
  const horseId = method === "GET" ? Number(body.horseId) : body.horseId;
  if (!validBookingDate(date) || date < now.date) {
    return fail("Choisissez la date du jour ou une date à venir.", 400);
  }
  if (!Object.hasOwn(ACTIVITY_SPACES, space) || !Number.isSafeInteger(horseId) || horseId < 1) {
    return fail("Choisissez un espace et un cheval valides.", 400);
  }
  const [horse, existing] = await Promise.all([
    env.DB.prepare("SELECT id FROM planning_horses WHERE id=? AND status='active'").bind(horseId).first(),
    env.DB.prepare("SELECT id FROM activity_bookings WHERE horse_id=? AND date=? LIMIT 1").bind(horseId,date).first()
  ]);
  if (!horse) return fail("Cheval actif introuvable.", 404);
  const day = await activityDay(env, "longe", space, date, now, null, allowsSlot);
  const slots = day.slots.filter(slot => slot.state === "available");
  if (method === "GET") return reply({slots: existing ? [] : slots, alreadyBooked: Boolean(existing)});
  if (existing) return fail("Ce cheval a déjà une réservation de longe ou de liberté pour cette journée.", 409);
  if (!slots.some(slot => slot.start === start && slot.finish === finish)) return fail("Ce créneau n’est plus disponible.", 409);
  const booking = await insertActivityBooking(env.DB, {activity:"longe",space,date,start,finish,horseId,userId:null,
    now:now.iso,revision:day.revision,capacity:day.capacity});
  return booking ? reply({id:booking.id}, 201) : fail("Le créneau ou le cheval n’est plus disponible.", 409);
}

export async function handleActivityBookings(request, url, env, context) {
  const {pathname, searchParams} = url;
  const {method} = request;
  const admin = pathname === "/api/admin/activity-bookings";
  const staff = pathname === "/api/admin/activity-bookings/reservations";
  const staffCancellation = pathname.match(/^\/api\/admin\/activity-bookings\/reservations\/(\d+)$/);
  const config = pathname === "/api/activity-bookings";
  const calendar = pathname === "/api/activity-bookings/calendar";
  const bookings = pathname === "/api/activity-bookings/reservations";
  const cancellation = pathname.match(/^\/api\/activity-bookings\/reservations\/(\d+)$/);
  if (!admin && !staff && !staffCancellation && !config && !calendar && !bookings && !cancellation) return null;

  const {json, cors, readJson, isAdmin, authenticatedUser, parisNow, addIsoDays, allowsSlot, calendarRules} = context;
  const reply = (data, status = 200) => json(data, status, cors);
  const fail = (error, status) => reply({error}, status);
  const now = parisNow();
  const lastDate = addIsoDays(now.date, BOOKING_DAYS - 1);
  const activity = searchParams.get("activity") || "longe";
  const space = searchParams.get("space");

  if (staff || staffCancellation) return handleStaffLonge(request,url,env,context,now,staffCancellation);

  if (admin) {
    if (!isAdmin(request, env)) return fail("Non autorisé", 401);
    if (!Object.hasOwn(BOOKABLE_ACTIVITIES, activity) || !Object.hasOwn(ACTIVITY_SPACES, space)) return fail("Espace ou activité invalide.", 400);
    const preview = searchParams.get("date");
    if (method === "GET" && preview !== null) {
      if (!validBookingDate(preview)) return fail("Date invalide.", 400);
      const [settings, reservations] = await Promise.all([
        bookingSettings(env.DB, activity, space),
        env.DB.prepare("SELECT activity,start,finish FROM activity_bookings WHERE space=? AND date=?")
          .bind(space, preview).all()
      ]);
      const slots = slotsForDate(settings, preview).map(slot => {
        const overlapping = reservations.results.filter(row => overlaps(row, slot));
        return {...slot, bookings: overlapping.filter(row => row.activity === activity).length,
          otherActivity: overlapping.some(row => row.activity !== activity)};
      });
      return reply({slots});
    }
    if (method === "PUT") {
      const body = await readJson(request).catch(() => null);
      if (body && typeof body === "object" && body.datedPeriods === undefined) {
        body.datedPeriods = (await bookingSettings(env.DB, activity, space)).datedPeriods;
      }
      const input = validateBookingSettings(body);
      if (input.error) return reply(input, 400);
      if (!await saveBookingSettings(env.DB, activity, space, input)) return fail("Ce planning a changé. Rechargez la fiche avant de réessayer.", 409);
    } else if (method !== "GET") return fail("Méthode indisponible.", 405);

    const [settings, reservations] = await Promise.all([
      bookingSettings(env.DB, activity, space),
      listSpaceActivityBookings(env.DB, activity, space, now.date)
    ]);
    return reply({settings, reservations: reservations.results.filter(row => row.date > now.date || row.finish > now.time)});
  }

  const viewer = await authenticatedUser(request, env);
  if (!viewer) return fail("Non autorisé", 401);

  if (cancellation && method === "DELETE") {
    const deleted = await cancelActivityBooking(env.DB, Number(cancellation[1]), viewer.id, now);
    return deleted ? reply({deleted: true}) : fail("Cette réservation est introuvable ou a déjà commencé.", 404);
  }

  if (bookings && method === "GET") {
    const data = await listActivityBookings(env.DB, viewer.id, now.date);
    const reservations = data.results.filter(row => row.date > now.date || row.finish > now.time);
    return reply({reservations: reservations.map(({backstage,...row}) => ({
      ...row, backstage:Boolean(backstage), canCancel:!backstage&&(row.date > now.date || row.start > now.time)
    }))});
  }

  if (calendar && method === "GET") {
    if (!Object.hasOwn(BOOKABLE_ACTIVITIES, activity)) return fail("Activité invalide.", 400);
    const configured = await env.DB.prepare("SELECT space,settings_json FROM activity_booking_settings WHERE activity=?")
      .bind(activity).all();
    const candidates = new Map();
    for (const row of configured.results) {
      const settings = JSON.parse(row.settings_json);
      for (let offset = 0; offset < BOOKING_DAYS; offset++) {
        const date = addIsoDays(now.date, offset);
        const slots = slotsForDate(settings, date).filter(slot => date > now.date || slot.start > now.time);
        if (!slots.length) continue;
        if (!candidates.has(date)) candidates.set(date, []);
        candidates.get(date).push({space: row.space, slots, dateException: hasActivityDateException(settings, date)});
      }
    }
    if (!candidates.size) return reply({spaces: []});

    const [rules, incompatible] = await Promise.all([
      calendarRules(env, activity, [...candidates.keys()].sort()),
      env.DB.prepare("SELECT space,date,start,finish FROM activity_bookings WHERE activity<>? AND date BETWEEN ? AND ?")
        .bind(activity, now.date, lastDate).all()
    ]);
    const reservedBySpaceAndDate = new Map();
    for (const row of incompatible.results) {
      const key = row.space + ":" + row.date;
      if (!reservedBySpaceAndDate.has(key)) reservedBySpaceAndDate.set(key, []);
      reservedBySpaceAndDate.get(key).push(row);
    }
    const eligible = new Map();
    for (const [date, entries] of candidates) {
      for (const {space, slots, dateException} of entries) {
        const permitted = rules(space, date);
        const reserved = reservedBySpaceAndDate.get(space + ":" + date) || [];
        if (!slots.some(slot => permitted(slot, dateException) && !reserved.some(row => overlaps(row, slot)))) continue;
        if (!eligible.has(space)) eligible.set(space, []);
        eligible.get(space).push(date);
      }
    }
    return reply({spaces: Object.keys(ACTIVITY_SPACES).filter(space => eligible.has(space))
      .map(space => ({space, dates: eligible.get(space).sort()}))});
  }

  if (config && method === "GET") {
    const date = searchParams.get("date") || now.date;
    const allowed = Object.hasOwn(BOOKABLE_ACTIVITIES, activity) && Object.hasOwn(ACTIVITY_SPACES, space);
    if (!allowed || !validBookingDate(date) || date < now.date || date > lastDate) return fail("Espace ou date invalide.", 400);
    const [day, horses] = await Promise.all([
      activityDay(env, activity, space, date, now, viewer.id, allowsSlot),
      activityHorses(env, viewer.id, date)
    ]);
    return reply({date, today: now.date, lastDate, slots: day.slots, horses});
  }

  if (bookings && method === "POST") {
    const {activity, space, date, start, finish, horseId} = await readJson(request).catch(() => null) || {};
    const allowed = Object.hasOwn(BOOKABLE_ACTIVITIES, activity) && Object.hasOwn(ACTIVITY_SPACES, space);
    if (!allowed || !validBookingDate(date) || date < now.date || date > lastDate ||
        !TIME.test(start) || !TIME.test(finish) || !Number.isSafeInteger(horseId) || horseId < 1) {
      return fail("Choisissez un créneau et un cheval valides.", 400);
    }
    const maxPerHorse = "Ce cheval a déjà une réservation de longe ou de liberté pour cette journée.";
    if (await horseDayBooking(env.DB, viewer.id, horseId, date)) return fail(maxPerHorse, 409);
    const day = await activityDay(env, activity, space, date, now, viewer.id, allowsSlot);
    if (!day.slots.some(slot => slot.start === start && slot.finish === finish && slot.state === "available")) {
      return fail("Ce créneau n’est plus disponible.", 409);
    }
    const booking = await insertActivityBooking(env.DB, {activity, space, date, start, finish, userId: viewer.id,
      horseId, now: now.iso, revision: day.revision, capacity: day.capacity});
    if (booking) return reply({id: booking.id}, 201);
    if (await horseDayBooking(env.DB, viewer.id, horseId, date)) return fail(maxPerHorse, 409);
    return fail("La place a été prise, le planning a changé ou ce cheval ne peut pas être réservé.", 409);
  }

  return fail("Méthode indisponible.", 405);
}
