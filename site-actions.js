// The department page's operations, offered to the assistant as website_* tools.
// Each one calls the same App.page method as the page's own buttons. No rule lives here.
import { App } from "./app.js";

const VERSION = { type: "integer", minimum: 0, description: "The latest version in this turn, from website_get_department_state or from a change made after that read." };
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

class SiteActions {
  static registerActions(actions) {
    actions.register({
      name: "get_department_state",
      description: "Read where this department's timetable stands: the Excel import (counts and problems), the rule book, the common subjects still to staff from other departments and the requests sent and answered, requests received from other departments, the faculty allocation (workload balance, faculty without a subject, subjects given outside a faculty's choices), whether the college's shared bookings are loaded, the timetable (lessons placed, lessons not placed with reasons, rule problems), approval, the page version, and the section and faculty codes. Call it before answering about any of these, and again in each turn that needs it: the HOD can also use the page.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.getState(),
    });
    actions.register({
      name: "load_sample_sheet",
      description: "Load the sample Excel sheet (dummy data shaped like this department's) when the HOD asks to try it. It replaces any sheet already loaded on the page. Returns the import summary.",
      effect: "write",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.loadSample(),
    });
    actions.register({
      name: "allocate_faculty",
      description: "Allocate faculty to subjects and sections from their choices, by plain code: every faculty gets a subject, a theory and its lab in a section go to the same faculty, each lab gets a second faculty and each project a co-guide as shared duties, workloads stay inside the rule book's minimum and maximum (anyone under the minimum is listed), workloads stay balanced, and nobody takes two subjects in one section. Clears any built timetable. Returns the allocation summary and the new version.",
      effect: "write",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.allocateFaculty(),
    });
    actions.register({
      name: "load_college_bookings",
      description: "Load the shared faculty and lab bookings the college has published on its shared bookings site, so this department's timetable avoids them. Call it before building when the HOD wants the timetable to fit with other departments. Returns what was loaded, or ok false with a reason.",
      effect: "write",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.loadCollegeSnapshot(),
    });
    actions.register({
      name: "build_timetable",
      description: "Build the week's timetable by plain code from the allocation, using the college's shared bookings if loaded, then check every hard rule. Returns lessons placed, lessons not placed with the reasons, rule problems and the new version.",
      effect: "write",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.buildTimetable(),
    });
    actions.register({
      name: "mark_faculty_unavailable",
      description: "Record that one faculty can't take some periods on a day, as the HOD says, such as F03 not on Monday periods 1 and 2. Only when the HOD asks. Clears the built timetable, so build it again after. Returns ok false with a reason for an unknown faculty, day or period.",
      effect: "write",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["faculty", "day", "periods"],
        properties: {
          faculty: { type: "string", minLength: 1, maxLength: 12, description: "The faculty code, from website_get_department_state." },
          day: { type: "string", enum: DAYS, description: "The day." },
          periods: { type: "array", minItems: 1, maxItems: 8, items: { type: "integer", minimum: 1, maximum: 8 }, description: "The periods, counted from 1." },
        },
      },
      execute: (args) => App.page.markUnavailable(args),
    });
    actions.register({
      name: "check_owner_offer",
      description: "Read what another department (the one that teaches a common subject, such as BED) offers, from its published capacity file, and match it against this department's sections: how many fit in the morning and the afternoon. Only works when the HOD loaded that department's capacity file or its site is reachable; otherwise ask that department's assistant. Returns the counter-offer per subject.",
      effect: "write",
      inputSchema: { type: "object", additionalProperties: false, required: ["owner"], properties: { owner: { type: "string", minLength: 2, maxLength: 12, description: "The owning department's code, such as BED, from website_get_department_state." } } },
      execute: (args) => App.page.checkOffer(args),
    });
    actions.register({
      name: "prepare_staff_request",
      description: "Make the staff request for one common subject to the department that teaches it, when the HOD asks. Give the plan from that department's answer (how many sections in each window, such as 3 in the morning and 2 in the afternoon); without a plan, the capacity file the HOD loaded is used. The request holds section numbers and windows only, never names. Then ask the HOD whether to draft the email to that department (draft_department_email). Returns the request ID.",
      effect: "write",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["owner"],
        properties: {
          owner: { type: "string", minLength: 2, maxLength: 12, description: "The owning department's code, such as BED." },
          subject: { type: "string", minLength: 1, maxLength: 120, description: "Optional: the subject code or name, when the owner teaches more than one." },
          plan: { type: "array", maxItems: 4, items: { type: "object", additionalProperties: false, required: ["window", "sections"], properties: { window: { type: "string", enum: ["morning", "afternoon"] }, sections: { type: "integer", minimum: 1, maximum: 30 } } }, description: "How many sections in each window, from the owner's answer." },
        },
      },
      execute: (args) => App.page.prepareRequest(args),
    });
    actions.register({
      name: "draft_department_email",
      description: "Draft an email to another department's HOD, only after the HOD said yes to drafting it in this conversation. what \"request\": the staff request made for a common subject, to the department that teaches it. what \"reply\": the answer to a request this department received, back to the department that asked. The email carries a link that opens the request or reply on the other department's page. It is only a draft shown on the page with Open in Gmail and Open in email app: the HOD checks it and sends it from their own mail. Nothing is sent by this tool. Returns the To address (or that none is saved), the subject and the text.",
      effect: "write",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["what"],
        properties: {
          what: { type: "string", enum: ["request", "reply"] },
          dept: { type: "string", minLength: 2, maxLength: 12, description: "Optional: the other department's code, such as BED or CSE." },
          requestId: { type: "string", minLength: 3, maxLength: 80, description: "Optional: the request ID, when there is more than one." },
        },
      },
      execute: (args) => App.page.draftEmail(args),
    });
    actions.register({
      name: "set_department_email",
      description: "Save another department HOD's email address in this browser, when the HOD gives it. It only fills the To line of emails the HOD sends themselves. An empty email removes it.",
      effect: "write",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["dept", "email"],
        properties: {
          dept: { type: "string", minLength: 2, maxLength: 12, description: "The department's code, such as BED." },
          email: { type: "string", maxLength: 120 },
        },
      },
      execute: (args) => App.page.setDepartmentEmail(args),
    });
    actions.register({
      name: "load_sample_reply",
      description: "Load the sample staff request and the owning department's sample reply (dummy data), when the HOD asks to try it. The reply is checked against its request before use.",
      effect: "write",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.loadSampleReply(),
    });
    actions.register({
      name: "get_capacity",
      description: "Read what this department offers other departments for common subjects: per subject, per time window (morning, afternoon), how many sections it can take. Aggregate only, no staff codes or names. Changes nothing.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.getCapacity(),
    });
    actions.register({
      name: "load_sample_request",
      description: "Load the sample staff request from another department (dummy data), when the HOD asks to try answering one.",
      effect: "write",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.loadSampleRequest(),
    });
    actions.register({
      name: "answer_staff_request",
      description: "Answer a loaded staff request from another department, when the HOD asks: picks this department's staff who chose the subject first, then the lightest load, and gives each the slots in the agreed window. The HOD then downloads the reply and sends it. Returns the staff codes given.",
      effect: "write",
      inputSchema: { type: "object", additionalProperties: false, properties: { requestId: { type: "string", minLength: 1, maxLength: 80, description: "Optional: the request ID from website_get_department_state; without it, the first unanswered request." } } },
      execute: (args) => App.page.answerIncoming(args),
    });
    actions.register({
      name: "get_section_week",
      description: "Read one section's week from the built timetable, as rows of day and periods. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["section"],
        properties: { section: { type: "string", minLength: 1, maxLength: 20, description: "The section, such as CSE-4A, from website_get_department_state." } },
      },
      execute: (args) => App.page.sectionWeek(args),
    });
    actions.register({
      name: "get_faculty_week",
      description: "Read one faculty's week from the built timetable. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["faculty"],
        properties: { faculty: { type: "string", minLength: 1, maxLength: 12, description: "The faculty code, from website_get_department_state." } },
      },
      execute: (args) => App.page.facultyWeek(args),
    });
    actions.register({
      name: "approve_department_timetable",
      description: "Approve and lock this department's timetable as the HOD's decision, so it can go to the principal. Only when the HOD asks. In the turn you call it, first call website_get_department_state and wait for its result: this needs its current version. The browser asks the HOD to confirm. The page refuses if lessons are unplaced, a rule check fails or the version is stale. Returns the approval time and fingerprint.",
      effect: "irreversible",
      inputSchema: { type: "object", additionalProperties: false, required: ["expectedVersion"], properties: { expectedVersion: VERSION } },
      execute: (args) => App.page.approveDraft(args),
    });
  }
}

export const registerActions = SiteActions.registerActions;
