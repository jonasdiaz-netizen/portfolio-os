# portfolio-os
Portfolio Dashboard

## Design

The shared visual system is in `styles.css`: colors and spacing in `:root`,
component styles below, and tablet/mobile rules at the end. System fonts keep
the PWA independent of external font services. Calculations and sync stay in
`index.html`.

When changing the stylesheet, update its version query in `index.html` and the
matching asset URL in `sw.js`, then bump the service-worker cache version. This
keeps the cached HTML and CSS together for offline use.

Run the lightweight maintenance checks before app updates:

```bash
node tests/smoke-test.js
node tests/design-test.js
```

The design check executes the render functions with a minimal DOM test double
and tests offline HTML/CSS caching. Pass a git ref (for example,
`node tests/design-test.js origin/main`) to also verify that business functions
and forecast results have not changed. It does not replace visual browser QA.

The smoke test also validates the JSON fixtures in `tests/fixtures/` for Growth KPI precedence, N/A coverage handling, legacy growth fallback, and backup schema safety.

## Dynamic Portfolio · Scalable I

Der Reiter berechnet Sparplanvorschläge aus den EUR-Depotwerten, den Zielgewichten
und dem Monatsbudget. Positionen ohne Zielgewicht zählen zum Depotwert. Die
Verteilung verwendet positive Ziellücken nach der nächsten Einzahlung und hält
die ISIN-bezogenen Betragsgrenzen der monatlichen Sparpläne ein. Wenn sich das Budget
unter den Brokerlimits nicht vollständig verteilen lässt, zeigt die App den Rest.
Die 12-Monats-Projektion rechnet jeden Monat neu und verwendet konstante Kurse.

### Erster Testlauf und privater Report

1. In der App unter **Dynamic Portfolio → Beispieldaten laden → Änderungen zur
   Freigabe prüfen** den Beispielablauf ausprobieren.
2. Auf einem privaten Rechner oder dauerhaft verwalteten privaten Server die
   [offizielle Scalable CLI](https://github.com/ScalableCapital/scalable-cli)
   installieren. In Scalable unter **Profil → Sicherheit → Agentic Investing**
   die CLI aktivieren und mit `sc login --local-read-only` persönlich
   autorisieren. Bei Scalable nach Möglichkeit zusätzlich Lesezugriff auswählen.
   `--local-read-only` ist eine lokale CLI-Sperre.
3. Mit `sc broker portfolios --json` das richtige Depot identifizieren und die
   bestätigte ID von **Scalable I** in der privaten Laufzeit setzen. Die App
   kennt die brokerseitige Zuordnung der Depot-IDs nicht.
4. Vom Projektverzeichnis aus einen Report erstellen.

   ```bash
   SCALABLE_I_PORTFOLIO_ID='<geprüfte ID von Scalable I>' node scripts/scalable-preview.cjs
   ```

5. Die Datei `~/.portfolio-os/scalable-i-preview.json` im Reiter importieren.
   Der Browser liest die Datei lokal. Die Historie zeigt beobachtete
   Ratenänderungen zwischen importierten Brokerreports auf diesem Gerät.
6. Den Vorschlag anhand der aktuellen Raten in Scalable I prüfen. Der Button
   zeigt die Änderungen und öffnet Scalable für die manuelle Umsetzung.
   Bei separaten Krypto-Sparplänen deren Ende vor Erhöhungen im Broker prüfen.
   Scalable bietet für die offizielle CLI eine eigene kostenbasierte
   Zwei-Schritt-Bestätigung für positive Sparplanraten an.

### Monatliche Vorschau

Das Skript kann monatlich auf dem autorisierten privaten Rechner laufen, etwa
per Cron oder systemd-Timer. Verwende dieselbe Benutzeridentität und CLI-Sitzung
wie bei der Anmeldung. Übergib nach dem optionalen privaten Reportpfad einen
privaten Strategiepfad aus **Strategie exportieren**. Ohne Strategiepfad gelten
die acht Standardgewichte und 2.000 €. Beispiel für den privaten Scheduler:

```bash
node /pfad/portfolio-os/scripts/scalable-preview.cjs \
  ~/.portfolio-os/scalable-i-preview.json ~/.portfolio-os/scalable-i-strategy.json
```

Setze die geprüfte `SCALABLE_I_PORTFOLIO_ID` in der Umgebung des Jobs. Das Skript
fragt ausschließlich Scalable I ab. Bei einem Brokerfehler bleibt der letzte
vollständige Report erhalten und sein Zeitstempel zeigt den letzten Erfolg.
Brokerreports und CLI-Sitzung bleiben außerhalb des GitHub-Pages-Webroots.

Die [Scalable-MCP-Verbindung](https://de.scalable.capital/agentic-investing)
ist separat in einem unterstützten MCP-Client mit dem offiziellen
Streamable-HTTP-Endpunkt `https://mcp.scalable.capital/mcp` und persönlicher
OAuth-Freigabe möglich. Die statische Pages-App verwendet den Import aus dem
offiziellen CLI-Workflow. Sie überträgt Sparplanänderungen nicht an den Broker.

```bash
node tests/dynamic-portfolio-test.js
```

### TrackingV2 in Dynamic Portfolio

Dynamic Portfolio uses cached Scalable I rows on open and refreshes after the
existing private Google Sheets sync. The app maps target ISINs to the saved
TrackingV2 position names when the sync does not include ISINs. It displays the
calculated proposal as a preview pending broker validation.

To show the exact proposal, target weights and budget from the **Sparplan
Scalable I** worksheet, add
`scripts/tracking-v2-dynamic-portfolio.gs` to the existing TrackingV2 Apps
Script project. After its existing authentication and spreadsheet selection,
add `dynamic_portfolio: readDynamicPortfolioForSync(spreadsheet)` to its
successful JSON/JSONP response, using the existing variable for the spreadsheet.
Publish a new version of the existing deployment and sync the app. In this mode
the sheet owns the budget and target-weight inputs. Older deployments continue
to provide the position and current-rate data used in the app preview.
