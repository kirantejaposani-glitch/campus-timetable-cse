// The department (HOD) page. One page object, App.page, used by the page's own buttons
// and by the assistant's website_* tools, so both follow the same rules.
import {
  allocate, solve, checkTimetable, makeBundle, readXlsx, writeXlsx, importWorkbook, templateSheets, timetableSheets, prepareDept, repairTimetable, canonicalJsonHash,
  RULES, optionsSheet, readOptions, commonNeeds, matchCapacity, makeRequest, verifyRequest, verifyReply, applyReplies, makeCapacity, answerRequest, windowsOf, FORMATS,
} from "./core/index.js";
import { fileLink, readFileLink, emailDraft } from "./core/links.js";
import { SITE } from "./site-config.js";
import { $, el, replace, download, gridTable, issueList } from "./ui.js";

const fresh = () => ({
  version: 0, dept: null, source: null, report: null, allocation: null, solved: null,
  violations: null, snapshot: null, snapshotInfo: null, approved: null, college: null, changeLog: [],
  // Staff requests this department sent (common subjects), and those it received (as an owner).
  requests: [], capacities: {}, incoming: [], ledger: {},
  // Email drafts on the page, and replies that arrived by link before the sheet was loaded.
  drafts: {}, pendingReplies: [],
});

// The browser's own storage: department email addresses and the requests this HOD sent, so a
// reply that arrives days later by link still finds its request. Nothing here leaves the browser.
const store = {
  get(key, fallback) {
    try { return JSON.parse(globalThis.localStorage?.getItem(key) ?? "null") ?? fallback; } catch { return fallback; }
  },
  set(key, value) {
    try { globalThis.localStorage?.setItem(key, JSON.stringify(value)); } catch { /* storage off: the page still works this visit */ }
  },
};
const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
const countWindows = (sections) => Object.entries(sections.reduce((m, x) => ({ ...m, [x.window]: (m[x.window] ?? 0) + 1 }), {})).map(([w, n]) => `${n} in the ${w}`).join(", ");

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const readJsonFile = async (file) => {
  try { return JSON.parse(await file.text()); } catch { return null; }
};

class DeptPage {
  constructor() {
    this.s = fresh();
  }

  // The department as the engine sees it: its own data plus staff lent by accepted replies.
  work() {
    if (!this.s.dept) return null;
    const replies = this.s.requests.filter((r) => r.reply).map((r) => ({ request: r.request, reply: r.reply, localMap: r.localMap }));
    return replies.length ? { ...this.s.dept, ...applyReplies(this.s.college, this.s.dept, replies) } : this.s.dept;
  }

  // ---------- loading ----------
  async loadCollege() {
    if (this.s.college) return this.s.college;
    const res = await fetch(new URL("./college.json", import.meta.url));
    this.s.college = await res.json();
    return this.s.college;
  }

  async useWorkbook(sheets, sourceName) {
    await this.loadCollege();
    const report = importWorkbook(sheets, { dept: SITE.dept, name: SITE.name });
    const keep = { incoming: this.s.incoming, pendingReplies: this.s.pendingReplies, drafts: { reply: this.s.drafts.reply } };
    this.s = { ...fresh(), ...keep, college: this.s.college, snapshot: this.s.snapshot, snapshotInfo: this.s.snapshotInfo, version: this.s.version + 1 };
    this.s.report = report;
    this.s.source = sourceName;
    this.s.dept = report.ok ? report.dept : null;
    const linked = await this.restoreRequests();
    this.render();
    return { ...this.importSummary(), ...(linked.length ? { repliesAdded: linked } : {}) };
  }

  async importFile(file) {
    const sheets = await readXlsx(new Uint8Array(await file.arrayBuffer()));
    return this.useWorkbook(sheets, file.name);
  }

  async loadSample() {
    this.useSampleContacts();
    const res = await fetch(new URL(`./samples/${SITE.sample}`, import.meta.url));
    const sheets = await readXlsx(new Uint8Array(await res.arrayBuffer()));
    return this.useWorkbook(sheets, `${SITE.sample} (sample with dummy data)`);
  }

  async loadCollegeSnapshot() {
    if (!SITE.collegeBase) return { ok: false, reason: "The College Office site isn't linked yet. Download shared_pool.json from the College Office and upload it here." };
    try {
      const res = await fetch(new URL("shared_pool.json", SITE.collegeBase), { credentials: "omit" });
      if (!res.ok) return { ok: false, reason: `The college's shared bookings site answered ${res.status}. The shared bookings were not loaded.` };
      return this.useSnapshot(await res.json(), SITE.collegeBase);
    } catch (error) {
      return { ok: false, reason: `Couldn't reach the college's shared bookings site (${error.message}). Download shared_pool.json from the College Office and upload it here instead.` };
    }
  }

  useSnapshot(snap, from) {
    if (!snap || typeof snap.faculty !== "object" || typeof snap.rooms !== "object") return { ok: false, reason: "That isn't a shared bookings file (shared_pool.json)." };
    this.s.snapshot = { faculty: snap.faculty ?? {}, rooms: snap.rooms ?? {} };
    this.s.snapshotInfo = { loadedAt: new Date().toISOString(), from, departments: snap.departments ?? [], publishedAt: snap.publishedAt ?? null };
    this.s.version++;
    this.s.approved = null;
    this.render();
    return { ok: true, ...this.snapshotSummary() };
  }

  // ---------- operations ----------
  allocateFaculty() {
    if (!this.s.dept) return { ok: false, reason: "Upload the department's Excel sheet first, or load the sample." };
    this.s.allocation = allocate(this.work(), this.s.college);
    this.s.solved = null;
    this.s.violations = null;
    this.s.approved = null;
    this.s.version++;
    this.render();
    return { ok: true, version: this.s.version, ...this.allocationSummary() };
  }

  buildTimetable() {
    if (!this.s.dept) return { ok: false, reason: "Upload the department's Excel sheet first, or load the sample." };
    if (!this.s.allocation) this.s.allocation = allocate(this.work(), this.s.college);
    const options = this.s.snapshot ? { snapshot: this.s.snapshot } : {};
    this.s.solved = solve(this.s.college, this.work(), this.s.allocation, options);
    this.s.changeLog = [];
    this.s.violations = checkTimetable(this.s.college, this.work(), this.s.allocation, this.s.solved.entries, options);
    this.s.approved = null;
    this.s.version++;
    this.render();
    return { ok: true, version: this.s.version, ...this.timetableSummary() };
  }

