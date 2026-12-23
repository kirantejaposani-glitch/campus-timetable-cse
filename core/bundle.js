// The approved department timetable, with fingerprints so any later change shows.
import { canonicalJson, sha256Hex } from "./model.js";

export async function makeBundle({ dept, allocation, solved, approvedBy, approvedAt }) {
  const inputHash = await sha256Hex(canonicalJson({ dept, allocation: allocation.assignments }));
  const timetableHash = await sha256Hex(canonicalJson(solved.entries));
  return { dept: dept.dept, approvedBy, approvedAt, entries: solved.entries, inputHash, timetableHash };
}

export async function verifyBundle(bundle) {
  const again = await sha256Hex(canonicalJson(bundle.entries));
  return again === bundle.timetableHash;
}
