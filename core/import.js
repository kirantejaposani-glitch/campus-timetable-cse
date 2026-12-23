import { readRules } from "./rules.js";
import { readOptions } from "./options.js";
// Reads the HOD's Excel sheets into department data. No typing, no guessing.
// Subject codes are optional. Remarks are kept as plain text and never change a rule.

const ALIASES = {
  sections: {
    id: ["section", "section id", "class", "class section"],
    sem: ["semester", "sem"],
    size: ["students", "strength", "size", "no of students", "student count"],
    homeRoom: ["home room", "classroom", "class room", "room"],
  },
  subjects: {
    code: ["code", "subject code", "course code", "paper code"],
    name: ["subject", "subject name", "name", "course", "course name", "title", "course title"],
    sem: ["semester", "sem"],
    kind: ["type", "kind", "theory lab", "category", "theory or lab"],
    periodsPerWeek: ["periods per week", "periods", "hours", "hours per week", "contact hours", "periods week"],
    block: ["periods in a row", "block", "continuous periods", "consecutive periods", "lab periods in a row"],
    batches: ["batches", "no of batches", "number of batches"],
    electiveGroup: ["elective group", "elective", "group"],
    taughtBy: ["taught by", "department", "dept", "owning department", "teaching department", "owner"],
    roomPool: ["lab rooms", "labs", "lab room", "rooms"],
    loadPeriods: ["workload periods", "workload", "load periods", "load"],
    pairWith: ["paired theory", "theory for this lab", "lab of", "theory of lab"],
    support: ["second faculty", "co faculty", "assistant faculty", "support faculty", "co guide"],
  },
  faculty: {
    code: ["faculty code", "code", "faculty", "id", "staff code", "faculty id", "name", "faculty name"],
    designation: ["designation", "post", "cadre"],
    maxWeek: ["max teaching per week", "max teaching", "max per week", "max periods per week", "weekly limit", "max week", "periods per week"],
    maxTotal: ["max total per week", "max total", "max with duties", "total limit", "max with shared duties"],
    maxDay: ["max per day", "max periods per day", "daily limit", "max day"],
    maxConsecutive: ["max in a row", "max consecutive", "consecutive", "periods in a row"],
    unavailable: ["not available", "unavailable", "cant take", "blocked slots", "not free"],
    remarks: ["remarks", "notes", "comments", "remark"],
  },
  choices: {
    faculty: ["faculty code", "faculty", "code", "name", "faculty name"],
    choice1: ["choice 1", "1st choice", "first choice", "preference 1", "choice1", "1st"],
    choice2: ["choice 2", "2nd choice", "second choice", "preference 2", "choice2", "2nd"],
    choice3: ["choice 3", "3rd choice", "third choice", "preference 3", "choice3", "3rd"],
  },
  rooms: {
    id: ["room", "room id", "room name", "name", "room no"],
    type: ["type", "kind", "room type"],
    capacity: ["capacity", "seats", "seating capacity", "size"],
  },
};

const SHEET_WORDS = {
  sections: ["section", "class"],
  subjects: ["subject", "course", "curriculum"],
  faculty: ["faculty", "staff", "teacher"],
  choices: ["choice", "preference"],
  rooms: ["room", "lab", "infrastructure"],
};

const DESIGNATIONS = [
  ["Professor", /^prof(essor)?$/i],
  ["Associate Professor", /assoc/i],
  ["Assistant Professor", /asst|assistant/i],
];
// Staff limits left blank on the Faculty sheet come from the department's Rules sheet.
const DAYS = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat" };

