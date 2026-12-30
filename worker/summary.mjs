// Read MFL export values only. A missing amount or term is different from zero.
const str = v => String(v?.$t ?? v ?? "").trim();
const list = v => Array.isArray(v) ? v : v == null ? [] : [v];
const money = n => (n < 0 ? "-$" : "$") + (Math.abs(n)/100).toLocaleString("en-US", {maximumFractionDigits:2});
function amount(v) {
  if (!/^\d+(?:\.\d{1,2})?$/.test(str(v))) return null;
  const cents = Math.round(Number(str(v))*100);
  return Number.isSafeInteger(cents) ? cents : null;
}
const years = v => /^\d+$/.test(str(v)) && Number.isSafeInteger(Number(str(v))) ? Number(str(v)) : null;
const groups = new Map([["ROSTER","Active"], ["INJURED_RESERVE","IR"], ["TAXI_SQUAD","Taxi"]]);
const group = status => groups.get(str(status)) || "Other";
function total(rows, field) {
  let value = 0, missing = 0;
  for (const p of rows) p[field] == null ? missing++ : value += p[field];
  const label = field === "pay" ? money(value) : value + " yr";
  return {value, missing, label: missing === rows.length && missing ? "unknown" :
    label + (missing ? " + " + missing + " unknown" : "")};
}
function capInfo(league, franchiseId) {
  const teams = list(league.franchises?.franchise);
  const team = teams.find(f => franchiseId && str(f.id) === str(franchiseId));
  if (!team && teams.some(f => str(f.salaryCapAmount))) return [null, "Team cap unavailable"];
  const own = !!str(team?.salaryCapAmount);
  const cap = amount(own ? team.salaryCapAmount : league.salaryCapAmount);
  return cap > 0 && str(league.usesSalaries) !== "0"
    ? [cap, (own ? "Team" : "League") + " cap " + money(cap)] : [null, "Cap unavailable"];
}
function comparison(league, rows, id) {
  const [cap, label] = capInfo(league, id);
  if (cap == null) return label;
  let charges = 0;
  const weights = {Active:100, IR:years(league.includeIRWithSalary), Taxi:years(league.includeTaxiWithSalary)};
  for (const p of rows) {
    const pct = weights[p.bucket];
    if (pct == null || pct > 100) return label + " · " + p.bucket + " weighting unknown";
    if (pct && p.pay == null) return label + " · salary data incomplete";
    charges += p.pay * pct;
  }
  return label + " · estimated room " + money(cap - Math.round(charges / 100)) +
    ["IR","Taxi"].filter(k=>rows.some(p=>p.bucket===k)).map(k=>" · "+k+" "+weights[k]+"%").join("");
}

// The optional fourth argument selects the franchise's own cap when MFL publishes one.
export function summarize(leagueRaw, players, changes = [], franchiseId) {
  if (players == null || !Array.isArray(changes)) throw new Error("Roster or change list unavailable.");
  const roster = new Map();
  for (const p of list(players)) {
    const id = str(p.id);
    if (!id || roster.has(id)) throw new Error("Missing or duplicate player ID in this roster.");
    roster.set(id, {bucket:group(p.status), pay:amount(p.salary), term:years(p.contractYear)});
  }
  const lines = [];
  const report = (title, detail) => {
    const rows = [...roster.values()];
    const describe = r => r.length+(r.length===1 ? " player" : " players")+" · "+total(r,"pay").label+" · "+total(r,"term").label;
    lines.push(title + " · " + describe(rows), comparison(leagueRaw, rows, franchiseId));
    if (detail) for (const k of ["Active","IR","Taxi","Other"]) {
      const subset = rows.filter(p => p.bucket === k);
      if (subset.length) lines.push(k+" · "+describe(subset));
    }
  };
  report("Current", !changes.length);
  const seen = new Set();
  for (const c of changes) {
    const id = str(c?.id);
    if (seen.has(id)) throw new Error("Combine changes for the same player.");
    const p = roster.get(id);
    if (!p) throw new Error("Change requires an existing MFL player ID on this roster.");
    if (Object.keys(c).some(k=>!["id","salary","contractYear","remove"].includes(k)) ||
        (c.remove !== undefined && typeof c.remove !== "boolean") ||
        Boolean(c.remove) === ("salary" in c || "contractYear" in c))
      throw new Error("Supply salary and/or contractYear, or remove:true alone.");
    seen.add(id);
    if (c.remove) roster.delete(id);
    if ("salary" in c) {
      if (typeof c.salary !== "number" || amount(c.salary) == null) throw new Error("Use a nonnegative salary in dollars with up to two decimals.");
      p.pay = amount(c.salary);
    }
    if ("contractYear" in c) {
      if (typeof c.contractYear !== "number" || years(c.contractYear) == null) throw new Error("Use nonnegative whole contract years.");
      p.term = c.contractYear;
    }
  }
  if (changes.length) report("Hypothetical · "+changes.length+(changes.length===1 ? " change" : " changes"), true);
  lines.push("Gross salary and raw years include all roster statuses. Estimates omit penalties, credits and special bylaws. Read only.");
  return lines.join("\n");
}
