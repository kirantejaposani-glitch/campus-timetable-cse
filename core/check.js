// Checks a timetable against every hard rule, separately from the solver.
// Nothing can be approved while this returns any violation.
import { slotKey, blockPeriods, fixedSlotSet, indexBy, prepareDept, peopleOf, allStaff } from "./model.js";

function expand(entries) {
  const out = [];
  for (const e of entries) {
    for (let i = 0; i < e.length; i++) {
      const period = e.start + i;
      for (const part of e.parts) out.push({ entry: e, part, who: part.faculty, role: "teach", period, slot: slotKey(e.day, period) });
    }
  }
  return out;
}

// One cell per person per period: the teacher and each second faculty.
function personCells(entries) {
  const out = [];
  for (const e of entries) {
    for (let i = 0; i < e.length; i++) {
      const period = e.start + i;
      for (const part of e.parts) {
        peopleOf(part).forEach((who, k) => out.push({ entry: e, part, who, role: k === 0 ? "teach" : "support", period, slot: slotKey(e.day, period) }));
      }
    }
  }
  return out;
}

function clashes(cells, keyOf, rule, describe) {
  const seen = new Map();
  const out = [];
  for (const c of cells) {
    const key = keyOf(c);
    if (key === null) continue;
    const prev = seen.get(key);
    if (!prev) { seen.set(key, c); continue; }
    if (prev.entry === c.entry && rule !== "room clash") continue;
    if (prev.entry === c.entry && prev.part.room !== c.part.room) continue;
    out.push({ rule, detail: describe(c, prev) });
  }
  return out;
}

function sectionCells(entries) {
  const out = [];
  for (const e of entries) {
    for (let i = 0; i < e.length; i++) {
      for (const sec of e.sections) out.push({ entry: e, section: sec, slot: slotKey(e.day, e.start + i) });
    }
  }
  return out;
}

