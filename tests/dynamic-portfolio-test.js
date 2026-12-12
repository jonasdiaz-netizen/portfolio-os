"use strict";

const assert = require("node:assert/strict");
const { targets, defaultStrategy, migrateStrategy, calculate, project } = require("../dynamic-portfolio");
const { collect } = require("../scripts/scalable-preview.cjs");
const [etf, alphabet, amazon] = targets.map(row => row.isin);
const microsoft = "US5949181045";
const amountFor = (proposal, isin) => proposal.rows.find(row => row.isin === isin).newRate;
const snapshot = {
  source: "demo", version: 1, portfolio: "Scalable I", syncedAt: "2026-12-01T10:00:00Z",
  positions: [], plans: [], limits: Object.fromEntries(targets.map(({ isin }) => [isin, { min: 100, max: 500000 }]))
};
const baseline = calculate(snapshot, defaultStrategy);
assert.equal(baseline.invested, 200000);
assert.equal(amountFor(baseline, etf), 110000);
assert.equal(amountFor(baseline, alphabet), 30000);
const concentrated = {
  ...snapshot, otherValue: 200000,
  positions: [{ isin: alphabet, value: 5000000 }, { isin: microsoft, value: 1000000 }],
  plans: [{ isin: microsoft, amount: 1000, frequency: "MONTHLY" }]
};
const proposal = calculate(concentrated, defaultStrategy);
assert.equal(proposal.total, 6200000);
assert.equal(proposal.invested, 200000);
assert.equal(amountFor(proposal, alphabet), 0);
assert.equal(amountFor(proposal, microsoft), 0);
assert.equal(proposal.rows.find(row => row.isin === microsoft).currentRate, 1000);
assert.equal(Math.round(proposal.rows.find(row => row.isin === etf).gap), 3520000);
assert.equal(project(concentrated, defaultStrategy).at(-1).value, 8600000);
const constrained = { ...snapshot, limits: Object.fromEntries(targets.map(({ isin }) => [isin, { min: 100, max: 250 }])) };
assert.equal(calculate(constrained, defaultStrategy).remainder, 198000);
assert.equal(calculate(constrained, { ...defaultStrategy, budget: 99 }).invested, 0);
const rounding = calculate(snapshot, { ...defaultStrategy, budget: 200001 });
assert.equal(rounding.invested, 200001);
assert.equal(rounding.rows.reduce((total, row) => total + row.newRate, 0), 200001);
const minimumTrap = {
  ...snapshot, limits: Object.fromEntries(targets.map(({ isin }) => [isin, { min: 0, max: 0 }]))
};
minimumTrap.limits[etf] = { min: 900, max: 950 };
minimumTrap.limits[alphabet] = { min: 600, max: 750 };
minimumTrap.limits[amazon] = { min: 200, max: 400 };
const exact = calculate(minimumTrap, { ...defaultStrategy, budget: 1000 });
assert.equal(exact.invested, 1000);
assert.equal(amountFor(exact, etf), 0);
assert.throws(() => calculate({ ...snapshot, portfolio: "Scalable II" }, defaultStrategy));
assert.throws(() => calculate(snapshot, { ...defaultStrategy, weights: { ...defaultStrategy.weights, [etf]: 0 } }));

let calls = 0;
const payload = (command, ...args) => {
  calls++;
  assert.deepEqual(args.slice(-3), ["--portfolio-id", "one", "--json"]);
  const envelope = { portfolio_id: "one" };
  if (command === "holdings") return { ...envelope, items: [{ isin: alphabet, valuation: "50000", valuation_currency: "EUR", quantity: "10" }], crypto_items: [] };
  if (command === "overview") return { ...envelope, valuation: { crypto: "2000" } };
  assert.equal(command, "savings-plans");
  if (args[0] !== "config") return { ...envelope, items: [{ kind: "security", isin: alphabet, amount: "300", frequency: "MONTHLY" }] };
  return { ...envelope, result: { security: { isin: args[2] }, frequencies: ["MONTHLY"], amount_limits: { min: "1", max: "5000" } } };
};
const read = (...args) => ({ ok: true, command: "broker." + args[0], data: payload(...args) });
const imported = collect("one", read);
assert.equal(calls, 11);
assert.equal(imported.positions[0].value, 5000000);
assert.equal(imported.plans[0].amount, 30000);
assert.equal(imported.limits[etf].max, 500000);
assert.equal(calculate(imported, defaultStrategy).total, 5200000);
assert.throws(() => collect("two", () => ({ ok: true, data: { portfolio_id: "one" } })), /Portfolio-ID/);

