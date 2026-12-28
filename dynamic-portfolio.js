(function () {
  "use strict";

  const targets = [
    ["LU2903252349", "Scalable MSCI AC World Xtrackers (Acc)", 5500],
    ["US02079K3059", "Alphabet A", 1500],
    ["US0231351067", "Amazon", 1000],
    ["US0846707026", "Berkshire Hathaway B", 1000],
    ["ES0113211835", "BBVA", 300],
    ["DE0008430026", "Munich Re", 300],
    ["IT0000072618", "Intesa Sanpaolo", 300],
    ["NL0011683594", "VanEck Morningstar Dividend Leaders", 100]
  ].map(([isin, name, weight]) => ({ isin, name, weight }));
  const defaultStrategy = { allocationVersion: 2, budget: 200000, weights: Object.fromEntries(targets.map(({ isin, weight }) => [isin, weight])) };
  const maxMoney = 100000000000;
  const isMoney = value => Number.isSafeInteger(value) && value >= 0 && value <= maxMoney;
  const sum = numbers => numbers.reduce((a, b) => a + b, 0);
  const validIsin = value => typeof value === "string" && /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(value);

  function migrateStrategy(strategy) {
    if (!strategy?.weights) return strategy;
    const {
      CA11271J1075: previousBrookfield,
      IE00BGHQ0G80: previousWorldEtf,
      ...weights
    } = strategy.weights;
    if (previousBrookfield !== undefined) weights.BMG162371022 ??= previousBrookfield;
    if (previousWorldEtf !== undefined) weights.LU2903252349 ??= previousWorldEtf;
    if (strategy.allocationVersion === undefined && Number.isInteger(weights.BMG162371022)
        && Number.isInteger(weights.LU2903252349)) {
      weights.LU2903252349 += weights.BMG162371022;
      weights.BMG162371022 = 0;
    }
    if (weights.ES0113211835 === undefined) {
      const old = { ...defaultStrategy.weights, LU2903252349: 6000, DE0008430026: 200, IT0000072618: 200 };
      delete old.ES0113211835;
      if (!weights.BMG162371022 && Object.keys(old).every(key => weights[key] === old[key])) {
        Object.assign(weights, defaultStrategy.weights);
      } else {
        weights.ES0113211835 = 0;
      }
    }
    if (weights.BMG162371022 === 0) delete weights.BMG162371022;
    return { ...strategy, allocationVersion: defaultStrategy.allocationVersion, weights };
  }

  function validateStrategy({ budget, weights }) {
    if (!isMoney(budget) || !weights || targets.some(({ isin }) => !Number.isInteger(weights[isin]) || weights[isin] < 0 || weights[isin] > 10000)
        || sum(targets.map(({ isin }) => weights[isin])) !== 10000) {
      throw new Error("Budget in Euro angeben und Zielgewichte auf genau 100,00 % setzen.");
    }
  }

  function validateSnapshot(snapshot) {
    if (!snapshot || snapshot.version !== 1 || snapshot.portfolio !== "Scalable I"
        || !["demo", "scalable-cli"].includes(snapshot.source) || !Number.isFinite(Date.parse(snapshot.syncedAt))
        || !Array.isArray(snapshot.positions) || !Array.isArray(snapshot.plans) || !snapshot.limits
        || !isMoney(snapshot.otherValue ?? 0)) throw new Error("Ungültiger Snapshot für Scalable I.");
    for (const [rows, field] of [[snapshot.positions, "value"], [snapshot.plans, "amount"]]) {
      const isins = new Set();
      for (const row of rows) {
        if (!row || !validIsin(row.isin) || isins.has(row.isin) || !isMoney(row[field])) {
          throw new Error("Snapshot enthält eine ungültige oder doppelte Position bzw. Rate.");
        }
        isins.add(row.isin);
      }
    }
    for (const { isin } of targets) {
      const limit = snapshot.limits[isin];
      if (!limit || !isMoney(limit.min) || !isMoney(limit.max) || limit.min > limit.max) {
        throw new Error("Brokerlimits fehlen oder sind ungültig für " + isin + ".");
      }
    }
    return snapshot;
  }

  // Solve the proportional allocation with lower and upper bounds for one set of active plans.
  function boundedAllocation(active, spend) {
    let high = Math.max(...active.map(row => row.max / row.gap));
    let low = 0;
    const clamp = (row, scale) => Math.min(row.max, Math.max(row.min, row.gap * scale));
    for (let iteration = 0; iteration < 80; iteration++) {
      const scale = (high + low) / 2;
      if (sum(active.map(row => clamp(row, scale))) <= spend) low = scale;
      else high = scale;
    }
    const entries = active.map(row => {
      const exact = clamp(row, low);
      return { row, cents: Math.floor(exact), fraction: exact % 1 };
    });
    let remainder = spend - sum(entries.map(entry => entry.cents));
    entries.sort((a, b) => b.fraction - a.fraction || a.row.isin.localeCompare(b.row.isin));
    for (const entry of entries) {
      if (remainder > 0 && entry.cents < entry.row.max) {
        entry.cents++;
        remainder--;
      }
    }
    return new Map(entries.map(({ row, cents }) => [row.isin, cents]));
  }

  function allocate(rows, budget) {
    const eligible = rows.filter(row => row.gap > 0 && row.max > 0);
    const totalGap = sum(eligible.map(row => row.gap));
    let best = { spend: 0, error: Infinity, amounts: new Map() };
    // A plan may be zero or at least its minimum. There are at most eight target plans.
    for (let mask = 1; mask < 2 ** eligible.length; mask++) {
      const active = eligible.filter((_, index) => mask & (1 << index));
      const spend = Math.min(budget, sum(active.map(row => row.max)));
      if (spend < best.spend || spend < sum(active.map(row => row.min))) continue;
      const amounts = boundedAllocation(active, spend);
      const error = sum(eligible.map(row => ((amounts.get(row.isin) || 0) - spend * row.gap / totalGap) ** 2));
      if (spend > best.spend || error < best.error) best = { spend, error, amounts };
    }
    return best.amounts;
  }

  function calculate(snapshot, strategy) {
    validateSnapshot(snapshot);
    validateStrategy(strategy);
    const { budget, weights } = strategy;
    const holdings = new Map(snapshot.positions.map(row => [row.isin, row]));
    const plans = new Map(snapshot.plans.map(row => [row.isin, row]));
    const total = sum(snapshot.positions.map(row => row.value)) + (snapshot.otherValue ?? 0);
    const rows = targets.map(({ isin, name }) => {
      const value = holdings.get(isin)?.value ?? 0;
      const weight = weights[isin];
      const { min, max } = snapshot.limits[isin];
      return { isin, name, weight, value, min, max, gap: Math.max(0, (total + budget) * (weight / 10000) - value) };
    });
    const amounts = allocate(rows, budget);
    for (const isin of new Set([...holdings.keys(), ...plans.keys()])) {
      if (Object.hasOwn(defaultStrategy.weights, isin)) continue;
      rows.push({ isin, name: holdings.get(isin)?.name || plans.get(isin)?.name || isin, weight: 0, value: holdings.get(isin)?.value ?? 0, gap: 0 });
    }
    const invested = sum([...amounts.values()]);
    return {
      total, budget, invested, remainder: budget - invested,
      rows: rows.map(row => ({
        ...row,
        currentWeight: total ? row.value / total * 10000 : 0,
        currentRate: plans.get(row.isin)?.amount ?? 0,
        frequency: plans.get(row.isin)?.frequency,
        newRate: amounts.get(row.isin) ?? 0
      }))
    };
  }

  function project(snapshot, strategy) {
    const totals = [];
    let state = snapshot;
    for (let month = 1; month <= 12; month++) {
      const proposal = calculate(state, strategy);
      state = { ...state, positions: proposal.rows.map(({ isin, name, value, newRate }) => ({ isin, name, value: value + newRate })) };
      if ([1, 3, 6, 12].includes(month)) totals.push({ month, value: proposal.total + proposal.invested });
    }
    return totals;
  }

  const trackingNames = [
    "Xtrackers MSCI AC World Acc", "Alphabet A", "Amazon", "Berkshire Hathaway B",
    "BBVA", "Munich RE", "Intessa Sanp.", "VanEck Morningstar Developed Markets Dividend Leaders Dist"
  ];
  const normalizeName = value => String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();

  function trackingPositions(positions) {
    const cents = value => {
      if (value === undefined || value === null || value === "") return 0;
      const result = Math.round(Number(value) * 100);
      if (!isMoney(result)) throw new Error("TrackingV2 enthält einen ungültigen Depotwert oder Sparplanbetrag.");
      return result;
    };
    return positions.filter(position => {
      const tabs = ["scalable", "scalable i"];
      const source = normalizeName(position.source_sheet);
      const broker = normalizeName(position.broker);
      return position.source === "sheet" && ![source, broker].includes("scalable ii")
        && (source ? tabs.includes(source) : tabs.includes(broker))
        && normalizeName(position.name) && normalizeName(position.name) !== "gesamt"
        && !["broker-guthaben","bewertungsabgleich"].includes(normalizeName(position.asset_class||position.category))
        && !/^(vorläufiger bruttowert|depotwertabgleich)\b/i.test(String(position.name||"").trim());
    }).map(position => ({
      name: String(position.name).trim(), isin: String(position.isin ?? "").trim().toUpperCase(),
      value: cents(position.value), currentRate: cents(position.monthly)
    }));
  }

  function calculateTracking(positions, strategy) {
    validateStrategy(strategy);
    const total = sum(positions.map(row => row.value));
    const { budget, weights } = strategy;
    const matched = new Set();
    const rows = targets.map(({ isin, name }, index) => {
      const aliases = [name, trackingNames[index]].map(normalizeName);
      const matches = positions.filter(position => position.isin ? position.isin === isin : aliases.includes(normalizeName(position.name)));
      for (const match of matches) matched.add(match);
      const value = sum(matches.map(row => row.value));
      const weight = weights[isin];
      return {
        isin, name, weight, value, currentRate: sum(matches.map(row => row.currentRate)),
        gap: Math.max(0, (total + budget) * (weight / 10000) - value)
      };
    });
    const totalGap = sum(rows.map(row => row.gap));
    let cumulative = 0;
    for (const row of rows) {
      const before = Math.round(cumulative);
      cumulative += totalGap ? Math.min(budget, budget * row.gap / totalGap) : 0;
      row.newRate = Math.round(cumulative) - before;
    }
    const invested = sum(rows.map(row => row.newRate));
    return {
      total, budget, invested, remainder: budget - invested,
      rows: [...rows, ...positions.filter(row => !matched.has(row)).map(row => ({ ...row, weight: 0, newRate: 0 }))]
        .map(row => ({ ...row, currentWeight: total ? row.value / total * 10000 : 0 }))
    };
  }

  function trackingProposal(payload) {
    const { budget, total, targets: inputs } = payload ?? {};
    if (!isMoney(total) || !Array.isArray(inputs) || inputs.length !== targets.length) {
      throw new Error("Die Sparplanformeln aus TrackingV2 fehlen oder sind ungültig.");
    }
    const byIsin = new Map(inputs.map(row => [row?.isin, row]));
    const weights = Object.fromEntries(targets.map(({ isin }) => [isin, byIsin.get(isin)?.weight]));
    validateStrategy({ budget, weights });
    const rows = targets.map(target => {
      const row = byIsin.get(target.isin);
      if (!row || ![row.value, row.currentRate, row.newRate].every(isMoney) || row.weight === 0 && row.newRate !== 0) {
        throw new Error("Ungültige TrackingV2-Zeile für " + target.isin + ".");
      }
      return { ...target, ...row, currentWeight: total ? row.value / total * 10000 : 0 };
    });
    const invested = sum(rows.map(row => row.newRate));
    if (invested > budget || sum(rows.map(row => row.value)) > total + targets.length) {
      throw new Error("TrackingV2 liefert widersprüchliche Summen.");
    }
    return { total, budget, invested, remainder: budget - invested, rows };
  }

  const engine = { targets, defaultStrategy, migrateStrategy, validateSnapshot, validateStrategy, calculate, project, trackingPositions, calculateTracking, trackingProposal };
  if (typeof module !== "undefined" && module.exports) module.exports = engine;
  else window.DynamicPortfolio = engine;
})();