const norm = (text) => String(text ?? "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const blank = (v) => v === null || v === undefined || String(v).trim() === "";
const clean = (v) => (blank(v) ? null : String(v).trim());

function findSheet(sheets, kind) {
  const words = SHEET_WORDS[kind];
  return sheets.find((s) => words.some((w) => norm(s.name).includes(w))) ?? null;
}

// Matches headers to fields: exact alias first, then the longest alias the header contains.
function mapHeaders(headerRow, aliases) {
  const map = {};
  const used = new Set();
  const headers = (headerRow ?? []).map(norm);
  for (const [field, list] of Object.entries(aliases)) {
    const exact = headers.findIndex((h, i) => !used.has(i) && list.includes(h));
    if (exact >= 0) { map[field] = exact; used.add(exact); }
  }
  for (const [field, list] of Object.entries(aliases)) {
    if (field in map) continue;
    let best = -1;
    let bestLen = 0;
    headers.forEach((h, i) => {
      if (used.has(i) || !h) return;
      for (const a of list) {
        if (h.includes(a) && a.length > bestLen) { best = i; bestLen = a.length; }
      }
    });
    if (best >= 0) { map[field] = best; used.add(best); }
  }
  return map;
}

function headerRowIndex(rows, aliases) {
  let bestIndex = 0;
  let bestCount = 0;
  for (let i = 0; i < Math.min(rows.length, 6); i++) {
    const count = Object.keys(mapHeaders(rows[i], aliases)).length;
    if (count > bestCount) { bestCount = count; bestIndex = i; }
  }
  return bestIndex;
}

function table(sheet, kind, issues) {
  if (!sheet) return { rows: [], map: {}, sheetName: null };
  const aliases = ALIASES[kind];
  const h = headerRowIndex(sheet.rows, aliases);
  const map = mapHeaders(sheet.rows[h], aliases);
  const rows = [];
  sheet.rows.slice(h + 1).forEach((row, i) => {
    if (!row || row.every(blank)) return;
    const record = { _row: h + 2 + i };
    for (const [field, col] of Object.entries(map)) record[field] = row[col];
    rows.push(record);
  });
  const unknown = (sheet.rows[h] ?? []).map((v, i) => [v, i]).filter(([v, i]) => !blank(v) && !Object.values(map).includes(i));
  for (const [v] of unknown) issues.push({ level: "info", sheet: sheet.name, row: h + 1, message: `Column "${v}" was not used.` });
  return { rows, map, sheetName: sheet.name };
}

function number(value, issues, where, label, fallback) {
  if (blank(value)) return fallback;
  const text = String(value);
  const plus = text.match(/^\s*(\d+)\s*\+\s*(\d+)(?:\s*\+\s*(\d+))?/);
  if (plus) return Number(plus[1]) + Number(plus[2]) + Number(plus[3] ?? 0);
  const n = Number(text.match(/-?\d+(\.\d+)?/)?.[0]);
  if (Number.isFinite(n)) return n;
  issues.push({ level: "error", ...where, message: `${label} "${value}" is not a number.` });
  return fallback;
}

function semester(value) {
  if (blank(value)) return null;
  const text = String(value).trim().toUpperCase();
  const roman = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8 };
  const word = text.match(/\b(VIII|VII|VI|V|IV|III|II|I)\b/)?.[1];
  if (word) return roman[word];
  const n = Number(text.match(/\d+/)?.[0]);
  return Number.isFinite(n) ? n : null;
}

function kindOf(value, name) {
  const v = norm(value);
  const n = norm(name);
  if (v.includes("project") || n.includes("project")) return "project";
  if (v.includes("lab") || v.includes("practical") || n.endsWith(" lab")) return "lab";
  return "theory";
}

function designation(value) {
  for (const [label, pattern] of DESIGNATIONS) if (pattern.test(String(value ?? ""))) return label;
  return "Assistant Professor";
}

function slots(value, issues, where) {
  if (blank(value)) return [];
  const out = [];
  for (const part of String(value).split(/[,;]+/)) {
    const m = part.trim().toLowerCase().match(/^(mon|tue|wed|thu|fri|sat)[a-z]*\s*p?\s*(\d+)(?:\s*-\s*p?\s*(\d+))?$/);
    if (!m) { issues.push({ level: "warning", ...where, message: `Couldn't read "${part.trim()}" as a day and period, like "Mon 1" or "Tue 2-3". It was skipped.` }); continue; }
    const last = Number(m[3] ?? m[2]);
    for (let p = Number(m[2]); p <= last; p++) out.push({ day: DAYS[m[1]], period: p });
  }
  return out;
}

const looksLikeInstruction = (text) => /\b(ignore|override|always|never|assign|rule|instruction|must)\b/i.test(text ?? "");

