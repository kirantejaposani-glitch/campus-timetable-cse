// College site: joins approved department timetables and finds clashes over shared faculty and rooms.
import { slotKey, peopleOf } from "./model.js";

export function busyFrom(bundles) {
  const faculty = {};
  const rooms = {};
  for (const b of bundles) {
    for (const e of b.entries) {
      for (let i = 0; i < e.length; i++) {
        const s = slotKey(e.day, e.start + i);
        for (const part of e.parts) {
          for (const who of peopleOf(part)) (faculty[who] ??= []).push(s);
          (rooms[part.room] ??= []).push(s);
        }
      }
    }
  }
  return { faculty, rooms };
}

// Snapshot the college site publishes: only shared faculty and shared rooms.
export function sharedSnapshot(college, bundles) {
  const busy = busyFrom(bundles);
  // Shared staff: the college's own, and staff lent by a department (such as BEd) through a staff reply.
  const sharedF = new Set([...(college.sharedFaculty ?? []), ...(college.bedFaculty ?? []), ...(college.lendingStaff ?? [])].map((f) => f.code));
  const sharedR = new Set((college.sharedRooms ?? []).map((r) => r.id));
  const pick = (obj, keep) => Object.fromEntries(Object.entries(obj).filter(([k]) => keep.has(k)).map(([k, v]) => [k, [...new Set(v)].sort()]));
  return { faculty: pick(busy.faculty, sharedF), rooms: pick(busy.rooms, sharedR) };
}

export function findClashes(bundles) {
  const owner = new Map();
  const out = [];
  for (const b of bundles) {
    for (const e of b.entries) {
      for (let i = 0; i < e.length; i++) {
        const s = slotKey(e.day, e.start + i);
        for (const part of e.parts) {
          for (const [kind, id] of [...peopleOf(part).map((who) => ["faculty", who]), ["room", part.room]]) {
            const key = `${kind}|${id}|${s}`;
            const prev = owner.get(key);
            if (!prev) { owner.set(key, { dept: b.dept, lessonId: e.lessonId }); continue; }
            if (prev.dept === b.dept) continue;
            out.push({ kind, id, slot: s, first: prev, second: { dept: b.dept, lessonId: e.lessonId } });
          }
        }
      }
    }
  }
  return out;
}

// Free places a clashing lesson could move to, without breaking anything the college can see:
// its own sections stay free, and its faculty and rooms are free in every department.
export function suggestMoves(college, bundles, clash, limit = 3) {
  const bundle = bundles.find((b) => b.dept === clash.second.dept);
  const entry = bundle?.entries.find((e) => e.lessonId === clash.second.lessonId);
  if (!entry) return [];
  const sectionBusy = new Set();
  for (const e of bundle.entries) {
    if (e === entry) continue;
    for (let i = 0; i < e.length; i++) for (const s of e.sections) sectionBusy.add(`${s}|${slotKey(e.day, e.start + i)}`);
  }
  const others = bundles.map((b) => (b === bundle ? { ...b, entries: b.entries.filter((e) => e !== entry) } : b));
  const busy = busyFrom(others);
  const fixed = new Set((college.fixedSlots ?? []).flatMap((f) => f.periods.map((p) => slotKey(f.day, p))));
  const options = [];
  for (const day of college.days) {
    for (const p of college.periods) {
      const last = p.n + entry.length - 1;
      if (last > college.periods.length) continue;
      if (p.n <= college.lunchAfterPeriod && last > college.lunchAfterPeriod) continue;
      const slots = Array.from({ length: entry.length }, (_, i) => slotKey(day, p.n + i));
      if (slots.some((s) => fixed.has(s))) continue;
      if (slots.some((s) => entry.sections.some((sec) => sectionBusy.has(`${sec}|${s}`)))) continue;
      if (slots.some((s) => entry.parts.some((part) => peopleOf(part).some((who) => (busy.faculty[who] ?? []).includes(s)) || (busy.rooms[part.room] ?? []).includes(s)))) continue;
      options.push({ day, start: p.n });
      if (options.length >= limit) return options;
    }
  }
  return options;
}