  markUnavailable({ faculty, day, periods }) {
    if (!this.s.dept) return { ok: false, reason: "Upload the department's Excel sheet first, or load the sample." };
    const f = this.s.dept.faculty.find((x) => x.code === faculty);
    if (!f) return { ok: false, reason: `There is no faculty ${faculty} in this department.`, field: "faculty" };
    if (!this.s.college.days.includes(day)) return { ok: false, reason: `${day} is not a working day here.`, field: "day" };
    const max = this.s.college.periods.length;
    if (!periods.every((p) => p >= 1 && p <= max)) return { ok: false, reason: `Periods run from 1 to ${max}.`, field: "periods" };
    for (const p of periods) {
      if (!f.unavailable.some((u) => u.day === day && u.period === p)) f.unavailable.push({ day, period: p });
    }
    this.s.solved = null;
    this.s.violations = null;
    this.s.approved = null;
    this.s.version++;
    this.render();
    return { ok: true, version: this.s.version, faculty, unavailable: f.unavailable, next: "Build the timetable again so it takes effect." };
  }

  // ---------- rule book and options sheet ----------
  rulesSummary() {
    const d = this.s.dept ? prepareDept(this.s.dept) : null;
    if (!d) return { loaded: false };
    return {
      loaded: true,
      rules: RULES.map((r) => ({ rule: r.words[0], value: d.rules[r.key], toConfirm: Boolean(r.pending) })),
      notes: this.s.dept.ruleNotes ?? [],
    };
  }

  downloadOptionsSheet() {
    if (!this.s.dept) return { ok: false, reason: "Upload the department's Excel sheet first, or load the sample." };
    download(`${SITE.dept}-subject-options.xlsx`, writeXlsx([optionsSheet(this.s.dept)]), XLSX_TYPE);
    return { ok: true };
  }

  async importOptionsFile(file) {
    if (!this.s.dept) return { ok: false, reason: "Upload the department's Excel sheet first." };
    const sheets = await readXlsx(new Uint8Array(await file.arrayBuffer()));
    const sheet = sheets.find((x) => /option/i.test(x.name)) ?? sheets[0];
    const read = readOptions(sheet.rows, this.s.dept, sheet.name);
    const filled = read.choices.filter((c) => c.prefs.length).length;
    if (!filled) { this.s.optionsReport = read.issues; this.render(); return { ok: false, reason: "No choices found in that sheet.", problems: read.issues.slice(0, 10) }; }
    this.s.dept = { ...this.s.dept, choices: read.choices };
    this.s.optionsReport = read.issues;
    this.clearFrom("allocation");
    return { ok: true, version: this.s.version, staffWithChoices: filled, problems: read.issues.filter((i) => i.level !== "info").slice(0, 10) };
  }

  // Clear work that depends on what just changed, and bump the version.
  clearFrom(stage) {
    if (stage === "allocation") this.s.allocation = null;
    this.s.solved = null;
    this.s.violations = null;
    this.s.approved = null;
    this.s.changeLog = [];
    this.s.version++;
    this.render();
  }

  // ---------- staff requests to other departments (common subjects) ----------
  needsSummary() {
    if (!this.s.dept) return { loaded: false };
    const open = commonNeeds(this.work(), this.s.college);
    const status = (owner, subject) => this.s.requests.find((r) => r.owner === owner && r.subject === subject);
    return {
      loaded: true,
      stillToStaff: open.map((n) => {
        const r = status(n.owner, n.subject);
        return { owner: n.owner, subject: n.name, sections: n.sections.length, periodsPerSection: n.periodsPerSection, request: r ? { requestId: r.request.requestId, status: r.reply ? "answered" : "sent, waiting for the reply" } : null, offerChecked: this.s.capacities[n.owner] ? matchCapacity(n, this.s.capacities[n.owner]).note ?? null : null };
      }),
      answered: this.s.requests.filter((r) => r.reply).map((r) => ({ owner: r.owner, subject: r.request.subject.name, requestId: r.request.requestId, staff: r.reply.assignments.length, unstaffed: r.reply.unstaffed?.length ?? 0 })),
      partners: SITE.departments ?? {},
    };
  }

  // A capacity file from an owning department (uploaded, from the sample, or fetched from its site).
  useCapacity(capacity) {
    if (capacity?.format !== FORMATS.capacity) return { ok: false, reason: "That isn't a capacity file." };
    this.s.capacities[capacity.dept] = capacity;
    this.render();
    const matches = commonNeeds(this.work() ?? { subjects: [], sections: [] }, this.s.college).filter((n) => n.owner === capacity.dept).map((n) => ({ subject: n.name, ...matchCapacity(n, capacity) }));
    return { ok: true, from: capacity.dept, publishedAt: capacity.publishedAt, matches };
  }

  async checkOffer({ owner }) {
    if (!this.s.dept) return { ok: false, reason: "Upload the department's Excel sheet first, or load the sample." };
    if (this.s.capacities[owner]) return this.useCapacity(this.s.capacities[owner]);
    const base = SITE.departments?.[owner];
    if (!base) return { ok: false, reason: `There's no site address for ${owner}. Upload its capacity file instead.`, field: "owner" };
    try {
      const res = await fetch(new URL("capacity.json", base), { credentials: "omit" });
      if (!res.ok) return { ok: false, reason: `${owner}'s site answered ${res.status}. Upload its capacity file instead.` };
      return this.useCapacity(await res.json());
    } catch (error) {
      return { ok: false, reason: `Couldn't read ${owner}'s capacity from its site (${error.message}). Upload its capacity file instead, or ask its assistant.` };
    }
  }

  async loadSampleCapacity() {
    const res = await fetch(new URL(`./samples/${SITE.sampleCapacity}`, import.meta.url));
    return this.useCapacity(await res.json());
  }

