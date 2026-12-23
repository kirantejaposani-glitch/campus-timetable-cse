// The subject-options sheet the HOD shares with the staff: one row per staff code, one column
// per subject, and each person writes 1, 2 or 3 under the subjects they want.
// A number grid avoids typos in subject names, and works the same in Excel and Google Sheets.
import { prepareDept } from "./model.js";

const label = (s) => (s.codeGiven ? `${s.printedCode ?? s.code} ${s.name}` : s.name);

// The department's own subjects (the ones its staff choose from).
export function optionSubjects(input) {
  const dept = prepareDept(input);
  return dept.subjects.filter((s) => s.taughtBy === dept.dept && (s.kind !== "lab" || s.family === s.code));
}

export function optionsSheet(input) {
  const dept = prepareDept(input);
  const subjects = optionSubjects(dept);
  const n = dept.rules.choicesPerPerson;
  return {
    name: "Options",
    rows: [
      [`Write 1 for your first choice, 2 for your second${n > 2 ? `, up to ${n}` : ""}. Leave the rest empty. A lab goes with its theory.`],
      ["Staff code", ...subjects.map(label)],
      ...dept.faculty.map((f) => [f.code, ...subjects.map(() => "")]),
    ],
  };
}

// Read a filled options sheet back into choices. Returns { choices, issues }.
export function readOptions(rows, input, sheetName = "Options") {
  const dept = prepareDept(input);
  const subjects = optionSubjects(dept);
  const n = dept.rules.choicesPerPerson;
  const issues = [];
  const header = rows.findIndex((r) => String(r?.[0] ?? "").trim().toLowerCase().startsWith("staff"));
  if (header === -1) return { choices: [], issues: [{ level: "error", sheet: sheetName, row: null, message: "No header row starting with \"Staff code\" found." }] };
  const key = (t) => String(t ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  const byLabel = new Map();
  for (const sub of subjects) {
    for (const k of [label(sub), `${sub.code} ${sub.name}`, sub.name, sub.printedCode, sub.code]) if (k) byLabel.set(key(k), sub.code);
  }
  const columns = rows[header].slice(1).map((h) => byLabel.get(key(h)) ?? null);
  columns.forEach((c, i) => { if (!c && rows[header][i + 1]) issues.push({ level: "warning", sheet: sheetName, row: header + 1, message: `Column "${rows[header][i + 1]}" doesn't match a subject. It was skipped.` }); });
  const staff = new Set(dept.faculty.map((f) => f.code));
  const choices = [];
  for (let r = header + 1; r < rows.length; r++) {
    const row = rows[r] ?? [];
    const code = String(row[0] ?? "").trim();
    if (!code) continue;
    if (!staff.has(code)) { issues.push({ level: "warning", sheet: sheetName, row: r + 1, message: `${code} isn't on the Faculty sheet. The row was skipped.` }); continue; }
    const ranked = [];
    row.slice(1).forEach((cell, i) => {
      if (cell === "" || cell === null || cell === undefined || !columns[i]) return;
      const v = Number(String(cell).trim());
      if (!Number.isInteger(v) || v < 1 || v > n) { issues.push({ level: "warning", sheet: sheetName, row: r + 1, message: `${code}: "${cell}" isn't a choice from 1 to ${n}. It was skipped.` }); return; }
      ranked.push({ v, subject: columns[i] });
    });
    ranked.sort((a, b) => a.v - b.v);
    const seen = new Set();
    for (const x of ranked) {
      if (seen.has(x.v)) issues.push({ level: "warning", sheet: sheetName, row: r + 1, message: `${code} wrote ${x.v} more than once. The first one counts.` });
      seen.add(x.v);
    }
    const prefs = ranked.filter((x, i) => i === 0 || ranked[i - 1].v !== x.v).map((x) => x.subject);
    if (!prefs.length) issues.push({ level: "info", sheet: sheetName, row: r + 1, message: `${code} made no choice. They'll be given what's left, for the HOD to review.` });
    choices.push({ faculty: code, prefs });
  }
  return { choices, issues };
}
