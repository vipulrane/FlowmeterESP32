/**
 * Aura Flowmeter - Multi-Tenant Cloud Platform Application Logic
 * Supports: 3-Tier RBAC (Admin, Dealer, User), SIM Expiry Tracker,
 * Time-Limited Access Delegation, AWS IoT Core SigV4 WebSockets, and Reports.
 */

// ========================================================
// DEPLOYED CLOUD INFRASTRUCTURE (Paste from `terraform output -raw dashboard_config_snippet`)
// ========================================================
window.AWS_CONFIG = {
  region: "ap-south-1",
  endpoint: "a3g96us3gpnxz1-ats.iot.ap-south-1.amazonaws.com",
  userPoolId: "ap-south-1_45xWte45D",
  clientId: "isoogta28933a3jgjbbp41vig",
  identityPoolId: "ap-south-1:3a864f57-d5c7-4a5b-8c9f-84a80a81bb17",
  telemetryTable: "flowmeter-cloud-telemetry-prod",
  devicesTable: "flowmeter-cloud-devices-prod",
  dealersTable: "flowmeter-cloud-dealers-prod"
};

// ========================================================
// 1. DATA STATE & STORAGE INITIALIZATION
// ========================================================

const FLOW_UNITS = ["L/h", "L/min", "L/s", "m³/h", "m³/min", "m³/s", "kg/h", "kg/min", "kg/s", "t/h", "t/min", "t/s"];
const VOLUME_UNITS = ["0.001 L", "0.01 L", "0.1 L", "1 L", "0.001 m³", "0.01 m³", "0.1 m³", "1 m³", "1 kg", "1 t"];

// Configurable Flowmeter Hardware Catalog (Modbus FC16 Profiles)
const FLOWMETER_CATALOG = {
  "Aura MagFlow 500": {
    name: "Aura MagFlow 500 (Modbus RTU)",
    categories: {
      "Volumetric Flow (Per Second)": [
        { code: 2, label: "2: L/s [Code 2]", unit: "L/s" },
        { code: 5, label: "5: m³/s [Code 5]", unit: "m³/s" }
      ],
      "Volumetric Flow (Per Minute)": [
        { code: 1, label: "1: L/min [Code 1]", unit: "L/min" },
        { code: 4, label: "4: m³/min [Code 4]", unit: "m³/min" }
      ],
      "Volumetric Flow (Per Hour)": [
        { code: 0, label: "0: L/h [Code 0]", unit: "L/h" },
        { code: 3, label: "3: m³/h [Code 3]", unit: "m³/h" }
      ],
      "Mass Flow Rate": [
        { code: 6, label: "6: kg/h [Code 6]", unit: "kg/h" },
        { code: 7, label: "7: kg/min [Code 7]", unit: "kg/min" },
        { code: 8, label: "8: kg/s [Code 8]", unit: "kg/s" },
        { code: 9, label: "9: t/h [Code 9]", unit: "t/h" },
        { code: 10, label: "10: t/min [Code 10]", unit: "t/min" },
        { code: 11, label: "11: t/s [Code 11]", unit: "t/s" }
      ]
    }
  },
  "Krohne Optiflux 4000": {
    name: "Krohne Optiflux 4000 (Modbus RTU)",
    categories: {
      "Standard Volumetric Flow": [
        { code: 3, label: "3: m³/h [Code 3]", unit: "m³/h" },
        { code: 4, label: "4: m³/min [Code 4]", unit: "m³/min" },
        { code: 2, label: "2: L/s [Code 2]", unit: "L/s" },
        { code: 1, label: "1: L/min [Code 1]", unit: "L/min" }
      ],
      "Standard Mass Flow": [
        { code: 6, label: "6: kg/h [Code 6]", unit: "kg/h" },
        { code: 9, label: "9: t/h [Code 9]", unit: "t/h" }
      ]
    }
  },
  "Siemens MAG 5100W": {
    name: "Siemens MAG 5100W (RS485)",
    categories: {
      "Industrial Water Units": [
        { code: 2, label: "2: L/s [Code 2]", unit: "L/s" },
        { code: 3, label: "3: m³/h [Code 3]", unit: "m³/h" },
        { code: 0, label: "0: L/h [Code 0]", unit: "L/h" }
      ],
      "Industrial Bulk Units": [
        { code: 9, label: "9: t/h [Code 9]", unit: "t/h" },
        { code: 6, label: "6: kg/h [Code 6]", unit: "kg/h" }
      ]
    }
  }
};

const DEFAULT_DEALERS = [
  { id: "dealer_apex", name: "Apex Industrial Systems", email: "dealer@apex-ind.com", region: "Gujarat / Maharashtra" },
  { id: "dealer_zenith", name: "Zenith Flow Controls", email: "contact@zenithflow.in", region: "Tamil Nadu / Karnataka" }
];

const DEFAULT_DEVICES = [
  {
    id: "FM-01",
    telemetryCode: "FLM:001",
    customerId: "1009",
    name: "Main Inlet Flowmeter",
    company: "Avenza Textiles Ltd",
    meterModel: "Aura MagFlow 500",
    dealerId: "dealer_apex",
    userId: "user_avenza",
    simNumber: "+91 98765 43210",
    operator: "AirTel",
    expiryDate: getOffsetDateString(45), // 45 days from today
    flowRate: 0.000,
    totalizer: 0.000,
    velocity: 0.000,
    flowUnit: 2,     // L/s
    volumeUnit: 7,   // 1 m³
    damping: 0,
    rssi: 14,
    ip: "100.118.163.87",
    network: "Cellular (Standby)",
    online: false
  },
  {
    id: "FM-02",
    telemetryCode: "FLM:002",
    customerId: "1014",
    name: "Effluent Discharge Monitor",
    company: "Surat Chemical Process",
    meterModel: "Krohne Optiflux 4000",
    dealerId: "dealer_apex",
    userId: "user_surat",
    simNumber: "+91 98123 99887",
    operator: "AirTel",
    expiryDate: getOffsetDateString(5), // 5 days from today (triggers warning!)
    flowRate: 0.000,
    totalizer: 0.000,
    velocity: 0.000,
    flowUnit: 3,     // m³/h
    volumeUnit: 7,
    damping: 2,
    rssi: 16,
    ip: "100.73.45.19",
    network: "Cellular (Standby)",
    online: false
  },
  {
    id: "FM-03",
    telemetryCode: "FLM:003",
    customerId: "1021",
    name: "Raw Water Intake Line",
    company: "Zenith Petrochem Works",
    meterModel: "Siemens MAG 5100W",
    dealerId: "dealer_zenith",
    userId: "user_zenith",
    simNumber: "+91 94220 54321",
    operator: "Vodafone-Idea",
    expiryDate: getOffsetDateString(110),
    flowRate: 0.000,
    totalizer: 0.000,
    velocity: 0.000,
    flowUnit: 2,
    volumeUnit: 7,
    damping: 1,
    rssi: 12,
    ip: "100.115.99.2",
    network: "Cellular (Standby)",
    online: false
  }
];

const DEFAULT_USERS = [
  {
    id: "user_admin",
    name: "Super Admin",
    email: "admin@aura-flow.com",
    role: "admin",
    company: "Aura Flowmeter HQ",
    dealerId: null,
    level: "admin",
    deviceIds: ["FM-01", "FM-02", "FM-03"]
  },
  {
    id: "dealer_apex",
    name: "Apex Industrial Dealer",
    email: "dealer@apex-ind.com",
    role: "dealer",
    company: "Apex Industrial Systems",
    dealerId: null,
    level: "dealer",
    deviceIds: ["FM-01", "FM-02"]
  },
  {
    id: "user_avenza",
    name: "Ramesh Kumar",
    email: "operator@avenza-mills.com",
    role: "user",
    company: "Avenza Textiles Ltd",
    dealerId: "dealer_apex",
    level: "view",
    deviceIds: ["FM-01"]
  },
  {
    id: "user_surat",
    name: "Priya Shah",
    email: "supervisor@surat-chem.com",
    role: "user",
    company: "Surat Chemical Process",
    dealerId: "dealer_apex",
    level: "edit",
    deviceIds: ["FM-02"]
  }
];

// Helper: Offset date generator
function getOffsetDateString(daysOffset) {
  const d = new Date();
  d.setDate(d.getDate() + daysOffset);
  return d.toISOString().split('T')[0];
}

// Load or Initialize Local State
let state = {
  currentUser: JSON.parse(localStorage.getItem('aura_current_user')) || DEFAULT_USERS[0],
  devices: JSON.parse(localStorage.getItem('aura_devices')) || DEFAULT_DEVICES,
  users: JSON.parse(localStorage.getItem('aura_users')) || DEFAULT_USERS,
  dealers: JSON.parse(localStorage.getItem('aura_dealers')) || DEFAULT_DEALERS,
  activeGrants: JSON.parse(localStorage.getItem('aura_grants')) || [],
  branding: JSON.parse(localStorage.getItem('aura_branding')) || {
    companyName: "AURA FLOWMETER",
    brandIcon: "fa-water",
    accentColor: "#00f2fe",
    footerText: "Designed & Developed by XXXX Company"
  },
  activeDeviceId: "FM-01",
  peakFlow: 0.000,
  telemetryHistory: []
};

// Migrate/Backfill cached devices if properties are missing and reset dummy flow values
state.devices = state.devices.map(d => {
  const def = DEFAULT_DEVICES.find(x => x.id === d.id);
  return {
    ...d,
    customerId: d.customerId || (def ? def.customerId : "1009"),
    telemetryCode: d.telemetryCode || (def ? def.telemetryCode : `FLM:${d.id}`),
    meterModel: d.meterModel || (def ? def.meterModel : "Aura MagFlow 500"),
    flowRate: 0.000,
    velocity: 0.000
  };
});

if (!state.branding.footerText) {
  state.branding.footerText = "Designed & Developed by XXXX Company";
}

// Save helper
function saveState() {
  localStorage.setItem('aura_devices', JSON.stringify(state.devices));
  localStorage.setItem('aura_users', JSON.stringify(state.users));
  localStorage.setItem('aura_dealers', JSON.stringify(state.dealers));
  localStorage.setItem('aura_grants', JSON.stringify(state.activeGrants));
  localStorage.setItem('aura_branding', JSON.stringify(state.branding));
  localStorage.setItem('aura_current_user', JSON.stringify(state.currentUser));
}