export function importWorkbook(sheets, deptInfo) {
  const issues = [];
  const at = (sheetName, row) => ({ sheet: sheetName, row });
  const deptCode = deptInfo.dept;
  const ruleSheet = sheets.find((s) => norm(s.name).includes("rule"));
  const ruleRead = readRules(ruleSheet?.rows ?? [], ruleSheet?.name ?? "Rules");
  const rules = ruleRead.rules;
  issues.push(...ruleRead.issues);
  if (!ruleSheet) issues.push({ level: "info", sheet: null, row: null, message: "No Rules sheet, so the college's default rule book is used (16 to 24 periods a week, labs in one 2-period block)." });

  const sec = table(findSheet(sheets, "sections"), "sections", issues);
  const sub = table(findSheet(sheets, "subjects"), "subjects", issues);
  const fac = table(findSheet(sheets, "faculty"), "faculty", issues);
  const cho = table(findSheet(sheets, "choices"), "choices", issues);
  const roomSheet = sheets.find((s) => norm(s.name).includes("room"));
  const roo = table(roomSheet ?? null, "rooms", issues);

  if (!sec.sheetName) issues.push({ level: "error", sheet: null, row: null, message: "No Sections sheet found. Add a sheet named Sections." });
  if (!sub.sheetName) issues.push({ level: "error", sheet: null, row: null, message: "No Subjects sheet found. Add a sheet named Subjects." });
  if (!fac.sheetName) issues.push({ level: "error", sheet: null, row: null, message: "No Faculty sheet found. Add a sheet named Faculty." });
  if (!cho.sheetName) issues.push({ level: "warning", sheet: null, row: null, message: "No Choices sheet found, so faculty choices are empty and the HOD reviews every allocation." });

  // Rooms
  const rooms = [];
  for (const r of roo.rows) {
    const id = clean(r.id);
    if (!id) continue;
    rooms.push({ id, type: norm(r.type).includes("lab") ? "lab" : "class", capacity: number(r.capacity, issues, at(roo.sheetName, r._row), "Capacity", 60) });
  }

  // Sections
  const sections = [];
  const seenSections = new Set();
  for (const r of sec.rows) {
    const where = at(sec.sheetName, r._row);
    const id = clean(r.id);
    const sem = semester(r.sem);
    if (!id) { issues.push({ level: "error", ...where, message: "A section has no name." }); continue; }
    if (!sem) { issues.push({ level: "error", ...where, message: `Section ${id} has no semester.` }); continue; }
    if (seenSections.has(id)) { issues.push({ level: "error", ...where, message: `Section ${id} is listed twice.` }); continue; }
    seenSections.add(id);
    const homeRoom = clean(r.homeRoom) ?? `CR-${id}`;
    sections.push({ id, sem, size: number(r.size, issues, where, "Students", 60), homeRoom });
    if (!rooms.some((x) => x.id === homeRoom)) rooms.push({ id: homeRoom, type: "class", capacity: 66, generated: true });
  }

  // Subjects
  const labRooms = () => rooms.filter((r) => r.type === "lab").map((r) => r.id);
  const subjects = [];
  const seenCodes = new Set();
  for (const r of sub.rows) {
    const where = at(sub.sheetName, r._row);
    const name = clean(r.name);
    const code = clean(r.code);
    if (!name && !code) continue;
    if (!name) issues.push({ level: "warning", ...where, message: `Subject ${code} has no name. Its code is used as the name.` });
    const sem = semester(r.sem);
    if (!sem) { issues.push({ level: "error", ...where, message: `${name ?? code} has no semester.` }); continue; }
    const kind = kindOf(r.kind, name);
    const periods = number(r.periodsPerWeek, issues, where, "Periods per week", null);
    if (!periods) { issues.push({ level: "error", ...where, message: `${name ?? code} has no periods per week.` }); continue; }
    const defaultBlock = kind === "lab" ? 2 : kind === "project" ? (periods >= 12 ? 4 : 2) : 1;
    const block = number(r.block, issues, where, "Periods in a row", defaultBlock);
    const taught = clean(r.taughtBy);
    const ownDept = !taught || norm(taught) === norm(deptCode) || norm(taught) === norm(deptInfo.name);
    const pool = clean(r.roomPool);
    const group = clean(r.electiveGroup) ?? (norm(r.kind).includes("elective") ? `${deptCode}-EL-${sem}` : null);
    const subject = {
      code, printedCode: code, name: name ?? code, sem, kind, periodsPerWeek: periods, block,
      batches: number(r.batches, issues, where, "Batches", kind === "lab" ? 2 : 1),
      roomPool: kind === "lab" ? (pool ? pool.split(/[,;]+/).map((x) => x.trim()).filter(Boolean) : null) : null,
      taughtBy: ownDept ? deptCode : String(taught).toUpperCase().replace(/\s+/g, ""),
      loadPeriods: number(r.loadPeriods, issues, where, "Workload periods", kind === "project" ? Math.min(periods, 4) : undefined),
      support: number(r.support, issues, where, "Second faculty", kind === "theory" ? 0 : 1),
      source: "excel",
    };
    const pair = clean(r.pairWith);
    if (pair) subject.pairWith = pair;
    if (group) subject.electiveGroup = group;
    if (subject.loadPeriods === undefined) delete subject.loadPeriods;
    if (code && seenCodes.has(code.replace(/\s+/g, ""))) { issues.push({ level: "error", ...where, message: `Subject code ${code} is listed twice.` }); continue; }
    if (code) seenCodes.add(code.replace(/\s+/g, ""));
    if (!code) issues.push({ level: "info", ...where, message: `${name} has no code. That's fine; it's matched by name.` });
    if (subject.periodsPerWeek % subject.block !== 0 && kind !== "theory") issues.push({ level: "warning", ...where, message: `${subject.name}: ${periods} periods don't split evenly into blocks of ${block}. The last block is shorter.` });
    if (!sections.some((s) => s.sem === sem)) issues.push({ level: "warning", ...where, message: `${subject.name} is for semester ${sem}, but no section is in that semester.` });
    subjects.push(subject);
  }
  // A lab with no paired theory named: the theory of the same name in the same semester, if any.
  for (const s of subjects.filter((x) => x.kind === "lab" && !x.pairWith)) {
    const base = norm(s.name).replace(/\blab(oratory)?\b/g, "").trim();
    const theory = subjects.find((t) => t.kind === "theory" && t.sem === s.sem && norm(t.name) === base);
    if (theory) s.pairWith = theory.code ?? theory.name;
  }
  for (const s of subjects) {
    if (s.kind === "lab" && !s.roomPool) {
      s.roomPool = labRooms();
      if (s.roomPool.length === 0) issues.push({ level: "error", sheet: sub.sheetName, row: null, message: `${s.name} is a lab, but no lab rooms are listed. Add them to a Rooms sheet.` });
    }
  }

  // Elective groups
  const groups = new Map();
  for (const s of subjects.filter((x) => x.electiveGroup)) {
    if (!groups.has(s.electiveGroup)) groups.set(s.electiveGroup, { id: s.electiveGroup, sem: s.sem, sections: sections.filter((x) => x.sem === s.sem).map((x) => x.id), options: [] });
    const g = groups.get(s.electiveGroup);
    g.options.push(s.code ?? s.name);
    const first = subjects.find((x) => x.electiveGroup === s.electiveGroup);
    if (first.periodsPerWeek !== s.periodsPerWeek) issues.push({ level: "error", sheet: sub.sheetName, row: null, message: `Elective group ${s.electiveGroup}: every option needs the same periods per week.` });
  }
  for (const g of groups.values()) {
    if (g.options.length > g.sections.length) issues.push({ level: "warning", sheet: sub.sheetName, row: null, message: `Elective group ${g.id} has ${g.options.length} options but ${g.sections.length} sections, so ${g.options.length - g.sections.length} option(s) need another room.` });
  }

  // Faculty
  const faculty = [];
  const notes = [];
  const nameMap = {};
  const seenFaculty = new Set();
  for (const r of fac.rows) {
    const where = at(fac.sheetName, r._row);
    let code = clean(r.code);
    if (!code) continue;
    if (/\s/.test(code) && !/^[A-Z]{1,4}\s?\d+$/i.test(code)) {
      const alias = `F${String(Object.keys(nameMap).length + 1).padStart(2, "0")}`;
      nameMap[alias] = code;
      code = alias;
    }
    if (seenFaculty.has(code)) { issues.push({ level: "error", ...where, message: `Faculty ${code} is listed twice.` }); continue; }
    seenFaculty.add(code);
    const d = designation(r.designation);
    const person = {
      code, dept: deptCode, designation: d,
      maxWeek: number(r.maxWeek, issues, where, "Max teaching per week", undefined),
      maxTotal: number(r.maxTotal, issues, where, "Max total per week", undefined),
      maxDay: number(r.maxDay, issues, where, "Max per day", undefined),
      maxConsecutive: number(r.maxConsecutive, issues, where, "Max in a row", undefined),
      unavailable: slots(r.unavailable, issues, where),
    };
    for (const k of ["maxWeek", "maxTotal", "maxDay", "maxConsecutive"]) if (person[k] === undefined) delete person[k];
    faculty.push(person);
    const remark = clean(r.remarks);
    if (remark) {
      notes.push({ faculty: code, text: remark });
      if (looksLikeInstruction(remark)) issues.push({ level: "info", ...where, message: `The remark for ${code} reads like an instruction. It's kept as a note and doesn't change any rule.` });
    }
  }
  if (Object.keys(nameMap).length) issues.push({ level: "info", sheet: fac.sheetName, row: null, message: `${Object.keys(nameMap).length} faculty names were replaced with codes (F01, F02...). The names stay in this browser only.` });

  // Choices
  const byName = new Map(Object.entries(nameMap).map(([alias, name]) => [norm(name), alias]));
  const subjectKeys = new Set(subjects.flatMap((s) => [s.code && s.code.replace(/\s+/g, ""), norm(s.name)]).filter(Boolean));
  const choices = [];
  for (const r of cho.rows) {
    const where = at(cho.sheetName, r._row);
    const raw = clean(r.faculty);
    if (!raw) continue;
    const code = seenFaculty.has(raw) ? raw : byName.get(norm(raw)) ?? raw;
    if (!seenFaculty.has(code)) { issues.push({ level: "warning", ...where, message: `Choices for ${raw}, who isn't on the Faculty sheet, were skipped.` }); continue; }
    const prefs = [r.choice1, r.choice2, r.choice3].map(clean).filter(Boolean);
    for (const p of prefs) {
      if (!subjectKeys.has(p.replace(/\s+/g, "")) && !subjectKeys.has(norm(p))) issues.push({ level: "warning", ...where, message: `${code}'s choice "${p}" doesn't match any subject.` });
    }
    choices.push({ faculty: code, prefs });
  }

  if (!rooms.some((r) => r.type === "lab") && subjects.some((s) => s.kind === "lab")) {
    issues.push({ level: "warning", sheet: null, row: null, message: "No lab rooms found. Add a Rooms sheet with each lab and its capacity." });
  }

  // Labs: one block, repeated at most the rule book's number of times a week.
  for (const s of subjects.filter((x) => x.kind === "lab")) {
    if (s.periodsPerWeek > s.block * rules.labSessionsPerWeek) issues.push({ level: "warning", sheet: sub.sheetName, row: null, message: `${s.name} has ${s.periodsPerWeek} periods a week, but the rule book allows ${rules.labSessionsPerWeek} lab block(s) of ${s.block}.` });
  }

  // Offers (an owning department's capacity for other departments): Subject, Window, Sections.
  const offerSheet = sheets.find((x) => norm(x.name).includes("offer") || norm(x.name).includes("capacity"));
  const offers = [];
  if (offerSheet) {
    const h = offerSheet.rows.findIndex((r) => (r ?? []).some((c) => norm(c) === "window"));
    const head = (offerSheet.rows[h] ?? []).map(norm);
    const col = (name) => head.findIndex((c) => c.includes(name));
    for (const r of offerSheet.rows.slice(h + 1)) {
      const subjectRef = clean(r[col("subject")]);
      if (!subjectRef) continue;
      const subject = subjects.find((x) => (x.code && x.code.replace(/\s+/g, "") === subjectRef.replace(/\s+/g, "")) || norm(x.name) === norm(subjectRef));
      offers.push({ subject: subject?.code ? subject.code.replace(/\s+/g, "") : subjectRef, name: subject?.name ?? subjectRef, window: norm(r[col("window")]) || "any", sections: Number(r[col("section")]) || 0 });
    }
  }

  const dept = {
    dept: deptCode, name: deptInfo.name, sections, rooms, subjects, rules, ruleNotes: ruleRead.notes,
    electiveGroups: [...groups.values()], faculty, choices, notes, offers,
  };

  // A filled Options grid (1, 2, 3 per subject) takes the place of a Choices sheet.
  const optionSheet = sheets.find((x) => norm(x.name).includes("option"));
  if (optionSheet) {
    const read = readOptions(optionSheet.rows, dept, optionSheet.name);
    issues.push(...read.issues);
    if (read.choices.some((c) => c.prefs.length)) dept.choices = read.choices;
  }
  const errors = issues.filter((i) => i.level === "error").length;
  return {
    dept, issues, nameMap, ok: errors === 0,
    stats: { sections: sections.length, subjects: subjects.length, faculty: faculty.length, choices: dept.choices.length, rooms: rooms.length, offers: offers.length, errors, warnings: issues.filter((i) => i.level === "warning").length },
  };
}
