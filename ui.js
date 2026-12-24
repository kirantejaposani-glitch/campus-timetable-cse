// Small page helpers shared by the department and college sites.
export const $ = (selector) => document.querySelector(selector);

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

export function replace(target, ...children) {
  const node = typeof target === "string" ? $(target) : target;
  if (node) node.replaceChildren(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
}

export function download(name, data, type) {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function gridTable(rows, caption) {
  const [head, ...body] = rows;
  return el("table", { class: "grid" },
    caption ? el("caption", {}, caption) : null,
    el("thead", {}, el("tr", {}, head.map((h) => el("th", { scope: "col" }, h)))),
    el("tbody", {}, body.map((r) => el("tr", {}, r.map((c, i) => (i === 0 ? el("th", { scope: "row" }, c) : el("td", { class: c ? "" : "empty" }, c)))))));
}

export function issueList(issues, max = 40) {
  if (!issues.length) return el("p", { class: "ok" }, "No problems found.");
  return el("ul", { class: "issues" }, issues.slice(0, max).map((i) => el("li", { class: i.level },
    el("strong", {}, i.level === "error" ? "Fix: " : i.level === "warning" ? "Check: " : "Note: "),
    i.sheet ? `${i.sheet}${i.row ? ` row ${i.row}` : ""}: ` : "", i.message)),
  issues.length > max ? el("li", { class: "info" }, `…and ${issues.length - max} more.`) : null);
}
