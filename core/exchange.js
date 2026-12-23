// Staff requests between departments, as files a HOD sends (there is no shared server).
//
// Three formats, all plain JSON:
//   capacity  - what an owning department (such as BEd) offers: per subject, per time window,
//               how many sections it can take. Aggregate only: no staff codes, no names.
//   request   - what a department asks for: one subject, numbered sections (S1, S2, ...) with a
//               time window each, periods per section. Its real section names stay at home.
//   reply     - the owning department's answer: per numbered section, a staff code and the
//               slots that staff can give. It carries the request's ID and fingerprint.
// Every request and reply has a SHA-256 fingerprint of its own content, so an edited,
// mismatched or stale file is refused.
import { canonicalJson, sha256Hex, slotKey, fixedSlotSet, prepareDept, subjectResolver, indexBy, seniority } from "./model.js";

export const FORMATS = {
  capacity: "campus-timetable/capacity@1",
  request: "campus-timetable/staff-request@1",
  reply: "campus-timetable/staff-reply@1",
};

const withoutFingerprint = ({ fingerprint, ...rest }) => rest;
const fingerprintOf = (obj) => sha256Hex(canonicalJson(withoutFingerprint(obj)));

export function windowsOf(college) {
  return college.windows ?? [
    { name: "morning", periods: college.periods.filter((p) => p.n <= college.lunchAfterPeriod).map((p) => p.n) },
    { name: "afternoon", periods: college.periods.filter((p) => p.n > college.lunchAfterPeriod).map((p) => p.n) },
  ];
}

// ---------- the requesting department ----------

// Common subjects this department still has to ask another department for.
export function commonNeeds(input, college) {
  const dept = prepareDept(input);
  const covered = new Set([
    ...(college?.sharedAssignments ?? []).map((a) => `${subjectResolver(dept.subjects)(a.subject)}|${a.section}`),
    ...(dept.externalAssignments ?? []).map((a) => `${subjectResolver(dept.subjects)(a.subject)}|${a.section}`),
  ]);
  const needs = new Map();
  for (const subject of dept.subjects.filter((s) => s.taughtBy !== dept.dept && !s.electiveGroup)) {
    for (const section of dept.sections.filter((x) => x.sem === subject.sem)) {
      if (covered.has(`${subject.code}|${section.id}`)) continue;
      const key = `${subject.taughtBy}|${subject.code}`;
      if (!needs.has(key)) needs.set(key, { owner: subject.taughtBy, subject: subject.code, printedCode: subject.codeGiven ? subject.printedCode ?? subject.code : null, name: subject.name, sections: [], periodsPerSection: subject.periodsPerWeek });
      needs.get(key).sections.push(section.id);
    }
  }
  return [...needs.values()];
}

// Fit a need into the owner's published capacity: the preferred window first, then the others.
export function matchCapacity(need, capacity, preferred = "morning") {
  if (capacity?.format !== FORMATS.capacity) return { ok: false, reason: "That isn't a capacity file." };
  const offer = (capacity.offers ?? []).find((o) => o.subject === need.subject || o.subject === need.printedCode || (o.name && need.name && o.name.toLowerCase() === need.name.toLowerCase()));
  if (!offer) return { ok: false, reason: `${capacity.dept} doesn't offer ${need.name}.` };
  const windows = [...offer.windows].sort((a, b) => (a.name === preferred ? -1 : b.name === preferred ? 1 : 0));
  let left = need.sections.length;
  const plan = [];
  for (const w of windows) {
    const take = Math.min(left, w.sections);
    if (take > 0) plan.push({ window: w.name, sections: take });
    left -= take;
  }
  const first = plan[0];
  const note = left > 0
    ? `${capacity.dept} can take ${need.sections.length - left} of ${need.sections.length} sections.`
    : plan.length === 1 ? `All ${need.sections.length} sections fit in the ${first.window}.` : plan.map((p) => `${p.sections} in the ${p.window}`).join(", ") + ".";
  return { ok: true, fits: left === 0, short: left, plan, note };
}

const newId = (from, to) => `${from}-${to}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;

// The request file, and the map from S1, S2... back to this department's own sections.
export async function makeRequest({ from, need, plan, requestId, createdAt }) {
  const windows = plan.flatMap((p) => Array.from({ length: p.sections }, () => p.window));
  const sections = need.sections.slice(0, windows.length).map((id, i) => ({ ref: `S${i + 1}`, window: windows[i] }));
  const localMap = Object.fromEntries(need.sections.slice(0, windows.length).map((id, i) => [`S${i + 1}`, id]));
  const request = {
    format: FORMATS.request,
    requestId: requestId ?? newId(from, need.owner),
    from, to: need.owner,
    createdAt: createdAt ?? new Date().toISOString(),
    subject: { code: need.printedCode ?? need.subject, name: need.name },
    periodsPerSection: need.periodsPerSection,
    sections,
  };
  request.fingerprint = await fingerprintOf(request);
  return { request, localMap };
}

export async function verifyRequest(request) {
  if (request?.format !== FORMATS.request) return { ok: false, reason: "That isn't a staff request file." };
  if ((await fingerprintOf(request)) !== request.fingerprint) return { ok: false, reason: "The request's fingerprint doesn't match its content, so it was changed after it was made." };
  return { ok: true };
}

export async function verifyReply(reply, request) {
  if (reply?.format !== FORMATS.reply) return { ok: false, reason: "That isn't a staff reply file." };
  if ((await fingerprintOf(reply)) !== reply.fingerprint) return { ok: false, reason: "The reply's fingerprint doesn't match its content, so it was changed after it was made." };
  if (!request) return { ok: false, reason: `This reply answers request ${reply.requestId}, which this department didn't send (or it was cleared).` };
  if (reply.requestId !== request.requestId) return { ok: false, reason: `This reply is for request ${reply.requestId}, not ${request.requestId}.` };
  if (reply.requestFingerprint !== request.fingerprint) return { ok: false, reason: "This reply answers an older version of the request." };
  if (reply.from !== request.to || reply.to !== request.from) return { ok: false, reason: `This reply is from ${reply.from} to ${reply.to}, but the request went from ${request.from} to ${request.to}.` };
  const refs = new Set(request.sections.map((s) => s.ref));
  const bad = (reply.assignments ?? []).find((a) => !refs.has(a.ref));
  if (bad) return { ok: false, reason: `The reply names section ${bad.ref}, which the request didn't ask for.` };
  return { ok: true };
}