// ========================================================
// 2. CHART.JS INITIALIZATION
// ========================================================
const ctx = document.getElementById('flowChart').getContext('2d');
const flowChart = new Chart(ctx, {
  type: 'line',
  data: {
    labels: [],
    datasets: [{
      label: 'Flow Rate',
      data: [],
      borderColor: state.branding.accentColor,
      backgroundColor: 'rgba(0, 242, 254, 0.08)',
      borderWidth: 2.5,
      pointRadius: 0,
      pointHitRadius: 10,
      fill: true,
      tension: 0.35
    }]
  },
  options: {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    scales: {
      x: {
        grid: { color: 'rgba(255, 255, 255, 0.05)' },
        ticks: { color: '#64748b', maxTicksLimit: 8, font: { family: 'JetBrains Mono', size: 11 } }
      },
      y: {
        grid: { color: 'rgba(255, 255, 255, 0.05)' },
        ticks: { color: '#64748b', font: { family: 'JetBrains Mono', size: 11 } },
        beginAtZero: true
      }
    },
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: '#0f172a',
        titleColor: '#00f2fe',
        bodyColor: '#f8fafc',
        titleFont: { family: 'Outfit', weight: 'bold' },
        bodyFont: { family: 'JetBrains Mono' },
        padding: 10,
        borderColor: 'rgba(255,255,255,0.1)',
        borderWidth: 1
      }
    }
  }
});

// ========================================================
// 3. RBAC & ROLE-BASED VIEW RENDERING
// ========================================================
function applyRolePermissions() {
  const role = state.currentUser.role;
  const user = state.currentUser;

  // Update Navbar Profile
  document.getElementById('user-display-name').textContent = user.name;
  const roleBadge = document.getElementById('user-role-badge');
  roleBadge.textContent = role.toUpperCase();
  roleBadge.className = 'user-role-tag role-' + role;

  const initials = user.name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();
  document.getElementById('user-avatar-initials').textContent = initials;

  // Modal profile info
  document.getElementById('modal-user-email').textContent = user.email;
  document.getElementById('modal-user-role-badge').textContent = role.toUpperCase();
  document.getElementById('modal-user-role-badge').className = 'user-role-tag role-' + role;

  // Tab visibility based on role
  const tabUsers = document.getElementById('tab-nav-users');
  const tabDelegation = document.getElementById('tab-nav-delegation');
  const tabBranding = document.getElementById('tab-nav-branding');
  const dealerQuotaBox = document.getElementById('dealer-quota-box');

  if (role === 'admin') {
    tabUsers.classList.remove('hidden');
    tabDelegation.classList.remove('hidden');
    tabBranding.classList.remove('hidden');
    dealerQuotaBox.classList.add('hidden');
    document.getElementById('btn-add-dealer-modal').classList.remove('hidden');
  } else if (role === 'dealer') {
    tabUsers.classList.remove('hidden');
    tabDelegation.classList.remove('hidden');
    tabBranding.classList.add('hidden'); // Dealers cannot change global OEM branding
    dealerQuotaBox.classList.remove('hidden');
    document.getElementById('btn-add-dealer-modal').classList.add('hidden'); // Only Super Admin adds dealers
  } else {
    // End User
    tabUsers.classList.add('hidden');
    tabDelegation.classList.add('hidden');
    tabBranding.classList.add('hidden');
    dealerQuotaBox.classList.add('hidden');
  }

  populateClientAndDeviceSelectors();
  evaluateParameterWriteLock();
  renderFleetTable();
  renderUsersTable();
  renderDelegationUI();
  checkSimAlerts();
}

// ========================================================
// DUAL LINKED SELECTORS: CLIENT NAME & TELEMETRY UNIT
// ========================================================
function populateClientAndDeviceSelectors() {
  const clientSelect = document.getElementById('client-select');
  const deviceSelect = document.getElementById('device-select');
  if (!clientSelect || !deviceSelect) return;

  const allowedDevices = getAllowedDevicesForUser(state.currentUser);
  if (allowedDevices.length === 0) {
    clientSelect.innerHTML = '<option value="">No Clients</option>';
    deviceSelect.innerHTML = '<option value="">No Devices</option>';
    return;
  }

  // Extract distinct clients
  const clientsMap = new Map();
  allowedDevices.forEach(d => {
    const custId = d.customerId || "1009";
    if (!clientsMap.has(custId)) {
      clientsMap.set(custId, {
        customerId: custId,
        company: d.company || "Client " + custId
      });
    }
  });

  const clients = Array.from(clientsMap.values());

  // Determine current active client
  let activeDev = allowedDevices.find(d => d.id === state.activeDeviceId);
  if (!activeDev) {
    activeDev = allowedDevices[0];
    state.activeDeviceId = activeDev.id;
  }
  const currentCustomerId = activeDev.customerId || clients[0].customerId;

  // 1. Populate Dropdown 1: Client Name with Customer ID (Eg: 1009 : Avenza Textiles Ltd)
  clientSelect.innerHTML = '';
  clients.forEach(c => {
    const opt = document.createElement('option');
    opt.value = c.customerId;
    opt.textContent = `${c.customerId} : ${c.company}`;
    if (c.customerId === currentCustomerId) opt.selected = true;
    clientSelect.appendChild(opt);
  });

  // 2. Populate Dropdown 2: Telemetry assigned to this client
  populateDeviceSelectForClient(currentCustomerId);
}

function populateDeviceSelectForClient(customerId) {
  const deviceSelect = document.getElementById('device-select');
  if (!deviceSelect) return;

  const allowedDevices = getAllowedDevicesForUser(state.currentUser);
  const clientDevices = allowedDevices.filter(d => (d.customerId || "1009") === customerId);

  deviceSelect.innerHTML = '';
  if (clientDevices.length === 0) {
    deviceSelect.innerHTML = '<option value="">No Telemetry</option>';
    return;
  }

  // Ensure activeDeviceId is part of this client
  if (!clientDevices.some(d => d.id === state.activeDeviceId)) {
    state.activeDeviceId = clientDevices[0].id;
  }

  // Populate Dropdown 2 options (Eg: FLM:001 - Main Inlet Flowmeter)
  clientDevices.forEach(dev => {
    const opt = document.createElement('option');
    opt.value = dev.id;
    opt.textContent = `${dev.telemetryCode || dev.id} : ${dev.name || dev.id}`;
    if (dev.id === state.activeDeviceId) opt.selected = true;
    deviceSelect.appendChild(opt);
  });

  updateActiveDeviceDisplay();
  evaluateParameterWriteLock();
}

function getAllowedDevicesForUser(user) {
  if (user.role === 'admin') {
    return state.devices;
  } else if (user.role === 'dealer') {
    return state.devices.filter(d => d.dealerId === user.id);
  } else {
    // End User
    return state.devices.filter(d => (user.deviceIds || []).includes(d.id));
  }
}

// Client Select Change Event
const clientSelectElement = document.getElementById('client-select');
if (clientSelectElement) {
  clientSelectElement.addEventListener('change', (e) => {
    const custId = e.target.value;
    const allowedDevices = getAllowedDevicesForUser(state.currentUser);
    const clientDevices = allowedDevices.filter(d => (d.customerId || "1009") === custId);
    if (clientDevices.length > 0) {
      state.activeDeviceId = clientDevices[0].id;
    }
    state.peakFlow = 0;
    flowChart.data.labels = [];
    flowChart.data.datasets[0].data = [];
    flowChart.update();
    populateDeviceSelectForClient(custId);
  });
}

// Device Select Change Event
const deviceSelectElement = document.getElementById('device-select');
if (deviceSelectElement) {
  deviceSelectElement.addEventListener('change', (e) => {
    state.activeDeviceId = e.target.value;
    state.peakFlow = 0;
    flowChart.data.labels = [];
    flowChart.data.datasets[0].data = [];
    flowChart.update();
    updateActiveDeviceDisplay();
    evaluateParameterWriteLock();
  });
}

// ========================================================
// 2-STEP MODBUS UNIT CONFIGURATION ENGINE
// ========================================================
function populateUnitDropdowns(currentFlowUnitCode, meterModelKey) {
  const categorySelect = document.getElementById('select-unit-category');
  const unitSelect = document.getElementById('select-flow-unit');
  if (!categorySelect || !unitSelect) return;

  const modelKey = meterModelKey || "Aura MagFlow 500";
  const catalogEntry = FLOWMETER_CATALOG[modelKey] || FLOWMETER_CATALOG["Aura MagFlow 500"];
  const categories = catalogEntry.categories;
  const categoryNames = Object.keys(categories);

  // Identify category that contains currentFlowUnitCode
  let targetCategory = categoryNames[0];
  for (const cat of categoryNames) {
    if (categories[cat].some(item => item.code === currentFlowUnitCode)) {
      targetCategory = cat;
      break;
    }
  }

  // 1st Dropdown: Unit Description / Category
  categorySelect.innerHTML = '';
  categoryNames.forEach(catName => {
    const opt = document.createElement('option');
    opt.value = catName;
    opt.textContent = catName;
    if (catName === targetCategory) opt.selected = true;
    categorySelect.appendChild(opt);
  });

  // 2nd Dropdown: Unit Value & Register Code
  populateFlowUnitSelect(targetCategory, currentFlowUnitCode, modelKey);
}

function populateFlowUnitSelect(categoryName, currentFlowUnitCode, meterModelKey) {
  const unitSelect = document.getElementById('select-flow-unit');
  if (!unitSelect) return;

  const modelKey = meterModelKey || "Aura MagFlow 500";
  const catalogEntry = FLOWMETER_CATALOG[modelKey] || FLOWMETER_CATALOG["Aura MagFlow 500"];
  const units = (catalogEntry.categories && catalogEntry.categories[categoryName]) || [];

  unitSelect.innerHTML = '';
  let matchFound = false;
  units.forEach(u => {
    const opt = document.createElement('option');
    opt.value = u.code;
    opt.textContent = u.label;
    if (u.code === currentFlowUnitCode) {
      opt.selected = true;
      matchFound = true;
    }
    unitSelect.appendChild(opt);
  });

  if (!matchFound && units.length > 0) {
    unitSelect.value = units[0].code;
  }
}