  // plan: [{ window, sections }] from the owner's answer; without it, the owner's capacity file is used.
  async prepareRequest({ owner, subject, plan }) {
    if (!this.s.dept) return { ok: false, reason: "Upload the department's Excel sheet first, or load the sample." };
    const open = commonNeeds(this.work(), this.s.college).filter((n) => n.owner === owner);
    const need = subject ? open.find((n) => n.subject === subject || n.name.toLowerCase() === String(subject).toLowerCase() || n.printedCode === subject) : open[0];
    if (!need) return { ok: false, reason: `There's no common subject still to ask ${owner} for${subject ? ` called ${subject}` : ""}.`, field: subject ? "subject" : "owner" };
    let use = plan;
    if (!use?.length) {
      const capacity = this.s.capacities[owner];
      if (!capacity) return { ok: false, reason: `Check what ${owner} offers first, or give the plan from its answer.` };
      use = matchCapacity(need, capacity).plan;
    }
    const windows = new Set(windowsOf(this.s.college).map((w) => w.name));
    const bad = use.find((p) => !windows.has(p.window) || !Number.isInteger(p.sections) || p.sections < 1);
    if (bad) return { ok: false, reason: `The plan's windows must be ${[...windows].join(" or ")}, each with a whole number of sections.`, field: "plan" };
    const asked = use.reduce((n, p) => n + p.sections, 0);
    if (asked > need.sections.length) return { ok: false, reason: `The plan covers ${asked} sections, but ${need.sections.length} need ${need.name}.`, field: "plan" };
    const { request, localMap } = await makeRequest({ from: SITE.dept, need, plan: use });
    this.s.requests = this.s.requests.filter((r) => !(r.owner === owner && r.subject === need.subject && !r.reply)).concat([{ owner, subject: need.subject, request, localMap, reply: null }]);
    this.saveRequests();
    this.s.version++;
    this.render();
    return { ok: true, version: this.s.version, requestId: request.requestId, subject: need.name, sections: asked, of: need.sections.length, windows: use, next: `Ask the HOD whether to draft the email to ${owner}'s HOD (draft_department_email). The HOD sends it from their own mail.` };
  }

  downloadRequest(requestId) {
    const r = this.s.requests.find((x) => x.request.requestId === requestId);
    if (r) download(`${requestId}.request.json`, JSON.stringify(r.request, null, 2), "application/json");
  }

  async acceptReply(reply, source) {
    const entry = this.s.requests.find((r) => r.request.requestId === reply?.requestId);
    const v = await verifyReply(reply, entry?.request);
    if (!v.ok) return { ok: false, reason: `${source}: ${v.reason}` };
    entry.reply = reply;
    this.clearFrom("allocation");
    return { ok: true, version: this.s.version, from: reply.from, subject: entry.request.subject.name, staffLent: reply.assignments.length, unstaffed: reply.unstaffed ?? [], next: "Allocate and build again: the lent staff are now in." };
  }

  async importReplyFile(file) {
    const reply = await readJsonFile(file);
    return this.acceptReply(reply, file.name);
  }

  // For judges: the request this sample department would send, and the owner's sample reply to it.
  async loadSampleReply() {
    if (!this.s.dept) return { ok: false, reason: "Load the sample sheet first." };
    const results = [];
    for (const pair of SITE.sampleReplies ?? []) {
      const request = await (await fetch(new URL(`./samples/${pair.request}`, import.meta.url))).json();
      const reply = await (await fetch(new URL(`./samples/${pair.reply}`, import.meta.url))).json();
      if (!(await verifyRequest(request)).ok) return { ok: false, reason: `${pair.request} doesn't verify.` };
      const need = commonNeeds(this.s.dept, this.s.college).find((n) => n.owner === request.to && (n.subject === request.subject.code.replace(/\s+/g, "") || n.name === request.subject.name));
      if (!need) continue;
      const localMap = Object.fromEntries(request.sections.map((x, i) => [x.ref, need.sections[i]]));
      this.s.requests = this.s.requests.filter((r) => !(r.owner === request.to && r.subject === need.subject)).concat([{ owner: request.to, subject: need.subject, request, localMap, reply: null }]);
      results.push(await this.acceptReply(reply, `${pair.reply} (sample)`));
    }
    return results.length ? { ok: results.every((r) => r.ok), results } : { ok: false, reason: "No sample reply fits what this department still needs." };
  }

  // ---------- emails between departments: drafted here, sent by the HOD from their own mail ----------
  contacts() {
    return store.get(`ct-contacts-${SITE.dept}`, {});
  }

  otherDepartments() {
    return Object.entries(SITE.deptNames ?? {}).filter(([code]) => code !== SITE.dept).map(([code, name]) => ({ code, name, email: this.contacts()[code] ?? null }));
  }

  setDepartmentEmail({ dept, email }) {
    const code = String(dept ?? "").trim().toUpperCase();
    const others = this.otherDepartments().map((d) => d.code);
    if (!others.includes(code)) return { ok: false, reason: `Name one of: ${others.join(", ")}.`, field: "dept" };
    const value = String(email ?? "").trim();
    if (value && !EMAIL.test(value)) return { ok: false, reason: "That doesn't look like an email address.", field: "email" };
    const all = this.contacts();
    if (value) all[code] = value; else delete all[code];
    store.set(`ct-contacts-${SITE.dept}`, all);
    this.render();
    return { ok: true, dept: code, email: value || null };
  }

  // The sample sheet fills made-up addresses (".example" never delivers) where none are saved.
  useSampleContacts() {
    const all = this.contacts();
    for (const d of this.otherDepartments()) if (!all[d.code] && SITE.sampleContacts?.[d.code]) all[d.code] = SITE.sampleContacts[d.code];
    store.set(`ct-contacts-${SITE.dept}`, all);
  }

  saveRequests() {
    store.set(`ct-requests-${SITE.dept}`, this.s.requests.map(({ owner, subject, request, localMap }) => ({ owner, subject, request, localMap })));
  }

  // After a sheet loads: bring back requests sent from it, then add any reply that came by link.
  async restoreRequests() {
    if (!this.s.dept) return [];
    const needs = commonNeeds(this.s.dept, this.s.college);
    for (const saved of store.get(`ct-requests-${SITE.dept}`, [])) {
      const need = needs.find((n) => n.owner === saved.owner && n.subject === saved.subject);
      const fits = need && Object.values(saved.localMap ?? {}).every((sec) => need.sections.includes(sec));
      if (fits && !this.s.requests.some((r) => r.request.requestId === saved.request.requestId)) this.s.requests.push({ ...saved, reply: null });
    }
    const added = [];
    const waiting = [];
    for (const reply of this.s.pendingReplies) {
      const r = await this.acceptReply(reply, "the link in the email");
      if (r.ok) added.push({ from: r.from, subject: r.subject, staffLent: r.staffLent }); else waiting.push(reply);
    }
    this.s.pendingReplies = waiting;
    return added;
  }

  // A reply that arrived by link: used now if its request is on the page, otherwise kept until
  // the sheet it was sent from is loaded.
  async receiveReply(reply) {
    if (reply?.format !== FORMATS.reply) return { ok: false, reason: "That link doesn't hold a staff reply." };
    if (this.s.dept && this.s.requests.some((r) => r.request.requestId === reply.requestId)) return this.acceptReply(reply, "the link in the email");
    const saved = store.get(`ct-requests-${SITE.dept}`, []).some((r) => r.request.requestId === reply.requestId);
    if (!saved) return { ok: false, reason: `This reply answers request ${reply.requestId}, which wasn't sent from this browser. Open the link on the computer the request was sent from, or upload the reply file there.` };
    this.s.pendingReplies = this.s.pendingReplies.filter((x) => x.requestId !== reply.requestId).concat([reply]);
    this.render();
    return { ok: true, waiting: true, from: reply.from, next: "Load your department's sheet (the one the request was sent from); the reply's staff are added then." };
  }

