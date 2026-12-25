const dummyData = window.AGGAVANT_DUMMY_DATA;
if (!dummyData) throw new Error("Dashboard dummy data failed to load.");

const companySelect = document.getElementById("company-select");
const sampleCompanyIds = Object.keys(dummyData.companies);
companySelect.replaceChildren(...sampleCompanyIds.map(companyId =>
  new Option(dummyData.companies[companyId].displayName || companyId, companyId)));
companySelect.value = sampleCompanyIds[0] || "";
let activeCompany = companySelect.value;
let tenantData = dummyData.companies[activeCompany];
if (!tenantData) throw new Error(`No dashboard data configured for company "${activeCompany}".`);
let { devices, users, activities, trend, consumption, chartDates } = tenantData;
const pageTitles = {
  dashboard: ["Dashboard", "Real-time monitoring of your flowmeters", "▥"],
  flowmeters: ["Flowmeters", "Monitor flowmeter readings across your organization", "◉"],
  reports: ["Reports", "View and export flow monitoring reports", "▤"],
  devices: ["Device Management", "Manage your flowmeter devices", "⚙"],
  users: ["User Management", "Manage application users", "♙"],
  settings: ["Settings", "Configure application settings", "⚙"]
};

const app = document.getElementById("app-content");
const toast = document.getElementById("toast");
let activePage = "dashboard";
let deviceView = "cards";
let activePeriod = "Today";
let activeSettingsTab = "General";
let toastTimer;

function selectCompany(companyName) {
  const nextTenant = dummyData.companies[companyName];
  if (!nextTenant) throw new Error(`No dashboard data configured for company "${companyName}".`);

  activeCompany = companyName;
  tenantData = nextTenant;
  ({ devices, users, activities, trend, consumption, chartDates } = tenantData);
  const { name, role, initials } = tenantData.profile;
  document.getElementById("profile-avatar").textContent = initials;
  document.getElementById("profile-name").textContent = name;
  document.getElementById("profile-role").textContent = role;
  render();
}

function sparkline(color) {
  return `<svg class="sparkline" viewBox="0 0 150 28" preserveAspectRatio="none" aria-hidden="true"><path d="M0 22 C16 22 17 20 30 21 S48 10 65 15 S80 19 95 11 S120 17 132 8 S144 9 150 5 V28 H0Z" fill="${color}"/><path d="M0 22 C16 22 17 20 30 21 S48 10 65 15 S80 19 95 11 S120 17 132 8 S144 9 150 5" fill="none" stroke="${color}" stroke-width="2"/></svg>`;
}

function statCard(icon, label, value, change, color = "blue") {
  return `<article class="stat-card ${color}">
    <div class="stat-top"><span class="stat-icon">${icon}</span>${label}</div>
    <div class="stat-value">${value}</div><div class="stat-change">${change}</div>
    ${sparkline(color === "red" ? "#f34750" : color === "green" ? "#20bf67" : "#1485ee")}
  </article>`;
}

function statCards(stats) {
  return stats.map(stat => {
    const value = `${stat.value}${stat.unit ? ` <small>${stat.unit}</small>` : ""}`;
    return statCard(stat.icon, stat.label, value, stat.change, stat.color);
  }).join("");
}

function locationFilterOptions() {
  const locations = [...new Set(devices.map(device => device.plant))];
  return `<option value="">All Locations</option>${locations.map(location => `<option>${location}</option>`).join("")}`;
}