export function checkTimetable(college, input, allocation, entries, options = {}) {
  const dept = prepareDept(input);
  const v = [];
  const subjects = indexBy(dept.subjects, "code");
  const faculty = indexBy(allStaff(college, dept), "code");
  const rooms = indexBy([...dept.rooms, ...(college.sharedRooms ?? [])], "id");
  const fixed = fixedSlotSet(college);
  const cells = expand(entries);
  const people = personCells(entries);

  // Section, faculty and room clashes (including busy slots from other departments).
  const secCells = sectionCells(entries);
  const secSeen = new Map();
  for (const c of secCells) {
    const key = `${c.section}|${c.slot}`;
    if (!secSeen.has(key)) { secSeen.set(key, c); continue; }
    v.push({ rule: "section clash", detail: `${c.section} has two lessons at ${c.slot}` });
  }
  const facSeen = new Map();
  for (const c of people) {
    const key = `${c.who}|${c.slot}`;
    if (!facSeen.has(key)) { facSeen.set(key, c); continue; }
    v.push({ rule: "faculty clash", detail: `${c.who} is in two places at ${c.slot}` });
  }
  v.push(...clashes(cells, (c) => `${c.part.room}|${c.slot}`, "room clash", (c) => `${c.part.room} holds two classes at ${c.slot}`));
  const busyF = options.snapshot?.faculty ?? {};
  const busyR = options.snapshot?.rooms ?? {};
  for (const c of people) {
    if ((busyF[c.who] ?? []).includes(c.slot)) v.push({ rule: "shared faculty taken", detail: `${c.who} is already booked by another department at ${c.slot}` });
  }
  for (const c of cells) {
    if ((busyR[c.part.room] ?? []).includes(c.slot)) v.push({ rule: "shared room taken", detail: `${c.part.room} is already booked by another department at ${c.slot}` });
  }

  // Blocks, lunch, fixed slots, rooms, availability.
  for (const e of entries) {
    if (!blockPeriods(college, e.start, e.length)) v.push({ rule: "block across lunch or day end", detail: `${e.lessonId} on ${e.day} from period ${e.start}` });
    for (let i = 0; i < e.length; i++) {
      const s = slotKey(e.day, e.start + i);
      if (fixed.has(s)) v.push({ rule: "fixed slot used", detail: `${e.lessonId} at ${s}` });
    }
    for (const part of e.parts) {
      const subject = subjects.get(part.subject);
      const room = rooms.get(part.room);
      if (subject?.roomPool && !subject.roomPool.includes(part.room)) v.push({ rule: "wrong room", detail: `${part.subject} must be in ${subject.roomPool.join(" or ")}, not ${part.room}` });
      if (!room) v.push({ rule: "unknown room", detail: `${part.room} for ${part.subject}` });
      for (const who of peopleOf(part)) {
        const unavailable = new Set((faculty.get(who)?.unavailable ?? []).map((u) => slotKey(u.day, u.period)));
        for (let i = 0; i < e.length; i++) {
          const s = slotKey(e.day, e.start + i);
          if (unavailable.has(s)) v.push({ rule: "faculty unavailable", detail: `${who} can't take ${s}` });
        }
      }
      if ((part.support ?? []).includes(part.faculty)) v.push({ rule: "second faculty", detail: `${part.faculty} is both teacher and second faculty for ${part.subject} in ${e.sections.join("+")}` });
      const needSupport = subject?.supportInRoom ? subject.support : 0;
      if (part.batch === 1 && (part.support ?? []).length !== needSupport) v.push({ rule: "second faculty", detail: `${part.subject} in ${e.sections.join("+")} on ${e.day} has ${(part.support ?? []).length} of ${needSupport} second faculty` });
    }
  }

  // Faculty limits: week (projects count by their workload weight), day, in a row (projects exempt).
  const perDay = new Map();
  const perWeek = new Map();
  const perTotal = new Map();
  const runDay = new Map();
  for (const c of people) {
    const d = `${c.who}|${c.entry.day}`;
    if (!perDay.has(d)) perDay.set(d, new Set());
    perDay.get(d).add(c.period);
    if (c.entry.kind !== "project") {
      if (!runDay.has(d)) runDay.set(d, new Set());
      runDay.get(d).add(c.period);
    }
    const subject = subjects.get(c.part.subject);
    const weight = (subject?.loadPeriods ?? subject?.periodsPerWeek ?? 1) / (subject?.periodsPerWeek || 1);
    if (c.role === "teach") perWeek.set(c.who, (perWeek.get(c.who) ?? 0) + weight);
    perTotal.set(c.who, (perTotal.get(c.who) ?? 0) + weight);
  }
  for (const [code, load] of perWeek) {
    const f = faculty.get(code);
    const rounded = Math.round(load * 100) / 100;
    if (rounded > (f?.maxWeek ?? 99)) v.push({ rule: "weekly limit", detail: `${code} teaches ${rounded} periods, limit ${f.maxWeek}` });
  }
  for (const [code, load] of perTotal) {
    const f = faculty.get(code);
    const rounded = Math.round(load * 100) / 100;
    if (rounded > (f?.maxTotal ?? 99)) v.push({ rule: "weekly total", detail: `${code} has ${rounded} periods with shared duties, limit ${f.maxTotal}` });
  }
  for (const [key, periods] of perDay) {
    const [code, day] = key.split("|");
    const f = faculty.get(code);
    if (periods.size > (f?.maxDay ?? 99)) v.push({ rule: "daily limit", detail: `${code} has ${periods.size} periods on ${day}, limit ${f.maxDay}` });
  }
  for (const [key, periods] of runDay) {
    const [code, day] = key.split("|");
    const f = faculty.get(code);
    let run = 0;
    for (const p of college.periods.map((x) => x.n)) {
      if (p === college.lunchAfterPeriod + 1) run = 0;
      run = periods.has(p) ? run + 1 : 0;
      if (run > (f?.maxConsecutive ?? 99)) { v.push({ rule: "too many in a row", detail: `${code} on ${day} has ${run} periods in a row` }); break; }
    }
  }

  // One subject per section per faculty.
  const taught = new Map();
  for (const e of entries) {
    for (const part of e.parts) {
      for (const sec of e.sections) {
        const k = `${part.faculty}|${sec}`;
        if (!taught.has(k)) taught.set(k, new Set());
        taught.get(k).add(subjects.get(part.subject)?.family ?? part.subject);
      }
    }
  }
  for (const [k, set] of taught) {
    if (set.size > 1) v.push({ rule: "one subject per section", detail: `${k.replace("|", " teaches more than one subject in ")}: ${[...set].join(", ")}` });
  }

  // Same subject at most once a day in a section.
  const subjDay = new Map();
  for (const e of entries) {
    const key = e.kind === "elective" ? e.lessonId.split("#")[0] : e.parts[0].subject;
    for (const sec of e.sections) {
      const k = `${sec}|${key}|${e.day}`;
      subjDay.set(k, (subjDay.get(k) ?? 0) + 1);
      if (subjDay.get(k) === 2) v.push({ rule: "same subject twice a day", detail: `${sec} has ${key} twice on ${e.day}` });
    }
  }

  // Rule book: a subject at the same time on too many days (projects exempt: they are long
  // blocks, not class periods); a lab repeating in the week.
  const rules = dept.rules ?? {};
  const samePeriod = new Map();
  const labSessions = new Map();
  for (const e of entries) {
    const key = e.kind === "elective" ? e.lessonId.split("#")[0] : e.parts[0].subject;
    for (const sec of e.sections) {
      const k = `${sec}|${key}|${e.start}`;
      samePeriod.set(k, (samePeriod.get(k) ?? 0) + 1);
      if (e.kind !== "project" && samePeriod.get(k) === (rules.samePeriodMaxDays ?? 99) + 1) v.push({ rule: "same time too many days", detail: `${sec} has ${key} at period ${e.start} on more than ${rules.samePeriodMaxDays} days` });
      if (e.kind !== "lab") continue;
      const l = `${sec}|${key}`;
      labSessions.set(l, (labSessions.get(l) ?? 0) + 1);
      if (labSessions.get(l) === (rules.labSessionsPerWeek ?? 99) + 1) v.push({ rule: "lab repeats in the week", detail: `${sec} has ${key} more than ${rules.labSessionsPerWeek} time(s) a week` });
    }
  }

  // Every subject gets its periods, every batch gets a teacher.
  for (const section of dept.sections) {
    for (const subject of dept.subjects.filter((s) => s.sem === section.sem && !s.electiveGroup)) {
      const mine = entries.filter((e) => e.sections.includes(section.id) && e.parts.some((p) => p.subject === subject.code));
      const periods = mine.reduce((n, e) => n + e.length, 0);
      if (periods !== subject.periodsPerWeek) v.push({ rule: "periods per week", detail: `${section.id} ${subject.name} has ${periods} of ${subject.periodsPerWeek} periods` });
      for (const e of mine) {
        const batches = new Set(e.parts.filter((p) => p.subject === subject.code).map((p) => p.batch));
        if (batches.size !== subject.batches) v.push({ rule: "lab batches", detail: `${section.id} ${subject.code} has ${batches.size} of ${subject.batches} batches on ${e.day}` });
      }
    }
  }
  for (const group of dept.electiveGroups ?? []) {
    const periods = entries.filter((e) => e.lessonId.startsWith(`${group.id}#`)).reduce((n, e) => n + e.length, 0);
    const need = subjects.get(group.options[0]).periodsPerWeek;
    if (periods !== need) v.push({ rule: "periods per week", detail: `${group.id} has ${periods} of ${need} periods` });
  }

  return v;
}
