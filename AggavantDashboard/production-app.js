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
  var refreshTimer = null;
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
      timeStyle: "short"
    }).format(new Date(value));
  }

  function render() {
    var companyId = companySelect.value;
    var visible = devices.filter(function (device) {
      return device.companyId === companyId;
    });
    var rows = visible.map(function (device) {
      var deviceId = String(device.deviceId || "");
      var reading = latestByDevice.get(deviceId);
      var flow = reading ? Number(reading.avgFlowRate) : NaN;
      var totalizer = reading ? Number(reading.totalizer) : NaN;
      var timestamp = reading ? Number(reading.timestamp) : 0;
      var fresh = timestamp > 0 && Date.now() - timestamp <= 120000;
      var unit = device.flowUnitLabel || "flow units";
      return [
        "<tr>",
        "<td><strong>", escapeHtml(deviceId), "</strong></td>",
        "<td>", escapeHtml(device.name || deviceId), "</td>",
        "<td>", escapeHtml(device.plant || "—"), "</td>",
        "<td>", Number.isFinite(flow) ? flow.toFixed(2) : "—", " ", escapeHtml(unit), "</td>",
        "<td>", Number.isFinite(totalizer) ? totalizer.toFixed(3) : "—", "</td>",
        '<td><span class="status-pill ', fresh ? "online" : "offline", '">',
        fresh ? "Online" : "No recent data", "</span></td>",
        "<td>", escapeHtml(formatTime(timestamp)), "</td>",
        "</tr>"
      ].join("");
    }).join("");

    app.innerHTML = [
      '<div class="page-heading"><div><h1>Flowmeter Overview</h1>',
      "<p>Live readings for devices assigned to your account.</p></div>",
      '<button class="button small" id="refresh-button">Refresh</button></div>',
      '<section class="panel production-panel"><div class="table-wrap"><table>',
      "<thead><tr><th>Device</th><th>Name</th><th>Location</th><th>Average flow</th>",
      "<th>Totalizer</th><th>Status</th><th>Last reading</th></tr></thead>",
      "<tbody>", rows || '<tr><td colspan="7">No devices are assigned to your account.</td></tr>',
      "</tbody></table></div></section>",
      '<p class="production-note">Data is served through the authorized API; access is scoped by your account.</p>'
    ].join("");

    document.getElementById("refresh-button").addEventListener("click", loadReadings);
  }

  async function loadReadings() {
    try {
      var result = await apiRequest("/v1/devices");
      devices = Array.isArray(result.devices) ? result.devices : [];
      var companies = Array.from(new Map(devices.map(function (device) {
        return [device.companyId, device.companyName || device.companyId];
      })).entries());
      var selected = companySelect.value;
      companySelect.innerHTML = companies.map(function (company) {
        return '<option value="' + escapeHtml(company[0]) + '">' + escapeHtml(company[1]) + "</option>";
      }).join("");
      if (companies.some(function (company) { return company[0] === selected; })) {
        companySelect.value = selected;
      }

      latestByDevice.clear();
      await Promise.all(devices.map(async function (device) {
        var id = String(device.deviceId || "");
        if (!id) return;
        try {
          var latest = await apiRequest("/v1/devices/" + encodeURIComponent(id) + "/latest");
          if (latest.item) latestByDevice.set(id, latest.item);
        } catch (error) {
          if (error.message.indexOf("HTTP 404") === -1) throw error;
        }
      }));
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
    companySelect.addEventListener("change", render);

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
    refreshTimer = window.setInterval(loadReadings, 60000);
  }

  window.startAggavantProductionApp = start;
})();