  async openFromLink() {
    if (typeof location === "undefined" || !location.hash) return null;
    const got = await readFileLink(location.hash);
    if (!got) return null;
    history.replaceState(null, "", location.pathname + location.search);
    if (!got.file) return this.showBanner({ ok: false, reason: "That link is damaged or cut short. Ask for the email again, or use the attached file." });
    const r = got.kind === "request" ? await this.acceptIncoming(got.file, "The link in the email") : await this.receiveReply(got.file);
    return this.showBanner(r, got.kind);
  }

  showBanner(r, kind) {
    const text = !r.ok ? r.reason
      : kind === "request" ? `${r.from} asks for ${r.subject} staff (${r.sections} section(s)). Load your department's sheet in step 1, then answer it in step 6.`
      : r.waiting ? `A reply from ${r.from} is here. Load your department's sheet in step 1 and its staff are added.`
      : `${r.from}'s reply is in: ${r.staffLent} staff for ${r.subject}. Allocate and build again.`;
    replace("#link-banner", el("p", { class: r.ok ? "ok banner" : "bad banner" }, text));
    return r;
  }

  // what: "request" (to the department that teaches a common subject) or "reply" (back to the
  // department that asked). Only drafts: the HOD sends it from their own mail, or doesn't.
  async draftEmail({ what, dept, requestId }) {
    const code = dept ? String(dept).trim().toUpperCase() : null;
    const ourName = SITE.name;
    if (what === "reply") {
      const x = this.s.incoming.find((i) => i.reply && (requestId ? i.request.requestId === requestId : !code || i.request.from === code));
      if (!x) return { ok: false, reason: "Answer the request first; then the reply email can be drafted.", field: "requestId" };
      const to = x.request.from;
      const site = SITE.siteUrls?.[to];
      const link = site ? await fileLink(site, "reply", x.reply) : null;
      const given = x.reply.assignments.length;
      const open = (x.reply.unstaffed ?? []).length;
      const body = [`Dear ${SITE.deptNames?.[to] ?? to} HOD,`, "",
        `${ourName} can give staff for ${x.request.subject.name}: ${given} of ${x.request.sections.length} section(s) have staff${open ? `, ${open} still open` : ""}.`, "",
        link ? `Please open this link. It adds the staff to your timetable page:\n${link}` : `The reply file is attached (${x.request.requestId}.reply.json). Please upload it on your timetable page, in step 4.`, "",
        `The reply has staff codes and free periods only. Request ID: ${x.request.requestId}.`, "", "Thank you,", `HOD, ${ourName}`].join("\n");
      return this.keepDraft("reply", { toDept: to, requestId: x.request.requestId, needsFile: !link, ...emailDraft({ to: this.contacts()[to] ?? "", subject: `Staff for ${x.request.subject.name} from ${SITE.dept} (${x.request.requestId})`, body }) });
    }
    const r = this.s.requests.find((q) => !q.reply && (requestId ? q.request.requestId === requestId : !code || q.owner === code));
    if (!r) return { ok: false, reason: "Make the request first (Check what the department offers, then Make request); then the email can be drafted.", field: "dept" };
    const to = r.owner;
    const site = SITE.siteUrls?.[to];
    const link = site ? await fileLink(site, "request", r.request) : null;
    const body = [`Dear ${SITE.deptNames?.[to] ?? to} HOD,`, "",
      `${ourName} needs staff for ${r.request.subject.name}: ${r.request.sections.length} section(s), ${r.request.periodsPerSection} periods a week each (${countWindows(r.request.sections)}).`, "",
      link ? `Please open this link. It shows the request on your timetable page, where you can answer it from your staff's choices:\n${link}` : `The request file is attached (${r.request.requestId}.request.json). Please load it on your timetable page, in step 6, and answer it.`, "",
      `The request has section numbers and time windows only, no names. Request ID: ${r.request.requestId}.`, "", "Thank you,", `HOD, ${ourName}`].join("\n");
    return this.keepDraft("request", { toDept: to, requestId: r.request.requestId, needsFile: !link, ...emailDraft({ to: this.contacts()[to] ?? "", subject: `Staff request from ${SITE.dept}: ${r.request.subject.name}, ${r.request.sections.length} section(s) (${r.request.requestId})`, body }) });
  }

