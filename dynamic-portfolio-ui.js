"use strict";

(() => {
  const engine = window.DynamicPortfolio;
  const byId = id => document.getElementById(id);
  const localKey = "portfolio_os_dynamic_strategy_v1";
  const historyKey = "portfolio_os_dynamic_history_v1";
  const currency = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });
  const decimal = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 2 });
  const money = cents => currency.format(cents / 100);
  const percent = basisPoints => decimal.format(basisPoints / 100) + " %";
  const time = value => new Date(value).toLocaleString("de-DE");
  let snapshot;
  let proposal;
  const isTracking = () => snapshot?.source === "tracking-v2";

  function readLocal(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
    catch { return fallback; }
  }

  function storeLocal(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); }
    catch { /* The tab still works when local storage is unavailable. */ }
  }

  function element(tag, value, parent) {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = value;
    if (parent) parent.append(node);
    return node;
  }

  function renderHistory() {
    const data = readLocal(historyKey, { plans: [], changes: [] });
    const panel = byId("dpHistory");
    panel.replaceChildren();
    if (!data.changes.length) {
      element("p", "Noch keine tatsächlichen Ratenänderungen zwischen Brokerreports erkannt.", panel);
      return;
    }
    const list = element("ul", undefined, panel);
    for (const change of data.changes) {
      element("li", time(change.at) + " · " + change.isin + " · " + money(change.before) + " → " + money(change.after), list);
    }
  }

  function recordChanges(current) {
    if (current.source !== "scalable-cli") return;
    const history = readLocal(historyKey, { plans: [], changes: [] });
    if (history.at && Date.parse(history.at) >= Date.parse(current.syncedAt)) return;
    const previous = new Map(history.plans.map(row => [row.isin, row.amount]));
    const next = new Map(current.plans.map(row => [row.isin, row.amount]));
    if (history.at) {
      for (const isin of new Set([...previous.keys(), ...next.keys()])) {
        const before = previous.get(isin) ?? 0;
        const after = next.get(isin) ?? 0;
        if (before !== after) history.changes.unshift({ at: current.syncedAt, isin, before, after });
      }
    }
    storeLocal(historyKey, { at: current.syncedAt, plans: current.plans, changes: history.changes.slice(0, 100) });
    renderHistory();
  }

  let strategy = engine.migrateStrategy(readLocal(localKey, engine.defaultStrategy));
  try { engine.validateStrategy(strategy); }
  catch { strategy = engine.defaultStrategy; }
  byId("dpBudget").value = strategy.budget / 100;
  const fields = new Map();
  const resultRows = new Map();
  for (const { isin, name } of engine.targets) {
    const row = element("div", undefined, byId("dpRows"));
    row.className = "dynamic-position";
    const title = element("div", undefined, row);
    element("strong", name, title);
    element("div", isin, title).className = "sub";
    const label = element("label", "Ziel (%)", row);
    label.className = "field";
    const input = element("input", undefined, label);
    input.type = "number";
    input.min = "0";
    input.max = "100";
    input.step = ".01";
    input.inputMode = "decimal";
    input.setAttribute("aria-label", name + " Zielgewicht in Prozent");
    input.value = strategy.weights[isin] / 100;
    fields.set(isin, input);
    resultRows.set(isin, element("dl", undefined, row));
  }
  function showStrategy(next, readonly) {
    byId("dpBudget").value = next.budget / 100;
    byId("dpBudget").readOnly = readonly;
    for (const [isin, input] of fields) {
      input.value = next.weights[isin] / 100;
      input.readOnly = readonly;
    }
  }

  function refreshFromSheet() {
    try {
      const state = readLocal(DYNAMIC_SHEET_KEY, {});
      const rows = engine.trackingPositions(positions);
      if (!rows.length && !state.proposal) return;
      snapshot = {
        source: "tracking-v2", rows, sheetProposal: state.proposal,
        syncedAt: state.syncedAt ?? (Number(localStorage.getItem(LAST_SYNC_TS_KEY)) || null)
      };
      strategy = engine.migrateStrategy(readLocal(localKey, engine.defaultStrategy));
      try { engine.validateStrategy(strategy); }
      catch { strategy = engine.defaultStrategy; }
      if (snapshot.sheetProposal) {
        const plan = engine.trackingProposal(snapshot.sheetProposal);
        strategy = { budget: plan.budget, weights: Object.fromEntries(plan.rows.map(row => [row.isin, row.weight])) };
      }
      showStrategy(strategy, Boolean(snapshot.sheetProposal));
      run();
    } catch (error) {
      invalidate();
      byId("dpStatus").textContent = error.message;
    }
  }

  const otherRows = element("div", undefined, byId("dpRows"));

  function readStrategy() {
    const amount = input => input.value && input.validity.valid ? Math.round(input.valueAsNumber * 100) : NaN;
    const next = {
      allocationVersion: engine.defaultStrategy.allocationVersion,
      budget: amount(byId("dpBudget")),
      weights: Object.fromEntries([...fields].map(([isin, input]) => [isin, amount(input)]))
    };
    engine.validateStrategy(next);
    storeLocal(localKey, next);
    return next;
  }

  function stats(list, row) {
    list.className = "dynamic-values";
    list.replaceChildren();
    const available = row.currentWeight !== undefined;
    for (const [label, value] of [
      ["Aktuell", available ? percent(row.currentWeight) : "–"],
      ["Abweichung", available ? percent(row.currentWeight - row.weight) : "–"],
      ["Bestehende Rate", available ? money(row.currentRate) + (row.frequency && row.frequency !== "MONTHLY" ? " / " + row.frequency : "") : "–"],
      ["Vorschlag / Monat", available ? money(row.newRate) : "–"]
    ]) {
      const pair = element("div", undefined, list);
      element("dt", label, pair);
      element("dd", value, pair);
    }
  }

  function invalidate() {
    proposal = undefined;
    byId("dpReview").disabled = true;
    byId("dpChanges").hidden = true;
    for (const list of resultRows.values()) stats(list, {});
    otherRows.replaceChildren();
    byId("dpAllocation").textContent = "–";
    byId("dpProjection").textContent = "–";
  }

  function run() {
    invalidate();
    try {
      if (!snapshot) throw new Error("Noch keine Scalable-I-Daten vorhanden. Starte den TrackingV2-Sync.");
      if (!snapshot.sheetProposal) strategy = readStrategy();
      const result = snapshot.sheetProposal ? engine.trackingProposal(snapshot.sheetProposal)
        : isTracking() ? engine.calculateTracking(snapshot.rows, strategy) : engine.calculate(snapshot, strategy);
      if (isTracking()) {
        byId("dpSource").textContent = "TrackingV2 · Depotwert " + money(result.total)
          + (snapshot.syncedAt ? " · Letzter Sync " + time(snapshot.syncedAt) : "")
          + (snapshot.sheetProposal ? " · Ziel und Budget im Sheet pflegen" : " · Vorschau aus synchronisierten Sheet-Positionen");
      }
      const chart = byId("dpAllocation");
      chart.replaceChildren();
      for (const row of result.rows) {
        let list = resultRows.get(row.isin);
        if (!list) {
          const position = element("div", undefined, otherRows);
          position.className = "dynamic-position";
          element("strong", row.name + (row.isin ? " · " + row.isin : ""), position);
          element("span", "Ziel 0 %", position);
          list = element("dl", undefined, position);
        }
        stats(list, row);
        const item = element("div", row.name + " · " + percent(row.currentWeight) + " / " + percent(row.weight), chart);
        item.className = "dynamic-allocation-row";
        const bar = element("progress", undefined, item);
        bar.max = 10000;
        bar.value = row.currentWeight;
        bar.setAttribute("aria-label", row.name + " aktueller Anteil");
      }
      if (snapshot.otherValue) element("p", "Weitere Depotwerte · " + percent(snapshot.otherValue / result.total * 10000) + " / 0 %", chart);
      const projection = byId("dpProjection");
      projection.replaceChildren();
      const forecast = isTracking()
        ? [1, 3, 6, 12].map(month => ({ month, value: result.total + month * result.invested }))
        : engine.project(snapshot, strategy);
      byId("dpForecastNote").textContent = isTracking()
        ? "Bei konstanten Kursen und gleichbleibender vorgeschlagener Gesamtrate, ohne Gebühren."
        : "Monatliche Neuberechnung bei konstanten Kursen, ohne Gebühren.";
      for (const { month, value } of forecast) {
        const row = element("p", undefined, projection);
        row.className = "split";
        element("span", "Monat " + month, row);
        element("strong", money(value), row);
      }
      const unavailable = result.rows.filter(row => snapshot.limits?.[row.isin]?.unavailable === true);
      const hasExistingUnavailablePlan = unavailable.some(row => row.currentRate > 0);
      byId("dpStatus").textContent = "Vorschlag " + money(result.invested) + " / Monat · frei " + money(result.remainder)
        + (isTracking() ? " · Brokerlimits und tatsächliche Raten vor Freigabe im Chat abgleichen." : "")
        + (unavailable.length ? " · Sparplankonfiguration nicht verfügbar für " + unavailable.map(row => row.name).join(", ") + "." : "")
        + (hasExistingUnavailablePlan ? " · Bestehende Rate zuerst bei Scalable prüfen. Freigabevorschau pausiert." : "")
        + (snapshot.unmanagedPlans?.length ? " · Separate Krypto-Sparpläne vor Umsetzung im Broker prüfen." : "");
      proposal = result;
      byId("dpReview").disabled = isTracking() || hasExistingUnavailablePlan;
    } catch (error) {
      byId("dpStatus").textContent = error.message;
    }
  }

  function loadSnapshot(next) {
    snapshot = engine.validateSnapshot(next);
    strategy = engine.migrateStrategy(readLocal(localKey, engine.defaultStrategy));
    showStrategy(strategy, false);
    const demo = snapshot.source === "demo";
    const total = snapshot.positions.reduce((value, row) => value + row.value, snapshot.otherValue ?? 0);
    byId("dpSource").textContent = demo ? "Beispieldaten · fiktiver Depotwert " + money(total)
      : "Depotwert laut Report " + money(total) + " · Synchronisiert " + time(snapshot.syncedAt)
        + (Number.isFinite(Date.parse(snapshot.valuationAt)) ? " · Bewertet " + time(snapshot.valuationAt) : "");
    recordChanges(snapshot);
    run();
  }

  byId("dpFile").addEventListener("change", async event => {
    const file = event.target.files[0];
    if (!file) return;
    try {
      if (file.size > 2000000) throw new Error("Der Report ist zu groß.");
      const report = JSON.parse(await file.text());
      if (report.snapshot?.source !== "scalable-cli") throw new Error("Datei ist kein privater Scalable-CLI-Report.");
      loadSnapshot(report.snapshot);
    } catch (error) {
      byId("dpStatus").textContent = error.message;
    } finally {
      event.target.value = "";
    }
  });

  byId("dpDemo").addEventListener("click", () => {
    const values = [4700000, 2200000, 730000, 850000, 620000, 150000, 170000, 30000];
    const monthly = [100000, 30000, 20000, 20000, 20000, 4000, 4000, 2000];
    loadSnapshot({
      version: 1, portfolio: "Scalable I", source: "demo", syncedAt: new Date().toISOString(),
      positions: [...engine.targets.map(({ isin, name }, index) => ({ isin, name, value: values[index] })),
        { isin: "US5949181045", name: "Microsoft", value: 500000 }],
      plans: engine.targets.map(({ isin }, index) => ({ isin, amount: monthly[index], frequency: "MONTHLY" })),
      limits: Object.fromEntries(engine.targets.map(({ isin }) => [isin, { min: 100, max: 500000 }]))
    });
  });
  byId("dpRun").addEventListener("click", run);
  byId("dpSheetSync").addEventListener("click", async () => {
    byId("dpStatus").textContent = "TrackingV2 wird synchronisiert …";
    await syncFromSheet();
    if (byId("dpStatus").textContent === "TrackingV2 wird synchronisiert …") run();
  });
  byId("dpStrategy").addEventListener("click", () => {
    try {
      const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot?.sheetProposal ? strategy : readStrategy(), null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "scalable-i-strategy.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      byId("dpStatus").textContent = error.message;
    }
  });
  for (const field of [byId("dpBudget"), ...fields.values()]) {
    field.addEventListener("input", () => {
      invalidate();
      byId("dpStatus").textContent = "Einstellungen geändert. Berechne die Vorschau neu.";
    });
  }
  byId("dpReview").addEventListener("click", () => {
    if (!proposal) return;
    const preview = byId("dpChanges");
    preview.hidden = false;
    preview.className = "note dynamic-review";
    preview.replaceChildren();
    const demo = snapshot.source === "demo";
    element("strong", demo ? "Testlauf · fiktive Sparplanänderungen" : "Sparplanänderungen zur manuellen Freigabe", preview);
    const list = element("ul", undefined, preview);
    for (const row of proposal.rows.filter(row => row.currentRate !== row.newRate || (row.newRate && row.frequency && row.frequency !== "MONTHLY"))) {
      element("li", row.name + " (" + row.isin + ") · " + money(row.currentRate) + " → " + money(row.newRate)
        + (row.newRate === 0 ? " · Sparplan beenden" : " / Monat"), list);
    }
    if (!list.children.length) element("li", "Keine Ratenänderungen.", list);
    if (demo) return;
    element("p", "Prüfe die aktuellen Raten in Scalable I und bestätige Änderungen im Broker. Passe Reduzierungen zuerst an, bevor du Raten erhöhst.", preview);
    if (snapshot.unmanagedPlans?.length) {
      element("p", "Zusätzlich im Broker prüfen und ggf. beenden: " + snapshot.unmanagedPlans.map(row => row.name + " (" + money(row.amount) + ")").join(", "), preview);
    }
    const link = element("a", "Scalable öffnen", preview);
    link.href = "https://secure.scalable.capital/";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  });
  invalidate();
  renderHistory();
  window.DynamicPortfolioView = { refreshFromSheet };
  refreshFromSheet();
})();