function makeChart(first = trend, second = consumption) {
  const width = 560, height = 153, left = 35, top = 10, innerW = 510, innerH = 112;
  const points = values => values.map((value, i) => `${left + i * (innerW / (values.length - 1))},${top + innerH - value * innerH / 100}`).join(" ");
  const area = (values) => `${left},${top + innerH} ${points(values)} ${left + innerW},${top + innerH}`;
  const labels = chartDates.map((date, i) => `<text class="chart-label" x="${left + i * (innerW / 6)}" y="${height - 5}" text-anchor="middle">${date}</text>`).join("");
  const yLabels = [0, 20, 40, 60, 80, 100].map((v, i) => {
    const y = top + innerH - i * innerH / 5;
    return `<line class="chart-grid" x1="${left}" y1="${y}" x2="${left + innerW}" y2="${y}"/><text class="chart-label" x="14" y="${y + 3}">${v}</text>`;
  }).join("");
  const dots = values => values.map((value, i) => `<circle class="chart-dot" cx="${left + i * (innerW / (values.length - 1))}" cy="${top + innerH - value * innerH / 100}" r="3.3"/>`).join("");
  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Flow rate and consumption trend">
    <defs><linearGradient id="chartFill" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#1776f2"/><stop offset="1" stop-color="#1776f2" stop-opacity="0"/></linearGradient><linearGradient id="chartFillCyan" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#12a9e8"/><stop offset="1" stop-color="#12a9e8" stop-opacity="0"/></linearGradient></defs>
    ${yLabels}<polygon class="chart-area" points="${area(first)}"/><polygon class="chart-area secondary" points="${area(second)}"/>
    <polyline class="chart-line" points="${points(first)}"/><polyline class="chart-line secondary" points="${points(second)}"/>
    ${dots(first)}${labels}</svg>`;
}

function miniChart() {
  return `<svg class="mini-chart" viewBox="0 0 76 31" aria-hidden="true"><path d="M1 22 C9 21 9 7 17 12 S26 26 34 15 S44 2 50 10 S58 25 64 12 S70 8 75 5" fill="none" stroke="#1196ff" stroke-width="2"/></svg>`;
}

function statusPill(status) {
  return `<span class="status-pill ${status.toLowerCase()}">${status}</span>`;
}

function deviceCard(device) {
  const online = device.status !== "Offline";
  return `<article class="device-card">
    <div class="device-card-head"><span class="device-id">${device.id}</span>${statusPill(device.status)}
      <button class="button small soft" data-action="export-device" data-id="${device.id}">⇩ Export</button></div>
    <div class="device-company">${device.company}</div>
    <div class="device-location">⌖ ${device.plant}</div>
    <div class="device-reading"><div class="reading-value">${device.flow.toFixed(1)}${online ? " <small>m³/h</small>" : ""}</div>${miniChart()}</div>
    <div class="device-meta"><div><span>Totalizer</span><strong>${device.total}${online ? " m³" : ""}</strong></div><div><span>Last Active</span><strong>${device.status === "Offline" ? "1 hour ago" : "2 min ago"}</strong></div></div>
  </article>`;
}

function deviceTableRows(list = devices) {
  return list.map(d => {
    const online = d.status !== "Offline";
    return `<tr><td><strong>${d.id}</strong></td><td>${d.name}</td><td>${d.company}</td><td>${d.plant}</td><td>${d.flow.toFixed(1)}${online ? " m³/h" : ""}</td><td>${d.total}${online ? " m³" : ""}</td><td><span class="table-status ${d.status.toLowerCase()}">${d.status}</span></td><td>${d.seen}</td><td><div class="table-actions"><button title="Edit device" data-action="edit-device" data-id="${d.id}">✎</button><button title="Delete device" data-action="delete-device" data-id="${d.id}">⌫</button></div></td></tr>`;
  }).join("");
}

function activityList() {
  return activities.map(([title, time, color]) => `<div class="activity-item"><span class="activity-dot ${color}"></span><div class="activity-copy"><strong>${title}</strong><small>${time}</small></div></div>`).join("");
}

function heading(page, actions = "") {
  const [title, subtitle, icon] = pageTitles[page];
  return `<div class="page-heading"><div class="heading-title"><span class="heading-icon">${icon}</span><div><h1>${title}</h1><p>${subtitle}</p></div></div>${actions}</div>`;
}

function periodSelector() {
  return `<div class="heading-actions"><div class="chips">${["Today", "Last 7 Days", "Last 30 Days"].map(label => `<button class="chip ${activePeriod === label ? "selected" : ""}" data-period="${label}">${label}</button>`).join("")}</div><button class="button date-button" data-action="calendar" aria-label="Choose date">▦</button></div>`;
}

function renderDashboard() {
  const title = "Flowmeter Overview";
  return `${heading(activePage, periodSelector())}
    <section class="stats-grid" aria-label="Flowmeter summary">
      ${statCards(tenantData.dashboardStats)}
    </section>
    <section class="device-layout">
      <div class="panel device-panel">
        <div class="panel-heading">
          <div class="panel-title"><span class="heading-icon">♟</span>${title}</div>
          <div class="toolbar">
            <label class="search-box"><span>⌕</span><input id="device-search" placeholder="Search Flowmeter..."></label>
            <select class="filter-select" id="device-status-filter" aria-label="Filter device status"><option value="">☷ Filter</option><option>Online</option><option>Offline</option><option>Warning</option></select>
            <select class="filter-select" id="device-location-filter" aria-label="Filter location">${locationFilterOptions()}</select>
            <div class="view-toggle"><button class="button small ${deviceView === "cards" ? "primary" : ""}" data-view="cards">▦ Cards</button><button class="button small ${deviceView === "table" ? "primary" : ""}" data-view="table">☷ Table</button></div>
          </div>
        </div>
        <div class="panel-body"><div id="device-list" class="${deviceView === "cards" ? "device-grid" : "table-wrap"}">${deviceView === "cards" ? devices.slice(0, 4).map(deviceCard).join("") : `<table class="data-table"><thead><tr><th>Device ID</th><th>Name</th><th>Customer</th><th>Location</th><th>Current Flow</th><th>Totalizer</th><th>Status</th><th>Last Communication</th><th>Actions</th></tr></thead><tbody>${deviceTableRows()}</tbody></table>`}</div></div>
      </div>
      <aside class="promo-card"><div class="promo-logo">△ AGGAVANT<small>Tech Pvt Ltd</small></div><h3>Reliable Flow Monitoring<br>for a Smarter Industry</h3><button class="button small" data-action="learn-more">Learn More →</button></aside>
    </section>
    <section class="lower-grid">
      <article class="panel chart-panel"><div class="panel-heading"><div class="panel-title"><span class="heading-icon">▥</span>Consumption Trend</div><button class="button small" data-action="period-menu">${activePeriod === "Today" ? "Last 7 Days" : activePeriod}⌄</button></div><div class="legend"><span><i></i>Flow Rate (m³/h)</span><span><i class="cyan"></i>Consumption (m³)</span></div><div class="chart-wrap">${makeChart()}</div></article>
      <article class="panel status-panel"><div class="panel-heading"><div class="panel-title"><span class="heading-icon">▥</span>Flowmeter Status</div></div><div class="status-content"><div class="donut" style="--online-share:${(tenantData.statusSummary.online / tenantData.statusSummary.total * 100).toFixed(1)}%;--offline-end:${((tenantData.statusSummary.online + tenantData.statusSummary.offline) / tenantData.statusSummary.total * 100).toFixed(1)}%"><span class="donut-label">${tenantData.statusSummary.total}<small>Total</small></span></div><div class="status-legend"><div class="status-row"><i class="status-dot online"></i>Online <b>${tenantData.statusSummary.online}</b></div><div class="status-row"><i class="status-dot offline"></i>Offline <b>${tenantData.statusSummary.offline}</b></div><div class="status-row"><i class="status-dot warning"></i>Warning <b>${tenantData.statusSummary.warning}</b></div></div></div></article>
      <article class="panel activity-panel"><div class="panel-heading"><div class="panel-title"><span class="heading-icon">◷</span>Recent Activity</div><button class="text-link" data-page="reports">View All →</button></div><div class="activity-list">${activityList()}</div></article>
    </section>`;
}

function deviceManagement() {
  const featuredDevice = devices[0];
  return `${heading("devices", `<button class="button primary" data-action="register-device">＋ Register Device</button>`)}
    <section class="page-stats">${statCards(tenantData.deviceStats)}</section>
    <section class="panel wide-panel"><div class="panel-heading"><label class="search-box"><span>⌕</span><input id="device-table-search" placeholder="Search by Device or Location..."></label><div class="toolbar"><select class="filter-select" id="device-location-filter" aria-label="Filter location">${locationFilterOptions()}</select><select class="filter-select" id="device-status-filter"><option value="">All Status</option><option>Online</option><option>Offline</option><option>Warning</option></select><button class="button small" data-action="filter-devices">▽ Filter</button></div></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Device ID</th><th>Device Name</th><th>Company</th><th>Location</th><th>Current Flow</th><th>Totalizer</th><th>Status</th><th>Last Communication</th><th>Actions</th></tr></thead><tbody id="management-device-rows">${deviceTableRows()}</tbody></table></div><div class="pagination"><span>Showing 1 to ${devices.length} of ${tenantData.totalDevices} devices</span><div class="page-numbers"><button>‹</button><button class="active">1</button><button>2</button><button>3</button><button>4</button><button>›</button></div></div></section>
    <section class="panel wide-panel"><div class="panel-heading"><div class="panel-title">Device Details (Quick View)</div><button class="button small" data-action="device-details">View Details →</button></div><div class="panel-body"><strong>${featuredDevice.id} – ${featuredDevice.name}</strong><p class="page-heading"><span>Customer: ${featuredDevice.company}　 Location: ${featuredDevice.plant}　 Current Flow: ${featuredDevice.flow.toFixed(1)} m³/h　 Totalizer: ${featuredDevice.total} m³</span><span class="status-pill ${featuredDevice.status.toLowerCase()}">${featuredDevice.status}</span></p></div></section>`;
}

function reportsPage() {
  const rows = tenantData.reports.map(report => `<tr><td><strong>${report.name}</strong></td><td>${report.type}</td><td>${report.period}</td><td>${report.generated}</td><td><button class="text-link" data-action="download-report">⇩</button></td></tr>`).join("");
  return `${heading("reports", `<div class="chips"><button class="chip">7 Days</button><button class="chip selected">30 Days</button><button class="chip">Custom</button></div>`)}
    <section class="page-stats">${statCards(tenantData.reportStats)}</section>
    <section class="report-layout"><div><article class="panel"><div class="panel-heading"><div class="panel-title">Consumption Trend</div><div class="legend"><span><i></i>This Month</span><span><i class="cyan"></i>Last Month</span></div></div><div class="report-chart">${makeChart(tenantData.reportTrend, tenantData.reportConsumption)}</div></article>
      <article class="panel wide-panel"><div class="panel-heading"><div class="panel-title">Recent Reports</div><button class="text-link">View All →</button></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Report Name</th><th>Type</th><th>Period</th><th>Generated On</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table></div></article></div>
      <form class="panel form-panel" id="report-form"><h3>Export Report</h3><div class="form-field"><label>Report Type</label><select><option>Consumption Report</option><option>Flowmeter Summary</option><option>Device Health</option></select></div><div class="form-field"><label>Date Range</label><select><option>Last 30 Days</option><option>Last 7 Days</option><option>Custom Range</option></select></div><div class="form-field"><label>Format</label><select id="report-format"><option>PDF</option><option>Excel</option><option>CSV</option></select></div><button class="button primary" type="submit">⇩ Generate Report</button></form></section>`;
}

function userManagement() {
  const assignableDevices = devices.map(device => `<option>${device.id} – ${device.name}</option>`).join("");
  const rows = users.map(user => `<tr><td><strong>${user.name}</strong></td><td>${user.email}</td><td><span class="user-role">${user.role}</span></td><td>${user.devices}</td><td><span class="table-status ${user.status === "Inactive" ? "offline" : ""}">${user.status}</span></td><td>${user.last}</td><td><div class="table-actions"><button title="Edit user" data-action="edit-user">✎</button></div></td></tr>`).join("");
  return `${heading("users", `<button class="button primary" data-action="add-user">＋ Add User</button>`)}
    <section class="page-stats">${statCards(tenantData.userStats)}</section>
    <section class="panel wide-panel"><div class="panel-heading"><div class="panel-title">Organization Users</div><label class="search-box"><span>⌕</span><input placeholder="Search users..." id="user-search"></label></div><div class="table-wrap"><table class="data-table"><thead><tr><th>User Name</th><th>Email</th><th>Role</th><th>Assigned Devices</th><th>Status</th><th>Last Login</th><th>Actions</th></tr></thead><tbody id="user-rows">${rows}</tbody></table></div><div class="pagination"><span>Showing 1 to ${users.length} of ${tenantData.totalUsers} users</span><div class="page-numbers"><button class="active">1</button><button>2</button><button>3</button><button>›</button></div></div></section>
    <section class="panel wide-panel"><div class="panel-heading"><div class="panel-title">Add / Edit User</div></div><div class="panel-body"><form id="user-form" class="users-grid"><div class="form-field"><label>Full Name *</label><input required placeholder="Enter full name"></div><div class="form-field"><label>Email *</label><input type="email" required placeholder="Enter email address"></div><div class="form-field"><label>Role *</label><select><option>Select Role</option><option>Admin</option><option>User</option></select></div><div class="form-field"><label>Assign Devices</label><select><option>Select Devices</option><option>All devices in ${tenantData.displayName}</option>${assignableDevices}</select></div><div class="form-field"><label>User Permissions</label><span class="table-status">View Flowmeters　 View Reports</span></div><button class="button primary" type="submit">Save User</button></form></div></section>`;
}

function settingsPage() {
  const tabs = ["General", "Notifications", "AWS IoT", "Appearance", "Security"];
  const settings = tenantData.settings;
  return `${heading("settings")}<section class="panel"><div class="settings-tabs">${tabs.map(tab => `<button class="${tab === activeSettingsTab ? "active" : ""}" data-settings-tab="${tab}">${tab}</button>`).join("")}</div>
    <div class="settings-content"><form class="settings-form" id="settings-form"><h3>${activeSettingsTab} Settings</h3>
      ${activeSettingsTab === "General" ? `<div class="form-field"><label>Organization Name</label><input value="${settings.organizationName}"></div><div class="form-field"><label>Time Zone</label><select><option>${settings.timeZone}</option></select></div><div class="form-field"><label>Date Format</label><select><option>${settings.dateFormat}</option><option>MM/DD/YYYY</option></select></div><div class="form-field"><label>Default Dashboard View</label><select><option>${settings.defaultDashboardView}</option><option>Table View</option></select></div>` : `<div class="form-field"><label>${activeSettingsTab} preference</label><select><option>Enabled</option><option>Disabled</option></select></div><div class="form-field"><label>Configuration</label><input placeholder="Enter configuration"></div>`}
      <button class="button primary" type="submit">Save Changes</button></form>
      <aside><div class="system-card"><h3>System Information</h3><div class="system-line"><span>Application Version</span><strong>${settings.applicationVersion}</strong></div><div class="system-line"><span>Last Updated</span><strong>${settings.lastUpdated}</strong></div><div class="system-line"><span>AWS IoT Status</span><span class="status-pill">${settings.cloudStatus}</span></div><div class="system-line"><span>Total Devices</span><strong>${tenantData.totalDevices}</strong></div></div><div class="system-card" style="margin-top:10px"><h3>Support</h3><p class="page-heading"><span>Need help? Contact our support team.</span></p><button class="button small">Contact Support</button></div></aside></div></section>`;
}

function render() {
  document.querySelectorAll(".nav-item").forEach(button => button.classList.toggle("active", button.dataset.page === activePage));
  if (activePage === "dashboard" || activePage === "flowmeters") app.innerHTML = renderDashboard();
  else if (activePage === "devices") app.innerHTML = deviceManagement();
  else if (activePage === "reports") app.innerHTML = reportsPage();
  else if (activePage === "users") app.innerHTML = userManagement();
  else app.innerHTML = settingsPage();
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 2600);
}

function filterDevices() {
  const search = (document.getElementById("device-search")?.value || "").trim().toLowerCase();
  const status = document.getElementById("device-status-filter")?.value || "";
  const location = document.getElementById("device-location-filter")?.value || "";
  const list = devices.filter(device =>
    (!search || `${device.id} ${device.name} ${device.company} ${device.plant}`.toLowerCase().includes(search)) &&
    (!status || device.status === status) &&
    (!location || device.plant === location)
  );
  const listEl = document.getElementById("device-list");
  if (!listEl) return;
  listEl.innerHTML = list.length
    ? deviceView === "cards" ? list.map(deviceCard).join("") : `<table class="data-table"><thead><tr><th>Device ID</th><th>Name</th><th>Customer</th><th>Location</th><th>Current Flow</th><th>Totalizer</th><th>Status</th><th>Last Communication</th><th>Actions</th></tr></thead><tbody>${deviceTableRows(list)}</tbody></table>`
    : `<div class="empty-state">No flowmeters match your filters.</div>`;
}

function filterManagementDevices() {
  const search = document.getElementById("device-table-search")?.value.toLowerCase() || "";
  const status = document.getElementById("device-status-filter")?.value || "";
  const location = document.getElementById("device-location-filter")?.value || "";
  const list = devices.filter(device =>
    (!search || `${device.id} ${device.name} ${device.company} ${device.plant}`.toLowerCase().includes(search)) &&
    (!status || device.status === status) &&
    (!location || device.plant === location)
  );
  const rows = document.getElementById("management-device-rows");
  if (rows) rows.innerHTML = list.length ? deviceTableRows(list) : `<tr><td colspan="9" class="empty-state">No devices match your filters.</td></tr>`;
}

document.addEventListener("click", event => {
  const pageButton = event.target.closest("[data-page]");
  if (pageButton) {
    event.preventDefault();
    activePage = pageButton.dataset.page;
    render();
    document.getElementById("sidebar").classList.remove("open");
    return;
  }
  const viewButton = event.target.closest("[data-view]");
  if (viewButton) { deviceView = viewButton.dataset.view; render(); return; }
  const periodButton = event.target.closest("[data-period]");
  if (periodButton) { activePeriod = periodButton.dataset.period; render(); return; }
  const settingsButton = event.target.closest("[data-settings-tab]");
  if (settingsButton) { activeSettingsTab = settingsButton.dataset.settingsTab; render(); return; }
  const action = event.target.closest("[data-action]")?.dataset.action;
  if (action) {
    const messages = {
      calendar: "Date range picker is ready to connect.",
      "period-menu": "Choose a reporting period above.",
      "learn-more": "Aggavant smart flow monitoring",
      "register-device": "Device registration is not connected in this demo.",
      "add-user": "Add the new user using the form below.",
      "edit-user": "Select a user in the form below to edit.",
      "edit-device": "Device configuration opened.",
      "delete-device": "Device removal requires administrator confirmation.",
      "device-details": `Showing quick details for ${devices[0].id}.`,
      "filter-devices": "Device filters applied.",
      "export-device": "Device data exported as CSV.",
      "download-report": "Report exported as CSV."
    };
    if (action === "export-device") {
      const deviceId = event.target.closest("[data-action]")?.dataset.id;
      const device = devices.find(item => item.id === deviceId);
      if (device) {
        downloadCsv(`${device.id}-flowmeter.csv`, [
          ["Device ID", "Device Name", "Customer", "Location", "Flow Rate (m3/h)", "Totalizer (m3)", "Status", "Last Communication"],
          [device.id, device.name, device.company, device.plant, device.flow, device.total, device.status, device.seen]
        ]);
      }
    }
    if (action === "download-report") downloadReport();
    showToast(messages[action] || "Action selected.");
    if (action === "register-device" || action === "add-user") document.getElementById(action === "add-user" ? "user-form" : "management-device-rows")?.scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }
});

document.addEventListener("input", event => {
  if (event.target.id === "device-search" || event.target.id === "device-status-filter" || event.target.id === "device-location-filter") filterDevices();
  if (event.target.id === "device-table-search") filterManagementDevices();
  if (event.target.id === "user-search") {
    const term = event.target.value.toLowerCase();
    document.querySelectorAll("#user-rows tr").forEach(row => row.hidden = !row.textContent.toLowerCase().includes(term));
  }
});
document.addEventListener("change", event => {
  if (event.target.id === "device-status-filter" || event.target.id === "device-location-filter") {
    if (activePage === "devices") filterManagementDevices();
    else filterDevices();
  }
});
document.addEventListener("submit", event => {
  event.preventDefault();
  if (event.target.id === "report-form") {
    if (document.getElementById("report-format").value !== "CSV") {
      showToast("Only CSV export is implemented in this preview.");
      return;
    }
    downloadReport();
    showToast("Report downloaded as CSV.");
  }
  else if (event.target.id === "user-form") showToast("This preview does not save user accounts.");
  else if (event.target.id === "settings-form") showToast("Settings are preview-only and are not saved.");
});
document.getElementById("menu-button").addEventListener("click", () => document.getElementById("sidebar").classList.toggle("open"));
companySelect.addEventListener("change", () => selectCompany(companySelect.value));
document.getElementById("notification-button").addEventListener("click", () => showToast("You have 3 recent notifications."));
document.getElementById("profile-button").addEventListener("click", () => showToast(`Signed in as ${tenantData.profile.name}, ${tenantData.profile.role}.`));

function downloadReport() {
  const companyFileName = activeCompany.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  downloadCsv(`aggavant-${companyFileName}-flowmeter-report.csv`, [
    ["Device ID", "Customer", "Location", "Flow Rate (m3/h)", "Totalizer (m3)", "Status"],
    ...devices.map(device => [device.id, device.company, device.plant, device.flow, device.total, device.status])
  ]);
}

function downloadCsv(filename, rows) {
  const csv = rows.map(row => row.map(value => `"${String(value).replace(/"/g, '""')}"`).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function updateClock() {
  const now = new Date();
  document.getElementById("current-time").textContent = new Intl.DateTimeFormat("en-IN", {
    day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true
  }).format(now);
}

updateClock();
setInterval(updateClock, 60_000);
render();
