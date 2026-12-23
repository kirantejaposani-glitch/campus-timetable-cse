// Turns faculty subject choices into "who teaches which subject in which section".
// Hard rule: a faculty takes only one subject in a section. A lab and its theory count as one
// subject, so the faculty who teaches a theory in a section normally takes its lab there too.
// Another subject in another section is fine.
// Two kinds of load:
//   teaching: the faculty's own subjects, up to maxWeek (about 18 a week);
//   shared duty: second faculty on a lab, project co-guide; teaching plus shared up to maxTotal (25).
import { seniority, indexBy, prepareDept, subjectResolver } from "./model.js";

// Every piece of teaching the department must staff.
export function demandUnits(input) {
  const dept = prepareDept(input);
  const units = [];
  const ownSubjects = dept.subjects.filter((s) => s.taughtBy === dept.dept && !s.electiveGroup);
  for (const section of dept.sections) {
    for (const subject of ownSubjects.filter((s) => s.sem === section.sem)) {
      for (let batch = 1; batch <= subject.batches; batch++) {
        units.push({ subject: subject.code, family: subject.family, paired: subject.family !== subject.code, sections: [section.id], batch, periods: subject.loadPeriods ?? subject.periodsPerWeek, physical: subject.periodsPerWeek });
      }
    }
  }
  const subjects = indexBy(dept.subjects, "code");
  for (const group of dept.electiveGroups ?? []) {
    for (const option of group.options) {
      const opt = subjects.get(option);
      units.push({ subject: option, family: opt.family, paired: false, sections: [...group.sections], batch: 1, periods: opt.loadPeriods ?? opt.periodsPerWeek, physical: opt.periodsPerWeek, electiveGroup: group.id });
    }
  }
  return units;
}

// A theory and its labs in one section form one bundle, given to one faculty.
function bundle(units) {
  const out = [];
  const byKey = new Map();
  for (const u of units.filter((x) => !x.paired)) {
    const b = { ...u, parts: [u] };
    out.push(b);
    if (!u.electiveGroup) byKey.set(`${u.subject}|${u.sections[0]}`, b);
  }
  for (const u of units.filter((x) => x.paired)) {
    const b = byKey.get(`${u.family}|${u.sections[0]}`);
    if (!b) { out.push({ ...u, parts: [u] }); continue; }
    b.parts.push(u);
    b.periods += u.periods;
    b.physical += u.physical ?? u.periods;
  }
  return out;
}

// The shared duties: a second faculty for each lab or project that asks for one.
export function supportUnits(input) {
  const dept = prepareDept(input);
  const units = [];
  const withSupport = dept.subjects.filter((s) => s.taughtBy === dept.dept && !s.electiveGroup && s.support > 0);
  for (const section of dept.sections) {
    for (const subject of withSupport.filter((s) => s.sem === section.sem)) {
      for (let k = 1; k <= subject.support; k++) {
        units.push({ subject: subject.code, family: subject.family, sections: [section.id], batch: 1, role: "support", inRoom: subject.supportInRoom, periods: subject.loadPeriods ?? subject.periodsPerWeek, physical: subject.supportInRoom ? subject.periodsPerWeek : 0 });
      }
    }
  }
  return units;
}

function prefRank(choicesByFaculty, facultyCode, subject) {
  const prefs = choicesByFaculty.get(facultyCode)?.prefs ?? [];
  const rank = prefs.indexOf(subject);
  return rank === -1 ? null : rank + 1;
}

const get = (map, key) => map.get(key) ?? 0;
const total = (state, code) => get(state.load, code) + get(state.support, code);

// Physical periods must fit in the faculty's week (daily limit times working days).
function hasTime(state, faculty, unit) {
  if (total(state, faculty.code) + unit.periods > faculty.maxTotal) return false;
  return get(state.physical, faculty.code) + (unit.physical ?? unit.periods) <= faculty.maxDay * state.days;
}

function familyFree(state, faculty, unit) {
  const taught = state.families.get(faculty.code) ?? new Map();
  return unit.sections.every((s) => !taught.has(s) || taught.get(s) === unit.family);
}

function isEligible(state, faculty, unit) {
  if (get(state.load, faculty.code) + unit.periods > faculty.maxWeek) return false;
  if (!hasTime(state, faculty, unit)) return false;
  return familyFree(state, faculty, unit);
}

function record(state, faculty, unit) {
  const bucket = unit.role === "support" ? state.support : state.load;
  bucket.set(faculty.code, get(bucket, faculty.code) + unit.periods);
  state.physical.set(faculty.code, get(state.physical, faculty.code) + (unit.physical ?? unit.periods));
  if (unit.role === "support") return;
  const taught = state.families.get(faculty.code) ?? new Map();
  for (const s of unit.sections) taught.set(s, unit.family);
  state.families.set(faculty.code, taught);
}

