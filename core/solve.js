// Places every lesson in the week with plain code. No AI.
// Hardest pieces go first: electives and labs with batches, long blocks, shared faculty, then theory.
import { slotKey, blockPeriods, fixedSlotSet, seededRandom, indexBy, prepareDept, peopleOf, allStaff } from "./model.js";

// ---------- lessons ----------
export function buildLessons(input, allocation) {
  const dept = prepareDept(input);
  const subjects = indexBy(dept.subjects, "code");
  const sections = indexBy(dept.sections, "id");
  const lessons = [];
  const regular = allocation.assignments.filter((a) => !a.electiveGroup && a.role !== "support");
  const supportBy = new Map();
  for (const a of allocation.assignments.filter((x) => x.role === "support" && x.inRoom !== false)) {
    const key = `${a.subject}|${a.sections[0]}`;
    if (!supportBy.has(key)) supportBy.set(key, []);
    supportBy.get(key).push(a.faculty);
  }
  const groups = new Map();
  for (const a of regular) {
    const key = `${a.subject}|${a.sections[0]}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(a);
  }
  for (const [key, parts] of groups) {
    const subject = subjects.get(parts[0].subject);
    const section = sections.get(parts[0].sections[0]);
    const count = Math.ceil(subject.periodsPerWeek / subject.block);
    for (let i = 0; i < count; i++) {
      lessons.push({
        id: `${key}#${i + 1}`,
        kind: subject.kind,
        sections: [section.id],
        length: subject.block,
        dayKey: subject.code,
        parts: parts.sort((x, y) => x.batch - y.batch).map((p, j) => ({
          subject: subject.code, faculty: p.faculty, support: j === 0 ? supportBy.get(key) ?? [] : [], batch: p.batch, section: section.id,
          room: subject.roomPool ? null : section.homeRoom,
          roomPool: subject.roomPool, needCapacity: Math.ceil(section.size / subject.batches),
        })),
      });
    }
  }
  for (const group of dept.electiveGroups ?? []) {
    const options = allocation.assignments.filter((a) => a.electiveGroup === group.id);
    const periods = subjects.get(group.options[0]).periodsPerWeek;
    for (let i = 0; i < periods; i++) {
      lessons.push({
        id: `${group.id}#${i + 1}`,
        kind: "elective",
        sections: [...group.sections],
        length: 1,
        dayKey: group.id,
        parts: options.map((o, j) => {
          const homeSection = sections.get(group.sections[j % group.sections.length]);
          return { subject: o.subject, faculty: o.faculty, batch: 1, section: group.sections.join("+"), room: homeSection.homeRoom, roomPool: null, needCapacity: 0 };
        }),
      });
    }
  }
  return lessons;
}

// ---------- state ----------
function newState(college, dept, snapshot) {
  const facultyBusy = new Set();
  const roomBusy = new Set();
  for (const [code, slots] of Object.entries(snapshot?.faculty ?? {})) slots.forEach((s) => facultyBusy.add(`${code}|${s}`));
  for (const [room, slots] of Object.entries(snapshot?.rooms ?? {})) slots.forEach((s) => roomBusy.add(`${room}|${s}`));
  return {
    sectionBusy: new Set(), facultyBusy, roomBusy,
    facultyDay: new Map(), sectionSubjectDay: new Set(), samePeriod: new Map(), placed: new Map(), owner: new Map(),
    fixed: fixedSlotSet(college),
  };
}

function facultyIndex(college, dept) {
  return indexBy(allStaff(college, dept), "code");
}

function unavailableSet(faculty) {
  return new Set((faculty?.unavailable ?? []).map((u) => slotKey(u.day, u.period)));
}

function runOk(state, college, faculty, day, newPeriods) {
  const limit = faculty?.maxConsecutive ?? 99;
  const busy = new Set(newPeriods);
  for (const p of college.periods.map((x) => x.n)) {
    if (state.facultyBusy.has(`${faculty.code}|${slotKey(day, p)}`)) busy.add(p);
  }
  let run = 0;
  for (const p of college.periods.map((x) => x.n)) {
    const afterLunch = p === college.lunchAfterPeriod + 1;
    if (afterLunch) run = 0;
    run = busy.has(p) ? run + 1 : 0;
    if (run > limit) return false;
  }
  return true;
}