// 1st Dropdown Change Listener
const selectUnitCategoryElement = document.getElementById('select-unit-category');
if (selectUnitCategoryElement) {
  selectUnitCategoryElement.addEventListener('change', (e) => {
    const dev = state.devices.find(d => d.id === state.activeDeviceId);
    const selectedCat = e.target.value;
    populateFlowUnitSelect(selectedCat, dev ? dev.flowUnit : 2, dev ? dev.meterModel : "Aura MagFlow 500");
    const newUnitVal = parseInt(document.getElementById('select-flow-unit').value);
    const badge = document.getElementById('flow-unit-badge');
    if (badge && FLOW_UNITS[newUnitVal]) {
      badge.textContent = FLOW_UNITS[newUnitVal];
    }
  });
}

// 2nd Dropdown Change Listener
const selectFlowUnitElement = document.getElementById('select-flow-unit');
if (selectFlowUnitElement) {
  selectFlowUnitElement.addEventListener('change', (e) => {
    const newUnitVal = parseInt(e.target.value);
    const badge = document.getElementById('flow-unit-badge');
    if (badge && FLOW_UNITS[newUnitVal]) {
      badge.textContent = FLOW_UNITS[newUnitVal];
    }
  });
}

// Update Telemetry Display for current device
function updateActiveDeviceDisplay(updateFormInputs = true) {
  const dev = state.devices.find(d => d.id === state.activeDeviceId);
  if (!dev) return;

  document.getElementById('val-flow-rate').textContent = (dev.flowRate || 0).toFixed(3);
  document.getElementById('val-totalizer').textContent = (dev.totalizer || 0).toFixed(3);
  document.getElementById('val-velocity').textContent = (dev.velocity || 0).toFixed(3);

  if (document.getElementById('val-flow-range')) {
    const minF = dev.minFlowRate !== undefined ? dev.minFlowRate : (dev.flowRangeHigh || 0);
    const maxF = dev.maxFlowRate !== undefined ? dev.maxFlowRate : (dev.flowRangeLow || 0);
    document.getElementById('val-flow-range').textContent = `${minF} – ${maxF}`;
    if (document.getElementById('val-reg22')) {
      document.getElementById('val-reg22').textContent = minF;
    }
    if (document.getElementById('val-reg23')) {
      document.getElementById('val-reg23').textContent = maxF;
    }
  }

  document.getElementById('flow-unit-badge').textContent = FLOW_UNITS[dev.flowUnit] || "L/s";
  document.getElementById('volume-unit-badge').textContent = VOLUME_UNITS[dev.volumeUnit] || "0.001 L";

  // Flowmeter Model Badge & Hardware Subtitle Display
  const catalogEntry = FLOWMETER_CATALOG[dev.meterModel] || FLOWMETER_CATALOG["Aura MagFlow 500"];
  const modelName = document.getElementById('meter-model-name');
  const meterSubtitle = document.getElementById('meter-hardware-subtitle');
  if (modelName) modelName.textContent = `Type: ${catalogEntry.name}`;
  if (meterSubtitle) meterSubtitle.textContent = `Hardware: ${catalogEntry.name}`;

  // Only populate/reset the parameter input fields on explicit request (device switch, sync, or save)
  // NEVER overwrite them while the user is actively selecting/editing parameters!
  if (updateFormInputs) {
    populateUnitDropdowns(dev.flowUnit, dev.meterModel);
    document.getElementById('select-volume-unit').value = dev.volumeUnit;
    document.getElementById('input-damping').value = dev.damping;
    document.getElementById('damping-display').textContent = dev.damping + " s";
    const minInput = document.getElementById('input-min-flow');
    const maxInput = document.getElementById('input-max-flow');
    if (minInput) minInput.value = dev.minFlowRate !== undefined ? dev.minFlowRate : (dev.flowRangeHigh || 0);
    if (maxInput) maxInput.value = dev.maxFlowRate !== undefined ? dev.maxFlowRate : (dev.flowRangeLow || 0);
  }

  // SIM metadata
  document.getElementById('val-sim-operator').textContent = dev.operator;
  document.getElementById('val-sim-phone').textContent = dev.simNumber;
  document.getElementById('val-sim-expiry-date').textContent = formatDateDisplay(dev.expiryDate);
  document.getElementById('val-sim-rssi').textContent = `${dev.rssi} (${dev.rssi > 10 ? 'Good' : 'Fair'})`;
  document.getElementById('val-sim-ip').textContent = dev.ip;

  // Days left
  const daysLeft = calculateDaysRemaining(dev.expiryDate);
  const simBadge = document.getElementById('val-sim-status-badge');
  const daysText = document.getElementById('val-sim-days-left');

  if (daysLeft < 0) {
    daysText.textContent = `Expired (${Math.abs(daysLeft)} days ago)`;
    simBadge.className = 'sim-expiry-badge danger';
  } else if (daysLeft <= 7) {
    daysText.textContent = `Expires in ${daysLeft} Days! (Recharge Now)`;
    simBadge.className = 'sim-expiry-badge warning';
  } else {
    daysText.textContent = `${daysLeft} Days Left`;
    simBadge.className = 'sim-expiry-badge';
  }

  // Network & Live status badges
  updateLiveStatusUI();
}

function calculateDaysRemaining(dateStr) {
  const target = new Date(dateStr);
  const now = new Date();
  const diff = target.getTime() - now.getTime();
  return Math.ceil(diff / (1000 * 60 * 60 * 24));
}