// Balance first: anyone below the department's average teaching load goes ahead of anyone above it.
// Then the faculty's own choice (1st, 2nd, 3rd), then the lighter load, then seniority.
function byBalanceThenChoice(state, choices, unit) {
  return (a, b) => {
    const overA = get(state.load, a.code) >= state.target ? 1 : 0;
    const overB = get(state.load, b.code) >= state.target ? 1 : 0;
    if (overA !== overB) return overA - overB;
    const ra = prefRank(choices, a.code, unit.subject) ?? prefRank(choices, a.code, unit.family) ?? 99;
    const rb = prefRank(choices, b.code, unit.subject) ?? prefRank(choices, b.code, unit.family) ?? 99;
    if (ra !== rb) return ra - rb;
    const la = get(state.load, a.code);
    const lb = get(state.load, b.code);
    if (la !== lb) return la - lb;
    const sa = seniority(a);
    const sb = seniority(b);
    if (sa !== sb) return sa - sb;
    return a.code.localeCompare(b.code);
  };
}

// Pass 1: every faculty gets one subject, their highest choice still open (theory before its lab).
function firstSubjectEach(dept, units, state, choices, taken, assignments) {
  const order = [...dept.faculty].sort((a, b) => seniority(a) - seniority(b) || a.code.localeCompare(b.code));
  for (const f of order) {
    const prefs = choices.get(f.code)?.prefs ?? [];
    const open = units.filter((u, i) => !taken.has(i) && isEligible(state, f, u));
    const chosen = prefs.map((p) => open.find((u) => u.parts.some((x) => x.subject === p))).find(Boolean) ?? null;
    // Nobody is left without a subject: with none of their choices open, the least-chosen open one (HOD reviews it).
    const pick = chosen ?? open[0] ?? null;
    if (!pick) continue;
    taken.add(units.indexOf(pick));
    give(state, choices, assignments, f, pick);
  }
}

// Record a bundle for one faculty, one assignment per subject in it.
function give(state, choices, assignments, faculty, unit) {
  record(state, faculty, unit);
  for (const part of unit.parts) {
    const rank = prefRank(choices, faculty.code, part.subject) ?? prefRank(choices, faculty.code, part.family);
    const { parts, ...rest } = part;
    assignments.push({ ...rest, faculty: faculty.code, chosen: rank !== null, prefRank: rank, source: "department" });
  }
}

// Second faculty: lightest total load first, never the lab's own teacher.
function pickSupport(dept, state, choices, assignments, unit) {
  const lead = assignments.find((a) => a.subject === unit.subject && a.sections[0] === unit.sections[0] && a.role !== "support")?.faculty;
  const already = new Set(assignments.filter((a) => a.role === "support" && a.subject === unit.subject && a.sections[0] === unit.sections[0]).map((a) => a.faculty));
  const eligible = dept.faculty.filter((f) => f.code !== lead && !already.has(f.code) && hasTime(state, f, unit));
  eligible.sort((a, b) => total(state, a.code) - total(state, b.code)
    || (prefRank(choices, a.code, unit.family) ?? 99) - (prefRank(choices, b.code, unit.family) ?? 99)
    || a.code.localeCompare(b.code));
  return eligible[0] ?? null;
}

const round = (n) => Math.round(n * 10) / 10;
function spread(values) {
  if (!values.length) return { average: 0, min: 0, max: 0 };
  return { average: round(values.reduce((n, v) => n + v, 0) / values.length), min: Math.min(...values), max: Math.max(...values) };
}

