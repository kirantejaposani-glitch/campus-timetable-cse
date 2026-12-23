// Turns department data and timetables into Excel sheets.
import { writeXlsx } from "./xlsx.js";
import { rulesSheet } from "./rules.js";
import { prepareDept } from "./model.js";

// The upload template, filled with a department's data (used for the sample sheets too).
function pairedLabel(dept, s) {
  if (!s.family || s.family === s.code) return "";
  const t = dept.subjects.find((x) => x.code === s.family);
  return t?.codeGiven ? t.printedCode ?? t.code : t?.name ?? "";
}

export function templateSheets(input, options = {}) {
  const dept = prepareDept(input);
  const named = (s) => (s.codeGiven ? s.printedCode ?? s.code : "");
  return [
    { name: "Sections", rows: [["Section", "Semester", "Students", "Home room"], ...dept.sections.map((s) => [s.id, s.sem, s.size, s.homeRoom])] },
    { name: "Subjects", rows: [["Subject code", "Subject name", "Semester", "Type", "Periods per week", "Periods in a row", "Batches", "Elective group", "Taught by", "Lab rooms", "Workload periods", "Second faculty", "Paired theory"],
      ...dept.subjects.map((s) => [named(s), s.name, s.sem, s.kind === "theory" && s.electiveGroup ? "Elective" : s.kind === "lab" ? "Lab" : s.kind === "project" ? "Project" : "Theory",
        s.periodsPerWeek, s.block, s.batches, s.electiveGroup ?? "", s.taughtBy, (s.roomPool ?? []).join(", "), s.loadPeriods ?? "", s.support || "", pairedLabel(dept, s)])] },
    { name: "Faculty", rows: [["Faculty code", "Designation", "Max teaching per week", "Max total per week", "Max per day", "Max in a row", "Not available", "Remarks"],
      ...dept.faculty.map((f) => [f.code, f.designation, f.maxWeek, f.maxTotal, f.maxDay, f.maxConsecutive, (f.unavailable ?? []).map((u) => `${u.day} ${u.period}`).join(", "), (options.remarks ?? {})[f.code] ?? ""])] },
    { name: "Choices", rows: [["Faculty code", "Choice 1", "Choice 2", "Choice 3"], ...dept.choices.map((c) => [c.faculty, ...c.prefs.map((p) => {
      const s = dept.subjects.find((x) => x.code === p);
      return s?.codeGiven ? s.printedCode ?? s.code : s?.name ?? p;
    })])] },
    { name: "Rooms", rows: [["Room", "Type", "Capacity"], ...dept.rooms.map((r) => [r.id, r.type === "lab" ? "Lab" : "Classroom", r.capacity])] },
    rulesSheet(dept.rules),
    ...(dept.offers?.length ? [{ name: "Offers", rows: [["Subject", "Window", "Sections"], ...dept.offers.map((o) => [o.subject, o.window, o.sections])] }] : []),
  ];
}

function gridRows(college, entries, keep, label) {
  const rows = [["Day", ...college.periods.map((p) => `P${p.n} ${p.start}-${p.end}`)]];
  const fixed = new Map();
  for (const f of college.fixedSlots ?? []) for (const p of f.periods) fixed.set(`${f.day}-${p}`, f.label);
  for (const day of college.days) {
    rows.push([day, ...college.periods.map((p) => {
      const hits = entries.filter((e) => e.day === day && p.n >= e.start && p.n < e.start + e.length && keep(e));
      if (hits.length === 0) return fixed.get(`${day}-${p.n}`) ?? "";
      return hits.map(label).join(" | ");
    })]);
  }
  return rows;
}

