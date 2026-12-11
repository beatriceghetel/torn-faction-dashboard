(() => {
  "use strict";

  const DRUGS = ["Xanax", "Vicodin", "Speed", "Opium", "LSD", "Ecstasy", "Ketamine", "Shrooms", "PCP", "Cannabis"];
  const ALCOHOL = ["Beer", "Wine", "Vodka", "Sake", "Tequila"];
  const CHAIN_SUCCESS = new Set(["Hospitalized", "Mugged", "Left", "Arrested"]);
  const MAX_CHUNKS = 40;
  const resultBox = document.getElementById("tracker-results-container");
  const runButton = document.getElementById("fetch-armory-btn");
  const exportButton = document.getElementById("export-csv-btn");
  let compiledStats = {};
  let loansMode = false;
  let demoSnapshot = null;
  let trackerRequestId = 0;

  function node(tag, className, ...children) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    for (const child of children) {
      if (child instanceof Node) element.append(child);
      else if (child !== null && child !== undefined) element.append(document.createTextNode(String(child)));
    }
    return element;
  }

  function setResult(message, isError = false) {
    resultBox.replaceChildren(node("p", isError ? "status err" : "note", message));
    exportButton.hidden = true;
  }

  function normalizedItems(value) {
    if (Array.isArray(value)) return value;
    if (value && typeof value === "object") return Object.values(value);
    return [];
  }

  function userIds(value) {
    if (value === null || value === undefined || value === 0 || value === "") return [];
    if (typeof value === "number" || typeof value === "string") {
      return String(value).split(",").map((id) => id.trim()).filter((id) => /^\d+$/.test(id));
    }
    if (Array.isArray(value)) return value.flatMap(userIds);
    if (typeof value === "object") return Object.values(value).flatMap(userIds);
    return [];
  }

  async function runTracker() {
    const requestId = ++trackerRequestId;
    runButton.disabled = true;
    exportButton.hidden = true;
    try {
      const apiKey = key();
      await ensureFactionId();
      if (requestId !== trackerRequestId) return;
      if (document.getElementById("track-loans-checkbox").checked) {
        loansMode = true;
        await fetchActiveLoans(apiKey, requestId);
      } else {
        loansMode = false;
        await fetchActivity(apiKey, requestId);
      }
    } catch (error) {
      if (requestId !== trackerRequestId) return;
      compiledStats = {};
      setResult(error.message || String(error), true);
      setStatus(`Armory tracker failed: ${error.message || String(error)}`, true);
    } finally {
      if (requestId === trackerRequestId && !demoSnapshot) runButton.disabled = false;
    }
  }

  async function fetchActiveLoans(apiKey, requestId) {
    setResult("Loading faction roster and active armory loans...");
    const query = "basic,weapons,armor,temporary,medical,drugs,boosters";
    const data = await apiGet(`${V1}/faction/?selections=${query}&key=${encodeURIComponent(apiKey)}`);
    if (requestId !== trackerRequestId) return;
    const roster = data.members || data.basic?.members || {};
    const grouped = {};
    for (const category of ["weapons", "armor", "temporary", "medical", "drugs", "boosters"]) {
      for (const item of normalizedItems(data[category])) {
        if (!item || item.loaned_to === undefined || item.loaned_to === null) continue;
        for (const borrowerId of new Set(userIds(item.loaned_to))) {
          const borrower = roster[borrowerId];
          const name = borrower?.name || `User [${borrowerId}]`;
          const borrowerKey = `${name} [${borrowerId}]`;
          if (!grouped[borrowerKey]) grouped[borrowerKey] = { id: borrowerId, name, items: {} };
          const itemName = String(item.name || "Unknown item");
          grouped[borrowerKey].items[itemName] = (grouped[borrowerKey].items[itemName] || 0) + 1;
        }
      }
    }
    compiledStats = grouped;
    loansMode = true;
    renderLoans(grouped);
    setStatus(`Armory tracker: active loans loaded for ${Object.keys(grouped).length} borrowers.`);
  }

  function renderLoans(grouped) {
    resultBox.replaceChildren();
    const users = Object.values(grouped).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    if (!users.length) {
      resultBox.append(node("p", "note", "No active loaned items were found in the faction armory."));
      exportButton.hidden = true;
      return;
    }
    const table = node("table", "tracker-table");
    const head = node("thead");
    const header = node("tr");
    for (const label of ["Borrower", "Active loaned items"]) header.append(node("th", "", label));
    head.append(header);
    const body = node("tbody");
    for (const user of users) {
      const row = node("tr");
      const borrowerCell = node("td");
      const profile = node("a");
      profile.href = `https://www.torn.com/profiles.php?XID=${encodeURIComponent(user.id)}`;
      profile.target = "_blank";
      profile.rel = "noopener noreferrer";
      profile.append(document.createTextNode(`${user.name} [${user.id}]`));
      borrowerCell.append(profile);
      const itemCell = node("td", "", Object.entries(user.items)
        .map(([name, count]) => count > 1 ? `${name} (x${count})` : name)
        .join(", "));
      row.append(borrowerCell, itemCell);
      body.append(row);
    }
    table.append(head, body);
    resultBox.append(table);
    exportButton.hidden = false;
  }

  function dateBounds() {
    const now = Math.floor(Date.now() / 1000);
    const startText = document.getElementById("filter-start-date").value;
    const endText = document.getElementById("filter-end-date").value;
    const start = startText ? Math.floor(new Date(`${startText}T00:00:00`).getTime() / 1000) : now - 3 * 86400;
    let end = endText ? Math.floor(new Date(`${endText}T23:59:59`).getTime() / 1000) : now;
    end = Math.min(end, now);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start <= 0 || start > end) {
      throw new Error("Choose a valid activity window: the start date must be on or before the end date.");
    }
    return { start, end };
  }

  async function fetchActivity(apiKey, requestId) {
    const bounds = dateBounds();
    const trackDrugs = document.getElementById("track-drugs-checkbox").checked;
    const trackAlcohol = document.getElementById("track-alcohol-checkbox").checked;
    const showChain = document.getElementById("track-chain-checkbox").checked;
    if (!trackDrugs && !trackAlcohol && !showChain) {
      throw new Error("Select at least one of drugs, alcohol, or last chain hit before running the activity scan.");
    }

    let attacks = {};
    if (showChain) {
      setResult("Fetching recent faction attacks...");
      const response = await apiGet(`${V1}/faction/?selections=attacks&key=${encodeURIComponent(apiKey)}`);
      if (requestId !== trackerRequestId) return;
      attacks = response.attacks || {};
    }

    const armoryLogs = {};
    let cursor = bounds.end;
    let chunk = 0;
    let incomplete = false;
    while (true) {
      chunk++;
      setResult(`Reading armory history (page ${chunk} of ${MAX_CHUNKS})...`);
      const response = await apiGet(`${V1}/faction/?selections=armorynews&to=${cursor}&key=${encodeURIComponent(apiKey)}`);
      if (requestId !== trackerRequestId) return;
      const page = response.armorynews || {};
      const entries = Object.entries(page);
      if (!entries.length) break;
      for (const [id, entry] of entries) armoryLogs[id] = entry;
      const oldest = Math.min(...entries.map(([, entry]) => Number(entry?.timestamp) || cursor));
      if (oldest <= bounds.start) break;
      if (oldest >= cursor) {
        incomplete = true;
        break;
      }
      if (chunk >= MAX_CHUNKS) {
        incomplete = true;
        break;
      }
      cursor = oldest - 1;
      await sleep(650);
      if (requestId !== trackerRequestId) return;
    }
    renderActivity(armoryLogs, attacks, bounds, { trackDrugs, trackAlcohol, showChain, incomplete, chunks: chunk });
  }

  function renderActivity(armoryLogs, attacks, bounds, options) {
    const now = Math.floor(Date.now() / 1000);
    const oneDayAgo = now - 86400;
    const wanted = [
      ...(options.trackDrugs ? DRUGS : []),
      ...(options.trackAlcohol ? ALCOHOL : [])
    ];
    const users = {};
    const freshUser = () => ({
      drugs24h: 0, alcohol24h: 0, drugsWindow: 0, alcoholWindow: 0,
      breakdown: {}, lastChainHit: "N/A", lastChainHitRaw: 0
    });

    for (const entry of Object.values(armoryLogs)) {
      const timestamp = Number(entry?.timestamp) || 0;
      if (timestamp < bounds.start || timestamp > bounds.end || typeof entry?.news !== "string") continue;
      const item = wanted.find((candidate) => entry.news.toLowerCase().includes(candidate.toLowerCase()));
      if (!item || !entry.news.includes("used one of")) continue;
      const separator = entry.news.match(/^(.+?)\s+used\s+/i);
      if (!separator) continue;
      const username = separator[1].replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").trim();
      if (!username) continue;
      if (!users[username]) users[username] = freshUser();
      const isDrug = DRUGS.includes(item);
      if (isDrug) {
        users[username].drugsWindow++;
        if (timestamp >= oneDayAgo) users[username].drugs24h++;
      } else {
        users[username].alcoholWindow++;
        if (timestamp >= oneDayAgo) users[username].alcohol24h++;
      }
      users[username].breakdown[item] = (users[username].breakdown[item] || 0) + 1;
    }

    if (options.showChain) {
      for (const attack of normalizedItems(attacks)) {
        const timestamp = Number(attack?.timestamp) || 0;
        const isChain = (Number(attack?.chain) > 0) || Number(attack?.chain_hit) === 1;
        if (!isChain || !CHAIN_SUCCESS.has(String(attack?.result)) || timestamp < bounds.start || timestamp > bounds.end) continue;
        const name = String(attack?.attacker_name || "");
        if (!name) continue;
        if (!users[name]) users[name] = freshUser();
        if (timestamp > users[name].lastChainHitRaw) {
          users[name].lastChainHitRaw = timestamp;
          users[name].lastChainHit = new Date(timestamp * 1000).toLocaleString([], {
            month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"
          });
        }
      }
    }
    compiledStats = users;
    loansMode = false;
    renderActivityTable(users, options);
    exportButton.hidden = !Object.keys(users).length;
    const status = `Armory tracker: scanned ${options.chunks} armory-history page${options.chunks === 1 ? "" : "s"}; ${Object.keys(users).length} members matched.`;
    setStatus(status + (options.incomplete ? " The 40-page safety cap was reached; results may be incomplete." : ""), options.incomplete);
  }

  function renderActivityTable(users, options) {
    resultBox.replaceChildren();
    const names = Object.keys(users).sort((a, b) =>
      (users[b].drugsWindow + users[b].alcoholWindow) - (users[a].drugsWindow + users[a].alcoholWindow) || a.localeCompare(b)
    );
    if (!names.length) {
      resultBox.append(node("p", "note", "No matching drug, alcohol, or chain-hit activity was found in the selected window."));
      return;
    }
    const table = node("table", "tracker-table");
    const head = node("thead");
    const top = node("tr");
    top.append(node("th", "", "Member"), node("th", "", "Drugs — 24h"), node("th", "", "Alcohol — 24h"),
      node("th", "", "Drugs — window"), node("th", "", "Alcohol — window"));
    if (options.showChain) top.append(node("th", "", "Last chain hit"));
    top.append(node("th", "", "Usage breakdown"));
    head.append(top);
    const body = node("tbody");
    for (const name of names) {
      const stats = users[name];
      const row = node("tr");
      row.append(node("td", "", name), node("td", "", stats.drugs24h), node("td", "", stats.alcohol24h),
        node("td", "", stats.drugsWindow), node("td", "", stats.alcoholWindow));
      if (options.showChain) row.append(node("td", "", stats.lastChainHit));
      row.append(node("td", "", Object.entries(stats.breakdown)
        .map(([item, count]) => count > 1 ? `${item} (x${count})` : item).join(", ") || "None"));
      body.append(row);
    }
    table.append(head, body);
    resultBox.append(table);
    if (options.incomplete) {
      resultBox.append(node("p", "note", "The 40-page safety cap was reached. This activity report is incomplete; narrow the date range and scan again."));
    }
  }

  function csv(value) {
    return `"${String(value ?? "").replace(/"/g, '""')}"`;
  }

  function exportTrackerCsv() {
    const rows = [];
    if (loansMode) {
      rows.push(["Borrower Name", "Borrower ID", "Active Loaned Gear"].map(csv).join(","));
      for (const user of Object.values(compiledStats)) {
        const items = Object.entries(user.items).map(([name, count]) => count > 1 ? `${name} (x${count})` : name).join(" | ");
        rows.push([user.name, user.id, items].map(csv).join(","));
      }
    } else {
      const showChain = document.getElementById("track-chain-checkbox").checked;
      const columns = ["Member", "24h Drugs", "24h Alcohol", "Window Drugs", "Window Alcohol",
        ...(showChain ? ["Last Chain Hit"] : []), "Usage Breakdown"];
      rows.push(columns.map(csv).join(","));
      for (const [name, data] of Object.entries(compiledStats)) {
        const values = [name, data.drugs24h, data.alcohol24h, data.drugsWindow, data.alcoholWindow,
          ...(showChain ? [data.lastChainHit] : []),
          Object.entries(data.breakdown).map(([item, count]) => count > 1 ? `${item} (x${count})` : item).join(" | ") || "None"];
        rows.push(values.map(csv).join(","));
      }
    }
    const blob = new Blob([rows.join("\r\n")], { type: "text/csv;charset=utf-8;" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `Faction_Report_${loansMode ? "Loans" : "Activity"}_${Math.floor(Date.now() / 1000)}.csv`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  function demoActivity() {
    const activity = {
      "Demo Member Alpha": { drugs24h: 2, alcohol24h: 1, drugsWindow: 4, alcoholWindow: 2, breakdown: { Xanax: 3, Beer: 2, Ecstasy: 1 }, lastChainHit: "Today, 13:15", lastChainHitRaw: 1 },
      "Demo Member Bravo": { drugs24h: 1, alcohol24h: 0, drugsWindow: 2, alcoholWindow: 1, breakdown: { Vicodin: 1, Wine: 1, Speed: 1 }, lastChainHit: "Yesterday, 21:42", lastChainHitRaw: 0 },
      "Demo Member Charlie": { drugs24h: 0, alcohol24h: 2, drugsWindow: 1, alcoholWindow: 3, breakdown: { Sake: 2, Ketamine: 1 }, lastChainHit: "N/A", lastChainHitRaw: 0 }
    };
    const loans = {
      "Demo Member Alpha [900001]": { id: "900001", name: "Demo Member Alpha", items: { "Xanax": 2, "First Aid Kit": 1 } },
      "Demo Member Charlie [900003]": { id: "900003", name: "Demo Member Charlie", items: { "Kevlar Vest": 1, "M1911 Colt": 1 } }
    };
    const panel = node("div");
    panel.append(node("p", "note", "DEMO DATA ONLY — generated locally in this browser; no API request was made."));
    const activityLabel = node("h3", "", "Sample activity");
    panel.append(activityLabel);
    const old = resultBox;
    const previousChildren = Array.from(old.childNodes);
    const previousStats = compiledStats;
    const previousLoansMode = loansMode;
    const originalBox = document.createElement("div");
    originalBox.replaceChildren(...previousChildren);
    resultBox.replaceChildren(panel);
    compiledStats = activity;
    loansMode = false;
    renderActivityTableInto(panel, activity);
    panel.append(node("h3", "", "Sample active loans"));
    renderLoansInto(panel, loans);
    exportButton.hidden = false;
    setStatus("Demo data loaded locally. Select “Exit demo data” to restore your previous state.");
    return { panel, originalBox, previousStats, previousLoansMode };
  }

  function renderActivityTableInto(container, users) {
    const table = buildActivityTable(users);
    container.append(table);
  }

  function buildActivityTable(users) {
    const table = node("table", "tracker-table");
    const head = node("thead");
    const header = node("tr");
    for (const label of ["Member", "Drugs — 24h", "Alcohol — 24h", "Drugs — window", "Alcohol — window", "Last chain hit", "Usage breakdown"]) {
      header.append(node("th", "", label));
    }
    head.append(header);
    const body = node("tbody");
    for (const [name, data] of Object.entries(users)) {
      const row = node("tr");
      row.append(node("td", "", name), node("td", "", data.drugs24h), node("td", "", data.alcohol24h),
        node("td", "", data.drugsWindow), node("td", "", data.alcoholWindow), node("td", "", data.lastChainHit),
        node("td", "", Object.entries(data.breakdown).map(([item, count]) => `${item} (x${count})`).join(", ")));
      body.append(row);
    }
    table.append(head, body);
    return table;
  }

  function renderLoansInto(container, grouped) {
    const table = node("table", "tracker-table");
    const head = node("thead");
    const header = node("tr");
    header.append(node("th", "", "Borrower"), node("th", "", "Active loaned items"));
    head.append(header);
    const body = node("tbody");
    for (const user of Object.values(grouped)) {
      const row = node("tr");
      const borrower = node("td");
      const link = node("a");
      link.href = `https://www.torn.com/profiles.php?XID=${encodeURIComponent(user.id)}`;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = `${user.name} [${user.id}]`;
      borrower.append(link);
      row.append(borrower, node("td", "", Object.entries(user.items).map(([name, count]) => `${name} (x${count})`).join(", ")));
      body.append(row);
    }
    table.append(head, body);
    container.append(table);
  }

  function snapshotDemoState() {
    const inputValues = Array.from(document.querySelectorAll("input, select, textarea"), (element) => ({
      id: element.id, value: element.value, checked: element.checked, disabled: element.disabled
    }));
    const buttons = ["go", "loadPresets", "reportGo", "reportAutoChains", "fetch-armory-btn"].map((id) => ({
      id, disabled: document.getElementById(id).disabled
    }));
    const reportIds = ["reportLedger", "reportSummary", "reportCsvBtn", "reportDiagBtn", "reportWarCsvBtn", "reportStatus"];
    return {
      state: { ...state },
      inputValues,
      buttons,
      reportNodes: reportIds.map((id) => {
        const element = document.getElementById(id);
        return { id, clone: element.cloneNode(true), hidden: element.hidden };
      }),
      trackerNode: resultBox.cloneNode(true),
      exportHidden: exportButton.hidden,
      trackerStats: compiledStats,
      loansMode,
      status: document.getElementById("status").textContent,
      statusClass: document.getElementById("status").className,
    };
  }

  function restoreDemoState() {
    if (!demoSnapshot) return;
    Object.assign(state, demoSnapshot.state);
    for (const saved of demoSnapshot.inputValues) {
      const element = document.getElementById(saved.id);
      if (!element) continue;
      element.value = saved.value;
      if (element.type === "checkbox") element.checked = saved.checked;
      element.disabled = saved.disabled;
    }
    for (const saved of demoSnapshot.buttons) document.getElementById(saved.id).disabled = saved.disabled;
    for (const saved of demoSnapshot.reportNodes) {
      const target = document.getElementById(saved.id);
      const source = saved.clone;
      if (target.tagName === "BUTTON") target.hidden = saved.hidden;
      else {
        target.className = source.className;
        target.replaceChildren(...Array.from(source.childNodes, (child) => child.cloneNode(true)));
      }
    }
    resultBox.replaceChildren(...Array.from(demoSnapshot.trackerNode.childNodes, (child) => child.cloneNode(true)));
    exportButton.hidden = demoSnapshot.exportHidden;
    compiledStats = demoSnapshot.trackerStats;
    loansMode = demoSnapshot.loansMode;
    document.getElementById("status").textContent = demoSnapshot.status;
    document.getElementById("status").className = demoSnapshot.statusClass;
    renderPeriods();
    showDebug();
    render();
    renderItems();
    if (state.reportHistoryLoaded) renderOfficialReportPayout();
    demoSnapshot = null;
    document.getElementById("demoDataBtn").textContent = "Load demo data";
  }

  function demoAttack({ id, memberId, name, started, result, war, chain }) {
    const raw = {
      code: `DEMO-${id}`,
      started,
      result,
      attacker: { id: memberId, name, faction: { id: 999001 } },
      defender: { id: war ? 999101 + id : 999201 + id, name: war ? `Opponent ${id}` : `Target ${id}`, faction: { id: war ? 999002 : 0 } },
      chain: chain ? 1 : 0,
      respect_gain: result === "Attacked" ? 4.5 : 0
    };
    return raw;
  }

  function loadDemoData() {
    if (demoSnapshot) {
      restoreDemoState();
      return;
    }
    if (["go", "loadPresets", "reportGo", "reportAutoChains", "fetch-armory-btn"].some((id) => document.getElementById(id).disabled)) {
      setStatus("Wait for the current API request to finish before entering demo mode.", true);
      return;
    }
    trackerRequestId++;
    demoSnapshot = snapshotDemoState();
    const factionId = 999001;
    const enemyId = 999002;
    const start = Math.floor(Date.now() / 1000) - 3 * 86400;
    const warStart = start + 900;
    const warEnd = start + 2100;
    const chainStart = start + 1800;
    const chainEnd = start + 2 * 3600;
    const roster = [
      { id: "900001", name: "Demo Member Alpha" },
      { id: "900002", name: "Demo Member Bravo" },
      { id: "900003", name: "Demo Member Charlie" }
    ];
    const rawAttacks = [
      demoAttack({ id: 1, memberId: "900001", name: roster[0].name, started: warStart + 180, result: "Attacked", war: true }),
      demoAttack({ id: 2, memberId: "900001", name: roster[0].name, started: warStart + 360, result: "Lost", war: true }),
      demoAttack({ id: 3, memberId: "900001", name: roster[0].name, started: chainStart + 120, result: "Mugged", war: true, chain: true }),
      demoAttack({ id: 4, memberId: "900002", name: roster[1].name, started: warStart + 720, result: "Hospitalized", war: true }),
      demoAttack({ id: 5, memberId: "900002", name: roster[1].name, started: chainStart + 420, result: "Stalemate", war: false, chain: true }),
      demoAttack({ id: 6, memberId: "900003", name: roster[2].name, started: chainStart + 650, result: "Mugged", war: false, chain: true }),
      demoAttack({ id: 7, memberId: "900003", name: roster[2].name, started: warStart + 1400, result: "Attacked", war: false, chain: true }),
      demoAttack({ id: 8, memberId: "900002", name: roster[1].name, started: chainEnd + 100, result: "Assist", war: false, chain: true })
    ];

    Object.assign(state, {
      checks: [], dupes: 0,
      attacks: rawAttacks.map((attack) => {
        const inWar = attack.started >= warStart && attack.started <= warEnd;
        const inChain = attack.started >= chainStart && attack.started <= chainEnd;
        const normalized = normalizeAttack(attack, inWar ? "war" : "chain", inWar ? enemyId : 0);
        normalized.inWarPeriod = inWar;
        normalized.inChainPeriod = inChain;
        return normalized;
      }),
      periods: [
        { label: "Demo ranked war", from: warStart * 1000, to: warEnd * 1000, kind: "war", enemy: enemyId, expect: 0 },
        { label: "Demo chain", from: chainStart * 1000, to: chainEnd * 1000, kind: "chain", enemy: 0, expect: 0 }
      ],
      excluded: new Set(),
      result: null,
      armory: {
        entries: [
          { hash: "demo-1", t: start + 4000, id: 900001, name: roster[0].name, item: "Xanax" },
          { hash: "demo-2", t: start + 4100, id: 900001, name: roster[0].name, item: "First Aid Kit" },
          { hash: "demo-3", t: start + 4200, id: 900002, name: roster[1].name, item: "Xanax" }
        ],
        catalog: new Map([["xanax", { name: "Xanax", type: "Drug", price: 250000 }], ["first aid kit", { name: "First Aid Kit", type: "Medical", price: 50000 }]]),
        overrides: new Map()
      },
      members: new Map(roster.map((member) => [Number(member.id), member.name])),
      debug: null
    });
    document.getElementById("factionId").value = String(factionId);
    document.getElementById("reportRankId").value = "900001";
    document.getElementById("reportChainIds").value = "900002";
    document.getElementById("armOn").checked = true;
    for (const id of ["go", "loadPresets", "reportGo", "reportAutoChains", "fetch-armory-btn"]) document.getElementById(id).disabled = true;
    renderPeriods();
    showDebug();

    const reportStats = {};
    for (const member of roster) {
      const own = rawAttacks.filter((attack) => attack.attacker.id === member.id);
      const warCount = own.filter((attack) => attack.started >= warStart && attack.started <= warEnd && attack.defender.faction.id === enemyId).length;
      const chainCount = own.filter((attack) => attack.started >= chainStart && attack.started <= chainEnd).length;
      const chainWarCount = own.filter((attack) => attack.started >= chainStart && attack.started <= chainEnd && attack.defender.faction.id === enemyId).length;
      reportStats[member.id] = {
        id: member.id, name: member.name, warHits: warCount, warReportHits: warCount, warScore: warCount ? 100 + warCount * 75 : 0,
        chainHits: chainCount - chainWarCount, chainReportHits: chainCount - chainWarCount,
        chainHitsIncludingWar: chainCount, retals: member.id === "900002" ? 1 : 0,
        assists: member.id === "900002" ? 1 : 0, respect: chainCount * 4.5
      };
    }
    const reportWarDiagnostics = roster.map((member) => ({
      rankId: "900001", factionId: String(factionId), memberId: member.id, memberName: member.name,
      warReportStart: warStart, warReportEnd: warEnd, attacks: reportStats[member.id].warReportHits,
      score: reportStats[member.id].warScore, warHitsForPayout: 0, successfulWarHits: 0
    }));
    const reportChainDiagnostics = roster.map((member) => {
      const all = rawAttacks.filter((attack) => attack.attacker.id === member.id && attack.started >= chainStart && attack.started <= chainEnd);
      const war = all.filter((attack) => attack.defender.faction.id === enemyId).length;
      return {
        rankId: "900001", chainId: "900002", memberId: member.id, memberName: member.name,
        warReportStart: warStart, warReportEnd: warEnd,
        rankedWarAttacks: reportStats[member.id].warReportHits, rankedWarScore: reportStats[member.id].warScore,
        chainReportAttacks: all.length, chainReportWar: war, chainHitsForPayout: 0,
        chainHitsReportedForPayout: all.length - war, chainHitsIncludingWar: all.length,
        successfulChainHits: 0, assists: member.id === "900002" ? 1 : 0,
        retaliation: member.id === "900002" ? 1 : 0, respect: reportStats[member.id].respect
      };
    });
    state.reportStats = reportStats;
    state.reportResult = null;
    state.reportChainDiagnostics = reportChainDiagnostics;
    state.reportWarDiagnostics = reportWarDiagnostics;
    state.reportAttackContext = {
      attacks: rawAttacks,
      validMemberIds: new Set(roster.map((member) => member.id)),
      warStart, warEnd, enemyFactionIds: new Set([String(enemyId)]),
      chainWindows: [{ chainId: "900002", start: chainStart, end: chainEnd }],
      reportAttemptCount: Object.values(reportStats).reduce((total, member) => total + member.warReportHits + member.chainReportHits, 0)
    };
    recalculateReportAttackHistory();
    state.reportHistoryLoaded = true;
    render();
    renderItems();
    renderOfficialReportPayout();
    for (const id of ["reportCsvBtn", "reportDiagBtn", "reportWarCsvBtn"]) document.getElementById(id).hidden = false;
    reportStatus("DEMO DATA ONLY — report and attack-history results are generated locally.");

    const trackerDemo = demoActivity();
    demoSnapshot.trackerNode = trackerDemo.originalBox;
    demoSnapshot.trackerStats = trackerDemo.previousStats;
    demoSnapshot.loansMode = trackerDemo.previousLoansMode;
    document.getElementById("demoDataBtn").textContent = "Exit demo data";
  }

  runButton.addEventListener("click", runTracker);
  exportButton.addEventListener("click", exportTrackerCsv);
  document.getElementById("demoDataBtn").addEventListener("click", loadDemoData);
  document.getElementById("track-loans-checkbox").addEventListener("change", (event) => {
    const disabled = event.currentTarget.checked;
    for (const id of ["track-drugs-checkbox", "track-alcohol-checkbox", "track-chain-checkbox", "filter-start-date", "filter-end-date"]) {
      document.getElementById(id).disabled = disabled;
    }
  });
})();
