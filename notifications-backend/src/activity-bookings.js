import {bookingHorseOptions} from "./paddock-horses.js";
import {reservationWeekStart} from "./work-reservations.js";

const BOOKABLE_ACTIVITIES = {longe: 30, liberte: 15};
export const ACTIVITY_SPACES = {carriere: "Carrière", manege: "Manège"};
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const BOOKING_DAYS = 2;
const WORK_RESERVATION_BUFFER = 15;
const WORK_RESERVATION_SHORT_GAP = 60;

function canBlockFromClient(viewer) {
  return viewer.role === "admin" && viewer.email?.toLowerCase() === "damiensiri.pro@hotmail.fr";
}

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

export function slotsForDate(settings, date, workReservations = []) {
  const day = weekday(date);
  const exception = (settings.datedPeriods || []).filter(row => row.date === date);
  const periods = (exception.length ? exception : settings.periods.filter(row => row.day === day))
    .sort((a, b) => a.start.localeCompare(b.start));
  let previousFinish = -Infinity;
  const reserved = [...workReservations].sort((a, b) => a.start.localeCompare(b.start)).map(row => {
    const start = minute(row.start);
    const finish = minute(row.finish);
    const bufferBefore = start - previousFinish > WORK_RESERVATION_SHORT_GAP ? WORK_RESERVATION_BUFFER : 0;
    previousFinish = Math.max(previousFinish, finish);
    return {start: start - bufferBefore, finish: finish + WORK_RESERVATION_BUFFER};
  });
  const slots = [];
  for (const period of periods) {
    let start = minute(period.start);
    const end = minute(period.finish);
    for (const reservation of reserved) {
      if (reservation.finish <= start) continue;
      if (reservation.start >= end) break;
      while (start + settings.duration <= reservation.start) {
        slots.push({start: clock(start), finish: clock(start + settings.duration)});
        start += settings.duration;
      }
      start = reservation.finish;
    }
    for (; start + settings.duration <= end; start += settings.duration) {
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

// The kiosk agenda includes reservations even for horses outside the weekly task board.
export async function kioskReservations(db,week) {
  const {results}=await db.prepare(`
    SELECT b.date,b.start,b.finish,b.activity,b.space,h.name AS horse
    FROM activity_bookings b JOIN planning_horses h ON h.id=b.horse_id
    WHERE b.date BETWEEN ?1 AND date(?1,'+6 days')
    UNION ALL
    SELECT b.date,b.start,b.finish,b.activity,b.space,h.name AS horse
    FROM activity_booking_blocks b JOIN planning_tasks t ON t.id=b.planning_task_id
    JOIN planning_horses h ON h.id=t.horse_id
    WHERE b.date BETWEEN ?1 AND date(?1,'+6 days') AND t.source<>'client'
    ORDER BY date,start,horse`).bind(week).all();
  return results.map(row=>({...row,space:ACTIVITY_SPACES[row.space]}));
}

export async function loadPlanningActivityBookings(db, week, horseIds, now, staffLongeOnly = false) {
  const horseFilter=horseIds?.length?" AND b.horse_id IN (SELECT value FROM json_each(?))":"";
  const result=await db.prepare(`SELECT b.id,b.activity,b.space,b.date,b.start,b.finish,b.horse_id,
    b.user_id IS NULL AS backstage,b.employee_id,e.name AS employee_name,e.color AS employee_color,CAST(julianday(b.date)-julianday(?1) AS INTEGER) AS day_index
    FROM activity_bookings b JOIN planning_week_horses wh ON wh.horse_id=b.horse_id AND wh.week_start=?1
    LEFT JOIN staff_employees e ON e.id=b.employee_id
    WHERE b.date BETWEEN ?1 AND date(?1,'+6 days')${staffLongeOnly?" AND b.user_id IS NULL AND b.activity='longe'":""}${horseFilter} ORDER BY b.date,b.start,b.id`)
    .bind(week,...(horseIds?.length?[JSON.stringify(horseIds)]:[])).all();
  return result.results.map(row=>({
    employeeId:row.employee_id,employeeName:row.employee_name,employeeColor:row.employee_color,
    canAssign:!staffLongeOnly&&Boolean(row.backstage)&&row.activity==="longe"&&
      (row.date>now.date||(row.date===now.date&&row.finish>now.time)),
    id:`activity:${row.id}`,sourceId:row.id,source:"activity_booking",horseId:row.horse_id,dayIndex:row.day_index,
    type:row.activity,date:row.date,startsAt:row.start,endsAt:row.finish,space:ACTIVITY_SPACES[row.space],
    backstage:Boolean(row.backstage),canCancel:Boolean(row.backstage)&&row.activity==="longe"&&
      (row.date>now.date||(row.date===now.date&&row.start>now.time))
  }));
}

function loadActivityBlocks(db, space, date, ignoredBlockId = null) {
  return db.prepare("SELECT start,finish FROM activity_booking_blocks WHERE space=? AND date=? AND (?3 IS NULL OR id<>?3)").bind(space,date,ignoredBlockId).all();
}

export async function activityDay(env, activity, space, date, now, viewerId, allowsSlot, ignoredBlockId = null) {
  const [settings, booked, blocks, rules] = await Promise.all([
    bookingSettings(env.DB, activity, space),
    env.DB.prepare(`SELECT b.activity,b.start,b.finish, b.user_id=?1 OR (b.user_id IS NULL AND EXISTS(
        SELECT 1 FROM horse_owners o WHERE o.horse_id=b.horse_id AND o.user_id=?1)) AS requested
      FROM activity_bookings b WHERE b.space=?2 AND b.date=?3`).bind(viewerId, space, date).all(),
    loadActivityBlocks(env.DB, space, date, ignoredBlockId),
    allowsSlot(env, space, activity, date)
  ]);
  const dateException = hasActivityDateException(settings, date);
  const slots = slotsForDate(settings, date, rules.reservations).map(slot => {
    const sameActivity = booked.results.filter(row => row.activity === activity && overlaps(row, slot));
    const requested = sameActivity.filter(row => row.requested && row.start === slot.start && row.finish === slot.finish).length;
    const available = date > now.date || slot.start > now.time;
    const blocked = blocks.results.some(row => overlaps(row, slot));
    const remaining = blocked ? 0 : Math.max(0, settings.capacity - sameActivity.length);
    const incompatible = booked.results.some(row => row.activity !== activity && overlaps(row, slot));
    return {...slot, remaining, requested, ...(blocked ? {blocked:true} : {}), state: !available ? "past" :
      !rules.permits(slot, dateException) || incompatible ? "unavailable" : remaining ? "available" : "full"};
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

function employeeWorksOn(employeeParam, dateExpression) {
  return `EXISTS(SELECT 1 FROM staff_employees e JOIN staff_shifts s ON s.employee_id=e.id
    WHERE e.id=${employeeParam} AND e.active=1 AND s.work_date=${dateExpression} AND s.status='work')`;
}

// Use the same published-reservation buffers for customer bookings and task slots.
export function workReservationAllowsActivitySlot({week,space,date,start,finish}) {
  return `NOT EXISTS(
        WITH reservations AS (
          SELECT CAST(strftime('%s', json_extract(r.value,'$.start')) AS INTEGER) AS starts_at,
            CAST(strftime('%s', json_extract(r.value,'$.finish')) AS INTEGER) AS ends_at
          FROM work_reservation_weeks w, json_each(w.published_json) AS r
          WHERE w.week_start=${week} AND json_extract(r.value,'$.space')=${space} AND json_extract(r.value,'$.date')=${date}
        ), gaps AS (
          SELECT starts_at, ends_at, MAX(ends_at) OVER (
            ORDER BY starts_at,ends_at ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
          ) AS previous_end FROM reservations
        )
        SELECT 1 FROM gaps
        WHERE starts_at - CASE WHEN previous_end IS NULL OR starts_at-previous_end > ${WORK_RESERVATION_SHORT_GAP * 60}
          THEN ${WORK_RESERVATION_BUFFER * 60} ELSE 0 END < CAST(strftime('%s', ${finish}) AS INTEGER)
          AND CAST(strftime('%s', ${start}) AS INTEGER) < ends_at + ${WORK_RESERVATION_BUFFER * 60})`;
}

export async function insertActivityBooking(db, {activity, space, date, start, finish, userId, horseId, now, revision, capacity, confirmationToken = null, employeeId = null}) {
  // D1 serializes these writes. Capacity, horse availability and the configuration revision
  // are checked in the same statement that takes the place.
  return db.prepare(`INSERT INTO activity_bookings(activity,space,date,start,finish,user_id,horse_id,created_at,confirmation_token,employee_id)
    SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?12,?13
    WHERE EXISTS(SELECT 1 FROM activity_booking_settings WHERE activity=?1 AND space=?2 AND revision=?9)
      AND (?13 IS NULL OR ${employeeWorksOn("?13","?3")})
      AND EXISTS(SELECT 1 FROM planning_horses h WHERE h.id=?7 AND h.status='active'
        AND (?6 IS NULL OR EXISTS(SELECT 1 FROM horse_owners o WHERE o.user_id=?6 AND o.horse_id=h.id)))
      AND NOT EXISTS(SELECT 1 FROM activity_bookings b WHERE b.date=?3 AND (
        b.horse_id=?7 OR (b.space=?2 AND b.activity<>?1 AND b.start<?5 AND b.finish>?4)))
      AND NOT EXISTS(SELECT 1 FROM activity_booking_blocks b WHERE b.space=?2 AND b.date=?3
        AND b.start<?5 AND b.finish>?4)
      AND ${workReservationAllowsActivitySlot({week:"?11",space:"?2",date:"?3",start:"?4",finish:"?5"})}
      AND (SELECT COUNT(*) FROM activity_bookings b WHERE b.activity=?1 AND b.space=?2
        AND b.date=?3 AND b.start<?5 AND b.finish>?4) < ?10
    RETURNING id`).bind(activity, space, date, start, finish, userId, horseId, now, revision, capacity, reservationWeekStart(date), confirmationToken, employeeId).first();
}

async function cancelActivityBooking(db, id, viewerId, now, reason = "") {
  const criteria = "id=?1 AND (?2 IS NULL OR user_id=?2) AND (date>?3 OR (date=?3 AND start>?4))";
  const values = [id,viewerId,now.date,now.time];
  const mailToken = reason ? crypto.randomUUID() : null;
  const [archived] = await db.batch([
    db.prepare(`INSERT INTO activity_booking_cancellations(
      activity,space,date,start,finish,horse,horse_id,user_id,cancelled_at,reason,mail_token,mail_status
      ) SELECT activity,space,date,start,finish,(SELECT name FROM planning_horses WHERE id=horse_id),
        horse_id,user_id,?5,?6,?7,CASE WHEN ?7 IS NULL THEN 'not_requested' ELSE 'pending' END
      FROM activity_bookings WHERE ${criteria} RETURNING id`).bind(...values,now.iso,reason,mailToken),
    db.prepare(`DELETE FROM activity_bookings WHERE ${criteria}`).bind(...values)
  ]);
  return archived.results.length ? {id:archived.results[0].id,mailToken} : null;
}

export async function resolveActivityConfirmationMail(env, id, token) {
  if (!Number.isSafeInteger(id) || id < 1 || typeof token !== "string" || !/^[a-f0-9-]{36}$/.test(token)) return null;
  const row = await env.DB.prepare(`SELECT ${BOOKING_COLUMNS},u.email,u.first_name AS firstName
    ${BOOKING_FROM} JOIN users u ON u.id=b.user_id
    WHERE b.id=? AND b.confirmation_token=? AND julianday(b.created_at)>julianday('now','-10 minutes')`)
    .bind(id,token).first();
  if (!row) return null;
  return {activity:row.activity,space:ACTIVITY_SPACES[row.space],date:row.date,start:row.start,finish:row.finish,
    horse:row.horse,recipients:[{email:row.email,firstName:row.firstName}]};
}

export async function sendActivityConfirmationMail(env, id, token) {
  try {
    if (!env.MAILER_ENDPOINT) return;
    const response = await fetch(env.MAILER_ENDPOINT,{
      method:"POST",headers:{"content-type":"text/plain;charset=UTF-8"},
      body:JSON.stringify({type:"activity_booking_confirmation",notificationId:id,token}),
      signal:AbortSignal.timeout(25000)
    });
    const data = await response.json();
    if (!response.ok || !data.ok || (!data.sent && !data.duplicate)) throw new Error("Envoi non confirmé");
  } catch {
    console.warn("Confirmation d’activité non envoyée",id);
  } finally {
    await env.DB.prepare("UPDATE activity_bookings SET confirmation_token=NULL WHERE id=? AND confirmation_token=?")
      .bind(id,token).run();
  }
}

export async function resolveActivityCancellationMail(env, id, token) {
  if (!Number.isSafeInteger(id) || id < 1 || typeof token !== "string" || !/^[a-f0-9-]{36}$/.test(token)) return null;
  const row = await env.DB.prepare(`SELECT activity,space,date,start,finish,horse,horse_id,user_id,reason
    FROM activity_booking_cancellations WHERE id=? AND mail_token=? AND mail_status='pending'`).bind(id,token).first();
  if (!row) return null;
  const {results} = await env.DB.prepare(`SELECT u.email,u.first_name AS firstName FROM users u
    WHERE u.email LIKE '%_@_%._%' AND (u.id=?1 OR (?1 IS NULL AND u.status='active' AND EXISTS(
      SELECT 1 FROM horse_owners h WHERE h.horse_id=?2 AND h.user_id=u.id))) ORDER BY u.id`)
    .bind(row.user_id,row.horse_id).all();
  return {activity:row.activity,space:ACTIVITY_SPACES[row.space],date:row.date,start:row.start,finish:row.finish,
    horse:row.horse,reason:row.reason,recipients:results};
}

async function emailActivityCancellation(env, archived) {
  let status = "failed";
  try {
    if (env.MAILER_ENDPOINT) {
      const response = await fetch(env.MAILER_ENDPOINT,{
        method:"POST",headers:{"content-type":"text/plain;charset=UTF-8"},
        body:JSON.stringify({type:"activity_booking_cancelled",notificationId:archived.id,token:archived.mailToken}),
        signal:AbortSignal.timeout(25000)
      });
      const result = await response.json();
      if (response.ok && result.ok) {
        if (result.noRecipient) status = "no_recipient";
        else if (result.sent || result.duplicate) status = "sent";
      }
    }
  } catch (error) {
    console.error("Email annulation activité",archived.id,error.name);
  }
  await env.DB.prepare("UPDATE activity_booking_cancellations SET mail_status=?,mail_token=NULL WHERE id=?")
    .bind(status,archived.id).run();
  return status;
}

async function handleStaffActivity(request, url, env, context, now, reservation) {
  const {json, cors, isAdmin, readJson, allowsSlot, notifyPlanning} = context;
  const reply = (data, status = 200) => json(data, status, cors);
  const fail = (error, status) => reply({error}, status);
  if (!isAdmin(request, env)) return fail("Non autorisé", 401);

  const {method} = request;
  if (reservation && method === "DELETE") {
    const input = await readJson(request).catch(() => null);
    const reason = typeof input?.reason === "string" ? input.reason.trim() : "";
    if (!reason || reason.length > 500) return fail("Saisissez un motif d’annulation de 1 à 500 caractères.",400);
    const deleted = await cancelActivityBooking(env.DB, Number(reservation[1]), null, now, reason);
    if (!deleted) return fail("Réservation introuvable ou déjà commencée.",404);
    notifyPlanning();
    return reply({deleted:true,email:await emailActivityCancellation(env,deleted)});
  }
  if (reservation && method === "PATCH") {
    const input = await readJson(request).catch(() => null);
    const employeeId = input?.employeeId;
    if (employeeId !== null && (!Number.isSafeInteger(employeeId) || employeeId < 1)) return fail("Salarié invalide.",400);
    const booking = await env.DB.prepare(`UPDATE activity_bookings SET employee_id=?1
      WHERE id=?2 AND user_id IS NULL AND activity='longe' AND (date>?3 OR (date=?3 AND finish>?4))
      AND (?1 IS NULL OR ${employeeWorksOn("?1","activity_bookings.date")}) RETURNING id`)
      .bind(employeeId,Number(reservation[1]),now.date,now.time).first();
    if (!booking) return fail("Réservation indisponible ou salarié absent ce jour-là.",409);
    notifyPlanning();
    return reply({id:booking.id,employeeId});
  }
  if (reservation || !["GET","POST"].includes(method)) return fail("Méthode indisponible.", 405);

  const body = method === "POST" ? await readJson(request).catch(() => null) || {} : Object.fromEntries(url.searchParams);
  const {activity = "longe", space, date, start, finish} = body;
  const horseId = method === "GET" ? Number(body.horseId) : body.horseId;
  const employeeId = method === "POST" ? body.employeeId ?? null : null;
  if (employeeId !== null && (activity !== "longe" || !Number.isSafeInteger(employeeId) || employeeId < 1)) {
    return fail("Salarié invalide.",400);
  }
  if (!validBookingDate(date) || date < now.date) {
    return fail("Choisissez la date du jour ou une date à venir.", 400);
  }
  if (!Object.hasOwn(BOOKABLE_ACTIVITIES, activity) || !Object.hasOwn(ACTIVITY_SPACES, space) || !Number.isSafeInteger(horseId) || horseId < 1) {
    return fail("Choisissez un espace et un cheval valides.", 400);
  }
  const [horse, existing] = await Promise.all([
    env.DB.prepare("SELECT id FROM planning_horses WHERE id=? AND status='active'").bind(horseId).first(),
    env.DB.prepare("SELECT id FROM activity_bookings WHERE horse_id=? AND date=? LIMIT 1").bind(horseId,date).first()
  ]);
  if (!horse) return fail("Cheval actif introuvable.", 404);
  const day = await activityDay(env, activity, space, date, now, null, allowsSlot);
  const slots = day.slots.filter(slot => slot.state === "available");
  if (method === "GET") return reply({slots: existing ? [] : slots, alreadyBooked: Boolean(existing)});
  if (existing) return fail("Ce cheval a déjà une réservation de longe ou de liberté pour cette journée.", 409);
  if (!slots.some(slot => slot.start === start && slot.finish === finish)) return fail("Ce créneau n’est plus disponible.", 409);
  const booking = await insertActivityBooking(env.DB, {activity,space,date,start,finish,horseId,userId:null,employeeId,
    now:now.iso,revision:day.revision,capacity:day.capacity});
  if (!booking) {
    if (employeeId && !await env.DB.prepare(`SELECT ${employeeWorksOn("?1","?2")} AS available`).bind(employeeId,date).first("available")) {
      return fail("Ce salarié n’est pas prévu ce jour-là.",409);
    }
    return fail("Le créneau ou le cheval n’est plus disponible.",409);
  }
  notifyPlanning();
  return reply({id:booking.id},201);
}

async function listManagedActivities(db, now, history, offset, space, activity) {
  const ended = "date < ?1 OR (date = ?1 AND finish <= ?2)";
  const bookingRows = `SELECT ${BOOKING_COLUMNS},'booking' AS kind,
    (date > ?1 OR (date = ?1 AND start > ?2)) AS removable,NULL AS reason,NULL AS email ${BOOKING_FROM}`;
  const blockRows = `SELECT id,activity,space,date,start,finish,NULL AS horseId,NULL AS horse,'block' AS kind,
    (planning_task_id IS NULL AND (date > ?1 OR (date = ?1 AND finish > ?2))) AS removable,NULL AS reason,NULL AS email FROM activity_booking_blocks`;
  const filter = history ? ended : `NOT (${ended})`;
  const archived = history ? `UNION ALL SELECT id,activity,space,date,start,finish,NULL,horse,'cancelled',0,reason,mail_status
    FROM activity_booking_cancellations` : "";
  const direction = history ? "DESC" : "ASC";
  const {results} = await db.prepare(`WITH entries AS (
    ${bookingRows} WHERE ${filter} UNION ALL ${blockRows} WHERE ${filter} ${archived}
    ) SELECT * FROM entries WHERE (?3 IS NULL OR space=?3) AND (?4 IS NULL OR activity=?4 OR kind='block')
    ORDER BY date ${direction}, start ${direction}, kind, id LIMIT 51 OFFSET ?5`)
    .bind(now.date,now.time,space,activity,offset).all();
  return {entries:results.slice(0,50),nextOffset:results.length > 50 ? offset + 50 : null};
}

async function handleActivityBlocks(request, url, env, context, now, blockId, clientLastDate) {
  const {json, cors, readJson, allowsSlot} = context;
  const reply = (data, status = 200) => json(data, status, cors);
  const fail = (error, status) => reply({error}, status);
  const {method} = request;
  if (blockId && method === "DELETE") {
    const deleted = await env.DB.prepare(`DELETE FROM activity_booking_blocks WHERE id=? AND planning_task_id IS NULL
      AND (date>? OR (date=? AND finish>?)) RETURNING id`).bind(Number(blockId),now.date,now.date,now.time).first();
    return deleted ? reply({deleted:true}) : fail("Blocage introuvable ou terminé.",404);
  }
  if (blockId || !["GET","POST"].includes(method)) return fail("Méthode indisponible.",405);

  const input = method === "POST" ? await readJson(request).catch(() => null) || {} : Object.fromEntries(url.searchParams);
  const {activity = "longe",space,date,scope = "time"} = input;
  if (!Object.hasOwn(ACTIVITY_SPACES,space) || !validBookingDate(date) || date < now.date) {
    return fail("Choisissez un espace et une date valides.",400);
  }

  if (method === "GET") {
    if (!Object.hasOwn(BOOKABLE_ACTIVITIES,activity)) return fail("Activité invalide.",400);
    const day = await activityDay(env,activity,space,date,now,null,allowsSlot);
    return reply({slots:day.slots.filter(slot => slot.state === "available" && slot.remaining === day.capacity)});
  }

  const start = scope === "day" ? "00:00" : input.start;
  const finish = scope === "day" ? "24:00" : input.finish;
  if (!Object.hasOwn(BOOKABLE_ACTIVITIES,activity) || !["time","day"].includes(scope) ||
      (scope === "time" && (typeof start !== "string" || typeof finish !== "string" ||
        !TIME.test(start) || !TIME.test(finish) || start >= finish))) {
    return fail("Choisissez une journée complète ou une heure de fin après l’heure de début.",400);
  }
  if (date === now.date && finish <= now.time) return fail("Cet horaire est déjà terminé.",400);
  if (clientLastDate) {
    if (scope !== "time" || date > clientLastDate) return fail("Choisissez un créneau du planning.",400);
    const day = await activityDay(env,activity,space,date,now,null,allowsSlot);
    if (!day.slots.some(slot => slot.start === start && slot.finish === finish &&
        slot.state === "available" && slot.remaining === day.capacity)) {
      return fail("Ce créneau ne peut plus être bloqué.",409);
    }
  }
  const elapsed = date === now.date ? now.time : "";
  const block = await env.DB.prepare(`INSERT INTO activity_booking_blocks(activity,space,date,start,finish,created_at)
    SELECT ?1,?2,?3,?4,?5,?6
    WHERE NOT EXISTS(SELECT 1 FROM activity_bookings WHERE space=?2 AND date=?3 AND start<?5 AND finish>?4 AND finish>?7)
      AND NOT EXISTS(SELECT 1 FROM activity_booking_blocks WHERE space=?2 AND date=?3 AND start<?5 AND finish>?4 AND finish>?7)
    RETURNING id`).bind(activity,space,date,start,finish,now.iso,elapsed).first();
  return block ? reply({id:block.id},201) : fail("Une réservation ou un blocage est déjà présent sur cet horaire.",409);
}

export async function handleActivityBookings(request, url, env, context) {
  const {pathname, searchParams} = url;
  const {method} = request;
  const admin = pathname === "/api/admin/activity-bookings";
  const staff = pathname === "/api/admin/activity-bookings/reservations";
  const management = pathname === "/api/admin/activity-bookings/management";
  const blocks = pathname === "/api/admin/activity-bookings/blocks";
  const blockRemoval = pathname.match(/^\/api\/admin\/activity-bookings\/blocks\/(\d+)$/);
  const staffReservation = pathname.match(/^\/api\/admin\/activity-bookings\/reservations\/(\d+)$/);
  const config = pathname === "/api/activity-bookings";
  const calendar = pathname === "/api/activity-bookings/calendar";
  const bookings = pathname === "/api/activity-bookings/reservations";
  const clientBlocks = pathname === "/api/activity-bookings/blocks";
  const cancellation = pathname.match(/^\/api\/activity-bookings\/reservations\/(\d+)$/);
  if (!admin && !staff && !staffReservation && !management && !blocks && !blockRemoval && !config && !calendar && !bookings && !clientBlocks && !cancellation) return null;

  const {json, cors, readJson, isAdmin, authenticatedUser, parisNow, addIsoDays, allowsSlot, calendarRules, notifyBooking} = context;
  const reply = (data, status = 200) => json(data, status, cors);
  const fail = (error, status) => reply({error}, status);
  const now = parisNow();
  const lastDate = addIsoDays(now.date, BOOKING_DAYS - 1);
  const activity = searchParams.get("activity") || "longe";
  const space = searchParams.get("space");

  if (staff || staffReservation) return handleStaffActivity(request,url,env,context,now,staffReservation);
  if (management || blocks || blockRemoval) {
    if (!isAdmin(request,env)) return fail("Non autorisé",401);
    if (!management) return handleActivityBlocks(request,url,env,context,now,blockRemoval?.[1]);
    if (method !== "GET") return fail("Méthode indisponible.",405);
    const offset = Number(searchParams.get("offset") || 0);
    if (!Number.isSafeInteger(offset) || offset < 0) return fail("Page invalide.",400);
    const filterActivity = searchParams.get("activity");
    if ((space && !Object.hasOwn(ACTIVITY_SPACES,space)) || (filterActivity && !Object.hasOwn(BOOKABLE_ACTIVITIES,filterActivity))) {
      return fail("Filtre invalide.",400);
    }
    return reply(await listManagedActivities(env.DB,now,searchParams.get("view") === "history",offset,space || null,filterActivity || null));
  }

  if (admin) {
    if (!isAdmin(request, env)) return fail("Non autorisé", 401);
    if (!Object.hasOwn(BOOKABLE_ACTIVITIES, activity) || !Object.hasOwn(ACTIVITY_SPACES, space)) return fail("Espace ou activité invalide.", 400);
    const preview = searchParams.get("date");
    if (method === "GET" && preview !== null) {
      if (!validBookingDate(preview)) return fail("Date invalide.", 400);
      const [settings, reservations, blocks, rules] = await Promise.all([
        bookingSettings(env.DB, activity, space),
        env.DB.prepare("SELECT activity,start,finish FROM activity_bookings WHERE space=? AND date=?")
          .bind(space, preview).all(),
        loadActivityBlocks(env.DB, space, preview),
        allowsSlot(env, space, activity, preview)
      ]);
      const slots = slotsForDate(settings, preview, rules.reservations).map(slot => {
        const overlapping = reservations.results.filter(row => overlaps(row, slot));
        return {...slot, bookings: overlapping.filter(row => row.activity === activity).length,
          otherActivity: overlapping.some(row => row.activity !== activity),
          blocked: blocks.results.some(row => overlaps(row,slot))};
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
  const canBlock = canBlockFromClient(viewer);
  if (clientBlocks) {
    if (!canBlock) return fail("Action interdite.",403);
    if (method !== "POST") return fail("Méthode indisponible.",405);
    return handleActivityBlocks(request, url, env, context, now, null, lastDate);
  }


  if (cancellation && method === "DELETE") {
    const deleted = await cancelActivityBooking(env.DB, Number(cancellation[1]), viewer.id, now);
    if (deleted) context.notifyPlanning();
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
        if (!slotsForDate(settings, date).length) continue;
        if (!candidates.has(date)) candidates.set(date, []);
        candidates.get(date).push({space: row.space, settings});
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
      for (const {space, settings} of entries) {
        const {permits, reservations} = rules(space, date);
        const slots = slotsForDate(settings, date, reservations);
        const dateException = hasActivityDateException(settings, date);
        const reserved = reservedBySpaceAndDate.get(space + ":" + date) || [];
        if (!slots.some(slot => (date > now.date || slot.start > now.time) &&
            permits(slot, dateException) && !reserved.some(row => overlaps(row, slot)))) continue;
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
      canBlock ? [] : activityHorses(env, viewer.id, date)
    ]);
    const slots = canBlock
      ? day.slots.map(slot => ({...slot, canBlock:slot.state === "available" && slot.remaining === day.capacity}))
      : day.slots;
    return reply({date, today: now.date, lastDate, slots, horses, canBlock});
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
    const confirmationToken = crypto.randomUUID();
    const booking = await insertActivityBooking(env.DB, {activity, space, date, start, finish, userId: viewer.id,
      horseId, now: now.iso, revision: day.revision, capacity: day.capacity, confirmationToken});
    if (booking) {
      context.notifyPlanning();
      notifyBooking({activity,space:ACTIVITY_SPACES[space],date,start,finish,viewer,bookingId:booking.id,confirmationToken});
      return reply({id: booking.id}, 201);
    }
    if (await horseDayBooking(env.DB, viewer.id, horseId, date)) return fail(maxPerHorse, 409);
    return fail("La place a été prise, le planning a changé ou ce cheval ne peut pas être réservé.", 409);
  }

  return fail("Méthode indisponible.", 405);
}
