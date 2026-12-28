// Dependency-free runtime/cache regression checks. Not a browser layout test.
// Optional argument: git ref to compare unchanged business functions against.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");
const root = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");

function element(attributes = {}) {
  const classes = new Set((attributes.className || "").split(/\s+/));
  return {
    value: "", textContent: "", innerHTML: "", style: {}, dataset: {}, ...attributes,
    classList: { toggle(name, active) { active ? classes.add(name) : classes.delete(name); }, contains(name) { return classes.has(name); } },
    replaceChildren(...children) { this.children = children; },
    addEventListener() {}, querySelectorAll() { return []; }, focus() {}, scrollIntoView() {},
    setAttribute(name, value) { this[name] = value; }, removeAttribute(name) { delete this[name]; }
  };
}

function appContext(source, data = {}) {
  const elements = new Map();
  for (const match of source.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g)) {
    elements.set(match[1], element({ id: match[1], value: match[0].match(/\bvalue="([^"]*)"/)?.[1] || "" }));
  }
  const views = [...source.matchAll(/<section id="([^"]+)" class="([^"]+)"/g)].map(match => element({ id: match[1], className: match[2] }));
  const navigation = [...source.matchAll(/<button[^>]+data-view="([^"]+)"/g)].map(match => element({ dataset: { view: match[1] } }));
  const storage = new Map(Object.entries(data));
  const context = vm.createContext({
    console, Intl, URL, URLSearchParams, Blob,
    Option: function (text, value) { return element({ textContent: text, value }); },
    setTimeout() {}, clearTimeout() {}, alert() {}, confirm() { return false; },
    window: { addEventListener() {}, scrollTo() {} }, navigator: {},
    localStorage: { getItem(key) { return storage.get(key) ?? null; }, setItem(key, value) { storage.set(key, String(value)); }, removeItem(key) { storage.delete(key); } },
    document: {
      getElementById(id) { return elements.get(id) || null; },
      addEventListener() {},
      querySelectorAll(selector) { return selector === ".view" ? views : selector === ".nav button" ? navigation : []; }
    }
  });
  for (const match of source.matchAll(/<script>([\s\S]*?)<\/script>/g)) vm.runInContext(match[1], context);
  return { context, elements, navigation, views };
}

const demo = {
  portfolio_os_v4_positions: JSON.stringify([
    { name: "Alpha Compounder", broker: "Demo Depot", value: 20000, shares: 100, annual_div: 600, monthly: 400, fundamental_growth: 9, expected_dividend_growth: 5 },
    { name: "Beta Growth", broker: "Demo Depot", value: 10000, shares: 20, annual_div: 100, monthly: 200, fundamental_growth: 12, expected_dividend_growth: 8 },
    { name: "Gold", value: 3000, annual_div: 0, asset_class: "Gold" },
    { name: "Bitcoin", value: 2000, annual_div: 0, asset_class: "Krypto" }
  ]),
  portfolio_os_v5_cash_total: "5000",
  portfolio_os_v10_history: JSON.stringify([{ date: "2026-08-01", financial_assets: 37000 }, { date: "2026-09-01", financial_assets: 40000 }]),
  portfolio_os_v16_watchlist: JSON.stringify([{ name: "Alpha Compounder", ticker: "DEMO", price: 200, currency: "EUR", interesting_below: 190, strong_below: 170, annual_dividend: 6, dividend_yield: 3 }])
};

const empty = appContext(html);
assert.equal(empty.elements.get("mNetWorth").textContent, "0 €");
const loaded = appContext(html, demo);
assert.equal(loaded.elements.get("mNetWorth").textContent, "40.000 €");
assert.equal(loaded.elements.get("mCryptoAssets").textContent, "2.000 €");
assert.equal(loaded.elements.get("dividendProjection").innerHTML.match(/class="projection-row/g).length, 9);
assert.match(loaded.elements.get("dividendProjection").innerHTML, /Jahr 20/);
assert.match(loaded.elements.get("watchlistBody").innerHTML, /Alpha Compounder/);
loaded.elements.get("historyChart").clientWidth = 320;
loaded.context.renderHistory();
assert.match(loaded.elements.get("historyChart").innerHTML, /viewBox="0 0 320 240"/);
assert.match(loaded.elements.get("historyChart").innerHTML, /stroke="var\(--accent\)"/);
const cashDemo = appContext(html, {
  portfolio_os_v5_cash_total: "62727.14",
  portfolio_os_v20_cash_breakdown: JSON.stringify({
    accounts: [
      { name: "C24 Smartkonto", amount: 12123.5, category: "Liquiditätsreserve" },
      { name: "Girokonto 2", amount: 5000, category: "Liquiditätsreserve" },
      { name: "Reserve", amount: 11000, category: "Liquiditätsreserve" },
      { name: "Tagesgeld 1", amount: 20000, category: "Strategisches Cash" },
      { name: "Tagesgeld 2", amount: 12000, category: "Strategisches Cash" },
      { name: "Depot-Cash", amount: 2603.64, category: "Strategisches Cash" }
    ]
  })
});
cashDemo.context.switchView("cashdetails");
assert.equal(cashDemo.views.filter(view => view.classList.contains("active")).length, 1);
assert.equal(cashDemo.elements.get("cashReserveTotal").textContent, "28.123,50 €");
assert.equal(cashDemo.elements.get("cashStrategicTotal").textContent, "34.603,64 €");
assert.match(cashDemo.elements.get("cashReserveAccounts").innerHTML, /C24 Smartkonto/);
assert.match(cashDemo.elements.get("cashStrategicAccounts").innerHTML, /Tagesgeld 2/);
assert.match(cashDemo.elements.get("cashDetailStatus").textContent, /vollständig zugeordnet/);
const mappedCash = cashDemo.context.mapSyncPayload({
  positions: [], cash_total: 72727.14, cash_components: {
    sheet_cash: 62727.14, accounts: [{ name: "Tagesgeld 2", amount: 12000, category: "Strategisches Cash" }]
  }
});
assert.equal(mappedCash.cashTotal, 62727.14, "uses sheet cash, not legacy fixed addition");
assert.equal(mappedCash.cashBreakdown.strategic, 12000);
// Accounting regression: a total override replaces, rather than adds to, security values.
const synced = cashDemo.context.mapSyncPayload({
  cash_total: 7000,
  positions: [
    {name:"Demo A",broker:"Scalable I",value:9000,annual_div:360},
    {name:"Vorläufiger Bruttowert (Test)",broker:"Scalable I",value:10000},
    {name:"Demo B",broker:"Trade Republic",value:5000,annual_div:100},
    {name:"Trade Republic Guthaben",broker:"Trade Republic",asset_class:"Broker-Guthaben",sector:"Cash",value:700,annual_div:999,monthly:999},
    {name:"Scalable II Guthaben",broker:"Scalable II",category:"Broker-Guthaben",value:300},
    {name:"DEGIRO Cash",broker:"DEGIRO",value:1200}
  ]
});
assert.equal(synced.positions.reduce((sum,p)=>sum+p.value,0),16000);
assert.equal(synced.positions.reduce((sum,p)=>sum+p.annual_div,0),460);
assert.equal(synced.cashTotal,7000);
assert.equal(synced.positions.find(p=>p.asset_class==="bewertungsabgleich"||p.asset_class==="Bewertungsabgleich").value,1000);
assert.ok(!synced.positions.some(p=>p.name.startsWith("Vorläufiger")));
const reloaded = appContext(html,{
  portfolio_os_v4_positions:JSON.stringify(synced.positions),
  portfolio_os_v5_cash_total:String(synced.cashTotal),
  portfolio_os_v3_properties:JSON.stringify([{name:"Demo Immobilie",current_value:90000,remaining_debt:60000}])
});
assert.equal(reloaded.elements.get("mNetWorth").textContent,"53.000 €");
assert.equal(reloaded.elements.get("mFinancialAssets").textContent,"23.000 €");
assert.equal(reloaded.elements.get("mCash").textContent,"7.000 €");
assert.equal(reloaded.elements.get("mPropertyEquity").textContent,"30.000 €");
const brokerMap = Object.fromEntries(reloaded.context.brokerTotals());
assert.equal(brokerMap["Scalable I"],10000);
assert.equal(brokerMap["Trade Republic"],5700);
assert.equal(brokerMap["Scalable II"],300);
const directDelta=cashDemo.context.mapSyncPayload({positions:[
  {name:"Demo",broker:"Scalable",value:9000},
  {name:"Depotwertabgleich (kein zusätzliches Wertpapier)",broker:"Scalable",category:"Bewertungsabgleich",value:1000},
  {name:"Trade Republic Guthaben",broker:"Trade Republic",asset_class:"Broker-Guthaben",sector:"Liquidität",value:700}
]});
assert.equal(directDelta.positions.reduce((sum,p)=>sum+p.value,0),10700);
assert.equal(directDelta.positions.find(p=>p.name.startsWith("Depotwertabgleich")).annual_div,0);
for(const [override,expected] of [[8000,8000],[0,9000]]){
  const mapped=cashDemo.context.mapSyncPayload({positions:[{name:"Demo",broker:"Scalable I",value:9000},{name:"Vorläufiger Bruttowert (Test)",broker:"Scalable I",value:override}]});
  assert.equal(mapped.positions.reduce((sum,p)=>sum+p.value,0),expected);
}

const control="__PORTFOLIO_OS_TRACKING_V1__|500000|800000|1000000|300000|20000|200000|700000|10000|9000000|6000000|46000|0|0|200";
const canonicalPayload={ok:true,meta:[{name:control}],positions:[
  {name:"TR Aktie",broker:"Trade Republic",value:5000,annual_div:100},
  {name:"DEGIRO Aktie",broker:"DEGIRO",value:8000,annual_div:100},
  {name:"SC Aktie",broker:"Scalable",value:9000,annual_div:260},
  {name:"SC II Aktie",broker:"Scalable II",value:3000},
  {name:"Coin",broker:"Krypto",value:200,asset_class:"Krypto"}
],cash_total:999999,private_defaults:[{name:"Legacy duplicate",value:90000,broker:"Engie"}]};
const authorityMapped=cashDemo.context.mapSyncPayload(canonicalPayload);
assert.equal(authorityMapped.cashTotal,7000);
assert.equal(authorityMapped.authority.engie,2000);
assert.equal(authorityMapped.meta.length,0);
const reconciled=cashDemo.context.reconcileTrackingPositions(authorityMapped.positions,authorityMapped.authority);
assert.equal(reconciled.positions.reduce((sum,p)=>sum+p.value,0),28200);
assert.equal(reconciled.positions.find(p=>p.name==="ENGIE").source,"sheet");
assert.ok(reconciled.warnings.some(w=>w.broker==="Scalable I"));
assert.equal(cashDemo.context.syncTrackingProperty(authorityMapped.authority,[{name:"Old",current_value:111,remaining_debt:222}])[0].current_value,90000);
async function testTrackingAuthoritySync(){
  const local=appContext(html,{
    portfolio_os_v4_sync_url:"https://example.test/sync",
    portfolio_os_v4_positions:JSON.stringify([{name:"Legacy ENGIE",broker:"Engie",value:90000,source:"manual"},{name:"Manual stale",broker:"Trade Republic",value:100000,source:"manual"}]),
    portfolio_os_v3_properties:JSON.stringify([{name:"Old property",current_value:333333,remaining_debt:10}]),
    portfolio_os_v5_cash_total:"123000"
  });
  local.context.jsonp=async()=>canonicalPayload;
  await local.context.syncFromSheet();
  assert.equal(local.elements.get("mNetWorth").textContent,"65.200 €");
  assert.equal(local.elements.get("mFinancialAssets").textContent,"35.200 €");
  assert.equal(local.elements.get("mCash").textContent,"7.000 €");
  assert.equal(local.elements.get("mPropertyEquity").textContent,"30.000 €");
  const b=Object.fromEntries(local.context.brokerTotals());
  assert.equal(b.ENGIE,2000);assert.equal(b["Scalable I"],10000);
  assert.equal(local.context.totals().div,560);
  local.context.jsonp=async()=>({ok:true,positions:[],meta:[]});
  await local.context.syncFromSheet();
  assert.equal(local.elements.get("mNetWorth").textContent,"65.200 €","missing control must not overwrite data");
}
for (const button of loaded.navigation) {
  loaded.context.switchView(button.dataset.view);
  assert.equal(loaded.views.filter(view => view.classList.contains("active")).length, 1);
  assert.equal(loaded.navigation.filter(item => item["aria-current"] === "page").length, 1);
  assert.equal(button["aria-current"], "page");
}

if (process.argv[2]) {
  const baseline = execFileSync("git", ["show", `${process.argv[2]}:index.html`], { cwd: root, encoding: "utf8", maxBuffer: 2 * 1024 * 1024 });
  const original = appContext(baseline, demo);
  const intentionallyChangedFunctions = new Set([
    "switchView", "renderDividendProjection", "renderForecast", "renderHistory",
    "mapSheetPosition", "extractPortfolioGrowthKpis", "mapSyncPayload", "normalizePositions", "projectedInvestedValue12m", "scheduleAutoSync", "resetAppData", "getCashTotal", "cashInterestAnnual", "totals", "propertyCardHeaderHtml", "dataRowActions", "saveCashManual", "deleteProperty", "deletePos", "restoreBackup", "loadCashEditor", "editProperty", "clearPropertyForm",
    "hasDirectDividendGrowth", "effectiveDividendGrowth", "growthTotals", "aggregate", "growthPositionRows",
    "dividendGrowthRows", "positionDividendGrowthCell", "renderGrowthDiagnostics",
    "portfolioOverviewRow", "dataPositionRow", "createBackup", "syncFromSheet", "resetAppData"
  ]);
  let compared = 0;
  for (const [name, value] of Object.entries(original.context)) {
    if (typeof value !== "function" || intentionallyChangedFunctions.has(name)) continue;
    assert.equal(loaded.context[name]?.toString(), value.toString(), `${name} must remain unchanged`);
    compared++;
  }
  for (const year of [1, 2, 3, 4, 5, 10, 15, 20]) {
    assert.equal(loaded.context.forwardDividendRunrate(year), original.context.forwardDividendRunrate(year));
  }
  assert.equal(JSON.stringify(loaded.context.netWorthProjection12m(loaded.context.totals())), JSON.stringify(original.context.netWorthProjection12m(original.context.totals())));
  console.log(`${compared} non-presentation functions and all forecast results unchanged.`);
}

async function testOfflineShell() {
  const listeners = {};
  const origin = "https://portfolio.test/portfolio-os/";
  const key = value => new URL(typeof value === "string" ? value : value.url, origin).href;
  const stores = new Map([["unrelated-app-cache", new Map()], ["portfolio-os-shell-old", new Map()]]);
  const caches = {
    keys: async () => [...stores.keys()], delete: async name => stores.delete(name),
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      return { async addAll(urls) {
        for (const url of urls) {
          const file = path.join(root, url.split("?")[0]);
          assert.ok(fs.existsSync(file), `precache file exists: ${url}`);
          stores.get(name).set(key(url), fs.readFileSync(file));
        }
      } };
    },
    async match(request) { for (const cache of stores.values()) if (cache.has(key(request))) return cache.get(key(request)); }
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, "sw.js"), "utf8"), {
    URL, Set, caches, fetch: async () => { throw new Error("offline"); },
    self: { location: { href: `${origin}sw.js`, origin: new URL(origin).origin }, skipWaiting() {}, clients: { claim() {} }, addEventListener(name, callback) { listeners[name] = callback; } }
  });
  let completion;
  const lifecycle = { waitUntil(promise) { completion = promise; } };
  listeners.install(lifecycle); await completion;
  listeners.activate(lifecycle); await completion;
  assert.ok(stores.has("unrelated-app-cache"));
  assert.ok(!stores.has("portfolio-os-shell-old"));
  for (const [url, mode] of [[origin, "navigate"], ...["styles.css?v=31", "dynamic-portfolio.js?v=7", "dynamic-portfolio-ui.js?v=5"].map(asset => [origin + asset, "cors"])]) {
    let response;
    listeners.fetch({ request: { url, mode, method: "GET" }, respondWith(promise) { response = promise; } });
    assert.ok((await response)?.length > 0, `offline response: ${url}`);
  }
  let intercepted = false;
  listeners.fetch({ request: { url: "https://script.google.com/example", method: "GET" }, respondWith() { intercepted = true; } });
  assert.equal(intercepted, false, "sheet sync must not be cached");
  console.log("Runtime checks passed: empty/populated render, 12 tabs, projections, watchlist, offline HTML/CSS and cache isolation.");
}
Promise.all([testOfflineShell(),testTrackingAuthoritySync()]).catch(error => { console.error(error); process.exitCode = 1; });