// Why a lesson can't go at this day and start. Returns null when it fits, plus the rooms picked.
function tryFit(state, ctx, lesson, day, start) {
  const periods = blockPeriods(ctx.college, start, lesson.length);
  if (!periods) return { reason: "runs past the day or across lunch" };
  const slots = periods.map((p) => slotKey(day, p));
  for (const s of slots) {
    if (ctx.fixed.has(s)) return { reason: "fixed college slot" };
  }
  for (const sec of lesson.sections) {
    if (state.sectionSubjectDay.has(`${sec}|${lesson.dayKey}|${day}`)) return { reason: "same subject already that day" };
    if (lesson.kind !== "project" && (state.samePeriod.get(`${sec}|${lesson.dayKey}|${start}`) ?? 0) >= (ctx.rules?.samePeriodMaxDays ?? 99)) return { reason: "same subject at this time on too many days" };
    for (const s of slots) {
      if (state.sectionBusy.has(`${sec}|${s}`)) return { reason: "section busy", blocker: { type: "section", key: `${sec}|${s}` } };
    }
  }
  const usedRooms = new Set();
  const rooms = [];
  for (const part of lesson.parts) {
    for (const who of peopleOf(part)) {
      const fac = ctx.faculty.get(who);
      const unavailable = ctx.unavailable.get(who) ?? new Set();
      for (const s of slots) {
        if (unavailable.has(s)) return { reason: `${who} not available` };
        if (state.facultyBusy.has(`${who}|${s}`)) return { reason: `${who} busy`, blocker: { type: "faculty", key: `${who}|${s}` } };
      }
      const dayCount = state.facultyDay.get(`${who}|${day}`) ?? 0;
      if (dayCount + periods.length > (fac?.maxDay ?? 99)) return { reason: `${who} daily limit` };
      const exempt = lesson.kind === "project";
      if (!exempt && !runOk(state, ctx.college, fac, day, periods)) return { reason: `${who} too many periods in a row` };
    }
    const room = part.room ?? pickRoom(state, ctx, part, slots, usedRooms);
    if (!room) return { reason: "no free lab room" };
    for (const s of slots) {
      if (state.roomBusy.has(`${room}|${s}`)) return { reason: `${room} busy` };
    }
    usedRooms.add(room);
    rooms.push(room);
  }
  return { ok: true, periods, slots, rooms };
}

function pickRoom(state, ctx, part, slots, usedRooms) {
  for (const id of part.roomPool ?? []) {
    const room = ctx.rooms.get(id);
    if (usedRooms.has(id)) continue;
    if ((room?.capacity ?? 0) < part.needCapacity) continue;
    if (slots.every((s) => !state.roomBusy.has(`${id}|${s}`))) return id;
  }
  return null;
}

function place(state, lesson, day, fit) {
  for (const sec of lesson.sections) {
    fit.slots.forEach((s) => { state.sectionBusy.add(`${sec}|${s}`); state.owner.set(`${sec}|${s}`, lesson.id); });
    state.sectionSubjectDay.add(`${sec}|${lesson.dayKey}|${day}`);
    const k = `${sec}|${lesson.dayKey}|${fit.periods[0]}`;
    state.samePeriod.set(k, (state.samePeriod.get(k) ?? 0) + 1);
  }
  lesson.parts.forEach((part, i) => {
    fit.slots.forEach((s) => state.roomBusy.add(`${fit.rooms[i]}|${s}`));
    for (const who of peopleOf(part)) {
      fit.slots.forEach((s) => { state.facultyBusy.add(`${who}|${s}`); state.owner.set(`${who}|${s}`, lesson.id); });
      const k = `${who}|${day}`;
      state.facultyDay.set(k, (state.facultyDay.get(k) ?? 0) + fit.slots.length);
    }
  });
  state.placed.set(lesson.id, { lesson, day, start: fit.periods[0], slots: fit.slots, rooms: fit.rooms });
}

function unplace(state, lessonId) {
  const p = state.placed.get(lessonId);
  if (!p) return;
  for (const sec of p.lesson.sections) {
    p.slots.forEach((s) => { state.sectionBusy.delete(`${sec}|${s}`); state.owner.delete(`${sec}|${s}`); });
    state.sectionSubjectDay.delete(`${sec}|${p.lesson.dayKey}|${p.day}`);
    const k = `${sec}|${p.lesson.dayKey}|${p.start}`;
    state.samePeriod.set(k, (state.samePeriod.get(k) ?? 0) - 1);
  }
  p.lesson.parts.forEach((part, i) => {
    p.slots.forEach((s) => state.roomBusy.delete(`${p.rooms[i]}|${s}`));
    for (const who of peopleOf(part)) {
      p.slots.forEach((s) => { state.facultyBusy.delete(`${who}|${s}`); state.owner.delete(`${who}|${s}`); });
      const k = `${who}|${p.day}`;
      state.facultyDay.set(k, (state.facultyDay.get(k) ?? 0) - p.slots.length);
    }
  });
  state.placed.delete(lessonId);
}