function formatDateDisplay(dateStr) {
  if (!dateStr) return "N/A";
  const d = new Date(dateStr);
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

// ========================================================
// 4. PARAMETER EDIT LOCKING & VIEW-ONLY ACCESS CONTROL
// ========================================================
function evaluateParameterWriteLock() {
  const role = state.currentUser.role;
  const user = state.currentUser;
  const lockBadge = document.getElementById('param-lock-badge');
  const btnSave = document.getElementById('btn-save-params');
  const selectCat = document.getElementById('select-unit-category');
  const selectFlow = document.getElementById('select-flow-unit');
  const selectVol = document.getElementById('select-volume-unit');
  const inputDamping = document.getElementById('input-damping');
  const timerBanner = document.getElementById('param-timer-banner');
  const viewOnlyBanner = document.getElementById('param-viewonly-banner');

  let hasWriteAccess = false;
  let activeGrant = null;

  if (role === 'admin' || role === 'dealer') {
    hasWriteAccess = true;
    if (timerBanner) timerBanner.classList.add('hidden');
  } else {
    // End User: Check if active delegation grant exists
    activeGrant = state.activeGrants.find(g => g.userId === user.id && g.expiresAt > Date.now());

    if (activeGrant) {
      hasWriteAccess = true;
      if (timerBanner) timerBanner.classList.remove('hidden');
    } else {
      hasWriteAccess = false;
      if (timerBanner) timerBanner.classList.add('hidden');
    }
  }

  if (hasWriteAccess) {
    if (lockBadge) {
      lockBadge.className = 'badge-lock unlocked';
      lockBadge.innerHTML = '<i class="fa-solid fa-lock-open"></i> UNLOCKED';
    }
    if (btnSave) {
      btnSave.disabled = false;
      btnSave.innerHTML = '<i class="fa-solid fa-floppy-disk"></i> Write to Flowmeter (FC16)';
    }
    if (inputDamping) inputDamping.disabled = false;
    if (selectCat) selectCat.disabled = false;
    if (selectFlow) selectFlow.disabled = false;
    if (selectVol) selectVol.disabled = false;
    if (viewOnlyBanner) viewOnlyBanner.classList.add('hidden');
  } else {
    if (lockBadge) {
      lockBadge.className = 'badge-lock locked';
      lockBadge.innerHTML = '<i class="fa-solid fa-lock"></i> LOCKED (VIEW ONLY)';
    }
    if (btnSave) {
      btnSave.disabled = true;
      btnSave.innerHTML = '<i class="fa-solid fa-lock"></i> Parameter Changes Locked by Dealer';
    }
    if (inputDamping) inputDamping.disabled = true;
    if (selectCat) selectCat.disabled = true;
    if (selectFlow) selectFlow.disabled = true;
    if (selectVol) selectVol.disabled = true;
    if (viewOnlyBanner) viewOnlyBanner.classList.remove('hidden');
  }
}

// Countdown timer loop for active grants
setInterval(() => {
  const user = state.currentUser;
  const activeGrant = state.activeGrants.find(g => g.userId === user.id && g.expiresAt > Date.now());

  if (activeGrant) {
    const msLeft = activeGrant.expiresAt - Date.now();
    if (msLeft > 0) {
      const hours = Math.floor(msLeft / 3600000);
      const minutes = Math.floor((msLeft % 3600000) / 60000);
      const seconds = Math.floor((msLeft % 60000) / 1000);
      document.getElementById('timer-countdown-display').textContent =
        `${padZero(hours)}:${padZero(minutes)}:${padZero(seconds)}`;
    } else {
      evaluateParameterWriteLock();
      renderDelegationUI();
    }
  }
}, 1000);

function padZero(num) {
  return num < 10 ? '0' + num : num;
}

// ========================================================
// 5. SIM CARD EXPIRY ALERT ENGINE
// ========================================================
function checkSimAlerts() {
  const allowedDevices = getAllowedDevicesForUser(state.currentUser);
  const expiring = allowedDevices.filter(d => calculateDaysRemaining(d.expiryDate) <= 7);

  const banner = document.getElementById('sim-alert-banner');
  const msg = document.getElementById('sim-alert-message');

  if (expiring.length > 0) {
    const dev = expiring[0];
    const days = calculateDaysRemaining(dev.expiryDate);
    if (days < 0) {
      msg.textContent = `🚨 CRITICAL: SIM card for ${dev.id} (${dev.company} - ${dev.operator}) has EXPIRED! Device telemetry will cease.`;
    } else {
      msg.textContent = `⚠️ SIM plan for ${dev.id} (${dev.company} - ${dev.operator}) expires in ${days} days! Recharge now to prevent telemetry loss.`;
    }
    banner.classList.remove('hidden');

    document.getElementById('btn-banner-recharge').onclick = () => {
      openRechargeModal(dev.id);
    };
  } else {
    banner.classList.add('hidden');
  }
}

document.getElementById('btn-banner-dismiss').addEventListener('click', () => {
  document.getElementById('sim-alert-banner').classList.add('hidden');
});

// ========================================================
// 6. TABLES RENDERING (FLEET & USERS)
// ========================================================
function renderFleetTable() {
  const tbody = document.getElementById('fleet-table-body');
  if (!tbody) return;
  tbody.innerHTML = '';

  const dealerFilterSelect = document.getElementById('filter-fleet-dealer');
  if (dealerFilterSelect && dealerFilterSelect.options.length <= 1) {
    state.dealers.forEach(d => {
      const opt = document.createElement('option');
      opt.value = d.id;
      opt.textContent = d.name;
      dealerFilterSelect.appendChild(opt);
    });
  }

  const searchQuery = (document.getElementById('filter-fleet-search')?.value || '').toLowerCase().trim();
  const dealerFilter = document.getElementById('filter-fleet-dealer')?.value || '';
  const statusFilter = document.getElementById('filter-fleet-status')?.value || '';

  let allowedDevices = getAllowedDevicesForUser(state.currentUser);

  // Search filter
  if (searchQuery) {
    allowedDevices = allowedDevices.filter(dev => {
      const dealerName = (state.dealers.find(d => d.id === dev.dealerId)?.name || '').toLowerCase();
      const company = (dev.company || '').toLowerCase();
      const id = (dev.id || '').toLowerCase();
      const sim = (dev.simNumber || '').toLowerCase();
      const telCode = (dev.telemetryCode || '').toLowerCase();
      const model = (dev.meterModel || '').toLowerCase();
      return id.includes(searchQuery) ||
        company.includes(searchQuery) ||
        sim.includes(searchQuery) ||
        dealerName.includes(searchQuery) ||
        telCode.includes(searchQuery) ||
        model.includes(searchQuery);
    });
  }

  // Dealer filter
  if (dealerFilter) {
    allowedDevices = allowedDevices.filter(dev => dev.dealerId === dealerFilter);
  }

  // Status filter
  if (statusFilter) {
    allowedDevices = allowedDevices.filter(dev => {
      const days = calculateDaysRemaining(dev.expiryDate);
      if (statusFilter === 'active') return days > 7;
      if (statusFilter === 'expiring') return days >= 0 && days <= 7;
      if (statusFilter === 'expired') return days < 0;
      return true;
    });
  }

  if (allowedDevices.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; color: var(--text-dim); padding: 24px;">No telemetry devices match the selected filters.</td></tr>`;
    return;
  }

  allowedDevices.forEach(dev => {
    const tr = document.createElement('tr');
    const days = calculateDaysRemaining(dev.expiryDate);

    let statusPill = `<span class="sim-expiry-badge">${days} days left</span>`;
    if (days < 0) {
      statusPill = `<span class="sim-expiry-badge danger">EXPIRED (${Math.abs(days)}d ago)</span>`;
    } else if (days <= 7) {
      statusPill = `<span class="sim-expiry-badge warning">Expiring Soon (${days}d)</span>`;
    }

    const dealer = state.dealers.find(d => d.id === dev.dealerId)?.name || 'Direct';

    tr.innerHTML = `
      <td><strong>${dev.id}</strong> <small style="color: var(--accent-cyan); font-weight: 600;">(${dev.telemetryCode || 'FLM'})</small></td>
      <td>${dev.company}</td>
      <td>${dealer}</td>
      <td>
        <span style="font-family: var(--font-mono);">${dev.simNumber}</span>
        <button class="btn-copy-sim" title="Copy SIM Number" data-sim="${dev.simNumber}">
          <i class="fa-regular fa-copy"></i>
        </button>
      </td>
      <td><span class="metric-badge badge-carrier">${dev.operator}</span></td>
      <td>${formatDateDisplay(dev.expiryDate)}</td>
      <td>${statusPill}</td>
      <td>
        <button class="btn btn-sm btn-outline btn-table-recharge" data-id="${dev.id}"><i class="fa-solid fa-bolt"></i> Recharge</button>
        ${state.currentUser.role === 'admin' ? `<button class="btn btn-sm btn-outline btn-table-reassign" data-id="${dev.id}"><i class="fa-solid fa-arrow-right-arrow-left"></i> Reassign</button>` : ''}
      </td>
    `;
    tbody.appendChild(tr);
  });

  // Attach buttons
  document.querySelectorAll('.btn-table-recharge').forEach(btn => {
    btn.onclick = () => openRechargeModal(btn.dataset.id);
  });

  document.querySelectorAll('.btn-table-reassign').forEach(btn => {
    btn.onclick = () => openReassignModal(btn.dataset.id);
  });

  // Attach copy SIM click
  document.querySelectorAll('.btn-copy-sim').forEach(btn => {
    btn.onclick = (e) => {
      e.preventDefault();
      const sim = btn.dataset.sim;
      if (navigator.clipboard) {
        navigator.clipboard.writeText(sim).then(() => {
          btn.innerHTML = '<i class="fa-solid fa-check" style="color: #10b981;"></i>';
          setTimeout(() => {
            btn.innerHTML = '<i class="fa-regular fa-copy"></i>';
          }, 1500);
        });
      }
    };
  });
}

// Fleet Filter Event Listeners
const filterFleetSearch = document.getElementById('filter-fleet-search');
const filterFleetDealer = document.getElementById('filter-fleet-dealer');
const filterFleetStatus = document.getElementById('filter-fleet-status');
const btnClearFleetFilters = document.getElementById('btn-clear-fleet-filters');

if (filterFleetSearch) filterFleetSearch.addEventListener('input', renderFleetTable);
if (filterFleetDealer) filterFleetDealer.addEventListener('change', renderFleetTable);
if (filterFleetStatus) filterFleetStatus.addEventListener('change', renderFleetTable);

if (btnClearFleetFilters) {
  btnClearFleetFilters.addEventListener('click', () => {
    if (filterFleetSearch) filterFleetSearch.value = '';
    if (filterFleetDealer) filterFleetDealer.value = '';
    if (filterFleetStatus) filterFleetStatus.value = '';
    renderFleetTable();
  });
}

// User Management Views (Tree & Table)
function renderUsersTable() {
  const tbody = document.getElementById('users-table-body');
  if (!tbody) return;
  tbody.innerHTML = '';

  const role = state.currentUser.role;
  let visibleUsers = state.users;

  if (role === 'dealer') {
    visibleUsers = state.users.filter(u => u.dealerId === state.currentUser.id || u.id === state.currentUser.id);
    const clientUserCount = state.users.filter(u => u.dealerId === state.currentUser.id).length;
    const quotaEl = document.getElementById('quota-used');
    if (quotaEl) quotaEl.textContent = clientUserCount;
  }

  visibleUsers.forEach(u => {
    const tr = document.createElement('tr');
    const parentDealer = state.dealers.find(d => d.id === u.dealerId)?.name || '—';
    const assignedDevices = (u.deviceIds || []).join(', ') || 'None';

    tr.innerHTML = `
      <td><strong>${u.name}</strong></td>
      <td>${u.email}</td>
      <td><span class="user-role-tag role-${u.role}">${u.role.toUpperCase()}</span></td>
      <td>${u.company}</td>
      <td>${parentDealer}</td>
      <td><span class="metric-badge">${(u.level || 'VIEW').toUpperCase()}</span></td>
      <td>${assignedDevices}</td>
      <td>
        <button class="btn btn-sm btn-outline btn-reset-user" data-id="${u.id}"><i class="fa-solid fa-key"></i> Reset</button>
      </td>
    `;
    tbody.appendChild(tr);
  });

  document.querySelectorAll('.btn-reset-user').forEach(btn => {
    btn.onclick = () => {
      const u = state.users.find(x => x.id === btn.dataset.id);
      if (confirm(`Send password reset email to ${u.email}?`)) {
        alert(`Password reset instructions sent to ${u.email}!`);
      }
    };
  });

  renderHierarchicalUsersTree();
}

function renderHierarchicalUsersTree() {
  const container = document.getElementById('users-hierarchy-view');
  if (!container) return;

  const role = state.currentUser.role;
  const adminUser = state.users.find(u => u.role === 'admin') || DEFAULT_USERS[0];

  let dealersToShow = state.dealers;
  if (role === 'dealer') {
    dealersToShow = state.dealers.filter(d => d.id === state.currentUser.id);
  }

  let html = `
    <!-- Root Node: Super Admin -->
    <div class="hierarchy-super-card">
      <div class="hierarchy-super-meta">
        <h3><i class="fa-solid fa-crown" style="color: #fbbf24;"></i> Super Admin Operations</h3>
        <p>${adminUser.name} (${adminUser.email}) • Root Multi-Tenant Authority</p>
      </div>
      <span class="user-role-tag role-admin">MASTER ADMIN</span>
    </div>

    <!-- Tree Branches: Regional Dealers -->
    <div class="hierarchy-tree-branches">
  `;

  dealersToShow.forEach(dealer => {
    const dealerUsers = state.users.filter(u => u.dealerId === dealer.id);
    const clientUserCount = dealerUsers.length;
    const dealerDevices = state.devices.filter(d => d.dealerId === dealer.id);

    // Group clients under dealer
    const clientMap = new Map();
    dealerDevices.forEach(d => {
      const cid = d.customerId || "1009";
      if (!clientMap.has(cid)) {
        clientMap.set(cid, {
          customerId: cid,
          company: d.company,
          devices: [],
          users: []
        });
      }
      clientMap.get(cid).devices.push(d);
    });

    dealerUsers.forEach(u => {
      let matched = false;
      clientMap.forEach(client => {
        if (client.company.toLowerCase() === u.company.toLowerCase()) {
          client.users.push(u);
          matched = true;
        }
      });
      if (!matched) {
        const dummyCid = "C-" + u.id.slice(-4);
        clientMap.set(dummyCid, {
          customerId: dummyCid,
          company: u.company,
          devices: [],
          users: [u]
        });
      }
    });

    html += `
      <div class="dealer-node-card">
        <div class="dealer-node-header">
          <div>
            <div class="dealer-node-title"><i class="fa-solid fa-building" style="color: var(--accent-cyan);"></i> ${dealer.name}</div>
            <div class="dealer-node-sub">${dealer.region || 'Regional Hub'} • ${dealer.email}</div>
          </div>
          <span class="metric-badge">Quota: ${clientUserCount}/5</span>
        </div>

        <div class="dealer-clients-list">
    `;

    if (clientMap.size === 0) {
      html += `<div style="color: var(--text-muted); font-size: 12px; font-style: italic;">No clients registered under this dealer yet.</div>`;
    } else {
      clientMap.forEach(client => {
        html += `
          <div class="client-cluster-item">
            <div class="client-cluster-header">
              <span class="client-cluster-name"><i class="fa-solid fa-industry" style="color: #38bdf8;"></i> ${client.company}</span>
              <span class="client-cluster-id">ID: ${client.customerId}</span>
            </div>
            <div class="client-users-flow">
        `;

        if (client.users.length === 0) {
          html += `<span class="user-leaf-chip"><i class="fa-solid fa-user-slash"></i> No user accounts</span>`;
        } else {
          client.users.forEach(u => {
            const devCodes = (u.deviceIds || []).map(id => {
              const d = state.devices.find(x => x.id === id);
              return d ? (d.telemetryCode || id) : id;
            }).join(', ');

            html += `
              <span class="user-leaf-chip" title="${u.email}">
                <i class="fa-solid fa-user"></i>
                <strong>${u.name}</strong>
                <span class="role-pill-sm role-${u.role}">${u.role}</span>
                ${devCodes ? `<small style="color: var(--accent-cyan);">(${devCodes})</small>` : ''}
              </span>
            `;
          });
        }

        if (client.devices.length > 0) {
          const metersList = client.devices.map(d => `${d.telemetryCode || d.id} [${d.meterModel || 'Aura 500'}]`).join(', ');
          html += `
            <div style="font-size: 10px; color: var(--text-muted); margin-top: 6px; font-family: var(--font-mono);">
              <i class="fa-solid fa-gauge-high" style="color: var(--accent-cyan);"></i> Telemetry: ${metersList}
            </div>
          `;
        }

        html += `
            </div>
          </div>
        `;
      });
    }

    html += `
        </div>
      </div>
    `;
  });

  html += `</div>`;
  container.innerHTML = html;
}

// View Mode Toggle Listeners: Tree View vs Table View
const btnToggleTree = document.getElementById('btn-toggle-tree');
const btnToggleTable = document.getElementById('btn-toggle-table');
const usersHierarchyView = document.getElementById('users-hierarchy-view');
const usersTableView = document.getElementById('users-table-view');

if (btnToggleTree && btnToggleTable) {
  btnToggleTree.addEventListener('click', () => {
    btnToggleTree.classList.add('active');
    btnToggleTable.classList.remove('active');
    if (usersHierarchyView) usersHierarchyView.classList.remove('hidden');
    if (usersTableView) usersTableView.classList.add('hidden');
  });

  btnToggleTable.addEventListener('click', () => {
    btnToggleTable.classList.add('active');
    btnToggleTree.classList.remove('active');
    if (usersTableView) usersTableView.classList.remove('hidden');
    if (usersHierarchyView) usersHierarchyView.classList.add('hidden');
  });
}

// ========================================================
// 7. ACCESS DELEGATION UI
// ========================================================
function renderDelegationUI() {
  const select = document.getElementById('delegation-user-select');
  select.innerHTML = '';

  // Get eligible users to grant access to
  let eligibleUsers = state.users.filter(u => u.role === 'user');
  if (state.currentUser.role === 'dealer') {
    eligibleUsers = eligibleUsers.filter(u => u.dealerId === state.currentUser.id);
  }

  eligibleUsers.forEach(u => {
    const opt = document.createElement('option');
    opt.value = u.id;
    opt.textContent = `${u.name} (${u.company})`;
    select.appendChild(opt);
  });

  // Render Active Grants List
  const container = document.getElementById('active-grants-container');
  container.innerHTML = '';

  const validGrants = state.activeGrants.filter(g => g.expiresAt > Date.now());

  if (validGrants.length === 0) {
    container.innerHTML = '<p style="color: var(--text-dim); font-size: 13px;">No active temporary access grants.</p>';
    return;
  }

  validGrants.forEach(g => {
    const user = state.users.find(u => u.id === g.userId);
    const msLeft = g.expiresAt - Date.now();
    const hoursLeft = (msLeft / 3600000).toFixed(1);

    const div = document.createElement('div');
    div.className = 'active-grant-item';
    div.innerHTML = `
      <div class="grant-info">
        <strong>${user ? user.name : g.userId}</strong>
        <span>${g.reason} • Granted by ${g.grantedBy}</span>
      </div>
      <div style="display: flex; align-items: center; gap: 8px;">
        <span class="grant-timer">${hoursLeft} hrs left</span>
        <button class="btn btn-sm btn-outline btn-revoke-grant" data-id="${g.id}"><i class="fa-solid fa-xmark"></i></button>
      </div>
    `;
    container.appendChild(div);
  });

  document.querySelectorAll('.btn-revoke-grant').forEach(btn => {
    btn.onclick = () => {
      state.activeGrants = state.activeGrants.filter(g => g.id !== btn.dataset.id);
      saveState();
      renderDelegationUI();
      evaluateParameterWriteLock();
    };
  });
}

// Form: Grant Delegation
document.getElementById('form-grant-delegation').addEventListener('submit', (e) => {
  e.preventDefault();
  const userId = document.getElementById('delegation-user-select').value;
  const hours = parseFloat(document.getElementById('delegation-duration').value);
  const reason = document.getElementById('delegation-reason').value.trim();

  const grant = {
    id: "grant_" + Date.now(),
    userId: userId,
    grantedBy: state.currentUser.name,
    reason: reason,
    grantedAt: Date.now(),
    expiresAt: Date.now() + (hours * 3600000)
  };

  state.activeGrants.push(grant);
  saveState();
  renderDelegationUI();
  evaluateParameterWriteLock();
  alert(`✅ Granted ${hours} hours parameter modification access!`);
});

// ========================================================
// 8. MODALS & FORMS
// ========================================================

// Recharge Modal
function openRechargeModal(deviceId) {
  document.getElementById('recharge-device-id').textContent = deviceId;
  document.getElementById('modal-recharge').classList.remove('hidden');
}

document.getElementById('btn-recharge-close').addEventListener('click', () => {
  document.getElementById('modal-recharge').classList.add('hidden');
});

document.getElementById('form-recharge').addEventListener('submit', (e) => {
  e.preventDefault();
  const devId = document.getElementById('recharge-device-id').textContent;
  const daysToAdd = parseInt(document.getElementById('recharge-days').value);
  const dev = state.devices.find(d => d.id === devId);

  if (dev) {
    const currentExpiry = new Date(dev.expiryDate);
    const baseDate = currentExpiry > new Date() ? currentExpiry : new Date();
    baseDate.setDate(baseDate.getDate() + daysToAdd);
    dev.expiryDate = baseDate.toISOString().split('T')[0];
    saveState();
    renderFleetTable();
    updateActiveDeviceDisplay();
    checkSimAlerts();
    document.getElementById('modal-recharge').classList.add('hidden');
    alert(`✅ Successfully logged ${daysToAdd}-day recharge for ${devId}! New Expiry: ${formatDateDisplay(dev.expiryDate)}`);
  }
});

// Reassign Modal
function openReassignModal(deviceId) {
  document.getElementById('reassign-device-id').textContent = deviceId;
  const dealerSelect = document.getElementById('reassign-dealer');
  dealerSelect.innerHTML = '';
  state.dealers.forEach(d => {
    const opt = document.createElement('option');
    opt.value = d.id;
    opt.textContent = d.name;
    dealerSelect.appendChild(opt);
  });

  const userSelect = document.getElementById('reassign-user');
  userSelect.innerHTML = '';
  state.users.filter(u => u.role === 'user').forEach(u => {
    const opt = document.createElement('option');
    opt.value = u.id;
    opt.textContent = `${u.name} (${u.company})`;
    userSelect.appendChild(opt);
  });

  document.getElementById('modal-reassign').classList.remove('hidden');
}

document.getElementById('btn-reassign-close').addEventListener('click', () => {
  document.getElementById('modal-reassign').classList.add('hidden');
});

document.getElementById('form-reassign').addEventListener('submit', (e) => {
  e.preventDefault();
  const devId = document.getElementById('reassign-device-id').textContent;
  const newDealerId = document.getElementById('reassign-dealer').value;
  const newUserId = document.getElementById('reassign-user').value;

  const dev = state.devices.find(d => d.id === devId);
  const targetUser = state.users.find(u => u.id === newUserId);

  if (dev && targetUser) {
    dev.dealerId = newDealerId;
    dev.userId = newUserId;
    dev.company = targetUser.company;

    // Update user deviceIds
    state.users.forEach(u => {
      u.deviceIds = (u.deviceIds || []).filter(id => id !== devId);
    });
    targetUser.deviceIds = targetUser.deviceIds || [];
    targetUser.deviceIds.push(devId);

    saveState();
    renderFleetTable();
    renderUsersTable();
    populateClientAndDeviceSelectors();
    document.getElementById('modal-reassign').classList.add('hidden');
    alert(`✅ Device ${devId} reassigned to ${targetUser.company}!`);
  }
});

// Add User Modal
document.getElementById('btn-add-user-modal').addEventListener('click', () => {
  // Quota check for dealers (max 5 client users)
  if (state.currentUser.role === 'dealer') {
    const clientUserCount = state.users.filter(u => u.dealerId === state.currentUser.id).length;
    if (clientUserCount >= 5) {
      alert("❌ Maximum Quota Reached: Dealers are allowed a maximum of 5 client user accounts.");
      return;
    }
  }

  const devSelect = document.getElementById('newuser-device');
  devSelect.innerHTML = '<option value="">-- None --</option>';
  getAllowedDevicesForUser(state.currentUser).forEach(d => {
    const opt = document.createElement('option');
    opt.value = d.id;
    opt.textContent = `${d.id} (${d.company})`;
    devSelect.appendChild(opt);
  });

  document.getElementById('modal-add-user').classList.remove('hidden');
});

document.getElementById('btn-add-user-close').addEventListener('click', () => {
  document.getElementById('modal-add-user').classList.add('hidden');
});

document.getElementById('form-add-user').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = document.getElementById('newuser-name').value.trim();
  const email = document.getElementById('newuser-email').value.trim();
  const company = document.getElementById('newuser-company').value.trim();
  const level = document.getElementById('newuser-level').value;
  const devId = document.getElementById('newuser-device').value;

  const newUser = {
    id: "user_" + Date.now(),
    name: name,
    email: email,
    role: "user",
    company: company,
    dealerId: state.currentUser.role === 'dealer' ? state.currentUser.id : "dealer_apex",
    level: level,
    deviceIds: devId ? [devId] : []
  };

  state.users.push(newUser);
  saveState();
  renderUsersTable();
  renderDelegationUI();
  document.getElementById('modal-add-user').classList.add('hidden');
  alert(`✅ New User ${name} created successfully!`);
});

