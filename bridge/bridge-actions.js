// What a department site shares with other department sites' assistants: what it offers for
// common subjects (aggregate capacity: subject, time window, number of sections). No staff codes,
// names, choices or timetables. Runs in a hidden frame on this site, reading the published file.
import { SITE } from "../site-config.js";

class BridgeActions {
  static CALLERS = SITE.departmentOrigins ?? [];

  static registerActions(actions) {
    actions.register({
      name: "get_capacity",
      description: "Read what this department offers other departments for common subjects: per subject, per time window (morning, afternoon), how many sections it can take. Aggregate only, no staff codes or names. Changes nothing.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.CALLERS,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: BridgeActions.read,
    });
  }

  static async read() {
    const res = await fetch(new URL("../capacity.json", import.meta.url));
    if (!res.ok) return { ok: false, reason: "This department hasn't published a capacity file, so it offers no common subjects yet." };
    const c = await res.json();
    return { ok: true, dept: c.dept, publishedAt: c.publishedAt, offers: c.offers };
  }
}

export const registerActions = BridgeActions.registerActions;