  keepDraft(kind, d) {
    this.s.drafts[kind] = d;
    this.render();
    return { ok: true, to: d.to || null, toDepartment: d.toDept, missingEmail: !d.to, subject: d.subject, body: d.body, attachFile: d.needsFile,
      next: `The draft is on the page with "Open in Gmail" and "Open in email app". The HOD checks it and sends it from their own mail; nothing has been sent.${d.to ? "" : ` There's no saved address for ${d.toDept}: ask the HOD for it (set_department_email), or they can type it in the email.`}${d.needsFile ? " This department's site address isn't set, so the HOD also attaches the downloaded file." : ""}` };
  }

  emailBox(kind) {
    const d = this.s.drafts[kind];
    if (!d) return null;
    const file = () => (kind === "request" ? this.downloadRequest(d.requestId) : this.downloadReply(d.requestId));
    const copy = () => navigator.clipboard?.writeText(`To: ${d.to}\nSubject: ${d.subject}\n\n${d.body}`);
    return el("div", { class: "draft" },
      el("p", {}, el("strong", {}, `Draft email to ${SITE.deptNames?.[d.toDept] ?? d.toDept}`), ". Nothing is sent until you send it from your own mail."),
      el("p", { class: "small" }, `To: ${d.to || "(no address saved: add it under Department email addresses, or type it in the email)"}`),
      el("p", { class: "small" }, `Subject: ${d.subject}`),
      el("pre", { class: "draft-body" }, d.body),
      el("div", { class: "row" },
        el("a", { class: "button", href: d.gmail, target: "_blank", rel: "noopener" }, "Open in Gmail"),
        el("a", { class: "button secondary", href: d.mailto }, "Open in email app"),
        el("button", { type: "button", class: "secondary", onclick: copy }, "Copy the email"),
        d.needsFile ? el("button", { type: "button", class: "secondary", onclick: file }, "Download the file to attach") : null));
  }

  // ---------- staff requests from other departments (this department owns common subjects) ----------
  getCapacity() {
    if (!this.s.dept) return { ok: false, reason: "This department's sheet isn't loaded on the page." };
    const offers = this.s.dept.offers ?? [];
    if (!offers.length) return { ok: false, reason: "This department offers no common subjects to others." };
    return { ok: true, ...makeCapacity(SITE.dept, offers) };
  }

  downloadCapacity() {
    const c = this.getCapacity();
    if (c.ok) download("capacity.json", JSON.stringify(makeCapacity(SITE.dept, this.s.dept.offers), null, 2), "application/json");
    return c;
  }

  async acceptIncoming(request, source) {
    const v = await verifyRequest(request);
    if (!v.ok) return { ok: false, reason: `${source}: ${v.reason}` };
    if (request.to !== SITE.dept) return { ok: false, reason: `${source} is addressed to ${request.to}, not ${SITE.dept}.` };
    this.s.incoming = this.s.incoming.filter((x) => x.request.requestId !== request.requestId).concat([{ request, reply: null, source }]);
    this.s.version++;
    this.render();
    return { ok: true, version: this.s.version, requestId: request.requestId, from: request.from, subject: request.subject.name, sections: request.sections.length, periodsPerSection: request.periodsPerSection, next: this.s.dept ? "Answer it: staff are picked from those who chose this subject, then the lightest load." : "Load this department's sheet first, then answer it." };
  }

  async importRequestFile(file) {
    return this.acceptIncoming(await readJsonFile(file), file.name);
  }

  async loadSampleRequest() {
    const request = await (await fetch(new URL(`./samples/${SITE.sampleRequest}`, import.meta.url))).json();
    return this.acceptIncoming(request, `${SITE.sampleRequest} (sample)`);
  }

  async answerIncoming({ requestId }) {
    if (!this.s.dept) return { ok: false, reason: "Upload this department's Excel sheet first, or load the sample." };
    const entry = this.s.incoming.find((x) => x.request.requestId === requestId) ?? (requestId ? null : this.s.incoming.find((x) => !x.reply));
    if (!entry) return { ok: false, reason: requestId ? `There's no loaded request ${requestId}.` : "No request is waiting.", field: "requestId" };
    const answer = await answerRequest(this.s.college, this.s.dept, entry.request, this.s.ledger);
    entry.reply = answer.reply;
    this.s.ledger = answer.ledger;
    this.s.version++;
    this.render();
    return { ok: true, version: this.s.version, requestId: entry.request.requestId, to: entry.request.from, staffGiven: answer.reply.assignments.map((a) => a.staff), fromTheirChoices: answer.chosen, unstaffed: answer.reply.unstaffed, next: `Ask the HOD whether to draft the reply email to ${entry.request.from}'s HOD (draft_department_email with what "reply"). The HOD sends it from their own mail.` };
  }

  downloadReply(requestId) {
    const r = this.s.incoming.find((x) => x.request.requestId === requestId);
    if (r?.reply) download(`${requestId}.reply.json`, JSON.stringify(r.reply, null, 2), "application/json");
  }

  incomingSummary() {
    return this.s.incoming.map((x) => ({ requestId: x.request.requestId, from: x.request.from, subject: x.request.subject.name, sections: x.request.sections.length, answered: Boolean(x.reply), staffGiven: x.reply?.assignments.length ?? 0 }));
  }

  // A mid-semester disruption: move as few lessons as possible, and log every move with its reason.
  async repairDisruption({ faculty, room, day, periods, note }) {
    if (!this.s.solved) return { ok: false, reason: "Build the timetable first." };
    if (Boolean(faculty) === Boolean(room)) return { ok: false, reason: "Name either one faculty or one room.", field: faculty ? "room" : "faculty" };
    if (!this.s.college.days.includes(day)) return { ok: false, reason: `${day} is not a working day here.`, field: "day" };
    const max = this.s.college.periods.length;
    if (!periods?.length || !periods.every((p) => p >= 1 && p <= max)) return { ok: false, reason: `Periods run from 1 to ${max}.`, field: "periods" };
    const event = { day, periods: [...new Set(periods)].sort((a, b) => a - b), ...(faculty ? { faculty } : { room }), ...(note ? { note: String(note).slice(0, 80) } : {}) };
    const options = this.s.snapshot ? { snapshot: this.s.snapshot } : {};
    const r = repairTimetable(this.s.college, this.work(), this.s.allocation, this.s.solved.entries, event, options);
    if (r.reason && r.ok === false && !r.unrepaired) return r;
    if (!r.ok) return { ok: false, reason: `It can't be repaired by small moves: ${r.unrepaired.length} lesson(s) have no free slot. Nothing was changed.`, unrepaired: r.unrepaired };
    const violations = checkTimetable(this.s.college, this.work(), this.s.allocation, r.entries, options);
    if (violations.length) return { ok: false, reason: `The repair broke ${violations.length} rule(s), so nothing was changed.`, problems: violations.slice(0, 5) };
    const before = await canonicalJsonHash(this.s.solved.entries);
    const after = await canonicalJsonHash(r.entries);
    this.s.changeLog.push({ at: new Date().toISOString(), event: r.reason, moved: r.moved, before: before.slice(0, 16), after: after.slice(0, 16) });
    this.s.solved = { ...this.s.solved, entries: r.entries };
    this.s.violations = violations;
    this.s.approved = null;
    this.s.version++;
    this.render();
    return { ok: true, version: this.s.version, event: r.reason, lessonsMoved: r.displacedCount, unchanged: r.unchanged, moved: r.moved, next: "Approve again: the change cleared the earlier approval." };
  }

  checkApproval({ expectedVersion }) {
    if (!this.s.solved) return { ok: false, reason: "There's no timetable to approve yet. Build it first." };
    if (expectedVersion !== this.s.version) return { ok: false, reason: `The page changed since you looked (version ${this.s.version}, not ${expectedVersion}). Read the state again.` };
    if (this.s.solved.unplaced.length) return { ok: false, reason: `${this.s.solved.unplaced.length} lesson(s) aren't placed yet, so this can't be approved.` };
    if (this.s.violations.length) return { ok: false, reason: `The rule check found ${this.s.violations.length} problem(s), so this can't be approved.` };
    if (this.s.approved) return { ok: false, reason: "This timetable is already approved." };
    return {
      ok: true,
      details: {
        "Department": `${SITE.name} (${SITE.dept})`,
        "Sections": this.s.dept.sections.length,
        "Lessons placed": this.s.solved.entries.length,
        "Rule problems": 0,
        "College bookings used": this.s.snapshotInfo ? `yes, loaded ${this.s.snapshotInfo.loadedAt}` : "no (the principal may find clashes)",
      },
    };
  }

  async approveDraft({ expectedVersion }) {
    const check = this.checkApproval({ expectedVersion });
    if (!check.ok) return check;
    const bundle = await makeBundle({ dept: this.work(), allocation: this.s.allocation, solved: this.s.solved, approvedBy: `HOD, ${SITE.dept}`, approvedAt: new Date().toISOString() });
    this.s.approved = bundle;
    this.s.version++;
    this.render();
    return { ok: true, approvedAt: bundle.approvedAt, fingerprint: bundle.timetableHash, next: "Download the approved bundle and send it to the principal's site." };
  }

  // ---------- reads ----------
  importSummary() {
    const r = this.s.report;
    if (!r) return { loaded: false, message: "No Excel sheet loaded yet." };
    return {
      loaded: true, source: this.s.source, usable: r.ok, stats: r.stats,
      problems: r.issues.filter((i) => i.level !== "info").slice(0, 25),
      notes: r.issues.filter((i) => i.level === "info").slice(0, 10).map((i) => i.message),
    };
  }

  allocationSummary() {
    const a = this.s.allocation;
    if (!a) return { allocated: false };
    const notChosen = a.assignments.filter((x) => !x.chosen && x.source === "department" && x.role !== "support").map((x) => ({ faculty: x.faculty, subject: this.subjectLabel(x.subject), sections: x.sections }));
    return {
      allocated: true, balance: a.balance, facultyWithoutSubject: a.withoutSubject,
      notChosen, unassigned: a.unassigned.map((u) => ({ subject: this.subjectLabel(u.subject), sections: u.sections, reason: u.reason })),
      teachingLoads: a.loads, sharedDutyLoads: a.supportLoads, totalLoads: a.totals, sectionsPerFaculty: a.sectionsPerFaculty,
      note: "Teaching is a faculty's own subjects (theory and its lab in a section count as one subject). Shared duties are second faculty on a lab and project co-guide.",
    };
  }

  timetableSummary() {
    const t = this.s.solved;
    if (!t) return { built: false };
    return {
      built: true, lessons: t.lessonCount, placed: t.entries.length, ms: t.ms,
      notPlaced: t.unplaced.map((u) => ({ lesson: u.lessonId, sections: u.sections, why: u.why })),
      ruleProblems: (this.s.violations ?? []).slice(0, 20),
      usedCollegeBookings: Boolean(this.s.snapshot),
      changesSinceBuild: this.s.changeLog.map((c) => ({ at: c.at, event: c.event, lessonsMoved: c.moved.length })),
    };
  }

  snapshotSummary() {
    if (!this.s.snapshot) return { loaded: false };
    return {
      loaded: true, ...this.s.snapshotInfo,
      sharedFacultyBooked: Object.keys(this.s.snapshot.faculty).length,
      sharedRoomsBooked: Object.keys(this.s.snapshot.rooms).length,
    };
  }

  subjectLabel(code) {
    const s = prepareDept(this.s.dept ?? { subjects: [] }).subjects.find((x) => x.code === code);
    return s ? (s.codeGiven ? `${s.printedCode ?? s.code} ${s.name}` : s.name) : code;
  }

  getState() {
    return {
      department: `${SITE.name} (${SITE.dept})`, version: this.s.version,
      import: this.importSummary(), allocation: this.allocationSummary(),
      collegeBookings: this.snapshotSummary(), timetable: this.timetableSummary(),
      approved: this.s.approved ? { approvedAt: this.s.approved.approvedAt, fingerprint: this.s.approved.timetableHash } : null,
      sections: (this.s.dept?.sections ?? []).map((s) => s.id),
      faculty: (this.s.dept?.faculty ?? []).map((f) => f.code),
      notes: "Faculty remarks from the sheet are kept as text only and never change a rule.",
      links: { collegeSharedBookings: SITE.collegeBase, departments: SITE.departments ?? {} },
      ruleBook: this.rulesSummary(),
      commonSubjects: this.needsSummary(),
      requestsFromOtherDepartments: this.incomingSummary(),
      shortage: this.s.allocation?.shortage ?? null,
      departmentEmails: this.otherDepartments().map((d) => ({ dept: d.code, name: d.name, emailSaved: Boolean(d.email) })),
      repliesWaitingForSheet: this.s.pendingReplies.map((x) => x.from),
      emailDrafts: Object.fromEntries(Object.entries(this.s.drafts).filter(([, d]) => d).map(([k, d]) => [k, { to: d.to || null, toDepartment: d.toDept, subject: d.subject }])),
    };
  }

  sectionWeek({ section }) {
    if (!this.s.solved) return { ok: false, reason: "Build the timetable first." };
    if (!this.s.dept.sections.some((s) => s.id === section)) return { ok: false, reason: `There is no section ${section}.`, field: "section" };
    const sheet = timetableSheets(this.s.college, this.work(), this.s.solved.entries).find((x) => x.name === section);
    return { ok: true, section, rows: sheet.rows };
  }

  facultyWeek({ faculty }) {
    if (!this.s.solved) return { ok: false, reason: "Build the timetable first." };
    const sheet = timetableSheets(this.s.college, this.work(), this.s.solved.entries).find((x) => x.name === "Faculty");
    const row = sheet.rows.find((r) => r[0] === faculty);
    if (!row) return { ok: false, reason: `There is no faculty ${faculty} in this department.`, field: "faculty" };
    return { ok: true, faculty, periods: row[1], week: Object.fromEntries(sheet.rows[0].slice(2).map((d, i) => [d, row[i + 2] || "free"])) };
  }

  // ---------- downloads (page only) ----------
  downloadTemplate() {
    const blank = templateSheets({ dept: SITE.dept, name: SITE.name, sections: [], subjects: [], faculty: [], choices: [], rooms: [], electiveGroups: [] });
    download(`${SITE.dept}-timetable-template.xlsx`, writeXlsx(blank), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  }

  downloadExcel() {
    if (!this.s.solved) return;
    const info = this.s.approved ?? {};
    const audit = { ...info, allocation: this.s.allocation, changeLog: this.s.changeLog };
    download(`${SITE.dept}-timetable${this.s.approved ? "-approved" : "-draft"}.xlsx`, writeXlsx(timetableSheets(this.s.college, this.work(), this.s.solved.entries, audit)), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  }

  downloadBundle() {
    if (!this.s.approved) return;
    download(`${SITE.dept}-approved.bundle.json`, JSON.stringify(this.s.approved, null, 2), "application/json");
  }

  // ---------- rendering ----------
  render() {
    if (typeof document === "undefined") return;
    const s = this.s;
    const r = s.report;
    replace("#import-result", r
      ? [el("p", {}, `${s.source}: ${r.stats.sections} sections, ${r.stats.subjects} subjects, ${r.stats.faculty} faculty, ${r.stats.choices} choice lists, ${r.stats.rooms} rooms.`),
        r.ok ? el("p", { class: "ok" }, "Ready to allocate.") : el("p", { class: "bad" }, `${r.stats.errors} problem(s) to fix in the sheet before going on.`),
        issueList(r.issues)]
      : el("p", {}, "No sheet loaded yet."));

    const rb = this.rulesSummary();
    replace("#rules-result", rb.loaded
      ? [el("table", { class: "list" }, el("tbody", {}, rb.rules.map((r) => el("tr", {}, el("td", {}, r.rule), el("td", {}, typeof r.value === "boolean" ? (r.value ? "yes" : "no") : r.value), el("td", { class: "small" }, r.toConfirm ? "to confirm" : ""))))),
        rb.notes.length ? el("p", { class: "small" }, `Kept as notes (not rules yet): ${rb.notes.join("; ")}`) : null]
      : el("p", {}, "Load the sheet to see its rule book."));

    replace("#options-result", s.optionsReport
      ? [el("p", {}, `Choices read for ${(s.dept?.choices ?? []).filter((c) => c.prefs.length).length} staff.`), issueList(s.optionsReport)]
      : el("p", {}, s.dept ? `Choices from the uploaded sheet: ${(s.dept.choices ?? []).filter((c) => c.prefs.length).length} staff.` : ""));

    const needs = this.needsSummary();
    replace("#needs-result", needs.loaded
      ? [needs.stillToStaff.length ? el("p", {}, "Common subjects still to staff:") : el("p", { class: "ok" }, "Every common subject has staff."),
        el("ul", { class: "issues" }, needs.stillToStaff.map((n) => el("li", {},
          `${n.subject}: ${n.sections} section(s), ${n.periodsPerSection} periods each, from ${n.owner}. `,
          n.offerChecked ? `${n.owner} offers: ${n.offerChecked} ` : "",
          n.request ? `Request ${n.request.requestId}: ${n.request.status}. ` : "",
          el("button", { type: "button", class: "secondary", onclick: () => this.checkOffer({ owner: n.owner }).then((r) => { if (!r.ok) replace("#needs-error", el("p", { class: "bad" }, r.reason)); }) }, `Check what ${n.owner} offers`),
          " ",
          el("button", { type: "button", class: "secondary", onclick: () => this.prepareRequest({ owner: n.owner, subject: n.subject }).then((r) => { if (!r.ok) replace("#needs-error", el("p", { class: "bad" }, r.reason)); }) }, "Make request file"),
          n.request ? [" ", el("button", { type: "button", onclick: () => this.draftEmail({ what: "request", requestId: n.request.requestId }) }, `Draft email to ${n.owner}`),
            " ", el("button", { type: "button", class: "secondary", onclick: () => this.downloadRequest(n.request.requestId) }, "Download request file")] : null))),
        needs.answered.length ? el("p", { class: "ok" }, `Answered: ${needs.answered.map((x) => `${x.subject} from ${x.owner} (${x.staff} staff)`).join(", ")}.`) : null]
      : el("p", {}, "Load the sheet first."));

    const inc = this.incomingSummary();
    const offers = s.dept?.offers ?? [];
    replace("#incoming-result", [
      el("p", { class: "small" }, offers.length ? `This department offers: ${[...new Set(offers.map((o) => o.name))].join(", ")} (${offers.map((o) => `${o.sections} section(s) ${o.window}`).join(", ")}).` : "This department offers no common subjects to others."),
      inc.length ? el("ul", { class: "issues" }, inc.map((x) => el("li", {}, `${x.from} asks for ${x.subject}, ${x.sections} section(s). `,
        x.answered ? [`Answered with ${x.staffGiven} staff. `, el("button", { type: "button", onclick: () => this.draftEmail({ what: "reply", requestId: x.requestId }) }, `Draft reply email to ${x.from}`),
          " ", el("button", { type: "button", class: "secondary", onclick: () => this.downloadReply(x.requestId) }, "Download reply file")]
          : el("button", { type: "button", onclick: () => this.answerIncoming({ requestId: x.requestId }) }, "Answer this request")))) : null,
    ]);

    replace("#request-email", this.emailBox("request"));
    replace("#reply-email", this.emailBox("reply"));
    replace("#contacts-result", el("div", {}, this.otherDepartments().map((d) => {
      const input = el("input", { type: "email", value: d.email ?? "", placeholder: "hod@your-college.edu", "aria-label": `${d.name} email` });
      return el("div", { class: "row" }, el("span", { class: "contact-name" }, d.name), input,
        el("button", { type: "button", class: "secondary", onclick: () => { const r = this.setDepartmentEmail({ dept: d.code, email: input.value }); if (!r.ok) replace("#needs-error", el("p", { class: "bad" }, r.reason)); } }, "Save"));
    })));
    if (s.pendingReplies.length && !s.dept) replace("#link-banner", el("p", { class: "ok banner" }, `A reply from ${s.pendingReplies.map((x) => x.from).join(", ")} is waiting. Load your department's sheet in step 1 and its staff are added.`));

    const a = s.allocation;
    replace("#allocation-result", a
      ? [el("p", {}, `Teaching: average ${a.balance.average} periods a week (lightest ${a.balance.min}, heaviest ${a.balance.max}). With shared duties: average ${a.balance.withShared.average} (${a.balance.withShared.min} to ${a.balance.withShared.max}). Faculty without a subject: ${a.withoutSubject.length ? a.withoutSubject.join(", ") : "none"}.`),
        a.shortage?.length ? el("p", { class: "bad" }, `Shortage report: ${a.shortage.length} staff are under the rule book's minimum (${a.shortage.map((x) => `${x.faculty} ${x.periods}`).slice(0, 12).join(", ")}${a.shortage.length > 12 ? ", ..." : ""}). The subjects give ${a.balance.withShared.totalLoad} periods; the minimum for everyone is ${a.balance.minimumNeeded}.`) : el("p", { class: "ok" }, "Everyone is within the rule book's minimum and maximum."),
        a.unassigned.length ? el("p", { class: "bad" }, `${a.unassigned.length} teaching load(s) have nobody free to take them.`) : null,
        el("table", { class: "list" }, el("thead", {}, el("tr", {}, ["Faculty", "Teaching", "Shared duties", "Total", "Subjects (sections)"].map((h) => el("th", {}, h)))),
          el("tbody", {}, s.dept.faculty.map((f) => {
            const mine = a.assignments.filter((x) => x.faculty === f.code);
            const label = (x) => `${x.role === "support" ? (x.inRoom === false ? "Co-guide: " : "Second faculty: ") : ""}${this.subjectLabel(x.subject)} (${x.sections.join("+")}${x.batch > 1 ? ` B${x.batch}` : ""})`;
            const chip = (x) => (x.role === "support" ? "chip" : x.chosen ? "chip" : "chip not-chosen");
            return el("tr", {}, el("td", {}, f.code), el("td", {}, a.loads[f.code] ?? 0), el("td", {}, a.supportLoads[f.code] ?? 0), el("td", {}, a.totals[f.code] ?? 0),
              el("td", {}, mine.map((x) => el("span", { class: chip(x), title: x.role === "support" ? "Shared duty" : x.chosen ? `Choice ${x.prefRank}` : "Not one of their choices: HOD to review" }, label(x)))));
          })))]
      : el("p", {}, "Not allocated yet."));

    replace("#snapshot-result", s.snapshot
      ? el("p", {}, `Loaded from ${s.snapshotInfo.from} at ${s.snapshotInfo.loadedAt}: ${Object.keys(s.snapshot.faculty).length} shared faculty and ${Object.keys(s.snapshot.rooms).length} shared rooms already booked by ${s.snapshotInfo.departments.join(", ") || "no department yet"}.`)
      : el("p", {}, "Not loaded. Without it, the principal's check may find clashes with other departments."));

    const t = s.solved;
    const select = $("#section-pick");
    if (select && s.dept) {
      const current = select.value;
      replace(select, s.dept.sections.map((x) => el("option", { value: x.id, selected: x.id === current }, x.id)));
    }
    replace("#timetable-result", t
      ? [el("p", {}, `${t.entries.length} of ${t.lessonCount} lessons placed in ${t.ms} ms. Rule problems: ${s.violations.length}. Not placed: ${t.unplaced.length}.`),
        t.unplaced.length ? el("ul", { class: "issues" }, t.unplaced.map((u) => el("li", { class: "error" }, `${u.lessonId}: ${u.why.join("; ")}`))) : null,
        s.violations.length ? issueList(s.violations.map((v) => ({ level: "error", message: `${v.rule}: ${v.detail}` }))) : el("p", { class: "ok" }, "Every hard rule checked: no problems.")]
      : el("p", {}, "Not built yet."));
    if (t && select) {
      const sec = select.value || s.dept.sections[0]?.id;
      const sheet = timetableSheets(s.college, this.work(), t.entries).find((x) => x.name === sec);
      replace("#timetable-grid", sheet ? gridTable(sheet.rows, `${sec} week`) : "");
    } else {
      replace("#timetable-grid");
    }

    replace("#approve-result", s.approved
      ? [el("p", { class: "ok" }, `Approved at ${s.approved.approvedAt}. Fingerprint ${s.approved.timetableHash.slice(0, 16)}…`),
        el("button", { type: "button", onclick: () => this.downloadBundle() }, "Download approved bundle for the principal")]
      : el("p", {}, t ? "Not approved yet." : "Build the timetable first."));
    const excel = $("#download-excel");
    if (excel) excel.disabled = !t;
    const version = $("#page-version");
    if (version) version.textContent = String(s.version);
  }

  // ---------- page buttons ----------
  wire() {
    $("#file-input")?.addEventListener("change", async (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      try { await this.importFile(file); } catch (error) { replace("#import-result", el("p", { class: "bad" }, `Couldn't read that file: ${error.message}`)); }
    });
    $("#load-sample")?.addEventListener("click", () => this.loadSample());
    $("#download-template")?.addEventListener("click", () => this.downloadTemplate());
    $("#allocate")?.addEventListener("click", () => this.allocateFaculty());
    $("#load-snapshot")?.addEventListener("click", async () => {
      const r = await this.loadCollegeSnapshot();
      if (!r.ok) replace("#snapshot-result", el("p", { class: "bad" }, r.reason));
    });
    $("#build")?.addEventListener("click", () => this.buildTimetable());
    $("#download-options")?.addEventListener("click", () => this.downloadOptionsSheet());
    const onFile = (id, fn, out) => $(id)?.addEventListener("change", async (event) => {
      for (const file of event.target.files ?? []) {
        const r = await fn(file);
        if (!r.ok) replace(out, el("p", { class: "bad" }, r.reason));
      }
      event.target.value = "";
    });
    onFile("#bookings-input", async (f) => this.useSnapshot(await readJsonFile(f), f.name), "#snapshot-result");
    onFile("#options-input", (f) => this.importOptionsFile(f), "#options-result");
    onFile("#capacity-input", async (f) => this.useCapacity(await readJsonFile(f)), "#needs-error");
    onFile("#reply-input", (f) => this.importReplyFile(f), "#needs-error");
    onFile("#request-input", (f) => this.importRequestFile(f), "#incoming-error");
    const show = (out) => (r) => { if (!r.ok) replace(out, el("p", { class: "bad" }, r.reason)); else replace(out); };
    $("#load-sample-capacity")?.addEventListener("click", () => this.loadSampleCapacity().then(show("#needs-error")));
    $("#load-sample-reply")?.addEventListener("click", () => this.loadSampleReply().then(show("#needs-error")));
    $("#load-sample-request")?.addEventListener("click", () => this.loadSampleRequest().then(show("#incoming-error")));
    $("#download-capacity")?.addEventListener("click", () => show("#incoming-error")(this.downloadCapacity()));
    $("#section-pick")?.addEventListener("change", () => this.render());
    $("#download-excel")?.addEventListener("click", () => this.downloadExcel());
    $("#approve")?.addEventListener("click", async () => {
      const check = this.checkApproval({ expectedVersion: this.s.version });
      if (!check.ok) { replace("#approve-result", el("p", { class: "bad" }, check.reason)); return; }
      const lines = Object.entries(check.details).map(([k, v]) => `${k}: ${v}`).join("\n");
      if (window.confirm(`Approve and lock this timetable?\n\n${lines}\n\nAfter this, changes need a new approval.`)) await this.approveDraft({ expectedVersion: this.s.version });
    });
    this.loadCollege().then(() => this.render()).then(() => this.openFromLink());
    window.addEventListener("hashchange", () => this.openFromLink());
  }
}

export class App {
  static page = new DeptPage();
}

if (typeof window !== "undefined") {
  App.page.wire();
}