// Add Dealer Modal
document.getElementById('btn-add-dealer-modal').addEventListener('click', () => {
  document.getElementById('modal-add-dealer').classList.remove('hidden');
});
document.getElementById('btn-add-dealer-close').addEventListener('click', () => {
  document.getElementById('modal-add-dealer').classList.add('hidden');
});

document.getElementById('form-add-dealer').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = document.getElementById('newdealer-name').value.trim();
  const email = document.getElementById('newdealer-email').value.trim();
  const region = document.getElementById('newdealer-region').value.trim();

  const dealerId = "dealer_" + Date.now();
  const newDealer = { id: dealerId, name, email, region };
  const newDealerUser = {
    id: dealerId,
    name: name,
    email: email,
    role: "dealer",
    company: name,
    dealerId: null,
    level: "dealer",
    deviceIds: []
  };

  state.dealers.push(newDealer);
  state.users.push(newDealerUser);
  saveState();
  renderUsersTable();
  document.getElementById('modal-add-dealer').classList.add('hidden');
  alert(`✅ Dealer ${name} registered successfully!`);
});

// Add Telemetry Modal
document.getElementById('btn-add-telemetry-modal').addEventListener('click', () => {
  const dealerSelect = document.getElementById('newtel-dealer');
  dealerSelect.innerHTML = '';
  state.dealers.forEach(d => {
    const opt = document.createElement('option');
    opt.value = d.id;
    opt.textContent = d.name;
    dealerSelect.appendChild(opt);
  });
  document.getElementById('modal-add-telemetry').classList.remove('hidden');
});
document.getElementById('btn-add-telemetry-close').addEventListener('click', () => {
  document.getElementById('modal-add-telemetry').classList.add('hidden');
});