export function allocate(input, college) {
  const dept = prepareDept(input);
  const choices = indexBy(dept.choices ?? [], "faculty");
  const state = { load: new Map(), support: new Map(), physical: new Map(), families: new Map(), days: college?.days?.length ?? 6 };
  const units = bundle(demandUnits(dept));
  const choosers = (subject) => dept.faculty.filter((f) => prefRank(choices, f.code, subject) !== null).length;
  // The least-chosen first, then the biggest.
  units.sort((a, b) => choosers(a.subject) - choosers(b.subject) || b.periods - a.periods || a.subject.localeCompare(b.subject));

  const totalLoad = units.reduce((n, u) => n + u.periods, 0);
  state.target = dept.faculty.length ? totalLoad / dept.faculty.length : 0;
  const assignments = [];
  const unassigned = [];
  const taken = new Set();
  firstSubjectEach(dept, units, state, choices, taken, assignments);
  units.forEach((unit, index) => {
    if (taken.has(index)) return;
    const eligible = dept.faculty.filter((f) => isEligible(state, f, unit));
    eligible.sort(byBalanceThenChoice(state, choices, unit));
    const pick = eligible[0];
    if (!pick) {
      for (const part of unit.parts) {
        const { parts, ...rest } = part;
        unassigned.push({ ...rest, reason: "No faculty has room in their weekly teaching load without taking two subjects in one of these sections." });
      }
      return;
    }
    give(state, choices, assignments, pick, unit);
  });

  // Shared duties, after all teaching is placed.
  const support = supportUnits(dept);
  for (const unit of support) {
    const pick = pickSupport(dept, state, choices, assignments, unit);
    if (!pick) {
      unassigned.push({ ...unit, reason: "No faculty has room for this shared duty within their weekly total." });
      continue;
    }
    record(state, pick, unit);
    assignments.push({ ...unit, faculty: pick.code, chosen: true, prefRank: null, source: "department" });
  }

  const sectionIds = new Set(dept.sections.map((s) => s.id));
  const shared = (college?.sharedAssignments ?? []).filter((a) => sectionIds.has(a.section));
  const resolve = subjectResolver(dept.subjects);
  for (const a of shared) {
    const code = resolve(a.subject);
    const subject = dept.subjects.find((s) => s.code === code);
    if (!subject) { unassigned.push({ subject: a.subject, sections: [a.section], batch: a.batch ?? 1, reason: "The college assigned a subject this department doesn't list." }); continue; }
    assignments.push({ subject: code, family: subject.family, sections: [a.section], batch: a.batch ?? 1, periods: subject?.loadPeriods ?? subject?.periodsPerWeek ?? 0, faculty: a.faculty, chosen: true, prefRank: null, source: "college" });
  }
  // Common subjects staffed by another department, from its staff reply.
  for (const a of (dept.externalAssignments ?? []).filter((x) => sectionIds.has(x.section))) {
    const code = resolve(a.subject);
    const subject = dept.subjects.find((s) => s.code === code);
    if (!subject) { unassigned.push({ subject: a.subject, sections: [a.section], batch: 1, reason: "A staff reply names a subject this department doesn't list." }); continue; }
    assignments.push({ subject: code, family: subject.family, sections: [a.section], batch: 1, periods: subject.loadPeriods ?? subject.periodsPerWeek, faculty: a.faculty, chosen: true, prefRank: null, source: "reply", requestId: a.requestId, fromDept: a.fromDept });
  }

  const loads = Object.fromEntries(dept.faculty.map((f) => [f.code, get(state.load, f.code)]));
  const supportLoads = Object.fromEntries(dept.faculty.map((f) => [f.code, get(state.support, f.code)]));
  const totals = Object.fromEntries(dept.faculty.map((f) => [f.code, total(state, f.code)]));
  const sectionsPerFaculty = Object.fromEntries(dept.faculty.map((f) => [f.code, (state.families.get(f.code) ?? new Map()).size]));
  const notChosen = assignments.filter((a) => !a.chosen);
  const withSubject = new Set(assignments.filter((a) => a.source === "department" && a.role !== "support").map((a) => a.faculty));
  const withoutSubject = dept.faculty.filter((f) => !withSubject.has(f.code)).map((f) => f.code);
  const supportTotal = support.reduce((n, u) => n + u.periods, 0);
  const capacity = dept.faculty.reduce((n, f) => n + f.maxWeek, 0);
  const balance = {
    totalLoad, ...spread(Object.values(loads)),
    supportLoad: supportTotal,
    withShared: { totalLoad: totalLoad + supportTotal, ...spread(Object.values(totals)) },
    sections: spread(Object.values(sectionsPerFaculty)),
    teachingCapacity: capacity,
  };
  // Shortage report: anyone below the rule book's minimum. The rule is never quietly relaxed.
  const counted = dept.rules?.dutiesCount === false ? loads : totals;
  const shortage = dept.faculty.filter((f) => counted[f.code] < f.minWeek).map((f) => ({ faculty: f.code, periods: counted[f.code], minimum: f.minWeek, short: f.minWeek - counted[f.code] }));
  const needed = dept.faculty.reduce((n, f) => n + f.minWeek, 0);
  balance.minimumNeeded = needed;
  balance.counts = dept.rules?.dutiesCount === false ? "teaching only" : "teaching and shared duties";
  return { dept: dept.dept, assignments, unassigned, loads, supportLoads, totals, sectionsPerFaculty, notChosen: notChosen.length, withoutSubject, balance, shortage };
}
