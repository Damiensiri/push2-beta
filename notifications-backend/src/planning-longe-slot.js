import {activityDay, ACTIVITY_SPACES, slotsForDate, workReservationAllowsActivitySlot} from "./activity-bookings.js";
import {reservationWeekStart} from "./work-reservations.js";

export function loadTaskLongeBlock(db, taskId) {
  return db.prepare("SELECT id,space,date,start,finish FROM activity_booking_blocks WHERE planning_task_id=?")
    .bind(taskId).first();
}

export async function programmedTaskLongeSpaces(db, dates, today) {
  const {results}=await db.prepare("SELECT space,settings_json FROM activity_booking_settings WHERE activity='longe'").all();
  const settings=results.filter(row=>validTaskLongeSpace(row.space)).map(row=>({space:row.space,settings:JSON.parse(row.settings_json)}));
  return Object.fromEntries(dates.map(date=>[date,date<today?[]:
    settings.filter(row=>slotsForDate(row.settings,date).length>0).map(row=>row.space)]));
}

export async function loadTaskLongeSlots(env, space, date, now, allowsSlot, previous) {
  if (date < now.date) return {slots:[],revision:null};
  const day = await activityDay(env,"longe",space,date,now,null,allowsSlot,previous?.id ?? null);
  return {slots:day.slots.filter(slot=>slot.state==="available" && slot.remaining===day.capacity),revision:day.revision};
}

export function unchangedTaskLongeBlock(block, space, date, start, finish) {
  return block?.space===space && block.date===date && block.start===start && block.finish===finish;
}

export function validTaskLongeSpace(space) {
  return Object.hasOwn(ACTIVITY_SPACES,space);
}

export function writeTaskLongeBlock(db, {space,date,start,finish,revision,now,taskId = null,previousBlockId = null}) {
  // A conflict makes the space NULL, which rolls back the task and block together in the D1 batch.
  const task = taskId === null ? "last_insert_rowid()" : "?9";
  const values = [space,date,start,finish,revision,now,previousBlockId,reservationWeekStart(date)];
  if (taskId !== null) values.push(taskId);
  return db.prepare(`INSERT INTO activity_booking_blocks(activity,space,date,start,finish,created_at,planning_task_id)
    VALUES('longe',CASE WHEN
      EXISTS(SELECT 1 FROM activity_booking_settings WHERE activity='longe' AND space=?1 AND revision=?5)
      AND NOT EXISTS(SELECT 1 FROM activity_bookings WHERE space=?1 AND date=?2 AND start<?4 AND finish>?3)
      AND ${workReservationAllowsActivitySlot({week:"?8",space:"?1",date:"?2",start:"?3",finish:"?4"})}
      AND NOT EXISTS(SELECT 1 FROM activity_booking_blocks
        WHERE space=?1 AND date=?2 AND start<?4 AND finish>?3 AND (?7 IS NULL OR id<>?7))
      THEN ?1 END,?2,?3,?4,?6,${task})
    ON CONFLICT(planning_task_id) DO UPDATE SET space=excluded.space,date=excluded.date,start=excluded.start,finish=excluded.finish`)
    .bind(...values);
}

export function taskLongeSlotConflict(error) {
  return String(error?.message||error).includes("NOT NULL constraint failed: activity_booking_blocks.space");
}
