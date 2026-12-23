// The rule book: each department's rules as data, read from a "Rules" sheet in its Excel file.
// A department changes a number in its sheet, not the code.
//
// To add a new rule: add one entry to RULES below (key, words a sheet may use, kind, default),
// then use rules.<key> where it applies. A row the code doesn't know yet is kept as a note and
// reported, so nothing in the sheet is silently lost.
//
// Values marked "pending" wait on the college's answers and are only defaults.

export const RULES = [
  { key: "minWeek", words: ["min periods per week per person", "minimum periods per week", "min per week", "minimum workload"], kind: "number", default: 16, about: "Each person teaches at least this many periods a week (shortage report below it)." },
  { key: "maxWeek", words: ["max periods per week per person", "maximum periods per week", "max per week", "maximum workload"], kind: "number", default: 24, about: "Each person teaches at most this many periods a week." },
  { key: "dutiesCount", words: ["shared duties count in workload", "duties count in workload", "lab second staff counts in workload"], kind: "yesno", default: true, pending: true, about: "Whether being the second staff in a lab, or a project co-guide, counts in the 16 to 24." },
  { key: "labBlock", words: ["lab block periods", "lab periods in a row", "lab block"], kind: "number", default: 2, about: "A lab is one block of this many periods, never across lunch." },
  { key: "labSessionsPerWeek", words: ["lab sessions per week", "lab blocks per week", "lab repeats per week"], kind: "number", default: 1, pending: true, about: "How many lab blocks a section has for one lab in a week." },
  { key: "labSecondStaff", words: ["second staff in a lab", "lab second staff", "lab assistant staff"], kind: "number", default: 1, pending: true, about: "Extra staff present in each lab block." },
  { key: "samePeriodMaxDays", words: ["same subject same period max days", "same period max days", "same time max days"], kind: "number", default: 2, pending: true, about: "A section's subject may sit at the same period on at most this many days." },
  { key: "maxDay", words: ["max periods per day per person", "max per day", "daily limit"], kind: "number", default: 5, about: "Each person teaches at most this many periods a day." },
  { key: "maxConsecutive", words: ["max periods in a row", "max in a row", "consecutive limit"], kind: "number", default: 3, about: "Each person teaches at most this many periods in a row (lunch breaks a run)." },
  { key: "choicesPerPerson", words: ["choices per person", "options per person", "number of choices"], kind: "number", default: 3, pending: true, about: "How many subjects each person ranks in the options sheet." },
];

export const DEFAULT_RULES = Object.fromEntries(RULES.map((r) => [r.key, r.default]));

const norm = (v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function readValue(rule, raw) {
  if (rule.kind === "yesno") {
    const t = norm(raw);
    if (["yes", "y", "true", "1"].includes(t)) return { value: true };
    if (["no", "n", "false", "0"].includes(t)) return { value: false };
    return { problem: `"${raw}" should be yes or no.` };
  }
  const n = Number(String(raw ?? "").trim());
  if (!Number.isFinite(n) || n < 0) return { problem: `"${raw}" should be a number.` };
  return { value: n };
}

// rows: the Rules sheet's rows, first row "Rule", "Value" (any other order is fine).
export function readRules(rows, sheetName = "Rules") {
  const rules = { ...DEFAULT_RULES };
  const issues = [];
  const notes = [];
  const set = new Set();
  for (let i = 0; i < (rows ?? []).length; i++) {
    const [label, raw] = rows[i];
    const key = norm(label);
    if (!key || key === "rule" || key === "rules") continue;
    const rule = RULES.find((r) => r.words.includes(key) || norm(r.key) === key);
    if (!rule) {
      notes.push(String(label));
      issues.push({ level: "info", sheet: sheetName, row: i + 1, message: `"${label}" isn't a rule the code knows yet. It's kept as a note and changes nothing.` });
      continue;
    }
    const v = readValue(rule, raw);
    if (v.problem) { issues.push({ level: "error", sheet: sheetName, row: i + 1, message: `${label}: ${v.problem}` }); continue; }
    rules[rule.key] = v.value;
    set.add(rule.key);
  }
  if (rules.minWeek > rules.maxWeek) issues.push({ level: "error", sheet: sheetName, row: null, message: `The minimum (${rules.minWeek}) is above the maximum (${rules.maxWeek}).` });
  return { rules, issues, notes, fromSheet: [...set] };
}

// The Rules sheet for a template or an export: one row per rule, with what it means.
export function rulesSheet(rules = DEFAULT_RULES) {
  const show = (r) => (r.kind === "yesno" ? (rules[r.key] ? "yes" : "no") : rules[r.key]);
  return { name: "Rules", rows: [["Rule", "Value", "What it means"], ...RULES.map((r) => [r.words[0], show(r), `${r.about}${r.pending ? " (to confirm)" : ""}`])] };
}

export function withDefaults(rules) {
  return { ...DEFAULT_RULES, ...(rules ?? {}) };
}
