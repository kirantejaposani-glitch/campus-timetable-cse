// Shared helpers for campus-timetable-core. Plain data in, plain data out. No AI here.
import { withDefaults } from "./rules.js";

export const DESIGNATION_RANK = { "Professor": 1, "Associate Professor": 2, "Assistant Professor": 3 };

export function slotKey(day, period) {
  return `${day}-${period}`;
}

export function seniority(faculty) {
  return DESIGNATION_RANK[faculty.designation] ?? 9;
}

// All periods of a block, or null when the block runs off the day or across lunch.
export function blockPeriods(college, start, length) {
  const last = start + length - 1;
  if (last > college.periods.length) return null;
  const lunchAfter = college.lunchAfterPeriod;
  const crossesLunch = start <= lunchAfter && last > lunchAfter;
  if (crossesLunch) return null;
  const out = [];
  for (let p = start; p <= last; p++) out.push(p);
  return out;
}

export function fixedSlotSet(college) {
  const set = new Set();
  for (const f of college.fixedSlots ?? []) {
    for (const p of f.periods) set.add(slotKey(f.day, p));
  }
  return set;
}

// Stable JSON so the same data always gives the same fingerprint.
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Small seeded random, so every run with the same seed gives the same timetable.
export function seededRandom(seed) {
  let s = seed >>> 0;
  return function next() {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function indexBy(list, key) {
  const map = new Map();
  for (const item of list) map.set(item[key], item);
  return map;
}

// Subject codes are optional. A subject with no code gets an id made from its name.
export function subjectId(subject) {
  const raw = subject?.code == null ? "" : String(subject.code).trim();
  if (raw) return raw.replace(/\s+/g, "");
  const name = String(subject?.name ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return name ? `NAME:${name}` : null;
}

// Lets choices, elective options and shared assignments name a subject by code or by name.
export function subjectResolver(subjects) {
  const byKey = new Map();
  for (const s of subjects) {
    byKey.set(s.code, s.code);
    if (s.printedCode) byKey.set(String(s.printedCode).replace(/\s+/g, ""), s.code);
    if (s.name) byKey.set(`name:${s.name.trim().toLowerCase()}`, s.code);
  }
  return (ref) => {
    if (ref == null) return null;
    const text = String(ref).trim();
    return byKey.get(text.replace(/\s+/g, "")) ?? byKey.get(`name:${text.toLowerCase()}`) ?? null;
  };
}

// The most a faculty carries in a week, teaching plus shared duties (second faculty on a lab,
// project co-guide), unless the sheet says otherwise.
export const DEFAULT_MAX_TOTAL = 25;

// Everyone present in a lesson part: the faculty who teaches it, then any second faculty.
export const peopleOf = (part) => [part.faculty, ...(part.support ?? [])];

// Everyone a timetable may name: the department's staff, staff lent by other departments
// (from a staff reply), and the college's shared staff.
export function allStaff(college, dept) {
  return [...(dept.faculty ?? []), ...(dept.externalStaff ?? []), ...(college?.sharedFaculty ?? [])];
}

export function prepareDept(dept) {
  if (dept?.prepared) return dept;
  const rules = withDefaults(dept.rules);
  const subjects = dept.subjects.map((s) => ({
    ...s,
    code: subjectId(s),
    codeGiven: Boolean(s.code && String(s.code).trim()),
    block: s.block ?? (s.kind === "lab" ? rules.labBlock : 1),
    support: s.support ?? (s.kind === "lab" ? rules.labSecondStaff : 0),
  }));
  const resolve = subjectResolver(subjects);
  // A lab and its theory are one subject for the "one subject per section" rule, so the same
  // faculty may take both in a section. pairWith names the theory by code or name.
  for (const s of subjects) {
    s.family = (s.pairWith && resolve(s.pairWith)) || s.code;
    s.support = Number(s.support ?? 0) || 0;
    // A lab's second faculty is in the room; a project co-guide's duty isn't timetabled.
    s.supportInRoom = s.supportInRoom ?? s.kind !== "project";
  }
  const electiveGroups = (dept.electiveGroups ?? []).map((g) => ({ ...g, options: g.options.map((o) => resolve(o) ?? o) }));
  const choices = (dept.choices ?? []).map((c) => ({ ...c, prefs: c.prefs.map((p) => resolve(p)).filter(Boolean) }));
  // A person's limits come from the rule book unless the Faculty sheet gives their own.
  const totalCap = rules.dutiesCount ? rules.maxWeek : rules.maxWeek + DEFAULT_MAX_TOTAL;
  const faculty = (dept.faculty ?? []).map((f) => ({
    ...f,
    maxWeek: f.maxWeek ?? rules.maxWeek,
    maxTotal: f.maxTotal ?? totalCap,
    minWeek: f.minWeek ?? rules.minWeek,
    maxDay: f.maxDay ?? rules.maxDay,
    maxConsecutive: f.maxConsecutive ?? rules.maxConsecutive,
    unavailable: f.unavailable ?? [],
  }));
  return { ...dept, rules, subjects, electiveGroups, choices, faculty, prepared: true };
}

export async function canonicalJsonHash(value) {
  return sha256Hex(canonicalJson(value));
}