export function timetableSheets(college, input, entries, info = {}) {
  const dept = prepareDept(input);
  const names = new Map(dept.subjects.map((s) => [s.code, s.codeGiven ? `${s.printedCode ?? s.code} ${s.name}` : s.name]));
  const readMe = [
    ["Timetable", `${dept.name} (${dept.dept})`],
    ["Approved by", info.approvedBy ?? "Not approved yet"],
    ["Approved at", info.approvedAt ?? ""],
    ["Fingerprint (SHA-256)", info.timetableHash ?? ""],
    ["Note", "Built by plain code from the department's own Excel sheets. Every hard rule was checked before approval."],
  ];
  const sheets = [{ name: "Read me", rows: readMe }];
  for (const section of dept.sections) {
    sheets.push({ name: section.id, rows: gridRows(college, entries, (e) => e.sections.includes(section.id), (e) => e.parts.map((p) => `${names.get(p.subject) ?? p.subject}${e.kind === "lab" && e.parts.length > 1 ? ` B${p.batch}` : ""} (${[p.faculty, ...(p.support ?? [])].join(" + ")}, ${p.room})`).join(" / ")) });
  }
  const facultyRows = [["Faculty", "Periods", ...college.days]];
  for (const f of dept.faculty) {
    const mine = entries.filter((e) => e.parts.some((p) => p.faculty === f.code || (p.support ?? []).includes(f.code)));
    const periods = mine.reduce((n, e) => n + e.length, 0);
    const second = (e) => (e.parts.some((p) => p.faculty === f.code) ? "" : " (second faculty)");
    facultyRows.push([f.code, periods, ...college.days.map((d) => mine.filter((e) => e.day === d).map((e) => `P${e.start}${e.length > 1 ? `-${e.start + e.length - 1}` : ""} ${e.sections.join("+")}${second(e)}`).join(", "))]);
  }
  sheets.push({ name: "Faculty", rows: facultyRows });
  if (info.allocation || info.changeLog) sheets.push({ name: "Audit and changes", rows: auditRows(college, dept, entries, info) });
  return sheets;
}

// Longest run of periods in a row on any day (lunch breaks a run).
function longestRun(college, mine, code) {
  let best = 0;
  for (const day of college.days) {
    const busy = new Set();
    for (const e of mine.filter((x) => x.day === day && x.kind !== "project")) for (let i = 0; i < e.length; i++) busy.add(e.start + i);
    let run = 0;
    for (const p of college.periods.map((x) => x.n)) {
      if (p === college.lunchAfterPeriod + 1) run = 0;
      run = busy.has(p) ? run + 1 : 0;
      best = Math.max(best, run);
    }
  }
  return best;
}

// One sheet for audits: each faculty's weekly workload, then every change made after the build.
function auditRows(college, dept, entries, info) {
  const a = info.allocation;
  const rows = [["Workload per faculty (periods a week)"], ["Faculty", "Theory", "Lab", "Project", "Teaching", "Shared duties", "Total", "Limit (teaching / total)", "Most in a row"]];
  for (const f of dept.faculty) {
    const mine = entries.filter((e) => e.parts.some((p) => p.faculty === f.code));
    const sum = (kind) => mine.filter((e) => (kind === "theory" ? e.kind === "theory" || e.kind === "elective" : e.kind === kind)).reduce((n, e) => n + e.length, 0);
    const present = entries.filter((e) => e.parts.some((p) => p.faculty === f.code || (p.support ?? []).includes(f.code)));
    rows.push([f.code, sum("theory"), sum("lab"), sum("project"), a?.loads?.[f.code] ?? "", a?.supportLoads?.[f.code] ?? "", a?.totals?.[f.code] ?? "", `${f.maxWeek} / ${f.maxTotal ?? ""}`, `${longestRun(college, present, f.code)} (limit ${f.maxConsecutive})`]);
  }
  rows.push([], ["Changes after the timetable was built"], ["When", "Event", "Lesson", "Sections", "From", "To", "Reason", "Fingerprint before", "Fingerprint after"]);
  const log = info.changeLog ?? [];
  if (!log.length) rows.push(["None"]);
  for (const change of log) {
    if (!change.moved.length) rows.push([change.at, change.event, "", "", "", "", "No lesson had to move", change.before, change.after]);
    for (const m of change.moved) rows.push([change.at, change.event, m.lessonId, m.sections.join("+"), m.from + (m.rooms ? ` (${m.rooms.split(" -> ")[0]})` : ""), m.to + (m.rooms ? ` (${m.rooms.split(" -> ")[1]})` : ""), m.reason, change.before, change.after]);
  }
  return rows;
}

export function timetableXlsx(college, dept, entries, info) {
  return writeXlsx(timetableSheets(college, dept, entries, info));
}
