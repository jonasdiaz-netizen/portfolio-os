"use strict";

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { targets, defaultStrategy, migrateStrategy, calculate, project } = require("../dynamic-portfolio");

function cents(raw) {
  if (!["string", "number"].includes(typeof raw) || !/^\d+(?:\.\d+)?$/.test(String(raw))) {
    throw new Error("Scalable hat einen ungültigen oder fehlenden EUR-Betrag geliefert.");
  }
  return Math.round(Number(raw) * 100);
}

function collect(portfolioId, read, now = new Date()) {
  const broker = (...args) => {
    const output = read(...args, "--portfolio-id", portfolioId, "--json");
    if (args[0] === "savings-plans" && args[1] === "config" && output?.ok === false
        && output.error?.code === "savings_plan_config_unavailable") return null;
    if (output?.ok !== true || !output.data) throw new Error("Scalable CLI hat keine erfolgreiche JSON-Antwort geliefert.");
    const response = output.data;
    if (response.portfolio_id !== portfolioId) throw new Error("Unerwartete Scalable-Portfolio-ID.");
    return response.result ?? response;
  };
  const holdings = broker("holdings");
  const existing = broker("savings-plans");
  const overview = broker("overview");
  const positions = holdings.items.filter(row => row.valuation != null || Number(row.quantity) !== 0).map(row => {
    if (row.valuation_currency !== "EUR") throw new Error("Positionsbewertung in EUR fehlt für " + row.isin);
    return { isin: row.isin, name: row.name, value: cents(row.valuation) };
  });
  const plans = existing.items.filter(row => row.kind === "security").map(row => ({
    isin: row.isin, name: row.name, amount: cents(row.amount), frequency: row.frequency,
    dynamization: row.dynamization_rate
  }));
  const limits = Object.fromEntries(targets.map(({ isin }) => {
    const config = broker("savings-plans", "config", "--isin", isin);
    if (!config) return [isin, { min: 0, max: 0, unavailable: true }];
    if (config.security.isin !== isin) throw new Error("Unerwartete ISIN im Brokerlimit.");
    const monthly = config.frequencies.includes("MONTHLY");
    return [isin, { min: monthly ? cents(config.amount_limits.min) : 0, max: monthly ? cents(config.amount_limits.max) : 0 }];
  }));
  return {
    version: 1, portfolio: "Scalable I", source: "scalable-cli", syncedAt: now.toISOString(),
    valuationAt: overview.timestamps?.valuation_timestamp_utc,
    otherValue: cents(overview.valuation.crypto ?? (holdings.crypto_items.length ? null : 0)),
    unmanagedPlans: existing.items.filter(row => row.kind !== "security").map(row => ({ name: row.name, amount: cents(row.amount) })),
    positions, plans, limits
  };
}

function main() {
  const portfolioId = process.env.SCALABLE_I_PORTFOLIO_ID;
  if (!portfolioId) throw new Error("SCALABLE_I_PORTFOLIO_ID muss explizit auf die geprüfte ID von Scalable I gesetzt werden.");
  const output = path.resolve(process.argv[2] || path.join(os.homedir(), ".portfolio-os", "scalable-i-preview.json"));
  const strategy = process.argv[3] ? migrateStrategy(JSON.parse(fs.readFileSync(process.argv[3], "utf8"))) : defaultStrategy;
  const snapshot = collect(portfolioId, (...args) => {
    const run = spawnSync("sc", ["broker", ...args], {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 45000
    });
    let output;
    try { output = JSON.parse(run.stdout); }
    catch { /* Older CLI versions may write errors as plain text. */ }
    if (!run.error && run.status === 0) return output;
    if (!run.error && (output?.error?.code === "savings_plan_config_unavailable"
        || /^Error: SAVINGS_PLAN_CONFIG_UNAVAILABLE:/m.test(run.stderr ?? ""))) {
      return { ok: false, error: { code: "savings_plan_config_unavailable" } };
    }
    throw new Error("Scalable CLI konnte " + args.slice(0, -3).join(" ") + " nicht abrufen.");
  });
  const report = { snapshot, strategy, proposal: calculate(snapshot, strategy), projection: project(snapshot, strategy) };
  fs.mkdirSync(path.dirname(output), { recursive: true, mode: 0o700 });
  const temp = fs.mkdtempSync(path.join(path.dirname(output), ".scalable-preview-"));
  try {
    const draft = path.join(temp, "report.json");
    fs.writeFileSync(draft, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(draft, output);
  } finally {
    fs.rmdirSync(temp);
  }
  console.log("Private Scalable-I-Vorschau aktualisiert.");
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
module.exports = { collect };