assert.throws(() => collect("one", () => ({ ok: false })), /keine erfolgreiche JSON-Antwort/);

const brookfield = "BMG162371022";
const { ES0113211835: bbvaWeight, ...previousWeights } = defaultStrategy.weights;
assert.equal(bbvaWeight, 300);
Object.assign(previousWeights, { LU2903252349: 6000, DE0008430026: 200, IT0000072618: 200 });
assert.deepEqual(migrateStrategy({ allocationVersion: 1, weights: { ...previousWeights, [brookfield]: 0 } }).weights, defaultStrategy.weights);
const previousStrategy = { budget: 123456, weights: {
  ...previousWeights, CA11271J1075: 1100, [etf]: previousWeights[etf] - 1100
} };
const migrated = migrateStrategy(previousStrategy);
assert.equal(etf, "LU2903252349");
const { LU2903252349: previousEtfWeight, ...olderWeights } = previousStrategy.weights;
const migratedBoth = migrateStrategy({ ...previousStrategy, weights: {
  ...olderWeights, IE00BGHQ0G80: previousEtfWeight
} });
assert.deepEqual(migratedBoth, migrated);
assert.equal(calculate({
  ...snapshot,
  positions: [{ isin: etf, value: 1234810 }],
  plans: [{ isin: etf, amount: 75000, frequency: "MONTHLY" }]
}, defaultStrategy).rows.find(row => row.isin === etf).currentRate, 75000);

assert.deepEqual(migrated.weights, defaultStrategy.weights);
assert.equal(migrated.budget, 123456);
const held = calculate({ ...imported, positions: [...imported.positions, {isin: brookfield, value: 10000}] }, migrated);
assert.equal(held.total, 5210000);
assert.equal(amountFor(held, brookfield), 0);
const bbva = "ES0113211835";
const limited = collect("one", (...args) => args[3] === bbva
  ? { ok: false, error: { code: "savings_plan_config_unavailable" } }
  : read(...args));
assert.deepEqual(limited.limits[bbva], { min: 0, max: 0, unavailable: true });
const redistributed = calculate(limited, defaultStrategy);
assert.equal(amountFor(redistributed, bbva), 0);
assert.equal(redistributed.rows.find(row => row.isin === bbva).weight, 300);
assert.equal(redistributed.invested, 200000);
assert.throws(() => collect("one", (...args) => args[3] === bbva
  ? { ok: false, error: { code: "authentication_required" } }
  : read(...args)), /keine erfolgreiche JSON-Antwort/);

const { trackingPositions, calculateTracking, trackingProposal } = require("../dynamic-portfolio");
const tracked = trackingPositions([
  { source: "sheet", broker: "Scalable", name: "Xtrackers MSCI AC World Acc", value: 8303.71, monthly: 504.50 },
  { source: "sheet", broker: "Scalable", name: "Other", value: 1200, monthly: 100 },
  { source: "sheet", broker: "Scalable II", name: "Amazon", value: 500, monthly: 400 },
  { source: "sheet", source_sheet: "Scalable II", broker: "Scalable", name: "Amazon", value: 500, monthly: 400 },
  { source: "manual", broker: "Scalable", name: "Amazon", value: 700, monthly: 400 }
]);
const tracking = calculateTracking(tracked, defaultStrategy);
assert.equal(tracking.total, 950371);
assert.equal(tracking.invested, 200000);
assert.equal(tracking.rows.find(row => row.isin === etf).currentRate, 50450);
assert.equal(tracking.rows.find(row => row.isin === amazon).currentRate, 0);
assert.equal(tracking.rows.find(row => row.name === "Other").currentRate, 10000);
const sheetOutput = { budget: tracking.budget, total: tracking.total, targets: tracking.rows.slice(0, targets.length) };
assert.equal(trackingProposal(sheetOutput).invested, tracking.invested);
assert.throws(() => trackingProposal({ ...sheetOutput, budget: 1 }), /Summen/);
console.log("Dynamic portfolio tests passed.");