document.getElementById('form-add-telemetry').addEventListener('submit', (e) => {
  e.preventDefault();
  const id = document.getElementById('newtel-id').value.trim();
  const sim = document.getElementById('newtel-sim').value.trim();
  const op = document.getElementById('newtel-operator').value;
  const expiry = document.getElementById('newtel-expiry').value;
  const dealer = document.getElementById('newtel-dealer').value;

  const newDev = {
    id: id,
    telemetryCode: `FLM:${id.replace(/[^0-9]/g, '').padStart(3, '0') || '001'}`,
    customerId: "1009",
    name: "Industrial Meter " + id,
    company: "Unassigned Client",
    meterModel: "Aura MagFlow 500",
    dealerId: dealer,
    userId: "",
    simNumber: sim,
    operator: op,
    expiryDate: expiry,
    flowRate: 0.000,
    totalizer: 0.000,
    velocity: 0.000,
    flowUnit: 2,
    volumeUnit: 7,
    damping: 0,
    rssi: 14,
    ip: "100.77.x.x",
    network: `Cellular (${op})`,
    online: true
  };

  state.devices.push(newDev);
  saveState();
  renderFleetTable();
  populateClientAndDeviceSelectors();
  document.getElementById('modal-add-telemetry').classList.add('hidden');
  alert(`✅ Telemetry Unit ${id} registered successfully!`);
});

// Profile / Role Switcher Modal
document.getElementById('btn-user-profile').addEventListener('click', () => {
  document.getElementById('modal-profile').classList.remove('hidden');
});
document.getElementById('btn-profile-close').addEventListener('click', () => {
  document.getElementById('modal-profile').classList.add('hidden');
});

// Quick Role Switching Demo Buttons
document.querySelectorAll('.btn-role-switch').forEach(btn => {
  btn.onclick = () => {
    const role = btn.dataset.role;
    if (role === 'admin') state.currentUser = state.users.find(u => u.role === 'admin') || DEFAULT_USERS[0];
    else if (role === 'dealer') state.currentUser = state.users.find(u => u.role === 'dealer') || DEFAULT_USERS[1];
    else state.currentUser = state.users.find(u => u.role === 'user') || DEFAULT_USERS[2];

    saveState();
    applyRolePermissions();
    document.getElementById('modal-profile').classList.add('hidden');
  };
});

// Reset Password Form
document.getElementById('form-reset-password').addEventListener('submit', (e) => {
  e.preventDefault();
  state.currentUser.email = document.getElementById('reset-email').value.trim();
  saveState();
  applyRolePermissions();
  alert("✅ Credentials updated successfully!");
});

// White-Label Branding Form
document.getElementById('form-branding').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = document.getElementById('input-company-name').value.trim();
  const color = document.getElementById('input-theme-accent').value;
  const icon = document.querySelector('input[name="brand-icon"]:checked')?.value || "fa-water";
  const footerText = document.getElementById('input-footer-text')?.value.trim() || "Designed & Developed by XXXX Company";

  state.branding = { companyName: name, accentColor: color, brandIcon: icon, footerText: footerText };
  saveState();
  applyBranding();
  alert("✅ White-label branding saved and applied!");
});

function applyBranding() {
  document.getElementById('display-company-name').textContent = state.branding.companyName;
  document.getElementById('brand-logo-container').innerHTML = `<i class="fa-solid ${state.branding.brandIcon}"></i>`;
  document.documentElement.style.setProperty('--accent-cyan', state.branding.accentColor);

  // Update Footer Attribution
  const footerCompanyName = document.getElementById('footer-company-name');
  if (footerCompanyName) {
    footerCompanyName.textContent = state.branding.companyName || 'XXXX Company';
  }
  const footerDesignedBy = document.getElementById('footer-designed-by');
  if (footerDesignedBy && state.branding.footerText) {
    footerDesignedBy.innerHTML = state.branding.footerText.includes('<strong>')
      ? state.branding.footerText
      : state.branding.footerText.replace(/(by\s+)(.+)/i, '$1<strong>$2</strong>');
  }

  const inputFooterText = document.getElementById('input-footer-text');
  if (inputFooterText) {
    inputFooterText.value = state.branding.footerText || "Designed & Developed by XXXX Company";
  }

  flowChart.data.datasets[0].borderColor = state.branding.accentColor;
  flowChart.update();
}

// Logo option selection highlight
document.querySelectorAll('.logo-option').forEach(label => {
  label.addEventListener('click', () => {
    document.querySelectorAll('.logo-option').forEach(l => l.classList.remove('selected'));
    label.classList.add('selected');
  });
});

document.getElementById('input-theme-accent').addEventListener('input', (e) => {
  document.getElementById('color-hex-display').textContent = e.target.value;
});

// Settings Modal
document.getElementById('btn-settings-toggle').addEventListener('click', () => {
  document.getElementById('modal-settings').classList.remove('hidden');
});
document.getElementById('btn-modal-close').addEventListener('click', () => {
  document.getElementById('modal-settings').classList.add('hidden');
});

// ========================================================
// 9. TAB SWITCHING LOGIC
// ========================================================
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));

    btn.classList.add('active');
    const target = document.getElementById(btn.dataset.tab);
    if (target) target.classList.add('active');

    if (btn.dataset.tab === 'tab-reports') {
      generateReportData();
    }
  });
});

// ========================================================
// 10. MODBUS PARAMETER SAVING (FC16 REMOTE WRITE)
// ========================================================
let userEditingUntil = 0;
let pendingSaveTimer = null;
const syncedFormDevices = {};

// Pause auto-sync while the user is actively interacting with register inputs
['select-unit-category', 'select-flow-unit', 'select-volume-unit', 'input-damping', 'input-min-flow', 'input-max-flow'].forEach(id => {
  const el = document.getElementById(id);
  if (!el) return;
  ['focus', 'mousedown', 'input', 'change'].forEach(evt => {
    el.addEventListener(evt, () => {
      userEditingUntil = Date.now() + 20000;
    });
  });
});

