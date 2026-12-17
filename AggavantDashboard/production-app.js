(function () {
  "use strict";

  var config = window.AGGAVANT_CONFIG;
  var app = document.getElementById("app-content");
  var companySelect = document.getElementById("company-select");
  var accessToken = null;
  var refreshToken = null;
  var tokenExpiresAt = 0;
  var devices = [];
  var latestByDevice = new Map();
  var trendHistory = new Map();
  var refreshTimer = null;
  var deviceSearch = "";
  var deviceStatusFilter = "all";
  var deviceView = "cards";
  var selectedTrendDeviceId = "";
  var lastRefreshAt = 0;
  var verifierKey = "aggavant_pkce_verifier";
  var stateKey = "aggavant_oauth_state";

  function encodeBase64Url(bytes) {
    var binary = Array.from(bytes, function (byte) {
      return String.fromCharCode(byte);
    }).join("");
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function randomVerifier() {
    var bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return encodeBase64Url(bytes);
  }

  async function challengeFor(verifier) {
    var digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    return encodeBase64Url(new Uint8Array(digest));
  }

  function redirectUri() {
    return window.location.origin + window.location.pathname;
  }

  function renderSignIn(message) {
    app.innerHTML = [
      '<section class="panel auth-panel">',
      '<h1>Aggavant Flowmeter Dashboard</h1>',
      '<p>', message || "Sign in with your organization account to continue.", "</p>",
      '<button class="button primary" id="sign-in-button">Sign in</button>',
      "</section>"
    ].join("");
    document.getElementById("sign-in-button").addEventListener("click", beginSignIn);
  }

  async function beginSignIn() {
    try {
      var verifier = randomVerifier();
      var oauthState = randomVerifier();
      sessionStorage.setItem(verifierKey, verifier);
      sessionStorage.setItem(stateKey, oauthState);
      var challenge = await challengeFor(verifier);
      var authorize = new URL("/oauth2/authorize", config.hostedUiDomain);
      authorize.search = new URLSearchParams({
        response_type: "code",
        client_id: config.userPoolClientId,
        redirect_uri: redirectUri(),
        scope: "openid email profile",
        state: oauthState,
        code_challenge_method: "S256",
        code_challenge: challenge
      }).toString();
      window.location.assign(authorize.toString());
    } catch (error) {
      console.error("Could not start sign-in:", error);
      renderSignIn("Sign-in could not be started. Please try again.");
    }
  }

  async function exchangeAuthorizationCode(code) {
    var verifier = sessionStorage.getItem(verifierKey);
    sessionStorage.removeItem(verifierKey);
    var expectedState = sessionStorage.getItem(stateKey);
    sessionStorage.removeItem(stateKey);
    var returnedState = new URLSearchParams(window.location.search).get("state");
    if (!expectedState || returnedState !== expectedState) {
      throw new Error("The sign-in response could not be verified. Please try again.");
    }
    if (!verifier) {
      throw new Error("The sign-in session expired. Please sign in again.");
    }

    var response = await fetch(new URL("/oauth2/token", config.hostedUiDomain), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: config.userPoolClientId,
        code: code,
        redirect_uri: redirectUri(),
        code_verifier: verifier
      })
    });
    var tokens = await response.json();
    if (!response.ok || !tokens.access_token) {
      throw new Error("Cognito did not return a valid sign-in session.");
    }
    setTokens(tokens);
    window.history.replaceState({}, document.title, redirectUri());
  }

  function setTokens(tokens) {
    accessToken = tokens.access_token;
    refreshToken = tokens.refresh_token || refreshToken;
    tokenExpiresAt = Date.now() + Number(tokens.expires_in || 3600) * 1000;
    sessionStorage.setItem("aggavant_refresh_token", refreshToken || "");
  }

  async function refreshAccessToken() {
    if (!refreshToken) {
      refreshToken = sessionStorage.getItem("aggavant_refresh_token");
    }
    if (!refreshToken) {
      throw new Error("Your session expired. Please sign in again.");
    }

    var response = await fetch(new URL("/oauth2/token", config.hostedUiDomain), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: config.userPoolClientId,
        refresh_token: refreshToken
      })
    });
    var tokens = await response.json();
    if (!response.ok || !tokens.access_token) {
      clearSession();
      throw new Error("Your session expired. Please sign in again.");
    }
    setTokens(tokens);
  }

  function clearSession() {
    accessToken = null;
    refreshToken = null;
    tokenExpiresAt = 0;
    sessionStorage.removeItem("aggavant_refresh_token");
    sessionStorage.removeItem(verifierKey);
    sessionStorage.removeItem(stateKey);
    if (refreshTimer) window.clearInterval(refreshTimer);
  }

  async function apiRequest(path, retry) {
    if (!accessToken || Date.now() > tokenExpiresAt - 30000) {
      await refreshAccessToken();
    }

    var response = await fetch(config.apiBaseUrl.replace(/\/$/, "") + path, {
      headers: { Authorization: "Bearer " + accessToken }
    });
    if (response.status === 401 && retry !== false) {
      try {
        await refreshAccessToken();
        return apiRequest(path, false);
      } catch (error) {
        clearSession();
        renderSignIn("Your session expired. Please sign in again.");
        throw error;
      }
    }
    if (!response.ok) {
      throw new Error("The service returned HTTP " + response.status + ".");
    }
    return response.json();
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (character) {
      return {
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
      }[character];
    });
  }

  function formatTime(epochMillis) {
    var value = Number(epochMillis);
    if (!Number.isFinite(value) || value <= 0) return "No recent reading";
    return new Intl.DateTimeFormat("en-IN", {
      dateStyle: "medium",
      timeStyle: "medium"
    }).format(new Date(value));
  }

  function formatNumber(value, maximumFractionDigits) {
    var number = Number(value);
    if (!Number.isFinite(number)) return "—";
    return new Intl.NumberFormat("en-IN", {
      maximumFractionDigits: maximumFractionDigits
    }).format(number);
  }

  function flowUnit(device) {
    return String(device.flowUnitLabel || "flow units");
  }

  function readingIsFresh(reading) {
    var timestamp = reading ? Number(reading.timestamp) : 0;
    return Number.isFinite(timestamp) && timestamp > 0 && Date.now() - timestamp <= 120000;
  }

  function relativeTime(epochMillis) {
    var timestamp = Number(epochMillis);
    if (!Number.isFinite(timestamp) || timestamp <= 0) return "No recent reading";
    var seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
    if (seconds < 10) return "Just now";
    if (seconds < 60) return seconds + " sec ago";
    var minutes = Math.floor(seconds / 60);
    if (minutes < 60) return minutes + (minutes === 1 ? " minute ago" : " minutes ago");
    var hours = Math.floor(minutes / 60);
    return hours + (hours === 1 ? " hour ago" : " hours ago");
  }

  function metricCard(icon, label, value, detail, color) {
    return [
      '<article class="stat-card ', escapeHtml(color || "blue"), '">',
      '<div class="stat-top"><span class="stat-icon">', icon, "</span>", escapeHtml(label), "</div>",
      '<div class="stat-value">', escapeHtml(value), "</div>",
      '<div class="stat-change">', escapeHtml(detail), "</div>",
      "</article>"
    ].join("");
  }

  function companyDevices() {
    return devices.filter(function (device) {
      return String(device.companyId || "") === companySelect.value;
    });
  }

  function buildStats(list) {
    var reporting = list.filter(function (device) {
      return readingIsFresh(latestByDevice.get(String(device.deviceId || "")));
    });
    var offlineCount = list.length - reporting.length;
    var units = Array.from(new Set(reporting.map(flowUnit)));
    var averageFlow = NaN;
    var peakFlow = NaN;

    if (reporting.length > 0 && units.length === 1) {
      var flowReadings = reporting.map(function (device) {
        return latestByDevice.get(String(device.deviceId || ""));
      });
      averageFlow = flowReadings.reduce(function (sum, reading) {
        return sum + Number(reading.avgFlowRate);
      }, 0) / flowReadings.length;
      peakFlow = Math.max.apply(null, flowReadings.map(function (reading) {
        var maximum = Number(reading.maxFlowRate);
        return Number.isFinite(maximum) ? maximum : Number(reading.avgFlowRate);
      }));
    }

    var mostRecent = list.map(function (device) {
      return { device: device, reading: latestByDevice.get(String(device.deviceId || "")) };
    }).filter(function (entry) {
      return entry.reading && Number.isFinite(Number(entry.reading.timestamp));
    }).sort(function (left, right) {
      return Number(right.reading.timestamp) - Number(left.reading.timestamp);
    })[0];

    return [
      metricCard("▣", "Total flowmeters", String(list.length), "Assigned to your account", "blue"),
      metricCard("✓", "Online", String(reporting.length), "Reading received in the last 2 minutes", "green"),
      metricCard("!", "No recent data", String(offlineCount), "Needs connectivity check", "red"),
      metricCard("◉", "Average flow rate", formatNumber(averageFlow, 2),
        units.length === 1 ? units[0] : (units.length > 1 ? "Mixed flow units" : "No current readings"), "teal"),
      metricCard("⌁", "Peak flow", formatNumber(peakFlow, 2),
        units.length === 1 ? units[0] : (units.length > 1 ? "Mixed flow units" : "No current readings"), "cyan"),
      metricCard("◷", "Last reading", mostRecent ? relativeTime(mostRecent.reading.timestamp) : "—",
        mostRecent ? formatTime(mostRecent.reading.timestamp) : "Waiting for telemetry", "purple")
    ].join("");
  }

  function liveTrend(device) {
    var samples = trendHistory.get(String(device.deviceId || "")) || [];
    if (samples.length < 2) {
      return '<div class="empty-state">The live trend will appear after another reading arrives.</div>';
    }

    var values = [];
    samples.forEach(function (sample) {
      values.push(sample.averageFlowRate, sample.maximumFlowRate);
    });
    var minimum = Math.min.apply(null, values);
    var maximum = Math.max.apply(null, values);
    var padding = (maximum - minimum) * 0.12 || Math.max(Math.abs(maximum) * 0.12, 1);
    minimum -= padding;
    maximum += padding;

    var width = 560;
    var height = 153;
    var left = 42;
    var right = 12;
    var top = 10;
    var bottom = 25;
    var innerWidth = width - left - right;
    var innerHeight = height - top - bottom;
    var x = function (index) {
      return left + index * (innerWidth / (samples.length - 1));
    };
    var y = function (value) {
      return top + innerHeight - ((value - minimum) / (maximum - minimum)) * innerHeight;
    };
    var averagePoints = samples.map(function (sample, index) {
      return x(index) + "," + y(sample.averageFlowRate);
    }).join(" ");
    var maximumPoints = samples.map(function (sample, index) {
      return x(index) + "," + y(sample.maximumFlowRate);
    }).join(" ");
    var grid = [0, 1, 2, 3, 4].map(function (index) {
      var value = minimum + (maximum - minimum) * index / 4;
      var lineY = top + innerHeight - innerHeight * index / 4;
      return '<line class="chart-grid" x1="' + left + '" y1="' + lineY +
        '" x2="' + (left + innerWidth) + '" y2="' + lineY + '"/>' +
        '<text class="chart-label" x="4" y="' + (lineY + 3) + '">' +
        escapeHtml(formatNumber(value, 1)) + "</text>";
    }).join("");
    var labelIndexes = Array.from(new Set([0, Math.floor((samples.length - 1) / 2), samples.length - 1]));
    var labels = labelIndexes.map(function (index) {
      var time = new Intl.DateTimeFormat("en-IN", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
      }).format(new Date(samples[index].timestamp));
      return '<text class="chart-label" x="' + x(index) + '" y="' + (height - 4) +
        '" text-anchor="middle">' + escapeHtml(time) + "</text>";
    }).join("");

    return [
      '<svg viewBox="0 0 ', width, " ", height, '" role="img" aria-label="Recent flow readings for ',
      escapeHtml(device.name || device.deviceId), '">',
      "<defs><linearGradient id=\"liveFlowFill\" x1=\"0\" x2=\"0\" y1=\"0\" y2=\"1\">",
      '<stop stop-color="#1776f2"/><stop offset="1" stop-color="#1776f2" stop-opacity="0"/>',
      "</linearGradient></defs>",
      grid,
      '<polygon class="chart-area" fill="url(#liveFlowFill)" points="',
      left, ",", top + innerHeight, " ", averagePoints, " ", left + innerWidth, ",", top + innerHeight, '"/>',
      '<polyline class="chart-line secondary" points="', maximumPoints, '"/>',
      '<polyline class="chart-line" points="', averagePoints, '"/>',
      samples.map(function (sample, index) {
        return '<circle class="chart-dot" cx="' + x(index) + '" cy="' + y(sample.averageFlowRate) + '" r="2.5"/>';
      }).join(""),
      labels,
      "</svg>"
    ].join("");
  }

  function deviceMiniChart(device) {
    var samples = trendHistory.get(String(device.deviceId || "")) || [];
    if (samples.length < 2) return '<span class="mini-chart-empty">Collecting</span>';
    var values = samples.slice(-8).map(function (sample) { return sample.averageFlowRate; });
    var minimum = Math.min.apply(null, values);
    var maximum = Math.max.apply(null, values);
    var range = maximum - minimum || 1;
    var points = values.map(function (value, index) {
      var chartX = 2 + index * 72 / Math.max(1, values.length - 1);
      var chartY = 26 - ((value - minimum) / range) * 20;
      return chartX + "," + chartY;
    }).join(" ");
    return '<svg class="mini-chart" viewBox="0 0 76 31" aria-hidden="true">' +
      '<polyline points="' + points + '" fill="none" stroke="#1196ff" stroke-width="2"/></svg>';
  }

  function deviceCard(device) {
    var id = String(device.deviceId || "");
    var reading = latestByDevice.get(id);
    var timestamp = reading ? Number(reading.timestamp) : 0;
    var online = readingIsFresh(reading);
    var status = online ? "Online" : "No recent data";
    var statusClass = online ? "online" : "offline";
    var flow = reading ? formatNumber(reading.avgFlowRate, 2) : "—";
    var totalizer = reading ? formatNumber(reading.totalizer, 3) : "—";

    return [
      '<article class="device-card">',
      '<div class="device-card-head"><span class="device-id">', escapeHtml(id), "</span>",
      '<span class="status-pill ', statusClass, '">', status, "</span></div>",
      '<div class="device-company">', escapeHtml(device.companyName || device.companyId || "—"), "</div>",
      '<div class="device-location">⌖ ', escapeHtml(device.plant || "Location not set"), "</div>",
      '<div class="device-reading"><div class="reading-value">', flow,
      "<small>", escapeHtml(flowUnit(device)), "</small></div>", deviceMiniChart(device), "</div>",
      '<div class="device-meta"><div><span>Totalizer</span><strong>', totalizer,
      '</strong></div><div><span>Last active</span><strong>',
      escapeHtml(relativeTime(timestamp)), "</strong></div></div>",
      "</article>"
    ].join("");
  }

  function deviceTableRow(device) {
    var id = String(device.deviceId || "");
    var reading = latestByDevice.get(id);
    var online = readingIsFresh(reading);
    return [
      "<tr><td><strong>", escapeHtml(id), "</strong></td>",
      "<td>", escapeHtml(device.name || id), "</td>",
      "<td>", escapeHtml(device.companyName || device.companyId || "—"), "</td>",
      "<td>", escapeHtml(device.plant || "—"), "</td>",
      "<td>", reading ? formatNumber(reading.avgFlowRate, 2) + " " + escapeHtml(flowUnit(device)) : "—", "</td>",
      "<td>", reading ? formatNumber(reading.totalizer, 3) : "—", "</td>",
      '<td><span class="table-status ', online ? "" : "offline", '">',
      online ? "Online" : "No recent data", "</span></td>",
      "<td>", escapeHtml(reading ? formatTime(reading.timestamp) : "—"), "</td></tr>"
    ].join("");
  }

  function recordTrendSamples(readings) {
    devices.forEach(function (device) {
      var id = String(device.deviceId || "");
      var reading = readings.get(id);
      if (!reading) return;

      var timestamp = Number(reading.timestamp);
      var previous = latestByDevice.get(id);
      if (!Number.isFinite(timestamp) || (previous && timestamp <= Number(previous.timestamp))) return;

      var averageFlowRate = Number(reading.avgFlowRate);
      var maximumFlowRate = Number(reading.maxFlowRate);
      if (!Number.isFinite(averageFlowRate)) return;
      if (!Number.isFinite(maximumFlowRate)) maximumFlowRate = averageFlowRate;

      var samples = trendHistory.get(id) || [];
      samples.push({
        timestamp: timestamp,
        averageFlowRate: averageFlowRate,
        maximumFlowRate: maximumFlowRate
      });
      if (samples.length > 60) samples.shift();
      trendHistory.set(id, samples);
    });
  }

  function renderDeviceList() {
    var host = document.getElementById("device-list");
    if (!host) return;

    var search = deviceSearch.trim().toLowerCase();
    var visible = companyDevices().filter(function (device) {
      var id = String(device.deviceId || "");
      var reading = latestByDevice.get(id);
      var matchesSearch = !search || [
        id, device.name, device.companyName, device.plant
      ].some(function (value) {
        return String(value || "").toLowerCase().indexOf(search) !== -1;
      });
      var matchesStatus = deviceStatusFilter === "all" ||
        (deviceStatusFilter === "online" && readingIsFresh(reading)) ||
        (deviceStatusFilter === "offline" && !readingIsFresh(reading));
      return matchesSearch && matchesStatus;
    });

    if (visible.length === 0) {
      host.className = "empty-state";
      host.textContent = devices.length === 0 ? "No devices are assigned to your account." : "No flowmeters match these filters.";
      return;
    }
    if (deviceView === "cards") {
      host.className = "device-grid";
      host.innerHTML = visible.map(deviceCard).join("");
      return;
    }

    host.className = "table-wrap";
    host.innerHTML = [
      '<table class="data-table"><thead><tr><th>Device ID</th><th>Name</th><th>Company</th>',
      "<th>Location</th><th>Average flow</th><th>Totalizer</th><th>Status</th><th>Last reading</th>",
      "</tr></thead><tbody>", visible.map(deviceTableRow).join(""), "</tbody></table>"
    ].join("");
  }

  function render() {
    var focusedSearch = document.activeElement && document.activeElement.id === "device-search";
    var searchPosition = focusedSearch ? document.activeElement.selectionStart : null;
    var list = companyDevices();
    var reporting = list.filter(function (device) {
      return readingIsFresh(latestByDevice.get(String(device.deviceId || "")));
    });
    var total = list.length;
    var onlineShare = total > 0 ? reporting.length / total * 100 : 0;
    var trendDevice = list.find(function (device) {
      return String(device.deviceId || "") === selectedTrendDeviceId;
    });
    if (!trendDevice) {
      trendDevice = list.find(function (device) {
        return trendHistory.has(String(device.deviceId || ""));
      }) || list[0];
      selectedTrendDeviceId = trendDevice ? String(trendDevice.deviceId || "") : "";
    }
    var recentReadings = list.map(function (device) {
      return { device: device, reading: latestByDevice.get(String(device.deviceId || "")) };
    }).filter(function (entry) {
      return entry.reading && Number.isFinite(Number(entry.reading.timestamp));
    }).sort(function (left, right) {
      return Number(right.reading.timestamp) - Number(left.reading.timestamp);
    }).slice(0, 5);
    var lastRefresh = lastRefreshAt ? formatTime(lastRefreshAt) : "Waiting for first update";

    app.innerHTML = [
      '<div class="page-heading"><div class="heading-title"><span class="heading-icon">▥</span>',
      "<div><h1>Dashboard</h1><p>Live monitoring of your flowmeters</p></div></div>",
      '<div class="heading-actions"><span class="refresh-summary">Auto-refresh · 10 sec</span>',
      '<button class="button small" id="refresh-button" type="button">↻ Refresh</button></div></div>',
      '<section class="stats-grid" aria-label="Live flowmeter summary">', buildStats(list), "</section>",
      '<section class="lower-grid">',
      '<article class="panel chart-panel"><div class="panel-heading"><div class="panel-title">',
      '<span class="heading-icon">▥</span>Live Flow Trend</div>',
      '<select class="filter-select" id="trend-device-select" aria-label="Select flowmeter for trend">',
      list.map(function (device) {
        var id = String(device.deviceId || "");
        return '<option value="' + escapeHtml(id) + '"' +
          (id === selectedTrendDeviceId ? " selected" : "") + ">" +
          escapeHtml(device.name || id) + "</option>";
      }).join(""),
      "</select></div>",
      '<div class="legend"><span><i></i>Average flow</span><span><i class="cyan"></i>Maximum flow</span></div>',
      '<div class="chart-wrap">', trendDevice ? liveTrend(trendDevice) :
        '<div class="empty-state">No flowmeters are assigned to your account.</div>', "</div></article>",
      '<article class="panel status-panel"><div class="panel-heading"><div class="panel-title">',
      '<span class="heading-icon">▥</span>Flowmeter Status</div></div>',
      '<div class="status-content"><div class="donut" style="--online-share:', onlineShare.toFixed(1),
      '%;--offline-end:100%"><span class="donut-label">', String(total), "<small>Total</small></span></div>",
      '<div class="status-legend"><div class="status-row"><i class="status-dot online"></i>Online <b>',
      String(reporting.length), "</b></div><div class=\"status-row\"><i class=\"status-dot offline\"></i>",
      "No recent data <b>", String(total - reporting.length), "</b></div></div></div></article>",
      '<article class="panel activity-panel"><div class="panel-heading"><div class="panel-title">',
      '<span class="heading-icon">◷</span>Recent Readings</div></div>',
      '<div class="activity-list">',
      recentReadings.length ? recentReadings.map(function (entry) {
        var reading = entry.reading;
        var timestamp = Number(reading.timestamp);
        var online = readingIsFresh(reading);
        return '<div class="activity-item"><span class="activity-dot ' +
          (online ? "" : "orange") + '"></span><div class="activity-copy"><strong>' +
          escapeHtml(entry.device.name || entry.device.deviceId) + " · Flow updated</strong><small>" +
          escapeHtml(formatTime(timestamp)) + " · " + escapeHtml(relativeTime(timestamp)) +
          "</small></div></div>";
      }).join("") : '<div class="empty-state">No readings received yet.</div>',
      "</div></article></section>",
      '<section class="panel device-overview"><div class="panel-heading">',
      '<div class="panel-title"><span class="heading-icon">♟</span>Flowmeter Overview</div>',
      '<div class="toolbar"><label class="search-box"><span>⌕</span>',
      '<input id="device-search" type="search" placeholder="Search flowmeters..." value="',
      escapeHtml(deviceSearch), '"></label>',
      '<select class="filter-select" id="device-status-filter" aria-label="Filter by device status">',
      '<option value="all">All devices</option><option value="online">Online</option>',
      '<option value="offline">No recent data</option></select>',
      '<div class="view-toggle"><button class="button small ',
      (deviceView === "cards" ? "primary" : ""), '" data-device-view="cards" type="button">▦ Cards</button>',
      '<button class="button small ', (deviceView === "table" ? "primary" : ""),
      '" data-device-view="table" type="button">☷ Table</button></div></div></div>',
      '<div class="panel-body"><div id="device-list"></div></div></section>',
      '<p class="production-note">Last dashboard check: ', escapeHtml(lastRefresh),
      ' · Authorized data refreshes every 10 seconds.</p>'
    ].join("");

    var statusFilter = document.getElementById("device-status-filter");
    statusFilter.value = deviceStatusFilter;
    renderDeviceList();

    if (focusedSearch) {
      var searchInput = document.getElementById("device-search");
      searchInput.focus();
      if (searchPosition !== null) searchInput.setSelectionRange(searchPosition, searchPosition);
    }
  }

  async function loadReadings() {
    try {
      var result = await apiRequest("/v1/devices");
      devices = Array.isArray(result.devices) ? result.devices : [];
      var companies = Array.from(new Map(devices.map(function (device) {
        return [device.companyId, device.companyName || device.companyId];
      })).entries());
      var selectedCompany = companySelect.value;
      companySelect.innerHTML = companies.map(function (company) {
        return '<option value="' + escapeHtml(company[0]) + '">' + escapeHtml(company[1]) + "</option>";
      }).join("");
      if (companies.some(function (company) { return company[0] === selectedCompany; })) {
        companySelect.value = selectedCompany;
      } else if (companies.length > 0) {
        companySelect.value = companies[0][0];
      } else {
        companySelect.innerHTML = '<option value="">No assigned company</option>';
      }
      companySelect.disabled = companies.length < 2;

      var nextReadings = new Map();
      await Promise.all(devices.map(async function (device) {
        var id = String(device.deviceId || "");
        if (!id) return;
        try {
          var latest = await apiRequest("/v1/devices/" + encodeURIComponent(id) + "/latest");
          if (latest.item) nextReadings.set(id, latest.item);
        } catch (error) {
          if (error.message.indexOf("HTTP 404") === -1) throw error;
        }
      }));
      recordTrendSamples(nextReadings);
      latestByDevice = nextReadings;
      lastRefreshAt = Date.now();
      render();
      document.querySelector(".live-status").innerHTML = "<i></i>Connected";
    } catch (error) {
      console.error("Dashboard data request failed:", error);
      if (!accessToken && !refreshToken && !sessionStorage.getItem("aggavant_refresh_token")) {
        renderSignIn("Your session expired. Please sign in again.");
        return;
      }
      app.innerHTML = '<section class="panel auth-panel"><h1>Unable to load dashboard data</h1>' +
        "<p>" + escapeHtml(error.message) + '</p><button class="button primary" id="retry-button">Retry</button></section>';
      document.getElementById("retry-button").addEventListener("click", loadReadings);
      document.querySelector(".live-status").innerHTML = "<i></i>API unavailable";
    }
  }

  function signOut() {
    clearSession();
    var logout = new URL("/logout", config.hostedUiDomain);
    logout.search = new URLSearchParams({
      client_id: config.userPoolClientId,
      logout_uri: redirectUri()
    }).toString();
    window.location.assign(logout.toString());
  }

  async function start() {
    companySelect.replaceChildren();
    document.getElementById("profile-name").textContent = "Signed in";
    document.getElementById("profile-role").textContent = "Sign out";
    document.querySelector(".live-status").innerHTML = "<i></i>Sign in required";
    document.getElementById("notification-button").hidden = true;
    function updateClock() {
      document.getElementById("current-time").textContent = new Intl.DateTimeFormat("en-IN", {
        day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit"
      }).format(new Date());
    }
    updateClock();
    window.setInterval(updateClock, 60000);
    document.querySelectorAll(".side-nav .nav-item").forEach(function (item) {
      if (item.dataset.page !== "dashboard" && item.dataset.page !== "flowmeters") {
        item.disabled = true;
        item.title = "This feature will be enabled after its API is implemented.";
      }
    });
    document.getElementById("profile-button").addEventListener("click", signOut);
    document.getElementById("menu-button").addEventListener("click", function () {
      document.getElementById("sidebar").classList.toggle("open");
    });
    companySelect.addEventListener("change", render);
    app.addEventListener("click", function (event) {
      var target = event.target.closest("#refresh-button, [data-device-view]");
      if (!target) return;
      if (target.id === "refresh-button") {
        loadReadings();
      } else {
        deviceView = target.getAttribute("data-device-view");
        render();
      }
    });
    app.addEventListener("input", function (event) {
      if (event.target.id !== "device-search") return;
      deviceSearch = event.target.value;
      renderDeviceList();
    });
    app.addEventListener("change", function (event) {
      if (event.target.id === "device-status-filter") {
        deviceStatusFilter = event.target.value;
        renderDeviceList();
      } else if (event.target.id === "trend-device-select") {
        selectedTrendDeviceId = event.target.value;
        render();
      }
    });

    var query = new URLSearchParams(window.location.search);
    var code = query.get("code");
    var authError = query.get("error");
    if (authError) {
      window.history.replaceState({}, document.title, redirectUri());
      renderSignIn("Sign-in was not completed. Please try again.");
      return;
    }
    if (code) {
      try {
        await exchangeAuthorizationCode(code);
      } catch (error) {
        console.error("Sign-in failed:", error);
        clearSession();
        renderSignIn(error.message);
        return;
      }
    } else {
      refreshToken = sessionStorage.getItem("aggavant_refresh_token");
    }

    if (!accessToken && !refreshToken) {
      renderSignIn();
      return;
    }

    await loadReadings();
    refreshTimer = window.setInterval(loadReadings, 10000);
  }

  window.startAggavantProductionApp = start;
})();