function candidateStarts(ctx, lesson, rand) {
  const out = [];
  for (const day of ctx.college.days) {
    for (const p of ctx.college.periods) out.push({ day, start: p.n });
  }
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function findPlacedAt(state, blocker) {
  const id = state.owner.get(blocker.key);
  return id ? state.placed.get(id) ?? null : null;
}

function placeFirstFit(state, ctx, lesson, rand) {
  for (const c of candidateStarts(ctx, lesson, rand)) {
    const fit = tryFit(state, ctx, lesson, c.day, c.start);
    if (!fit.ok) continue;
    place(state, lesson, c.day, fit);
    return true;
  }
  return false;
}

// One-step repair: move a single lesson that blocks a good slot.
function placeWithRepair(state, ctx, lesson, rand) {
  for (const c of candidateStarts(ctx, lesson, rand)) {
    const fit = tryFit(state, ctx, lesson, c.day, c.start);
    if (!fit.blocker) continue;
    const blocker = findPlacedAt(state, fit.blocker);
    if (!blocker || blocker.lesson.id === lesson.id) continue;
    unplace(state, blocker.lesson.id);
    const again = tryFit(state, ctx, lesson, c.day, c.start);
    if (again.ok) {
      place(state, lesson, c.day, again);
      if (placeFirstFit(state, ctx, blocker.lesson, rand)) return true;
      unplace(state, lesson.id);
    }
    restore(state, ctx, [blocker]);
  }
  return false;
}

// Lessons already placed that share a section or a faculty with this lesson at this day and start.
function conflictsAt(state, ctx, lesson, day, start) {
  const periods = blockPeriods(ctx.college, start, lesson.length);
  if (!periods) return null;
  const slots = new Set(periods.map((p) => slotKey(day, p)));
  const faculties = new Set(lesson.parts.flatMap(peopleOf));
  const hits = [];
  for (const p of state.placed.values()) {
    if (!p.slots.some((s) => slots.has(s))) continue;
    const sameSection = p.lesson.sections.some((sec) => lesson.sections.includes(sec));
    const sameFaculty = p.lesson.parts.some((part) => peopleOf(part).some((who) => faculties.has(who)));
    const sameRoom = p.rooms.some((r) => lesson.parts.some((part) => part.room === r || (part.roomPool ?? []).includes(r)));
    if (sameSection || sameFaculty || sameRoom) hits.push(p);
  }
  return hits;
}

// Put lessons back exactly where they were (same slots, same rooms).
function restore(state, ctx, list) {
  for (const p of list) place(state, p.lesson, p.day, { periods: [p.start], slots: p.slots, rooms: p.rooms });
}

// Last resort: put the lesson where it pushes out the fewest others, and queue those again.
function placeByEviction(state, ctx, lesson, rand, protectedIds) {
  let best = null;
  for (const c of candidateStarts(ctx, lesson, rand)) {
    const hits = conflictsAt(state, ctx, lesson, c.day, c.start);
    if (!hits || hits.length === 0) continue;
    if (hits.some((h) => protectedIds.has(h.lesson.id))) continue;
    if (best && hits.length >= best.hits.length) continue;
    hits.forEach((h) => unplace(state, h.lesson.id));
    const fit = tryFit(state, ctx, lesson, c.day, c.start);
    restore(state, ctx, hits);
    if (fit.ok) best = { day: c.day, start: c.start, hits };
  }
  if (!best) return null;
  best.hits.forEach((h) => unplace(state, h.lesson.id));
  const fit = tryFit(state, ctx, lesson, best.day, best.start);
  place(state, lesson, best.day, fit);
  return best.hits.map((h) => h.lesson);
}

function difficulty(lesson, ctx) {
  const people = lesson.parts.flatMap(peopleOf);
  const shared = people.some((who) => ctx.sharedCodes.has(who)) ? 3 : 0;
  const busiest = Math.max(...people.map((who) => ctx.facultyHours.get(who) ?? 0));
  return people.length * 10 + lesson.sections.length * 10 + lesson.length * 5 + shared + busiest / 2;
}

function reasonsFor(state, ctx, lesson) {
  const counts = {};
  for (const day of ctx.college.days) {
    for (const p of ctx.college.periods) {
      const fit = tryFit(state, ctx, lesson, day, p.n);
      if (fit.ok) continue;
      counts[fit.reason] = (counts[fit.reason] ?? 0) + 1;
    }
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([reason, n]) => `${reason} (${n} slots)`);
}

export function solve(college, input, allocation, options = {}) {
  const dept = prepareDept(input);
  const seed = options.seed ?? [...dept.dept].reduce((n, ch) => n + ch.charCodeAt(0), 0);
  const attempts = options.attempts ?? 2000;
  const timeLimitMs = options.timeLimitMs ?? 6000;
  const ctx = {
    college,
    fixed: fixedSlotSet(college),
    faculty: facultyIndex(college, dept),
    rooms: indexBy([...dept.rooms, ...(college.sharedRooms ?? [])], "id"),
    sharedCodes: new Set((college.sharedFaculty ?? []).map((f) => f.code)),
    unavailable: new Map(),
    rules: dept.rules,
  };
  for (const f of ctx.faculty.values()) ctx.unavailable.set(f.code, unavailableSet(f));
  const lessons = buildLessons(dept, allocation);
  ctx.facultyHours = new Map();
  for (const l of lessons) for (const p of l.parts) for (const who of peopleOf(p)) ctx.facultyHours.set(who, (ctx.facultyHours.get(who) ?? 0) + l.length);
  const started = Date.now();
  let best = null;
  // Squeaky wheel: a lesson that failed goes earlier in every later attempt.
  const boost = new Map();

  for (let attempt = 0; attempt < attempts; attempt++) {
    if (Date.now() - started > timeLimitMs) break;
    const rand = seededRandom(seed * 1000 + attempt);
    const state = newState(college, dept, options.snapshot);
    const score = (l) => difficulty(l, ctx) + (boost.get(l.id) ?? 0) * 40;
    const order = [...lessons].sort((a, b) => score(b) - score(a) + (rand() - 0.5) * Math.min(attempt, 30));
    const failed = [];
    const queue = [...order];
    const recent = new Map();
    let evictions = 0;
    while (queue.length > 0) {
      const lesson = queue.shift();
      if (state.placed.has(lesson.id)) continue;
      if (placeFirstFit(state, ctx, lesson, rand)) continue;
      if (placeWithRepair(state, ctx, lesson, rand)) continue;
      const tries = recent.get(lesson.id) ?? 0;
      const canEvict = evictions < (options.maxEvictions ?? 0) && tries < 6;
      const pushedOut = canEvict ? placeByEviction(state, ctx, lesson, rand, new Set([lesson.id])) : null;
      if (!pushedOut) { failed.push(lesson); continue; }
      recent.set(lesson.id, tries + 1);
      evictions += pushedOut.length;
      queue.push(...pushedOut);
    }
    const missing = lessons.filter((l) => !state.placed.has(l.id));
    failed.length = 0;
    failed.push(...missing);
    for (const l of failed) boost.set(l.id, (boost.get(l.id) ?? 0) + 1);
    if (!best || failed.length < best.failed.length) best = { state, failed, attempt };
    if (failed.length === 0) break;
  }

  const entries = [...best.state.placed.values()].map((p) => ({
    lessonId: p.lesson.id,
    kind: p.lesson.kind,
    sections: p.lesson.sections,
    day: p.day,
    start: p.start,
    length: p.lesson.length,
    parts: p.lesson.parts.map((part, i) => ({ subject: part.subject, faculty: part.faculty, ...(part.support?.length ? { support: part.support } : {}), batch: part.batch, room: p.rooms[i] })),
  }));
  entries.sort((a, b) => college.days.indexOf(a.day) - college.days.indexOf(b.day) || a.start - b.start || a.lessonId.localeCompare(b.lessonId));
  const unplaced = best.failed.map((l) => ({ lessonId: l.id, sections: l.sections, why: reasonsFor(best.state, ctx, l) }));
  return { dept: dept.dept, entries, unplaced, lessonCount: lessons.length, attemptsUsed: best.attempt + 1, ms: Date.now() - started };
}

// ---------- repair after a disruption, moving as little as possible ----------
// event: { faculty?: code, room?: id, day, periods: [n...], note? }
// Keeps every lesson where it is except those the event hits, then re-places those, allowing
// one other lesson to move for each where needed. Reports every move with its reason.
const slotLabel = (day, start, length) => `${day} P${start}${length > 1 ? `-${start + length - 1}` : ""}`;

export function repairTimetable(college, input, allocation, entries, event, options = {}) {
  const dept = prepareDept(input);
  const started = Date.now();
  const budgetMs = options.budgetMs ?? 3000;
  const ctx = {
    college,
    fixed: fixedSlotSet(college),
    faculty: facultyIndex(college, dept),
    rooms: indexBy([...dept.rooms, ...(college.sharedRooms ?? [])], "id"),
    sharedCodes: new Set((college.sharedFaculty ?? []).map((f) => f.code)),
    unavailable: new Map(),
    rules: dept.rules,
  };
  for (const f of ctx.faculty.values()) ctx.unavailable.set(f.code, unavailableSet(f));
  const eventSlots = (event.periods ?? []).map((p) => slotKey(event.day, p));
  const what = event.faculty ? `${event.faculty} not available` : `${event.room} closed`;
  const reason = `${what} ${event.day} P${(event.periods ?? []).join(",")}${event.note ? ` (${event.note})` : ""}`;
  if (event.faculty) {
    if (!ctx.faculty.has(event.faculty)) return { ok: false, reason: `There is no faculty ${event.faculty}.` };
    const set = new Set(ctx.unavailable.get(event.faculty));
    eventSlots.forEach((s) => set.add(s));
    ctx.unavailable.set(event.faculty, set);
  }
  if (event.room && !ctx.rooms.has(event.room)) return { ok: false, reason: `There is no room ${event.room}.` };

  const lessons = indexBy(buildLessons(dept, allocation), "id");
  const state = newState(college, dept, options.snapshot);
  if (event.room) eventSlots.forEach((s) => state.roomBusy.add(`${event.room}|${s}`));
  const before = new Map(entries.map((e) => [e.lessonId, e]));
  const hit = [];
  for (const e of entries) {
    const lesson = lessons.get(e.lessonId);
    if (!lesson) return { ok: false, reason: `The timetable has ${e.lessonId}, which the allocation doesn't. Build it again.` };
    const slots = Array.from({ length: e.length }, (_, i) => slotKey(e.day, e.start + i));
    const touches = slots.some((s) => eventSlots.includes(s)) && (
      (event.faculty && e.parts.some((p) => peopleOf(p).includes(event.faculty))) ||
      (event.room && e.parts.some((p) => p.room === event.room)));
    if (touches) { hit.push(lesson); continue; }
    place(state, lesson, e.day, { periods: [e.start], slots, rooms: e.parts.map((p) => p.room) });
  }

  const unrepaired = [];
  const pushedBy = new Map();
  for (const lesson of hit) {
    let placed = false;
    for (let attempt = 0; attempt < 50 && !placed && Date.now() - started < budgetMs; attempt++) {
      const rand = seededRandom(options.seed ?? 7 + attempt);
      if (placeFirstFit(state, ctx, lesson, rand)) { placed = true; break; }
      const placedBefore = new Set(state.placed.keys());
      if (placeWithRepair(state, ctx, lesson, rand)) {
        placed = true;
        for (const p of state.placed.values()) {
          const old = before.get(p.lesson.id);
          if (p.lesson.id !== lesson.id && placedBefore.has(p.lesson.id) && old && (old.day !== p.day || old.start !== p.start)) pushedBy.set(p.lesson.id, lesson.id);
        }
      }
    }
    if (!placed) unrepaired.push({ lessonId: lesson.id, sections: lesson.sections, why: reasonsFor(state, ctx, lesson) });
  }

  const after = [...state.placed.values()].map((p) => ({
    lessonId: p.lesson.id, kind: p.lesson.kind, sections: p.lesson.sections, day: p.day, start: p.start, length: p.lesson.length,
    parts: p.lesson.parts.map((part, i) => ({ subject: part.subject, faculty: part.faculty, ...(part.support?.length ? { support: part.support } : {}), batch: part.batch, room: p.rooms[i] })),
  }));
  after.sort((a, b) => college.days.indexOf(a.day) - college.days.indexOf(b.day) || a.start - b.start || a.lessonId.localeCompare(b.lessonId));
  const moved = [];
  for (const e of after) {
    const old = before.get(e.lessonId);
    const roomsChanged = old && old.parts.some((p, i) => p.room !== e.parts[i]?.room);
    if (old && old.day === e.day && old.start === e.start && !roomsChanged) continue;
    moved.push({
      lessonId: e.lessonId, sections: e.sections,
      from: slotLabel(old.day, old.start, old.length), to: slotLabel(e.day, e.start, e.length),
      ...(roomsChanged ? { rooms: `${old.parts.map((p) => p.room).join("+")} -> ${e.parts.map((p) => p.room).join("+")}` } : {}),
      reason: pushedBy.has(e.lessonId) ? `moved to make room for ${pushedBy.get(e.lessonId)} (${reason})` : reason,
    });
  }
  return { ok: unrepaired.length === 0, event, reason, entries: after, displacedCount: moved.length, moved, unrepaired, unchanged: entries.length - moved.length - unrepaired.length, ms: Date.now() - started };
}