function handleStatusMessage(data) {
  if (!pendingSaveTimer) return;
  clearTimeout(pendingSaveTimer);
  pendingSaveTimer = null;

  const feedback = document.getElementById('status-feedback');
  const feedbackText = document.getElementById('feedback-text');
  const dev = state.devices.find(d => d.id === state.activeDeviceId);

  if (data && data.success) {
    if (dev) {
      if (data.flow_unit !== undefined) dev.flowUnit = data.flow_unit;
      if (data.volume_unit !== undefined) dev.volumeUnit = data.volume_unit;
      if (data.damping !== undefined) dev.damping = data.damping;
      if (data.min_flow_rate !== undefined) dev.minFlowRate = data.min_flow_rate;
      if (data.max_flow_rate !== undefined) dev.maxFlowRate = data.max_flow_rate;
      if (data.flow_range_high !== undefined) dev.flowRangeHigh = data.flow_range_high;
      if (data.flow_range_low !== undefined) dev.flowRangeLow = data.flow_range_low;
      saveState();
      userEditingUntil = 0;
      updateActiveDeviceDisplay(true);
    }
    if (feedback && feedbackText) {
      feedback.className = 'status-feedback success';
      feedbackText.innerHTML = '<i class="fa-solid fa-circle-check"></i> Registers Saved on Flowmeter (FC16 Confirmed)';
      setTimeout(() => { feedback.classList.add('hidden'); }, 3500);
    }
  } else {
    if (feedback && feedbackText) {
      feedback.className = 'status-feedback error';
      feedbackText.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> ${(data && data.error) || 'Modbus write failed on meter'}`;
      setTimeout(() => { feedback.classList.add('hidden'); }, 5000);
    }
  }
}

document.getElementById('form-device-config').addEventListener('submit', async (e) => {
  e.preventDefault();
  const dev = state.devices.find(d => d.id === state.activeDeviceId);
  if (!dev) return;

  const flowUnit = parseInt(document.getElementById('select-flow-unit').value, 10);
  const volumeUnit = parseInt(document.getElementById('select-volume-unit').value, 10);
  const damping = parseInt(document.getElementById('input-damping').value, 10);
  const minEl = document.getElementById('input-min-flow');
  const maxEl = document.getElementById('input-max-flow');
  const minFlow = minEl ? parseInt(minEl.value, 10) : NaN;
  const maxFlow = maxEl ? parseInt(maxEl.value, 10) : NaN;

  const feedback = document.getElementById('status-feedback');
  const feedbackText = document.getElementById('feedback-text');

  if (!window.awsMqttClient || !window.awsMqttClient.connected) {
    feedback.className = 'status-feedback error';
    feedback.classList.remove('hidden');
    feedbackText.innerHTML = '<i class="fa-solid fa-triangle-exclamation"></i> Not connected to AWS IoT Core yet.';
    setTimeout(() => { feedback.classList.add('hidden'); }, 4000);
    return;
  }

  feedback.className = 'status-feedback';
  feedback.classList.remove('hidden');
  feedbackText.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i> Sending Modbus FC16 command to ESP32...';

  const cmd = { flow_unit: flowUnit, volume_unit: volumeUnit, damping: damping };
  if (!isNaN(minFlow) && minFlow >= 0) cmd.min_flow_rate = minFlow;
  if (!isNaN(maxFlow) && maxFlow >= 0) cmd.max_flow_rate = maxFlow;

  if (pendingSaveTimer) clearTimeout(pendingSaveTimer);
  pendingSaveTimer = setTimeout(() => {
    pendingSaveTimer = null;
    feedback.className = 'status-feedback error';
    feedbackText.innerHTML = '<i class="fa-solid fa-triangle-exclamation"></i> No reply from ESP32 (check RS485 or MQTT permission).';
    setTimeout(() => { feedback.classList.add('hidden'); }, 5000);
  }, 10000);

  window.awsMqttClient.publish('esp32/flowmeter/settings', JSON.stringify(cmd), { qos: 1 }, (err) => {
    if (err) {
      if (pendingSaveTimer) { clearTimeout(pendingSaveTimer); pendingSaveTimer = null; }
      feedback.className = 'status-feedback error';
      feedbackText.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> Publish error: ${err.message || 'Denied'}`;
    }
  });
});

document.getElementById('input-damping').addEventListener('input', (e) => {
  document.getElementById('damping-display').textContent = e.target.value + " s";
});

// ========================================================
// 11. REPORTS GENERATION & CSV EXPORT
// ========================================================
function generateReportData() {
  const tbody = document.getElementById('report-table-body');
  tbody.innerHTML = '';

  const devId = state.activeDeviceId;
  const dev = state.devices.find(d => d.id === devId) || state.devices[0];

  const reportDeviceSelect = document.getElementById('report-device-select');
  reportDeviceSelect.innerHTML = '';
  getAllowedDevicesForUser(state.currentUser).forEach(d => {
    const opt = document.createElement('option');
    opt.value = d.id;
    opt.textContent = `${d.id} (${d.company})`;
    if (d.id === devId) opt.selected = true;
    reportDeviceSelect.appendChild(opt);
  });

  // Generate 15 realistic historical records
  const now = new Date();
  const records = [];
  let cumVolume = dev.totalizer;

  for (let i = 0; i < 15; i++) {
    const timestamp = new Date(now.getTime() - (i * 3600000));
    const flow = Math.max(0, (dev.flowRate + (Math.sin(i * 0.8) * 1.5)).toFixed(3));
    const vol = (cumVolume - (i * 4.2)).toFixed(3);
    const vel = (flow * 0.12).toFixed(3);

    records.push({
      time: timestamp.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }),
      deviceId: dev.id,
      flow: `${flow} ${FLOW_UNITS[dev.flowUnit]}`,
      vol: `${vol} ${VOLUME_UNITS[dev.volumeUnit]}`,
      vel: `${vel} m/s`,
      net: dev.network,
      status: "Normal"
    });
  }

  records.forEach(r => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${r.time}</td>
      <td><strong>${r.deviceId}</strong></td>
      <td>${r.flow}</td>
      <td>${r.vol}</td>
      <td>${r.vel}</td>
      <td><span class="metric-badge">${r.net}</span></td>
      <td><span class="badge-lock unlocked">Logged</span></td>
    `;
    tbody.appendChild(tr);
  });

  window.cachedReportRecords = records;
}

document.getElementById('btn-download-csv-report').addEventListener('click', () => {
  if (!window.cachedReportRecords || window.cachedReportRecords.length === 0) return;

  let csv = 'Timestamp,Device ID,Flow Rate,Totalizer Volume,Velocity,Network,Status\n';
  window.cachedReportRecords.forEach(r => {
    csv += `"${r.time}","${r.deviceId}","${r.flow}","${r.vol}","${r.vel}","${r.net}","${r.status}"\n`;
  });

  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Aura_Telemetry_Report_${state.activeDeviceId}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
});

document.getElementById('btn-print-report').addEventListener('click', () => {
  window.print();
});

// ========================================================
// 12. REAL-TIME TELEMETRY ENGINE & LIVE STATUS TRACKER
// ========================================================

let lastTelemetryTime = null;
const TELEMETRY_TIMEOUT_MS = 20000; // 20s timeout without packet marks meter as standby

function updateLiveStatusUI() {
  const isDeviceLive = lastTelemetryTime && (Date.now() - lastTelemetryTime < TELEMETRY_TIMEOUT_MS);
  const isMqttConnected = !!(window.awsMqttClient && window.awsMqttClient.connected);

  const headerBadge = document.getElementById('device-status-badge');
  const headerText = document.getElementById('device-status-text');
  const footerPill = document.getElementById('footer-status-pill');
  const footerText = document.getElementById('footer-status-text');

  if (isDeviceLive) {
    if (headerBadge) headerBadge.className = 'status-badge live';
    if (headerText) headerText.textContent = 'LIVE TELEMETRY';
    if (footerPill) footerPill.className = 'footer-status-pill live';
    if (footerText) footerText.textContent = 'System Live';
  } else if (isMqttConnected) {
    if (headerBadge) headerBadge.className = 'status-badge standby';
    if (headerText) headerText.textContent = 'CLOUD READY (AWAITING METER)';
    if (footerPill) footerPill.className = 'footer-status-pill standby';
    if (footerText) footerText.textContent = 'Cloud Standby (No Meter Stream)';
  } else {
    if (headerBadge) headerBadge.className = 'status-badge offline';
    if (headerText) headerText.textContent = 'OFFLINE / STANDBY';
    if (footerPill) footerPill.className = 'footer-status-pill offline';
    if (footerText) footerText.textContent = 'Offline / Standby';
  }
}

// Periodic check to verify if physical telemetry has paused or timed out
setInterval(updateLiveStatusUI, 3000);

// Clear graph
document.getElementById('btn-clear-chart').addEventListener('click', () => {
  flowChart.data.labels = [];
  flowChart.data.datasets[0].data = [];
  flowChart.update();
  state.peakFlow = 0;
  document.getElementById('val-flow-peak').textContent = '0.000';
});

// Telemetry Stream Handler (called on MQTT packet)
function handleIncomingTelemetry(payload) {
  const incomingId = payload.deviceId ? String(payload.deviceId).trim() : null;

  if (incomingId) {
    let targetDev = state.devices.find(d => d.id === incomingId);
    if (!targetDev) {
      // Auto-register newly barcode-provisioned devices (e.g. 139875032890)
      targetDev = {
        id: incomingId,
        telemetryCode: incomingId,
        customerId: payload.customerId ? String(payload.customerId) : "1014",
        name: `Flowmeter ${incomingId}`,
        company: "Provisioned Meter",
        meterModel: payload.model || "Aura MagFlow 500",
        dealerId: "dealer_apex",
        userId: "user_admin",
        simNumber: "N/A",
        operator: "WiFi / Cellular",
        expiryDate: getOffsetDateString(90),
        flowRate: 0.000,
        totalizer: 0.000,
        velocity: 0.000,
        flowUnit: payload.flow_unit !== undefined ? payload.flow_unit : 2,
        volumeUnit: payload.volume_unit !== undefined ? payload.volume_unit : 7,
        damping: payload.damping !== undefined ? payload.damping : 0,
        rssi: 18,
        ip: "Cloud",
        network: "WiFi / AWS IoT",
        online: true
      };
      state.devices.push(targetDev);
      if (state.currentUser && Array.isArray(state.currentUser.deviceIds) && !state.currentUser.deviceIds.includes(incomingId)) {
        state.currentUser.deviceIds.push(incomingId);
      }
      saveState();
      if (typeof populateClientSelect === 'function') populateClientSelect();
    }

    // Auto-select the live streaming device on first telemetry arrival if current view has no stream yet
    if (!lastTelemetryTime && state.activeDeviceId !== incomingId) {
      state.activeDeviceId = incomingId;
      const clientSelect = document.getElementById('client-select');
      if (clientSelect && targetDev.customerId) {
        clientSelect.value = targetDev.customerId;
        if (typeof populateDeviceSelectForClient === 'function') {
          populateDeviceSelectForClient(targetDev.customerId);
        }
      }
      const deviceSelect = document.getElementById('device-select');
      if (deviceSelect) deviceSelect.value = incomingId;
    }
  }

  const dev = (incomingId && state.devices.find(d => d.id === incomingId)) || state.devices.find(d => d.id === state.activeDeviceId);
  if (!dev) return;

  lastTelemetryTime = Date.now();
  updateLiveStatusUI();

  const flow = typeof payload.flow_rate === 'number' ? payload.flow_rate : parseFloat(payload.flow_rate);
  const total = typeof payload.totalizer === 'number' ? payload.totalizer : parseFloat(payload.totalizer);
  const vel = typeof payload.velocity === 'number' ? payload.velocity : parseFloat(payload.velocity);

  if (!isNaN(flow)) dev.flowRate = flow;
  if (!isNaN(total)) dev.totalizer = total;
  if (!isNaN(vel)) dev.velocity = vel;

  let modelChanged = false;
  if (payload.model && FLOWMETER_CATALOG[payload.model] && dev.meterModel !== payload.model) {
    dev.meterModel = payload.model;
    modelChanged = true;
  }

  if (payload.flow_unit !== undefined) dev.flowUnit = payload.flow_unit;
  if (payload.volume_unit !== undefined) dev.volumeUnit = payload.volume_unit;
  if (payload.damping !== undefined) dev.damping = payload.damping;
  if (payload.network !== undefined) dev.network = payload.network;
  if (payload.min_flow_rate !== undefined) dev.minFlowRate = payload.min_flow_rate;
  if (payload.max_flow_rate !== undefined) dev.maxFlowRate = payload.max_flow_rate;
  if (payload.flow_range !== undefined) dev.flowRange = payload.flow_range;
  if (payload.flow_range_high !== undefined) {
    dev.flowRangeHigh = payload.flow_range_high;
    if (payload.min_flow_rate === undefined) dev.minFlowRate = payload.flow_range_high;
  }
  if (payload.flow_range_low !== undefined) {
    dev.flowRangeLow = payload.flow_range_low;
    if (payload.max_flow_rate === undefined) dev.maxFlowRate = payload.flow_range_low;
  }

  // Only update chart and active cards if this packet belongs to the currently selected device
  if (dev.id !== state.activeDeviceId) return;

  // Peak tracking
  if (flow > state.peakFlow) {
    state.peakFlow = flow;
    document.getElementById('val-flow-peak').textContent = flow.toFixed(3);
  }

  // Update Chart
  const timeLabel = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  flowChart.data.labels.push(timeLabel);
  flowChart.data.datasets[0].data.push(flow);

  if (flowChart.data.labels.length > 30) {
    flowChart.data.labels.shift();
    flowChart.data.datasets[0].data.shift();
  }
  flowChart.update();

  document.getElementById('val-flow-time').textContent = timeLabel;

  // Synchronize parameter dropdowns with live flowmeter registers on first packet or when idle
  const shouldSyncForm = !syncedFormDevices[dev.id] || modelChanged || (Date.now() > userEditingUntil && !pendingSaveTimer);
  if (shouldSyncForm) {
    syncedFormDevices[dev.id] = true;
  }
  updateActiveDeviceDisplay(shouldSyncForm);
}

// Export CSV from chart
document.getElementById('btn-export-telemetry').addEventListener('click', () => {
  let csv = 'Timestamp,Flow Rate (L/s)\n';
  flowChart.data.labels.forEach((label, i) => {
    csv += `"${label}",${flowChart.data.datasets[0].data[i]}\n`;
  });
  const blob = new Blob([csv], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Aura_Telemetry_Stream_${state.activeDeviceId}.csv`;
  a.click();
});