// Turn verified replies into lent staff (free only in the slots they were given) and assignments.
export function applyReplies(college, input, replies) {
  const dept = prepareDept(input);
  const allSlots = college.days.flatMap((d) => college.periods.map((p) => slotKey(d, p.n)));
  const allowed = new Map();
  const assignments = [];
  for (const { request, reply, localMap } of replies) {
    for (const a of reply.assignments ?? []) {
      if (!a.staff) continue;
      const set = allowed.get(a.staff) ?? new Set();
      (a.allowedSlots ?? []).forEach((s) => set.add(s));
      allowed.set(a.staff, set);
      assignments.push({ subject: request.subject.code, section: localMap[a.ref], faculty: a.staff, requestId: request.requestId, fromDept: reply.from });
    }
  }
  const rules = dept.rules;
  const externalStaff = [...allowed].map(([code, set]) => ({
    code, dept: replies.find((r) => r.reply.assignments.some((a) => a.staff === code)).reply.from, lent: true,
    maxWeek: 99, maxTotal: 99, maxDay: rules.maxDay, maxConsecutive: rules.maxConsecutive,
    unavailable: allSlots.filter((s) => !set.has(s)).map((s) => { const [day, p] = s.split("-"); return { day, period: Number(p) }; }),
  }));
  return { externalStaff, externalAssignments: assignments };
}

// ---------- the owning department (such as BEd) ----------

// The capacity file, from the owner's Offers sheet: subject, window, sections.
export function makeCapacity(owner, offers, publishedAt) {
  const bySubject = new Map();
  for (const o of offers) {
    if (!bySubject.has(o.subject)) bySubject.set(o.subject, { subject: o.subject, name: o.name ?? null, windows: [] });
    bySubject.get(o.subject).windows.push({ name: o.window, sections: o.sections });
  }
  return { format: FORMATS.capacity, dept: owner, publishedAt: publishedAt ?? new Date().toISOString(), offers: [...bySubject.values()] };
}

// Staff a request from the owner's own staff: their choices first, then the lightest load.
// ledger: periods already promised to other requests, per staff code (kept by the owner's page).
export async function answerRequest(college, ownerInput, request, ledger = {}, createdAt) {
  const owner = prepareDept(ownerInput);
  const resolve = subjectResolver(owner.subjects);
  const subject = resolve(request.subject.code) ?? resolve(request.subject.name);
  const choices = indexBy(owner.choices ?? [], "faculty");
  const rank = (code) => {
    const prefs = choices.get(code)?.prefs ?? [];
    const i = subject ? prefs.indexOf(subject) : -1;
    return i === -1 ? 99 : i + 1;
  };
  const fixed = fixedSlotSet(college);
  const windows = indexBy(windowsOf(college), "name");
  const load = { ...ledger };
  const assignments = [];
  const unstaffed = [];
  for (const s of request.sections) {
    const pool = owner.faculty.filter((f) => (load[f.code] ?? 0) + request.periodsPerSection <= f.maxWeek);
    pool.sort((a, b) => rank(a.code) - rank(b.code) || (load[a.code] ?? 0) - (load[b.code] ?? 0) || seniority(a) - seniority(b) || a.code.localeCompare(b.code));
    const pick = pool[0];
    if (!pick) { unstaffed.push(s.ref); continue; }
    load[pick.code] = (load[pick.code] ?? 0) + request.periodsPerSection;
    const off = new Set((pick.unavailable ?? []).map((u) => slotKey(u.day, u.period)));
    const periods = windows.get(s.window)?.periods ?? college.periods.map((p) => p.n);
    const allowedSlots = college.days.flatMap((d) => periods.map((p) => slotKey(d, p))).filter((k) => !fixed.has(k) && !off.has(k));
    assignments.push({ ref: s.ref, staff: pick.code, chose: rank(pick.code) < 99, allowedSlots });
  }
  const reply = {
    format: FORMATS.reply,
    requestId: request.requestId,
    requestFingerprint: request.fingerprint,
    from: request.to, to: request.from,
    createdAt: createdAt ?? new Date().toISOString(),
    subject: request.subject,
    assignments: assignments.map(({ chose, ...a }) => a),
    unstaffed,
  };
  reply.fingerprint = await fingerprintOf(reply);
  return { reply, ledger: load, chosen: assignments.filter((a) => a.chose).length };
}
