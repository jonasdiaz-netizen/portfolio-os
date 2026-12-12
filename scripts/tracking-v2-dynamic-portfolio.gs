/**
 * Call this from the existing authenticated TrackingV2 sync after opening its spreadsheet.
 * The returned values are read from the calculated cells, with currency represented in cents.
 */
function readDynamicPortfolioForSync(spreadsheet) {
  const tab = spreadsheet.getSheetByName("Sparplan Scalable I");
  if (!tab) return null;
  const values = tab.getRange("A2:J13").getValues();
  const integer = function (value, factor) {
    return typeof value === "number" && Number.isFinite(value) ? Math.round(value * factor) : null;
  };
  return {
    budget: integer(values[0][1], 100),
    total: integer(values[0][3], 100),
    targets: values.slice(4).map(function (row) {
      return {
        isin: String(row[0]).trim(),
        weight: integer(row[2], 10000),
        value: integer(row[3], 100),
        currentRate: integer(row[4], 100),
        newRate: integer(row[7], 100)
      };
    })
  };
}