// ========================================================
// 13. AWS IOT CORE SIGV4 WEBSOCKET CLIENT (ZERO-KEY COGNITO)
// ========================================================
async function getCognitoCredentials() {
  const region = window.AWS_CONFIG.region;
  const identityPoolId = window.AWS_CONFIG.identityPoolId;
  if (!identityPoolId || identityPoolId.startsWith("YOUR_")) return null;

  // 1. Get Cognito Identity ID
  const idRes = await fetch(`https://cognito-identity.${region}.amazonaws.com/`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-amz-json-1.1',
      'X-Amz-Target': 'AWSCognitoIdentityService.GetId'
    },
    body: JSON.stringify({
      IdentityPoolId: identityPoolId
    })
  });
  const idData = await idRes.json();
  if (!idData.IdentityId) {
    throw new Error(idData.message || "Failed to fetch IdentityId");
  }

  // 2. Exchange IdentityId for temporary scoped AWS Credentials
  const credRes = await fetch(`https://cognito-identity.${region}.amazonaws.com/`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-amz-json-1.1',
      'X-Amz-Target': 'AWSCognitoIdentityService.GetCredentialsForIdentity'
    },
    body: JSON.stringify({
      IdentityId: idData.IdentityId
    })
  });
  const credData = await credRes.json();
  if (!credData.Credentials) {
    throw new Error(credData.message || "Failed to fetch Credentials");
  }

  return {
    accessKey: credData.Credentials.AccessKeyId,
    secretKey: credData.Credentials.SecretKey,
    sessionToken: credData.Credentials.SessionToken
  };
}

function getSignedWebSocketUrl(endpoint, region, accessKey, secretKey, sessionToken) {
  const service = 'iotdevicegateway';
  const method = 'GET';
  const canonicalUri = '/mqtt';
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.substring(0, 8);

  const credentialScope = dateStamp + '/' + region + '/' + service + '/aws4_request';
  // Note: AWS IoT Core (iotdevicegateway) requires X-Amz-Security-Token to be appended AFTER X-Amz-Signature
  const canonicalQuerystring =
    'X-Amz-Algorithm=AWS4-HMAC-SHA256' +
    '&X-Amz-Credential=' + encodeURIComponent(accessKey + '/' + credentialScope) +
    '&X-Amz-Date=' + amzDate +
    '&X-Amz-SignedHeaders=host';

  const canonicalHeaders = 'host:' + endpoint.toLowerCase() + '\n';
  const signedHeaders = 'host';
  const payloadHash = CryptoJS.SHA256('').toString(CryptoJS.enc.Hex);

  const canonicalRequest =
    method + '\n' + canonicalUri + '\n' + canonicalQuerystring + '\n' + canonicalHeaders + '\n' + signedHeaders + '\n' + payloadHash;

  const stringToSign =
    'AWS4-HMAC-SHA256\n' + amzDate + '\n' + credentialScope + '\n' + CryptoJS.SHA256(canonicalRequest).toString(CryptoJS.enc.Hex);

  const kDate = CryptoJS.HmacSHA256(dateStamp, 'AWS4' + secretKey);
  const kRegion = CryptoJS.HmacSHA256(region, kDate);
  const kService = CryptoJS.HmacSHA256(service, kRegion);
  const kSigning = CryptoJS.HmacSHA256('aws4_request', kService);
  const signature = CryptoJS.HmacSHA256(stringToSign, kSigning).toString(CryptoJS.enc.Hex);

  let requestUrl = 'wss://' + endpoint + canonicalUri + '?' + canonicalQuerystring + '&X-Amz-Signature=' + signature;
  if (sessionToken) {
    requestUrl += '&X-Amz-Security-Token=' + encodeURIComponent(sessionToken);
  }
  return requestUrl;
}

let mqttReconnectTimer = null;

async function connectAwsMqtt() {
  const endpoint = window.AWS_CONFIG?.endpoint || '';
  const region = window.AWS_CONFIG?.region || 'ap-south-1';

  try {
    if (window.awsMqttClient) {
      try { window.awsMqttClient.end(true); } catch (e) { }
    }

    if (!endpoint || endpoint.startsWith("YOUR_")) {
      console.log("No AWS IoT endpoint configured; running in high-fidelity simulator mode.");
      return;
    }

    console.log("Acquiring automated zero-key credentials from AWS Cognito Identity Pool...");
    const creds = await getCognitoCredentials();
    if (!creds) {
      console.log("No identity pool configured; running in high-fidelity simulator mode.");
      return;
    }

    const url = getSignedWebSocketUrl(endpoint, region, creds.accessKey, creds.secretKey, creds.sessionToken);
    const clientId = 'AuraPortal_' + Math.random().toString(16).substring(2, 8);

    window.awsMqttClient = mqtt.connect(url, {
      clientId,
      protocol: 'wss',
      protocolVersion: 4,
      clean: true,
      reconnectPeriod: 0 // Reconnect manually with fresh SigV4 credentials
    });

    window.awsMqttClient.on('connect', () => {
      console.log("✅ Connected securely to AWS IoT Core over WebSockets (Zero-Key Cognito)!");
      updateLiveStatusUI();
      window.awsMqttClient.subscribe('esp32/flowmeter/data');
      window.awsMqttClient.subscribe('esp32/flowmeter/status');
    });

    window.awsMqttClient.on('message', (topic, message) => {
      try {
        const data = JSON.parse(message.toString());
        if (topic === 'esp32/flowmeter/data') {
          handleIncomingTelemetry(data);
        } else if (topic === 'esp32/flowmeter/status') {
          handleStatusMessage(data);
        }
      } catch (err) {
        console.error("Failed to parse MQTT JSON:", err);
      }
    });

    window.awsMqttClient.on('close', () => {
      updateLiveStatusUI();
      if (!mqttReconnectTimer) {
        mqttReconnectTimer = setTimeout(() => {
          mqttReconnectTimer = null;
          connectAwsMqtt();
        }, 5000);
      }
    });

    window.awsMqttClient.on('error', (err) => {
      console.warn("AWS IoT WebSocket connection error:", err);
      updateLiveStatusUI();
    });
  } catch (err) {
    console.warn("Could not initiate Cognito Identity WebSocket:", err);
    updateLiveStatusUI();
    if (!mqttReconnectTimer) {
      mqttReconnectTimer = setTimeout(() => {
        mqttReconnectTimer = null;
        connectAwsMqtt();
      }, 8000);
    }
  }
}

const btnSettingsCloseFooter = document.getElementById('btn-settings-close-footer');
if (btnSettingsCloseFooter) {
  btnSettingsCloseFooter.addEventListener('click', () => {
    document.getElementById('modal-settings').classList.add('hidden');
  });
}

// ========================================================
// 14. INITIAL BOOTSTRAP
// ========================================================
window.addEventListener('DOMContentLoaded', () => {
  applyBranding();
  applyRolePermissions();
  connectAwsMqtt();
  updateLiveStatusUI();
});
