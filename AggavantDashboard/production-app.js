(function () {
  "use strict";

  var config = window.AGGAVANT_CONFIG;
  var app = document.getElementById("app-content");
  var companySelect = document.getElementById("company-select");
  var cognitoAuth = window.AggavantCognitoAuth;
  var accessToken = null;
  var idToken = null;
  var refreshToken = null;
  var tokenExpiresAt = 0;
  var pendingSignIn = null;
  var devices = [];
  var latestByDevice = new Map();
  var trendHistory = new Map();
  var refreshTimer = null;
  var deviceRefreshIntervalMs = 60 * 1000;
  var batchReportRefreshIntervalMs = 15 * 60 * 1000;
  var batchReportForceRefresh = false;
  var userCompaniesCache = null;
  var adminDevicesCache = new Map();
  var deviceSearch = "";
  var deviceStatusFilter = "all";
  var deviceView = "cards";
  var selectedTrendDeviceId = "";
  var parameterDialogDeviceId = "";
  var lastRefreshAt = 0;
  var tvDisplayStorageKey = "aggavant_flowmeters_tv_display";
  var tvDisplay = new URLSearchParams(window.location.search).get("display") === "tv" ||
    sessionStorage.getItem(tvDisplayStorageKey) === "true";
  if (tvDisplay) {
    document.body.classList.add("tv-display");
    sessionStorage.setItem(tvDisplayStorageKey, "true");
  }
  var activePage = "dashboard";
  var selectedHistoryDeviceId = "";
  var historyRangeHours = 24;
  var historyKind = "telemetry";
  var historyRequestId = 0;
  var historyLoading = false;
  var historyError = "";
  var historyResult = null;
  var isSuperAdmin = false;
  var isDealer = false;
  var companyRoles = new Map();
  var deviceParameterStates = new Map();
  var deviceParameterUnitOverrides = new Map();
  var parameterUnitCategories = {
    "Volumetric Flow (Per Second)": [2, 5],
    "Volumetric Flow (Per Minute)": [1, 4],
    "Volumetric Flow (Per Hour)": [0, 3],
    "Mass Flow Rate": [6, 7, 8, 9, 10, 11]
  };
  var parameterFlowUnits = [
    "L/h", "L/min", "L/s", "m³/h", "m³/min", "m³/s",
    "kg/h", "kg/min", "kg/s", "t/h", "t/min", "t/s"
  ];
  var parameterVolumeUnits = [
    "0.001 L", "0.01 L", "0.1 L", "1 L", "0.001 m³",
    "0.01 m³", "0.1 m³", "1 m³", "1 kg", "1 t"
  ];
  var adminCompanies = null;
  var adminDevices = [];
  var adminUsers = [];
  var firmwareJobId = sessionStorage.getItem("aggavant_firmware_job_id") || "";
  var firmwareJobTargetDeviceId = sessionStorage.getItem("aggavant_firmware_job_target_device_id") || "";
  var firmwareJobStatus = null;
  var firmwareBatch = null;
  try {
    var savedFirmwareBatch = sessionStorage.getItem("aggavant_firmware_batch");
    if (savedFirmwareBatch) {
      var parsedFirmwareBatch = JSON.parse(savedFirmwareBatch);
      if (parsedFirmwareBatch && parsedFirmwareBatch.version === 1 &&
          Array.isArray(parsedFirmwareBatch.devices) &&
          ["running", "paused", "stopped", "completed", "completed_with_failures"]
            .indexOf(parsedFirmwareBatch.state) !== -1) {
        firmwareBatch = parsedFirmwareBatch;
      } else {
        throw new Error("Saved firmware sequence has an unsupported format.");
      }
    }
  } catch (error) {
    console.error("Could not restore the saved firmware sequence:", error);
    sessionStorage.removeItem("aggavant_firmware_batch");
  }
  if (firmwareBatch && firmwareBatch.state === "running" &&
      firmwareBatch.currentDeviceId && !firmwareBatch.currentJobId) {
    firmwareBatch.state = "paused";
    firmwareBatch.failure = {
      deviceId: firmwareBatch.currentDeviceId,
      status: "UNKNOWN",
      message: "The dashboard restarted before the device job could be confirmed. Verify the device before continuing."
    };
  }
  if (firmwareBatch && firmwareBatch.state === "running" && firmwareBatch.currentJobId) {
    firmwareJobId = firmwareBatch.currentJobId;
    firmwareJobTargetDeviceId = firmwareBatch.currentDeviceId || "";
    sessionStorage.setItem("aggavant_firmware_job_id", firmwareJobId);
    sessionStorage.setItem("aggavant_firmware_job_target_device_id", firmwareJobTargetDeviceId);
  }
  var firmwareStatusError = "";
  var firmwareCatalog = null;
  var firmwareCatalogError = "";
  var firmwareActionInProgress = false;
  var firmwareActionType = "";
  var selectedFirmwareDeviceIds = [];
  var firmwarePollTimer = null;
  var preferencesByCompany = new Map();
  var adminError = "";
  var adminLoading = false;
  var editingDeviceId = "";
  var addingDevice = false;
  var deviceFormDraft = null;
  var addingUser = false;
  var userCreateDraft = null;
  var organizationPreferences = {
    timezone: "Asia/Kolkata",
    dateLocale: "en-IN",
    batchStartTime: "00:00",
    batchCount: 1
  };
  var settingsLoading = false;
  var settingsError = "";
  var settingsNotice = "";
  var dateLocale = "en-IN";
  var timezone = "Asia/Kolkata";
  var todayFlowState = {
    companyId: "",
    dateKey: "",
    total: null,
    unit: "",
    loading: false,
    error: "",
    updatedAt: 0,
    requestId: 0,
    batchesByDevice: new Map()
  };
  var verifierKey = "aggavant_pkce_verifier";
  var stateKey = "aggavant_oauth_state";
  var authModeKey = "aggavant_auth_mode";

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

  function signInChallengeFields(challenge) {
    var step = challenge.signInStep;
    if (step === "CONFIRM_SIGN_IN_WITH_NEW_PASSWORD_REQUIRED") {
      var fields = [
        '<label for="sign-in-new-password">New password</label>',
        '<input id="sign-in-new-password" name="newPassword" type="password" autocomplete="new-password" required>'
      ];
      (challenge.missingAttributes || []).forEach(function (attribute, index) {
        var type = attribute === "email" ? "email" : (attribute === "phone_number" ? "tel" : "text");
        var label = attribute.replace(/^custom:/, "").replace(/[_-]+/g, " ");
        fields.push(
          '<label for="sign-in-required-' + index + '">' + escapeHtml(label) + "</label>",
          '<input id="sign-in-required-' + index + '" type="' + type +
            '" autocomplete="off" required data-required-attribute="' + escapeHtml(attribute) + '">'
        );
      });
      return fields.join("");
    }

    if (step === "CONTINUE_SIGN_IN_WITH_MFA_SELECTION" ||
        step === "CONTINUE_SIGN_IN_WITH_MFA_SETUP_SELECTION" ||
        step === "CONTINUE_SIGN_IN_WITH_FIRST_FACTOR_SELECTION") {
      var choices = step === "CONTINUE_SIGN_IN_WITH_FIRST_FACTOR_SELECTION"
        ? challenge.nextStep.availableFactors
        : challenge.nextStep.allowedMFATypes;
      if (!Array.isArray(choices) || !choices.length) return "";
      return [
        '<label for="sign-in-challenge-response">Verification method</label>',
        '<select id="sign-in-challenge-response" name="challengeResponse" required>',
        choices.map(function (choice) {
          return '<option value="' + escapeHtml(choice) + '">' +
            escapeHtml(String(choice).replace(/_/g, " ").toLowerCase()) + "</option>";
        }).join(""),
        "</select>"
      ].join("");
    }

    if (step === "CONTINUE_SIGN_IN_WITH_EMAIL_SETUP") {
      return [
        '<label for="sign-in-challenge-response">Email address</label>',
        '<input id="sign-in-challenge-response" name="challengeResponse" type="email" autocomplete="email" required>'
      ].join("");
    }

    if (step === "CONTINUE_SIGN_IN_WITH_TOTP_SETUP") {
      var setup = challenge.nextStep.totpSetupDetails;
      var secret = setup && setup.sharedSecret ? setup.sharedSecret : "";
      return [
        "<p>Set up an authenticator app with this key, then enter its verification code.</p>",
        '<p class="auth-secret"><code>' + escapeHtml(secret) + "</code></p>",
        '<label for="sign-in-challenge-response">Authenticator code</label>',
        '<input id="sign-in-challenge-response" name="challengeResponse" inputmode="numeric" autocomplete="one-time-code" required>'
      ].join("");
    }

    if (step === "CONFIRM_SIGN_IN_WITH_TOTP_CODE" ||
        step === "CONFIRM_SIGN_IN_WITH_SMS_CODE" ||
        step === "CONFIRM_SIGN_IN_WITH_EMAIL_CODE" ||
        step === "CONFIRM_SIGN_IN_WITH_CUSTOM_CHALLENGE") {
      return [
        '<label for="sign-in-challenge-response">Verification code</label>',
        '<input id="sign-in-challenge-response" name="challengeResponse" inputmode="numeric" autocomplete="one-time-code" required>'
      ].join("");
    }

    if (step === "CONFIRM_SIGN_IN_WITH_PASSWORD") {
      return [
        '<label for="sign-in-challenge-response">Password</label>',
        '<input id="sign-in-challenge-response" name="challengeResponse" type="password" autocomplete="current-password" required>'
      ].join("");
    }

    return "";
  }

  function renderSignIn(message, challenge) {
    var fields = challenge ? signInChallengeFields(challenge) : [
      '<label for="sign-in-email">Email</label>',
      '<input id="sign-in-email" name="username" type="email" autocomplete="username" required>',
      '<label for="sign-in-password">Password</label>',
      '<input id="sign-in-password" name="password" type="password" autocomplete="current-password" required>'
    ].join("");
    var canContinue = !challenge || Boolean(fields);
    app.innerHTML = [
      '<section class="panel auth-panel">',
      '<h1>Aggavant Flowmeter Dashboard</h1>',
      '<p>Sign in with your organization account to continue.</p>',
      message ? '<p class="auth-error" role="alert">' + escapeHtml(message) + "</p>" : "",
      canContinue ? [
        '<form class="auth-form" id="sign-in-form">',
        fields,
        '<button class="button primary" id="sign-in-button" type="submit">',
        challenge ? "Continue" : "Sign in",
        "</button>",
        "</form>"
      ].join("") : "",
      '<button class="auth-link" id="hosted-sign-in-button" type="button">',
      "Use Cognito sign-in",
      "</button>",
      "</section>"
    ].join("");
    var form = document.getElementById("sign-in-form");
    if (form) {
      form.addEventListener("submit", submitCognitoSignIn);
    }
    document.getElementById("hosted-sign-in-button").addEventListener("click", beginSignIn);
  }

  async function beginSignIn() {
    try {
      if (sessionStorage.getItem(authModeKey) === "srp") {
        await clearSession();
      }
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

  function signInErrorMessage(error) {
    var name = error && error.name;
    if (name === "NotAuthorizedException" || name === "UserNotFoundException") {
      return "Email or password is incorrect.";
    }
    if (name === "UserNotConfirmedException") {
      return "This account needs confirmation. Continue with Cognito sign-in.";
    }
    if (name === "PasswordResetRequiredException") {
      return "A password reset is required. Continue with Cognito sign-in.";
    }
    if (name === "NetworkError" || name === "TypeError") {
      return "Could not reach Cognito. Check your connection and try again.";
    }
    return "Cognito could not complete sign-in. Please try again or use Cognito sign-in.";
  }

  async function submitCognitoSignIn(event) {
    event.preventDefault();
    var form = event.currentTarget;
    var button = document.getElementById("sign-in-button");
    button.disabled = true;
    button.textContent = "Signing in...";

    try {
      if (!pendingSignIn) {
        var username = form.elements.username.value.trim();
        var password = form.elements.password.value;
        if (!username || !password) {
          renderSignIn("Enter your email and password to continue.");
          return;
        }
        pendingSignIn = { username: username };
        refreshToken = null;
        sessionStorage.removeItem("aggavant_refresh_token");
        sessionStorage.setItem(authModeKey, "srp");
        var result = await cognitoAuth.signIn({ username: username, password: password });
        await handleCognitoSignInResult(result);
        return;
      }

      var challengeResponse;
      var options;
      if (pendingSignIn.signInStep === "CONFIRM_SIGN_IN_WITH_NEW_PASSWORD_REQUIRED") {
        challengeResponse = form.elements.newPassword.value;
        var userAttributes = {};
        pendingSignIn.missingAttributes.forEach(function (attribute, index) {
          var input = form.querySelector('[data-required-attribute="' + attribute.replace(/"/g, '\\"') + '"]');
          if (input) userAttributes[attribute] = input.value.trim();
        });
        options = { userAttributes: userAttributes };
      } else {
        challengeResponse = form.elements.challengeResponse.value;
      }
      var challengeResult = await cognitoAuth.confirmSignIn({
        challengeResponse: challengeResponse,
        options: options
      });
      await handleCognitoSignInResult(challengeResult);
    } catch (error) {
      console.error("Cognito sign-in failed:", error && error.name ? error.name : "UnknownError");
      var challenge = pendingSignIn && pendingSignIn.signInStep ? pendingSignIn : null;
      if (!challenge) {
        try {
          await clearSession();
        } catch (clearError) {
          console.error("Could not clear the failed Cognito sign-in session:",
            clearError && clearError.name ? clearError.name : "UnknownError");
        }
      }
      renderSignIn(signInErrorMessage(error), challenge);
    }
  }

  async function handleCognitoSignInResult(result) {
    if (result.isSignedIn) {
      pendingSignIn = null;
      await refreshAccessToken();
      await startAuthenticatedSession();
      return;
    }

    var nextStep = result.nextStep || {};
    pendingSignIn = {
      username: pendingSignIn.username,
      signInStep: nextStep.signInStep,
      nextStep: nextStep,
      missingAttributes: nextStep.missingAttributes || []
    };
    var supportedFields = signInChallengeFields(pendingSignIn);
    var message = supportedFields
      ? ""
      : "This account needs an additional Cognito step. Continue with Cognito sign-in.";
    renderSignIn(message, pendingSignIn);
  }

  function applyCognitoSession(session) {
    var tokens = session && session.tokens;
    if (!tokens || !tokens.accessToken || !Number.isFinite(Number(tokens.accessToken.payload.exp))) {
      throw new Error("Cognito did not return a valid sign-in session.");
    }
    accessToken = tokens.accessToken.toString();
    idToken = tokens.idToken ? tokens.idToken.toString() : null;
    refreshToken = null;
    tokenExpiresAt = Number(tokens.accessToken.payload.exp) * 1000;
    sessionStorage.setItem(authModeKey, "srp");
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
    idToken = tokens.id_token || idToken;
    refreshToken = tokens.refresh_token || refreshToken;
    tokenExpiresAt = Date.now() + Number(tokens.expires_in || 3600) * 1000;
    sessionStorage.setItem("aggavant_refresh_token", refreshToken || "");
    sessionStorage.setItem(authModeKey, "oauth");
  }

  async function refreshAccessToken() {
    if (sessionStorage.getItem(authModeKey) === "srp") {
      var session = await cognitoAuth.fetchAuthSession({ forceRefresh: Boolean(accessToken) });
      applyCognitoSession(session);
      return;
    }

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
      await clearSession();
      throw new Error("Your session expired. Please sign in again.");
    }
    setTokens(tokens);
  }

  async function clearSession() {
    if (sessionStorage.getItem(authModeKey) === "srp") {
      await cognitoAuth.signOut();
    }
    accessToken = null;
    idToken = null;
    refreshToken = null;
    tokenExpiresAt = 0;
    pendingSignIn = null;
    deviceParameterStates.forEach(function (state) {
      if (state.pollTimer) window.clearTimeout(state.pollTimer);
    });
    deviceParameterStates.clear();
    deviceParameterUnitOverrides.clear();
    sessionStorage.removeItem("aggavant_refresh_token");
    sessionStorage.removeItem(authModeKey);
    sessionStorage.removeItem(verifierKey);
    sessionStorage.removeItem(stateKey);
    updateCompanyHeader();
    if (refreshTimer) {
      window.clearInterval(refreshTimer);
      refreshTimer = null;
    }
    updateNavigation();
    document.getElementById("profile-name").textContent = "Sign in";
    document.getElementById("profile-role").textContent = "";
    document.getElementById("profile-role").hidden = true;
    document.querySelector(".live-status").innerHTML = "<i></i>Sign in required";
    document.getElementById("notification-button").hidden = true;
  }

  async function apiRequest(path, method, body, retry) {
    if (typeof method === "boolean") {
      retry = method;
      method = "GET";
    }
    method = method || "GET";
    if (!accessToken || Date.now() > tokenExpiresAt - 30000) {
      await refreshAccessToken();
    }

    var headers = { Authorization: "Bearer " + accessToken };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    var response = await fetch(config.apiBaseUrl.replace(/\/$/, "") + path, {
      method: method,
      headers: headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (response.status === 401 && retry !== false) {
      try {
        await refreshAccessToken();
        return apiRequest(path, method, body, false);
      } catch (error) {
        try {
          await clearSession();
        } catch (clearError) {
          console.error("Could not clear the expired Cognito session:",
            clearError && clearError.name ? clearError.name : "UnknownError");
        }
        renderSignIn("Your session expired. Please sign in again.");
        throw error;
      }
    }
    if (!response.ok) {
      throw new Error("The service returned HTTP " + response.status + ".");
    }
    return response.json();
  }

  function readFileAsDataUrl(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        if (typeof reader.result !== "string") {
          reject(new Error("The logo image could not be read."));
          return;
        }
        resolve(reader.result);
      };
      reader.onerror = function () {
        reject(new Error("The logo image could not be read."));
      };
      reader.readAsDataURL(file);
    });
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
    return new Intl.DateTimeFormat(dateLocale, {
      dateStyle: "medium",
      timeStyle: "medium",
      timeZone: timezone
    }).format(new Date(value));
  }

  function tokenClaims(token) {
    try {
      var payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      payload += "=".repeat((4 - payload.length % 4) % 4);
      var binary = atob(payload);
      var bytes = Uint8Array.from(binary, function (character) { return character.charCodeAt(0); });
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch (error) {
      return {};
    }
  }

  function selectedCompanyStorageKey() {
    var claims = tokenClaims(idToken || accessToken);
    return claims.sub ? "aggavant_selected_company_" + claims.sub : "";
  }

  function savedSelectedCompanyId() {
    var key = selectedCompanyStorageKey();
    if (!key) return "";
    try {
      return window.localStorage.getItem(key) || "";
    } catch (error) {
      console.warn("Could not restore the selected organization:", error.name || "UnknownError");
      return "";
    }
  }

  function saveSelectedCompanyId(companyId) {
    var key = selectedCompanyStorageKey();
    if (!key) return;
    try {
      if (companyId) window.localStorage.setItem(key, companyId);
      else window.localStorage.removeItem(key);
    } catch (error) {
      console.warn("Could not save the selected organization:", error.name || "UnknownError");
    }
  }

  function tokenGroups(token) {
    var groups = tokenClaims(token)["cognito:groups"];
    if (Array.isArray(groups)) return groups;
    if (typeof groups === "string") {
      return groups.replace(/[\[\]"]/g, "").split(/[,\s]+/).filter(Boolean);
    }
    return [];
  }

  function tokenIsSuperAdmin(token) {
    return tokenGroups(token).indexOf("SuperAdmin") !== -1;
  }

  function canManageCompanyUsers() {
    return isSuperAdmin || (isDealer && companyRoles.get(companySelect.value) === "Dealer");
  }

  function updateCompanyHeader() {
    var header = document.getElementById("company-header");
    var logo = document.getElementById("company-header-logo");
    var name = document.getElementById("company-header-name");
    if (!header || !logo || !name) return;
    var selectedOption = companySelect.options[companySelect.selectedIndex];
    var companyName = accessToken && companySelect.value && selectedOption
      ? selectedOption.textContent.trim()
      : "";
    if (!companyName) {
      header.hidden = true;
      logo.hidden = true;
      logo.removeAttribute("src");
      name.textContent = "";
      name.hidden = true;
      return;
    }

    header.hidden = false;
    name.textContent = companyName;
    var logoKey = selectedOption.getAttribute("data-logo-key") || "";
    if (/^company-logos\/[A-Za-z0-9][A-Za-z0-9_-]{0,79}\/logo$/.test(logoKey)) {
      logo.alt = companyName;
      name.hidden = true;
      logo.onerror = function () {
        logo.hidden = true;
        logo.removeAttribute("src");
        name.hidden = false;
      };
      logo.hidden = false;
      logo.src = new URL(logoKey.split("/").map(encodeURIComponent).join("/"),
        window.location.origin + "/").toString();
    } else {
      logo.onerror = null;
      logo.hidden = true;
      logo.removeAttribute("src");
      name.hidden = false;
    }
  }

  function updateNavigation() {
    var authenticated = Boolean(accessToken);
    companySelect.disabled = !authenticated;
    document.getElementById("menu-button").disabled = !authenticated;
    document.getElementById("notification-button").disabled = !authenticated;
    document.querySelectorAll(".side-nav .nav-item").forEach(function (item) {
      var page = item.dataset.page;
      var isRestrictedPage = page === "users" || page === "settings" ||
        page === "firmware" || page === "organizations";
      var allowed = page === "devices" ? authenticated
        : page === "firmware" || page === "organizations" ? isSuperAdmin
        : page === "users" ? canManageCompanyUsers() : isSuperAdmin;
      item.hidden = authenticated && isRestrictedPage && !allowed;
      item.disabled = !authenticated || (isRestrictedPage && !allowed);
    });
    if (!authenticated || (activePage === "users" && !canManageCompanyUsers()) ||
        ((activePage === "firmware" || activePage === "organizations") && !isSuperAdmin)) {
      activePage = "dashboard";
    }
  }

  function tokenRoleLabel(token) {
    var groups = tokenGroups(token);
    if (groups.indexOf("SuperAdmin") !== -1) return "SuperAdmin";
    if (groups.indexOf("Dealer") !== -1) return "Dealer";
    if (groups.indexOf("EndUser") !== -1) return "End user";
    return "User";
  }

  function userProfile(token) {
    var claims = tokenClaims(token);
    var fullName = String(claims.name || "").trim();
    if (!fullName) {
      fullName = [claims.given_name, claims.family_name]
        .filter(function (part) { return typeof part === "string" && part.trim(); })
        .join(" ");
    }

    var email = String(claims.email || "").trim();
    var displayName = fullName || email || String(claims["cognito:username"] || "Signed in");
    var initialsSource = fullName || email.split("@")[0] || String(claims["cognito:username"] || "");
    var words = initialsSource.split(/[\s._-]+/).filter(Boolean);
    var initials = (words[0] || "U").charAt(0);

    return { displayName: displayName, initials: initials.toLocaleUpperCase() };
  }

  function formatNumber(value, maximumFractionDigits) {
    var number = Number(value);
    if (!Number.isFinite(number)) return "—";
    return new Intl.NumberFormat(dateLocale, {
      maximumFractionDigits: maximumFractionDigits
    }).format(number);
  }

  function flowUnit(device, reading) {
    var labels = ["L/h", "L/min", "L/s", "m³/h", "m³/min", "m³/s",
      "kg/h", "kg/min", "kg/s", "t/h", "t/min", "t/s"];
    var code = reading && reading.flowUnit;
    if (code != null && code !== "") {
      code = Number(code);
      if (Number.isInteger(code) && code >= 0 && code < labels.length) return labels[code];
    }
    return String(device.flowUnitLabel || "flow units");
  }

  function volumeUnit(value) {
    var labels = ["0.001 L", "0.01 L", "0.1 L", "L", "0.001 m³",
      "0.01 m³", "0.1 m³", "m³", "kg", "t"];
    if (value == null || value === "") return "m³";
    var code = Number(value);
    if (Number.isInteger(code) && code >= 0 && code < labels.length) return labels[code];
    if (Number.isFinite(code)) return "Unknown volume unit";
    return String(value);
  }

  function timezoneParts(epochMillis) {
    var parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23"
    }).formatToParts(new Date(epochMillis));
    var values = {};
    parts.forEach(function (part) {
      if (part.type !== "literal") values[part.type] = part.value;
    });
    return values;
  }

  function localDateTimeEpoch(year, month, day, hour, minute) {
    var target = Date.UTC(year, month - 1, day, hour, minute);
    var epoch = target;
    for (var attempt = 0; attempt < 3; attempt += 1) {
      var parts = timezoneParts(epoch);
      var representedAsUtc = Date.UTC(
        Number(parts.year), Number(parts.month) - 1, Number(parts.day),
        Number(parts.hour), Number(parts.minute), Number(parts.second));
      epoch += target - representedAsUtc;
    }
    return epoch;
  }

  function shiftedDate(year, month, day, amount) {
    var date = new Date(Date.UTC(year, month - 1, day + amount));
    return {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate()
    };
  }

  function formatBatchTime(epochMillis) {
    return new Intl.DateTimeFormat(dateLocale, {
      timeZone: timezone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).format(new Date(epochMillis));
  }

  function formatBatchDate(epochMillis) {
    return new Intl.DateTimeFormat(dateLocale, {
      timeZone: timezone,
      day: "2-digit",
      month: "short"
    }).format(new Date(epochMillis));
  }

  function operatingDateKey(date) {
    return [
      date.year,
      String(date.month).padStart(2, "0"),
      String(date.day).padStart(2, "0")
    ].join("-");
  }

  function batchWindowsForDate(operatingDate, startParts, count, now) {
    var nextDate = shiftedDate(operatingDate.year, operatingDate.month, operatingDate.day, 1);
    var from = localDateTimeEpoch(
      operatingDate.year, operatingDate.month, operatingDate.day, startParts[0], startParts[1]);
    var to = localDateTimeEpoch(
      nextDate.year, nextDate.month, nextDate.day, startParts[0], startParts[1]);
    var duration = (to - from) / count;
    var dateKey = operatingDateKey(operatingDate);
    var batches = [];
    for (var index = 0; index < count; index += 1) {
      var batchStart = from + Math.round(duration * index);
      var batchEnd = from + Math.round(duration * (index + 1));
      batches.push({
        index: index,
        start: batchStart,
        end: batchEnd,
        status: now < batchStart ? "upcoming" : now < batchEnd ? "active" : "complete",
        label: "Batch " + (index + 1),
        operatingDateKey: dateKey
      });
    }
    return batches;
  }

  function batchPreferencesForDevice(device) {
    var startTime = device && typeof device.batchStartTime === "string"
      ? device.batchStartTime : organizationPreferences.batchStartTime;
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime || "")) startTime = "00:00";
    var count = Number(device && device.batchCount != null
      ? device.batchCount : organizationPreferences.batchCount);
    if (!Number.isInteger(count) || count < 1 || count > 4) count = 1;
    return { startTime: startTime, count: count };
  }

  function currentBatchSchedule(device, now) {
    now = Number.isFinite(now) ? now : Date.now();
    var parts = timezoneParts(now);
    var year = Number(parts.year);
    var month = Number(parts.month);
    var day = Number(parts.day);
    var preferences = batchPreferencesForDevice(device);
    var startTime = preferences.startTime;
    var startParts = startTime.split(":").map(Number);
    var startMinutes = startParts[0] * 60 + startParts[1];
    var localMinutes = Number(parts.hour) * 60 + Number(parts.minute);
    var operatingDate = shiftedDate(year, month, day, localMinutes < startMinutes ? -1 : 0);
    var count = preferences.count;
    var batches = batchWindowsForDate(operatingDate, startParts, count, now);
    var activeBatch = batches.find(function (batch) { return batch.status === "active"; });
    return {
      key: [timezone, operatingDateKey(operatingDate), startTime, count,
        activeBatch ? activeBatch.index : -1].join("|"),
      operatingDate: operatingDate,
      startParts: startParts,
      count: count,
      batches: batches
    };
  }

  function batchScheduleKey(list, now) {
    return [timezone].concat(list.map(function (device) {
      var id = String(device.deviceId || "");
      return id + ":" + currentBatchSchedule(device, now).key;
    }).sort()).join("|");
  }

  function currentAndRecentBatchWindows(schedule, now) {
    var active = schedule.batches.find(function (batch) { return batch.status === "active"; });
    var completed = schedule.batches.filter(function (batch) {
      return batch.status === "complete";
    }).sort(function (left, right) {
      return right.end - left.end;
    }).map(function (batch) {
      return Object.assign({}, batch, { isCurrentOperatingDay: true });
    });
    var priorDate = schedule.operatingDate;
    var attempts = 0;
    while (completed.length < 3 && attempts < 3) {
      priorDate = shiftedDate(priorDate.year, priorDate.month, priorDate.day, -1);
      batchWindowsForDate(priorDate, schedule.startParts, schedule.count, now)
        .filter(function (batch) { return batch.status === "complete"; })
        .sort(function (left, right) { return right.end - left.end; })
        .forEach(function (batch) {
          if (completed.length < 3) {
            completed.push(Object.assign({}, batch, { isCurrentOperatingDay: false }));
          }
        });
      attempts += 1;
    }
    return (active ? [Object.assign({}, active, { isCurrentOperatingDay: true })] : [])
      .concat(completed.slice(0, 3));
  }

  function todayFlowCacheKey(companyId) {
    var userKey = selectedCompanyStorageKey();
    var userKeyPrefix = "aggavant_selected_company_";
    if (!companyId || userKey.indexOf(userKeyPrefix) !== 0) return "";
    return "aggavant_today_flow_" +
      encodeURIComponent(userKey.slice(userKeyPrefix.length)) + "_" +
      encodeURIComponent(companyId);
  }

  function readTodayFlowCache(companyId, dateKey) {
    var key = todayFlowCacheKey(companyId);
    if (!key) return null;
    try {
      var serialized = window.sessionStorage.getItem(key);
      if (!serialized) return null;
      var cached = JSON.parse(serialized);
      if (!cached || cached.version !== 2 || cached.dateKey !== dateKey ||
          !Number.isFinite(cached.updatedAt) || cached.updatedAt > Date.now() ||
          !(cached.total === null || Number.isFinite(cached.total)) ||
          typeof cached.unit !== "string" || typeof cached.error !== "string" ||
          !Array.isArray(cached.batchesByDevice)) return null;
      var batchesByDevice = new Map();
      cached.batchesByDevice.forEach(function (entry) {
        var validBatches = Array.isArray(entry) && entry.length === 2 &&
          typeof entry[0] === "string" && entry[1] &&
          typeof entry[1].hasVolumeSource === "boolean" &&
          Array.isArray(entry[1].batches) && entry[1].batches.every(function (batch) {
            return batch && typeof batch.label === "string" &&
              Number.isFinite(batch.start) && Number.isFinite(batch.end) &&
              Number.isFinite(batch.reportTimestamp) &&
              typeof batch.scheduleStatus === "string" && typeof batch.status === "string" &&
              (batch.volume === null || Number.isFinite(batch.volume)) &&
              typeof batch.unit === "string";
          });
        if (!validBatches) throw new Error("Cached batch report data has an invalid format.");
        batchesByDevice.set(entry[0], entry[1]);
      });
      return {
        total: cached.total,
        unit: cached.unit,
        error: cached.error,
        updatedAt: cached.updatedAt,
        batchesByDevice: batchesByDevice
      };
    } catch (error) {
      console.warn("Could not restore cached batch reports:",
        error && error.name ? error.name : "UnknownError");
      try {
        window.sessionStorage.removeItem(key);
      } catch (removeError) {
        console.warn("Could not remove invalid cached batch reports:",
          removeError && removeError.name ? removeError.name : "UnknownError");
      }
      return null;
    }
  }

  function saveTodayFlowCache(companyId, dateKey) {
    var key = todayFlowCacheKey(companyId);
    if (!key) return;
    try {
      window.sessionStorage.setItem(key, JSON.stringify({
        version: 2,
        dateKey: dateKey,
        total: todayFlowState.total,
        unit: todayFlowState.unit,
        error: todayFlowState.error,
        updatedAt: todayFlowState.updatedAt,
        batchesByDevice: Array.from(todayFlowState.batchesByDevice.entries())
      }));
    } catch (error) {
      console.warn("Could not cache batch reports:",
        error && error.name ? error.name : "UnknownError");
    }
  }

  function refreshTodayFlow(list) {
    var scheduleNow = Date.now();
    var companyId = companySelect.value;
    var dayKey = batchScheduleKey(list, scheduleNow);
    var scheduledDevices = list.map(function (device) {
      return { device: device, schedule: currentBatchSchedule(device, scheduleNow) };
    });
    var contextChanged = todayFlowState.companyId !== companyId ||
      todayFlowState.dateKey !== dayKey;
    if (contextChanged) {
      var cached = readTodayFlowCache(companyId, dayKey);
      todayFlowState.requestId += 1;
      todayFlowState.companyId = companyId;
      todayFlowState.dateKey = dayKey;
      todayFlowState.loading = false;
      todayFlowState.updatedAt = cached ? cached.updatedAt : 0;
      todayFlowState.total = cached ? cached.total : null;
      todayFlowState.unit = cached ? cached.unit : "";
      todayFlowState.error = cached ? cached.error : "";
      todayFlowState.batchesByDevice = cached ? cached.batchesByDevice : new Map();
    }
    var alreadyLoaded = todayFlowState.companyId === companyId &&
      todayFlowState.dateKey === dayKey && todayFlowState.updatedAt &&
      Date.now() - todayFlowState.updatedAt < batchReportRefreshIntervalMs &&
      !batchReportForceRefresh;
    if (todayFlowState.loading || alreadyLoaded || !companyId || list.length === 0) return;
    batchReportForceRefresh = false;

    var requestId = ++todayFlowState.requestId;
    todayFlowState.companyId = companyId;
    todayFlowState.dateKey = dayKey;
    todayFlowState.loading = true;
    todayFlowState.error = "";

    apiRequest("/v1/batch-summaries?companyId=" + encodeURIComponent(companyId)).then(function (response) {
      if (requestId !== todayFlowState.requestId || companyId !== companySelect.value) return;
      var summaries = Array.isArray(response.items) ? response.items : [];
      var companyUnits = new Set();
      var companyVolume = 0;
      var companyComplete = true;
      var hasCompanyVolume = false;
      var batchesByDevice = new Map();

      scheduledDevices.forEach(function (entry) {
        var id = String(entry.device.deviceId || "");
        var reportBatches = currentAndRecentBatchWindows(entry.schedule, scheduleNow);
        var meterBatches = [];
        var meterUnits = new Set();
        var meterTodayUnits = new Set();
        var meterTodayComplete = true;
        var meterTodayVolume = 0;
        var hasVolumeSource = false;

        reportBatches.forEach(function (batch) {
          var operatingDate = batch.operatingDateKey || batch.operatingDate;
          var summary = summaries.find(function (item) {
            return String(item.deviceId || "") === id &&
              String(item.operatingDate || "") === operatingDate &&
              Number(item.batchIndex) === batch.index &&
              Number(item.batchStart) === batch.start &&
              Number(item.batchEnd) === batch.end;
          });
          var volume = summary && Number.isFinite(Number(summary.volume))
            ? Number(summary.volume) : null;
          var unit = summary && summary.volumeUnit != null
            ? volumeUnit(summary.volumeUnit) : "";
          if (volume != null) {
            hasVolumeSource = true;
            if (unit) meterUnits.add(unit);
            if (batch.isCurrentOperatingDay) {
              if (unit) meterTodayUnits.add(unit);
            }
          }
          var status = batch.status;
          if (volume == null && status !== "upcoming") status = "no-reading";
          if (batch.isCurrentOperatingDay) {
            if (volume == null) meterTodayComplete = false;
            else meterTodayVolume += volume;
          }
          meterBatches.push({
            label: batch.label,
            start: batch.start,
            end: batch.end,
            isCurrentOperatingDay: batch.isCurrentOperatingDay,
            reportTimestamp: summary && Number.isFinite(Number(summary.lastTimestamp))
              ? Number(summary.lastTimestamp) : batch.start,
            scheduleStatus: batch.status,
            status: status,
            volume: volume,
            unit: unit
          });
        });

        if (hasVolumeSource) {
          hasCompanyVolume = true;
          var unitsForToday = meterTodayUnits.size > 0 ? meterTodayUnits : meterUnits;
          unitsForToday.forEach(function (unit) { companyUnits.add(unit); });
          if (meterTodayComplete && meterTodayUnits.size === 1 &&
              !meterTodayUnits.has("Unknown volume unit")) {
            companyVolume += meterTodayVolume;
          } else {
            companyComplete = false;
          }
        }
        batchesByDevice.set(id, {
          hasVolumeSource: hasVolumeSource,
          batches: meterBatches
        });
      });

      todayFlowState.batchesByDevice = batchesByDevice;
      if (hasCompanyVolume && companyComplete && companyUnits.size === 1 &&
          !companyUnits.has("Unknown volume unit")) {
        todayFlowState.total = companyVolume;
        todayFlowState.unit = Array.from(companyUnits)[0];
      } else if (!hasCompanyVolume) {
        todayFlowState.error = "No flowmeter batch summaries are available.";
      } else if (companyUnits.size > 1) {
        todayFlowState.error = "Flowmeters use different volume units.";
      } else {
        todayFlowState.error = "Complete batch summaries are not available for every batch.";
      }
      todayFlowState.loading = false;
      todayFlowState.updatedAt = Date.now();
      saveTodayFlowCache(companyId, dayKey);
      if (activePage === "dashboard") renderDashboard();
      else if (activePage === "flowmeters") renderFlowmetersPage();
    }).catch(function (error) {
      if (requestId !== todayFlowState.requestId || companyId !== companySelect.value) return;
      console.error("Today's batch volumes could not be loaded:", error);
      todayFlowState.loading = false;
      todayFlowState.error = "Today's batch volumes are unavailable.";
      todayFlowState.updatedAt = Date.now();
      if (activePage === "dashboard") renderDashboard();
      else if (activePage === "flowmeters") renderFlowmetersPage();
    });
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

  function dashboardMetricCard(icon, label, value, unit, detail, color) {
    return [
      '<article class="stat-card dashboard-stat-card ', escapeHtml(color), '">',
      '<div class="stat-top"><span class="stat-icon">', icon, "</span>", escapeHtml(label), "</div>",
      '<div class="stat-value">', escapeHtml(value),
      unit ? '<small>' + escapeHtml(unit) + "</small>" : "",
      "</div><div class=\"stat-change\">", escapeHtml(detail), "</div>",
      '<svg class="stat-wave" viewBox="0 0 220 35" preserveAspectRatio="none" aria-hidden="true">',
      '<path d="M0 25 C28 22 36 31 64 26 S106 14 132 22 S178 28 220 8 V35 H0 Z"/>',
      "</svg></article>"
    ].join("");
  }

  function companyDevices() {
    return devices.filter(function (device) {
      return String(device.companyId || "") === companySelect.value;
    });
  }

  function deviceParameterState(deviceId) {
    if (!deviceParameterStates.has(deviceId)) {
      deviceParameterStates.set(deviceId, {
        values: null,
        status: "unread",
        message: "",
        operation: "",
        requestId: "",
        busy: false,
        pollAttempts: 0,
        pollTimer: null
      });
    }
    return deviceParameterStates.get(deviceId);
  }

  function parameterCategoryFor(flowUnit) {
    return Object.keys(parameterUnitCategories).find(function (category) {
      return parameterUnitCategories[category].indexOf(Number(flowUnit)) !== -1;
    }) || Object.keys(parameterUnitCategories)[0];
  }

  function parameterUnitOptions(category, selectedCode) {
    return parameterUnitCategories[category].map(function (code) {
      return '<option value="' + code + '"' +
        (Number(selectedCode) === code ? " selected" : "") + ">" +
        code + ": " + escapeHtml(parameterFlowUnits[code]) + " [Code " + code + "]</option>";
    }).join("");
  }

  function canWriteDeviceParameters(device) {
    return isSuperAdmin ||
      (isDealer && companyRoles.get(String(device.companyId || "")) === "Dealer");
  }

  function renderParameterDialog() {
    if (!parameterDialogDeviceId) return "";
    var deviceList = isSuperAdmin ? adminDevices : companyDevices();
    var device = deviceList.find(function (item) {
      return String(item.deviceId || "") === parameterDialogDeviceId;
    });
    if (!device) return "";
    return '<div class="parameter-dialog-backdrop" role="presentation">' +
      '<div class="parameter-dialog" role="dialog" aria-modal="true" ' +
      'aria-labelledby="parameter-dialog-title">' +
      '<button type="button" class="parameter-dialog-close" data-close-parameter-dialog ' +
      'aria-label="Close parameters"><svg viewBox="0 0 16 16" aria-hidden="true">' +
      '<path d="m4 4 8 8m0-8-8 8"></path></svg></button>' +
      renderDeviceParameterPanel(device) +
      "</div></div>";
  }

  function renderParameterPage() {
    if (!parameterDialogDeviceId) return;
    if (activePage === "devices") {
      if (isSuperAdmin) renderAdminDevicesPage();
      else renderAuthorizedDeviceManagementPage();
    }
  }

  function closeParameterDialog() {
    var deviceId = parameterDialogDeviceId;
    if (!deviceId) return;
    parameterDialogDeviceId = "";
    render();
    var trigger = Array.from(app.querySelectorAll("[data-open-parameter-dialog]")).find(function (button) {
      return button.getAttribute("data-open-parameter-dialog") === deviceId;
    });
    if (trigger) trigger.focus();
  }

  function closeDeviceFormDialog() {
    var deviceId = editingDeviceId;
    var wasAddingDevice = addingDevice;
    if (!deviceId && !wasAddingDevice) return;
    editingDeviceId = "";
    addingDevice = false;
    deviceFormDraft = null;
    renderAdminDevicesPage();
    var trigger = wasAddingDevice
      ? app.querySelector("[data-add-device]")
      : Array.from(app.querySelectorAll("[data-edit-device]")).find(function (button) {
        return button.getAttribute("data-edit-device") === deviceId;
      });
    if (trigger) trigger.focus();
  }

  function closeUserCreateDialog() {
    if (!addingUser) return;
    addingUser = false;
    userCreateDraft = null;
    renderAdminUsersPage();
    var trigger = app.querySelector("[data-add-user]");
    if (trigger) trigger.focus();
  }

  function renderDeviceParameterPanel(device) {
    if (!device) {
      return '<article class="panel parameter-panel"><div class="panel-heading">' +
        '<div class="panel-title">Flowmeter Registers</div></div>' +
        '<div class="parameter-body"><p class="parameter-help">Select a flowmeter to view its registers.</p></div></article>';
    }

    var deviceId = String(device.deviceId || "");
    var state = deviceParameterState(deviceId);
    var values = state.values;
    var canWrite = canWriteDeviceParameters(device);
    var flowUnit = values ? Number(values.flowUnit) : 2;
    var selectedCategory = parameterCategoryFor(flowUnit);
    var isBusy = state.busy;
    var feedbackClass = state.status === "failed" || state.status === "timeout"
      ? "error" : state.status === "succeeded" ? "success" : "";
    var feedback = state.status === "unread"
      ? "Read the current registers from the device before writing."
      : state.status === "pending"
        ? "Waiting for the device to acknowledge the " + state.operation + " request…"
        : state.status === "succeeded"
          ? state.operation === "write" && !state.configurationRead
            ? "FC16 write confirmed; register read-back was unavailable."
            : state.operation === "write" ? "Registers saved on the flowmeter (FC16 confirmed)."
              : "Current registers read from the flowmeter."
          : state.message;
    var controlsDisabled = !canWrite || !values || isBusy;

    return [
      '<article class="panel parameter-panel"><div class="panel-heading"><div id="parameter-dialog-title" class="panel-title">',
      '<span class="heading-icon">⚙</span>Flowmeter Registers</div>',
      '<span class="parameter-device-name">', escapeHtml(device.name || deviceId), "</span></div>",
      '<div class="parameter-body"><p class="parameter-help">Device ID: ',
      escapeHtml(deviceId), " · Register settings are read from the selected meter.</p>",
      '<form id="device-parameters-form" class="parameter-form">',
      '<div class="parameter-grid">',
      '<label>Unit category<select id="parameter-unit-category" class="filter-select" ',
      controlsDisabled ? " disabled" : "", ">",
      Object.keys(parameterUnitCategories).map(function (category) {
        return '<option value="' + escapeHtml(category) + '"' +
          (category === selectedCategory ? " selected" : "") + ">" +
          escapeHtml(category) + "</option>";
      }).join(""),
      "</select></label>",
      '<label>Flow unit (Reg 24)<select id="parameter-flow-unit" class="filter-select" ',
      controlsDisabled ? " disabled" : "", ">",
      parameterUnitOptions(selectedCategory, flowUnit), "</select></label>",
      '<label>Totalizer volume unit (Reg 25)<select id="parameter-volume-unit" class="filter-select" ',
      controlsDisabled ? " disabled" : "", ">",
      parameterVolumeUnits.map(function (unit, index) {
        return '<option value="' + index + '"' +
          (values && Number(values.volumeUnit) === index ? " selected" : "") + ">" +
          index + ": " + escapeHtml(unit) + "</option>";
      }).join(""),
      "</select></label>",
      '<label>Damping (Reg 26) · <span id="parameter-damping-display">',
      values ? escapeHtml(String(values.damping)) : "—",
      '</span> s<input id="parameter-damping" type="range" min="0" max="100" step="1" value="',
      values ? escapeHtml(String(values.damping)) : "0", '"', controlsDisabled ? " disabled" : "", "></label>",
      '<label>Min flow (Reg 22)<input id="parameter-min-flow" type="number" min="0" max="65535" step="1" required value="',
      values ? escapeHtml(String(values.minFlow)) : "", '"', controlsDisabled ? " disabled" : "",
      values ? "" : " readonly", "></label>",
      '<label>Max flow (Reg 23)<input id="parameter-max-flow" type="number" min="0" max="65535" step="1" required value="',
      values ? escapeHtml(String(values.maxFlow)) : "", '"', controlsDisabled ? " disabled" : "",
      values ? "" : " readonly", "></label></div>",
      '<p class="parameter-feedback ', feedbackClass, '" role="status" aria-live="polite">',
      escapeHtml(feedback), "</p>",
      '<div class="parameter-actions"><button type="button" class="button small" data-parameter-action="read"',
      isBusy ? " disabled" : "", ">Read parameters</button>",
      canWrite ? '<button type="submit" class="button small primary"' +
        (controlsDisabled ? " disabled" : "") + ">Write FC16</button>" :
        '<span class="parameter-read-only">View-only access</span>',
      "</div>",
      "</form></div></article>"
    ].join("");
  }

  function updateParameterValuesFromResponse(state, response) {
    var fields = [
      response.flow_unit, response.volume_unit, response.damping,
      response.min_flow_rate, response.max_flow_rate
    ];
    if (!fields.every(function (value) {
      return typeof value === "number" && Number.isFinite(value);
    })) return;
    var values = {
      flowUnit: response.flow_unit,
      volumeUnit: response.volume_unit,
      damping: response.damping,
      minFlow: response.min_flow_rate,
      maxFlow: response.max_flow_rate
    };
    state.values = values;
  }

  function applyParameterUnitOverrides(readings) {
    deviceParameterUnitOverrides.forEach(function (override, deviceId) {
      var reading = readings.get(deviceId);
      if (!reading) return;
      var timestamp = Number(reading.timestamp);
      if (Number.isFinite(timestamp) && timestamp > override.acknowledgedAt) {
        deviceParameterUnitOverrides.delete(deviceId);
        return;
      }
      readings.set(deviceId, Object.assign({}, reading, {
        flowUnit: override.flowUnit,
        volumeUnit: override.volumeUnit
      }));
    });
  }

  function scheduleParameterStatusPoll(deviceId, state) {
    if (state.pollAttempts >= 10) {
      state.busy = false;
      state.status = "timeout";
      state.message = "No device acknowledgement was received. Check that the meter is online and try again.";
      renderParameterPage();
      return;
    }
    state.pollTimer = window.setTimeout(async function () {
      state.pollAttempts += 1;
      try {
        var response = await apiRequest(
          "/v1/devices/" + encodeURIComponent(deviceId) +
            "/configuration/commands/" + encodeURIComponent(state.requestId));
        if (response.status === "pending") {
          scheduleParameterStatusPoll(deviceId, state);
          return;
        }
        state.busy = false;
        state.status = response.status === "succeeded" ? "succeeded" : "failed";
        state.configurationRead = response.configuration_read === true;
        state.message = response.error || "The device rejected the register request.";
        if (state.status === "succeeded" &&
            (state.operation === "read" || state.configurationRead)) {
          updateParameterValuesFromResponse(state, response);
        }
        if (state.status === "succeeded" && state.values) {
          var override = {
            flowUnit: Number(state.values.flowUnit),
            volumeUnit: Number(state.values.volumeUnit),
            acknowledgedAt: Date.now()
          };
          deviceParameterUnitOverrides.set(deviceId, override);
          applyParameterUnitOverrides(latestByDevice);
        }
      } catch (error) {
        state.busy = false;
        state.status = "failed";
        state.message = "Could not check the device acknowledgement: " + error.message;
      }
      renderParameterPage();
    }, 1500);
  }

  async function requestDeviceParameters(deviceId, operation, values) {
    var state = deviceParameterState(deviceId);
    if (state.busy) return;
    state.busy = true;
    state.operation = operation;
    state.status = "pending";
    state.message = "";
    state.requestId = "";
    state.pollAttempts = 0;
    state.configurationRead = false;
    if (values) state.values = values;
    renderParameterPage();
    try {
      var endpoint = "/v1/devices/" + encodeURIComponent(deviceId) + "/configuration";
      var response = await apiRequest(
        operation === "read" ? endpoint + "/read" : endpoint,
        "POST",
        operation === "read" ? undefined : values);
      state.requestId = response.requestId;
      if (!state.requestId) throw new Error("The service did not return a command ID.");
      scheduleParameterStatusPoll(deviceId, state);
    } catch (error) {
      state.busy = false;
      state.status = "failed";
      state.message = "Could not send the register request: " + error.message;
      renderParameterPage();
    }
  }

  function displayFlowRate(reading) {
    var currentFlowRate = reading && reading.currentFlowRate != null
      ? Number(reading.currentFlowRate) : NaN;
    if (Number.isFinite(currentFlowRate)) return currentFlowRate;
    return reading && reading.avgFlowRate != null ? Number(reading.avgFlowRate) : NaN;
  }

  function buildStats(list) {
    var reporting = list.filter(function (device) {
      return readingIsFresh(latestByDevice.get(String(device.deviceId || "")));
    });
    var offlineCount = list.length - reporting.length;
    var scheduleNow = Date.now();
    var hasTodayFlow = todayFlowState.companyId === companySelect.value &&
      todayFlowState.dateKey === batchScheduleKey(list, scheduleNow) &&
      Number.isFinite(todayFlowState.total);
    var latestReporting = reporting.map(function (device) {
      return { device: device, reading: latestByDevice.get(String(device.deviceId || "")) };
    }).filter(function (entry) {
      return Number.isFinite(Number(entry.reading.timestamp));
    }).sort(function (left, right) {
      return Number(right.reading.timestamp) - Number(left.reading.timestamp);
    })[0];
    var todayDetail = hasTodayFlow
      ? "Per-meter batch totals · refreshed every minute"
      : todayFlowState.loading ? "Loading recorded volume…" :
        todayFlowState.error || "Volume data unavailable";

    return [
      dashboardMetricCard("▣", "Total Flowmeters", String(list.length), "", "Assigned flowmeters", "blue"),
      dashboardMetricCard("✓", "Active Flowmeters", String(reporting.length), "",
        "Reading received within the last 2 minutes", "green"),
      dashboardMetricCard("!", "Offline Flowmeters", String(offlineCount), "",
        "No reading in the last 2 minutes", "red"),
      dashboardMetricCard("◉", "Total Flow Today",
        hasTodayFlow ? formatNumber(todayFlowState.total, 3) : "—",
        hasTodayFlow ? todayFlowState.unit : "",
        todayDetail, "cyan")
    ].join("");
  }

  function statusDonutMarkup(onlineCount, total) {
    var radius = 52;
    var circumference = 2 * Math.PI * radius;
    var onlineArc = total > 0 ? circumference * onlineCount / total : 0;
    var offlineCount = total - onlineCount;
    return '<svg class="donut-chart" viewBox="0 0 126 126" role="img" aria-label="' +
      escapeHtml(onlineCount + " online, " + offlineCount + " offline") + '">' +
      '<circle class="donut-track" cx="63" cy="63" r="' + radius + '"/>' +
      '<circle class="donut-online" cx="63" cy="63" r="' + radius +
      '" stroke-dasharray="' + onlineArc.toFixed(2) + " " + circumference.toFixed(2) +
      '" transform="rotate(-90 63 63)"/></svg>';
  }

  function liveTrend(device) {
    var samples = trendHistory.get(String(device.deviceId || "")) || [];
    if (samples.length < 2) {
      return '<div class="empty-state">The live trend will appear after another reading arrives.</div>';
    }

    var values = [];
    samples.forEach(function (sample) {
      values.push(sample.currentFlowRate);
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
    var flowPoints = samples.map(function (sample, index) {
      return x(index) + "," + y(sample.currentFlowRate);
    }).join(" ");
    var timeFormatter = new Intl.DateTimeFormat("en-IN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    });
    var unit = flowUnit(device, latestByDevice.get(String(device.deviceId || "")));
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
      var time = timeFormatter.format(new Date(samples[index].timestamp));
      return '<text class="chart-label" x="' + x(index) + '" y="' + (height - 4) +
        '" text-anchor="' + (index === samples.length - 1 ? "end" : "middle") +
        '">' + escapeHtml(time) + "</text>";
    }).join("");

    var points = samples.map(function (sample, index) {
      var tooltip = escapeHtml([
        timeFormatter.format(new Date(sample.timestamp)),
        "Current flow: " + formatNumber(sample.currentFlowRate, 2) + " " + unit
      ].join("\n"));
      var title = "<title>" + tooltip + "</title>";
      var isLatest = index === samples.length - 1;
      return [
        isLatest ? '<circle class="chart-dot-halo" cx="' + x(index) + '" cy="' +
          y(sample.currentFlowRate) + '" r="8"/>' : "",
        '<circle class="chart-dot" cx="' + x(index) + '" cy="' +
          y(sample.currentFlowRate) + '" r="' + (isLatest ? "4" : "2.5") +
          '"' + (isLatest ? ' data-latest="true"' : "") + "/>",
        '<circle class="chart-hit-target" cx="' + x(index) + '" cy="' +
          y(sample.currentFlowRate) + '" r="8">' + title + "</circle>"
      ].join("");
    }).join("");

    return [
      '<svg viewBox="0 0 ', width, " ", height,
      '" preserveAspectRatio="none" role="img" aria-label="Recent flow readings for ',
      escapeHtml(device.name || device.deviceId), '">',
      "<defs><linearGradient id=\"liveFlowFill\" x1=\"0\" x2=\"0\" y1=\"0\" y2=\"1\">",
      '<stop stop-color="#1776f2"/><stop offset="1" stop-color="#1776f2" stop-opacity="0"/>',
      "</linearGradient></defs>",
      grid,
      '<polygon class="chart-area" fill="url(#liveFlowFill)" points="',
      left, ",", top + innerHeight, " ", flowPoints, " ", left + innerWidth, ",", top + innerHeight, '"/>',
      '<polyline class="chart-line" points="', flowPoints, '"/>',
      points,
      labels,
      "</svg>"
    ].join("");
  }

  function deviceMiniChart(online) {
    if (online) {
      var backWave = "M0 47 C18 47 18 40 38 40 C58 40 58 47 76 47 V68 H0 Z";
      var frontWave = "M0 54 C18 54 18 46 38 46 C58 46 58 54 76 54 V68 H0 Z";
      return '<svg class="mini-wave" viewBox="0 0 76 68" role="img" ' +
        'aria-label="Online flowmeter with animated flow">' +
        '<rect class="mini-wave-water" x="1" y="1" width="74" height="66" rx="6"/>' +
        '<g class="mini-wave-track mini-wave-track-back"><path d="' + backWave + '"/>' +
        '<path transform="translate(76 0)" d="' + backWave + '"/></g>' +
        '<g class="mini-wave-track mini-wave-track-front"><path d="' + frontWave + '"/>' +
        '<path transform="translate(76 0)" d="' + frontWave + '"/></g></svg>';
    }

    return '<svg class="mini-chart" viewBox="0 0 76 68" role="img" ' +
      'aria-label="Offline flowmeter; no current flow reading">' +
      '<rect class="offline-chart-water" x="1" y="1" width="74" height="66" rx="6"/>' +
      '<path class="offline-flow-fill" d="M1 51 H75 V67 H1 Z"/>' +
      '<line class="offline-flow-line" x1="2" y1="51" x2="74" y2="51"/></svg>';
  }

  function reportedNetworkType(reading) {
    var networkType = String(reading && reading.networkType || "").toLowerCase();
    if (networkType === "wifi" || networkType === "wi-fi") return "wifi";
    if (["cellular", "gsm", "gprs", "sim"].indexOf(networkType) !== -1) return "cellular";
    return "unknown";
  }

  function connectionIcon(networkType, online) {
    if (!online) {
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4l16 16M8.5 8.5a5 5 0 0 1 7 7M5 5a12 12 0 0 0-3 3m17-3a12 12 0 0 1 3 3"/></svg>';
    }
    if (networkType === "wifi") {
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 8.5a15 15 0 0 1 20 0M5.5 12a10 10 0 0 1 13 0M9 15.5a5 5 0 0 1 6 0"/><circle cx="12" cy="19" r="1"/></svg>';
    }
    if (networkType === "cellular") {
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3h7l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V5a2 2 0 0 1 2-2zM9 11h6v7H9zM9 13H6m12 0h-3"/></svg>';
    }
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 9a2.5 2.5 0 1 1 4.1 1.9c-1 .8-1.6 1.1-1.6 2.6m0 3h.01"/></svg>';
  }

  function signalIndicator(reading, online, networkType) {
    var signalDbm = Number(reading && reading.signalDbm);
    var known = Number.isFinite(signalDbm) && signalDbm > -127 && signalDbm < 0;
    var bars = !known ? 0
      : signalDbm >= -60 ? 4
        : signalDbm >= -75 ? 3
          : signalDbm >= -90 ? 2
            : signalDbm >= -110 ? 1
              : 0;
    var strength = bars >= 3 ? "good" : bars >= 2 ? "medium" : bars > 0 ? "weak" : "unknown";
    var description = known
      ? (online ? "Signal strength" : "Last reported signal strength") + ": " + signalDbm + " dBm"
      : "Signal strength is unavailable";
    var heights = [5, 8, 12, 16];
    var rectangles = heights.map(function (height, index) {
      var x = 1 + index * 7;
      var y = 18 - height;
      return '<rect class="signal-bar' + (index < bars ? " active" : "") +
        '" x="' + x + '" y="' + y + '" width="5" height="' + height + '" rx="1"/>';
    }).join("");
    return '<svg class="signal-meter ' + strength + (online ? "" : " stale") +
      '" viewBox="0 0 28 18" role="img" aria-label="' + description +
      '" title="' + description + (networkType === "unknown" ? "" : " via " + networkType) +
      '">' + rectangles + "</svg>";
  }

  function deviceConnectionMarkup(reading, online) {
    var networkType = reportedNetworkType(reading);
    var networkName = networkType === "wifi" ? "Wi-Fi" : networkType === "cellular" ? "SIM" : "";
    var label = online
      ? (networkName || "Network unknown")
      : (networkName ? "Last " + networkName : "Offline");
    var title = online
      ? (networkName ? "Connected via " + networkName : "Connection type not reported")
      : (networkName ? "Offline; last reported connection was " + networkName : "No recent connection report");
    return '<span class="connection-mark' + (online ? "" : " offline") +
      '" title="' + title + '">' + connectionIcon(networkType, online) + escapeHtml(label) + "</span>" +
      signalIndicator(reading, online, networkType);
  }

  function simExpiryDaysRemaining(expiryDate) {
    var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(expiryDate || ""));
    if (!match) return null;
    var year = Number(match[1]);
    var month = Number(match[2]);
    var day = Number(match[3]);
    var expiryUtc = Date.UTC(year, month - 1, day);
    if (new Date(expiryUtc).toISOString().slice(0, 10) !== expiryDate) return null;
    var now = new Date();
    var todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.round((expiryUtc - todayUtc) / 86400000);
  }

  function simExpiryMessage(days) {
    return days < 0
      ? "Recharge expired " + Math.abs(days) + (days === -1 ? " day ago" : " days ago")
      : days === 0 ? "Recharge expires today" :
        "Recharge expires in " + days + (days === 1 ? " day" : " days");
  }

  function simExpiryNoticeMarkup(device) {
    var days = simExpiryDaysRemaining(device.simExpiryDate);
    if (days === null || days > 7) return "";
    var message = simExpiryMessage(days);
    return '<div class="sim-expiry-notice' + (days < 0 ? " expired" : "") +
      '" role="status">⚠ ' + escapeHtml(message) + "</div>";
  }

  function simExpiryIndicatorMarkup(device) {
    var days = simExpiryDaysRemaining(device.simExpiryDate);
    if (days === null || days > 7) return "";
    var message = escapeHtml(simExpiryMessage(days));
    return '<span class="sim-expiry-indicator' + (days < 0 ? " expired" : "") +
      '" role="img" tabindex="0" aria-label="' + message + '" title="' + message + '">!</span>';
  }

  function deviceCard(device) {
    var id = String(device.deviceId || "");
    var deviceName = String(device.name || "").trim();
    var displayName = deviceName || id;
    var showDeviceId = Boolean(deviceName && deviceName !== id);
    var reading = latestByDevice.get(id);
    var timestamp = reading ? Number(reading.timestamp) : 0;
    var online = readingIsFresh(reading);
    var status = online ? "Online" : "Offline";
    var statusClass = online ? "online" : "offline";
    var currentFlowRate = reading ? displayFlowRate(reading) : NaN;
    var currentUa = reading && reading.ai8CurrentUa != null
      ? Number(reading.ai8CurrentUa) : NaN;
    var hasFlowRate = Number.isFinite(currentFlowRate);
    var hasCurrentUa = Number.isFinite(currentUa);
    var primaryValue = hasFlowRate
      ? formatNumber(currentFlowRate, 2)
      : hasCurrentUa ? formatNumber(currentUa, 0) : "—";
    var primaryUnit = hasFlowRate
      ? flowUnit(device, reading) : hasCurrentUa ? "µA" : "";
    var primaryLabel = hasFlowRate ? "Flow rate" : "AI8 current";
    var miniChart = !online || hasFlowRate ? deviceMiniChart(online) : "";
    var totalizer = reading ? formatNumber(reading.totalizer, 3) : "—";
    var expiryNotice = simExpiryNoticeMarkup(device);
    var batchData = todayFlowState.batchesByDevice.get(id);
    var batchBreakdown = batchData && batchData.hasVolumeSource
      ? '<section class="device-batches" aria-label="Batch reports">' +
        '<div class="device-batch-heading"><span>Batch report</span><span class="device-batch-count">' +
        batchData.batches.length + (batchData.batches.length === 1 ? " batch" : " batches") +
        "</span></div>" +
        '<div class="device-batch-list" role="list">' +
        batchData.batches.map(function (batch) {
          var dataStatusLabel = batch.status === "active" ? "In progress" :
            batch.status === "complete" ? "Complete" :
              batch.status === "upcoming" ? "Upcoming" :
                batch.status === "incomplete" ? "Incomplete" :
                  batch.status === "unavailable" ? "Unavailable" : "No readings";
          var statusLabel = batch.scheduleStatus === "active" ? "In progress" : dataStatusLabel;
          var detailLabel = batch.scheduleStatus === "active" && dataStatusLabel !== "In progress"
            ? dataStatusLabel + " · in progress" : dataStatusLabel;
          var className = batch.scheduleStatus === "active" ? "active" : batch.status;
          var hasVolume = Number.isFinite(batch.volume);
          var volume = hasVolume
            ? formatNumber(batch.volume, 3) + (batch.unit ? " " + batch.unit : "")
            : "—";
          var accessibleDescription = batch.label + ", " +
            formatBatchTime(batch.start) + " to " + formatBatchTime(batch.end) +
            ", " + formatBatchDate(batch.reportTimestamp) +
            ", " + (hasVolume ? volume : detailLabel) + ", " + detailLabel;
          return '<div class="device-batch-row ' + escapeHtml(className) +
            '" role="listitem" aria-label="' + escapeHtml(accessibleDescription) +
            '" title="' + escapeHtml(accessibleDescription) + '">' +
            '<span class="device-batch-name">' + escapeHtml(batch.label) + '</span>' +
            '<strong class="device-batch-volume">' + escapeHtml(volume) + '</strong>' +
            '<span class="device-batch-date">' +
            escapeHtml(formatBatchDate(batch.reportTimestamp)) + "</span></div>";
        }).join("") + "</div></section>"
      : "";

    return [
      '<article class="device-card">',
      '<div class="device-card-head"><div class="device-card-title">',
      '<strong class="device-name">', escapeHtml(displayName), "</strong>",
      showDeviceId ? '<span class="device-id">' + escapeHtml(id) + "</span>" : "",
      '</div><div class="device-connection-group"><span class="status-pill ', statusClass, '">', status,
      "</span>", deviceConnectionMarkup(reading, online), "</div></div>",
      '<div class="device-subhead"><div class="device-location">⌖ ',
      escapeHtml(device.plant || "Location not set"), "</div>", expiryNotice, "</div>",
      '<div class="device-reading"><div class="device-reading-primary"><span class="reading-label">',
      escapeHtml(primaryLabel), '</span><div class="reading-value">', primaryValue,
      online && primaryUnit ? " <small>" + escapeHtml(primaryUnit) + "</small>" : "",
      "</div></div>", batchBreakdown, miniChart, "</div>",
      '<div class="device-meta"><div><span>Totalizer</span><strong>', totalizer,
      online ? " " + escapeHtml(volumeUnit(reading && reading.volumeUnit)) : "",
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
      "<td>", simExpiryNoticeMarkup(device) || "—", "</td>",
      "<td>", reading ? formatNumber(displayFlowRate(reading), 2) +
        (online ? " " + escapeHtml(flowUnit(device, reading)) : "") : "—", "</td>",
      "<td>", reading && reading.ai8CurrentUa != null
        ? formatNumber(reading.ai8CurrentUa, 0) + (online ? " µA" : "") : "—", "</td>",
      "<td>", reading ? formatNumber(reading.totalizer, 3) +
        (online ? " " + escapeHtml(volumeUnit(reading.volumeUnit)) : "") : "—", "</td>",
      '<td><span class="table-status ', online ? "" : "offline", '">',
      online ? "Online" : "Offline", "</span></td>",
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

      var currentFlowRate = displayFlowRate(reading);
      if (!Number.isFinite(currentFlowRate)) return;

      var samples = trendHistory.get(id) || [];
      samples.push({
        timestamp: timestamp,
        currentFlowRate: currentFlowRate
      });
      if (samples.length > 60) samples.shift();
      trendHistory.set(id, samples);
    });
  }

  function selectedHistoryDevice() {
    return companyDevices().find(function (device) {
      return String(device.deviceId || "") === selectedHistoryDeviceId;
    });
  }

  function historyRange() {
    var to = Date.now();
    return {
      from: to - historyRangeHours * 60 * 60 * 1000,
      to: to
    };
  }

  async function fetchHistoryRecords(deviceId, kind, from, to) {
    var items = [];
    var summary = {
      flowTotal: 0,
      flowCount: 0,
      peakFlowRate: NaN,
      recordedVolume: 0,
      volumeComplete: true,
      volumeUnit: null
    };
    var hasSummary = false;
    var pageFrom = from;
    var pages = 0;
    var maxPages = 125;

    while (pages < maxPages) {
      var path = "/v1/devices/" + encodeURIComponent(deviceId) + "/" + kind +
        "?from=" + encodeURIComponent(String(pageFrom)) + "&to=" + encodeURIComponent(String(to));
      var response = await apiRequest(path);
      if (Array.isArray(response.items)) items = items.concat(response.items);
      if (response.summary) {
        hasSummary = true;
        summary.flowTotal += Number(response.summary.flowTotal) || 0;
        summary.flowCount += Number(response.summary.flowCount) || 0;
        var pagePeak = Number(response.summary.peakFlowRate);
        if (Number.isFinite(pagePeak)) {
          summary.peakFlowRate = Number.isFinite(summary.peakFlowRate)
            ? Math.max(summary.peakFlowRate, pagePeak) : pagePeak;
        }
        summary.volumeComplete = summary.volumeComplete &&
          response.summary.volumeComplete === true;
        var pageVolume = Number(response.summary.recordedVolume);
        if (Number.isFinite(pageVolume)) summary.recordedVolume += pageVolume;
        if (summary.volumeUnit == null && response.summary.volumeUnit != null) {
          summary.volumeUnit = response.summary.volumeUnit;
        }
      }
      pages += 1;
      if (response.nextFrom == null) {
        return {
          items: items,
          summary: hasSummary ? summary : null
        };
      }

      var nextFrom = Number(response.nextFrom);
      if (!Number.isFinite(nextFrom) || nextFrom <= pageFrom || nextFrom > to) {
        throw new Error("The history API returned an invalid pagination cursor.");
      }
      pageFrom = nextFrom;
    }

    throw new Error("This history range exceeds the safe page limit. Select a shorter range.");
  }

  async function loadHistory() {
    if (historyLoading) return;
    var device = selectedHistoryDevice();
    if (!device) {
      historyError = "Select a flowmeter assigned to this company.";
      historyResult = null;
      render();
      return;
    }

    var requestId = ++historyRequestId;
    var range = historyRange();
    var kind = activePage === "reports" ? historyKind : "telemetry";
    historyLoading = true;
    historyError = "";
    historyResult = null;
    render();

    try {
      var history = await fetchHistoryRecords(
        selectedHistoryDeviceId, kind, range.from, range.to);
      if (requestId !== historyRequestId) return;
      historyResult = {
        device: device,
        kind: kind,
        from: range.from,
        to: range.to,
        items: history.items,
        summary: history.summary
      };
    } catch (error) {
      if (requestId !== historyRequestId) return;
      historyError = error.message;
    } finally {
      if (requestId === historyRequestId) {
        historyLoading = false;
        render();
      }
    }
  }

  function historySeries(items) {
    return items.map(function (item) {
      return {
        timestamp: Number(item.timestamp),
        currentFlowRate: displayFlowRate(item)
      };
    }).filter(function (sample) {
      return Number.isFinite(sample.timestamp) &&
        Number.isFinite(sample.currentFlowRate);
    });
  }

  function historyChart(device, items) {
    var samples = historySeries(items);
    if (samples.length < 2) {
      return '<div class="empty-state">Not enough real readings in this range to draw a trend.</div>';
    }

    var stride = Math.max(1, Math.ceil(samples.length / 120));
    var points = samples.filter(function (sample, index) {
      return index % stride === 0 || index === samples.length - 1;
    });
    var values = [];
    points.forEach(function (sample) {
      values.push(sample.currentFlowRate);
    });
    var minimum = Math.min.apply(null, values);
    var maximum = Math.max.apply(null, values);
    var padding = (maximum - minimum) * 0.12 || Math.max(Math.abs(maximum) * 0.12, 1);
    minimum -= padding;
    maximum += padding;

    var width = 720;
    var height = 220;
    var left = 52;
    var right = 12;
    var top = 12;
    var bottom = 32;
    var innerWidth = width - left - right;
    var innerHeight = height - top - bottom;
    var x = function (index) {
      return left + index * (innerWidth / (points.length - 1));
    };
    var y = function (value) {
      return top + innerHeight - ((value - minimum) / (maximum - minimum)) * innerHeight;
    };
    var flowPoints = points.map(function (sample, index) {
      return x(index) + "," + y(sample.currentFlowRate);
    }).join(" ");
    var grid = [0, 1, 2, 3, 4].map(function (index) {
      var value = minimum + (maximum - minimum) * index / 4;
      var lineY = top + innerHeight - innerHeight * index / 4;
      return '<line class="chart-grid" x1="' + left + '" y1="' + lineY +
        '" x2="' + (left + innerWidth) + '" y2="' + lineY + '"/>' +
        '<text class="chart-label" x="3" y="' + (lineY + 3) + '">' +
        escapeHtml(formatNumber(value, 1)) + "</text>";
    }).join("");
    var labels = [points[0], points[points.length - 1]].map(function (sample, index) {
      var label = new Intl.DateTimeFormat("en-IN", {
        day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit"
      }).format(new Date(sample.timestamp));
      return '<text class="chart-label" x="' + (index === 0 ? left : left + innerWidth) +
        '" y="' + (height - 5) + '" text-anchor="' + (index === 0 ? "start" : "end") +
        '">' + escapeHtml(label) + "</text>";
    }).join("");

    return [
      '<svg viewBox="0 0 ', width, " ", height, '" role="img" aria-label="Flow history for ',
      escapeHtml(device.name || device.deviceId), '">', grid,
      '<polyline class="chart-line" points="', flowPoints, '"/>',
      labels, "</svg>"
    ].join("");
  }

  function historyMetrics(device, items, summary) {
    var samples = historySeries(items);
    var average = summary && summary.flowCount > 0
      ? summary.flowTotal / summary.flowCount
      : samples.length ? samples.reduce(function (sum, sample) {
      return sum + sample.currentFlowRate;
    }, 0) / samples.length : NaN;
    var peak = summary && Number.isFinite(summary.peakFlowRate)
      ? summary.peakFlowRate : samples.length ? Math.max.apply(null, samples.map(function (sample) {
      return sample.currentFlowRate;
    })) : NaN;
    var deltasAreComplete = items.length > 0 && items.every(function (item) {
      return item.dataQuality !== "legacy_single_sample" &&
        Number.isFinite(Number(item.totalizerDelta)) &&
        Number(item.totalizerDelta) >= 0;
    });
    var volume = summary
      ? summary.volumeComplete ? summary.recordedVolume : NaN
      : deltasAreComplete ? items.reduce(function (sum, item) {
      return sum + Number(item.totalizerDelta);
    }, 0) : NaN;
    var volumeUnitReading = items.find(function (item) { return item.volumeUnit != null; });
    var volumeUnitLabel = summary && summary.volumeUnit != null
      ? volumeUnit(summary.volumeUnit)
      : volumeUnitReading ? volumeUnit(volumeUnitReading.volumeUnit) : "m³";

    return [
      metricCard("◉", "Average flow rate", formatNumber(average, 2),
        samples.length ? flowUnit(device, items[0]) : "No flow data in this range", "teal"),
      metricCard("⌁", "Peak flow", formatNumber(peak, 2),
        samples.length ? flowUnit(device, items[0]) : "No flow data in this range", "cyan"),
      metricCard("◷", "Readings", formatNumber(items.length, 0),
        "From authorized telemetry history", "blue"),
      metricCard("▣", "Recorded volume", formatNumber(volume, 3),
        Number.isFinite(volume) ? String(volumeUnitLabel) : "Volume deltas unavailable", "purple")
    ].join("");
  }

  function csvValue(value) {
    var text = String(value == null ? "" : value);
    return '"' + text.replace(/"/g, '""') + '"';
  }

  function exportHistoryCsv() {
    if (!historyResult) return;
    var rows = historyResult.kind === "alarms"
      ? [["timestamp", "alarmCode", "alarmValue", "sequence"]].concat(
        historyResult.items.map(function (item) {
          return [formatTime(item.timestamp), item.alarmCode, item.alarmValue, item.sequence];
        }))
      : [["timestamp", "currentFlowRate", "totalizer"]].concat(
        historyResult.items.map(function (item) {
          return [formatTime(item.timestamp), displayFlowRate(item), item.totalizer];
        }));
    var csv = rows.map(function (row) {
      return row.map(csvValue).join(",");
    }).join("\r\n");
    var blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var link = document.createElement("a");
    link.href = url;
    link.download = (historyResult.device.deviceId || "flowmeter") + "-" +
      historyResult.kind + ".csv";
    link.click();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 0);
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
      "<th>Location</th><th>SIM alert</th><th>Current flow</th><th>AI8 current</th><th>Totalizer</th><th>Status</th><th>Last reading</th>",
      "</tr></thead><tbody>", visible.map(deviceTableRow).join(""), "</tbody></table>"
    ].join("");
  }

  function renderDashboard() {
    var focusedSearch = document.activeElement && document.activeElement.id === "device-search";
    var searchPosition = focusedSearch ? document.activeElement.selectionStart : null;
    var list = companyDevices();
    refreshTodayFlow(list);
    var reporting = list.filter(function (device) {
      return readingIsFresh(latestByDevice.get(String(device.deviceId || "")));
    });
    var total = list.length;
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
      '<div class="page-heading"><div class="heading-title"><span class="heading-icon">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="12" width="4" height="9" rx="1"/>' +
      '<rect x="10" y="7" width="4" height="14" rx="1"/><rect x="17" y="3" width="4" height="18" rx="1"/></svg></span>',
      "<div><h1>Dashboard</h1><p>Live monitoring of your flowmeters</p></div></div>",
      '<div class="heading-actions"><span class="refresh-summary">Auto-refresh · ' +
      String(deviceRefreshIntervalMs / 1000) + ' sec</span>',
      '<button class="button small" id="refresh-button" type="button">↻ Refresh</button></div></div>',
      '<section class="stats-grid" aria-label="Live flowmeter summary">', buildStats(list), "</section>",
      '<section class="lower-grid">',
      '<article class="panel chart-panel"><div class="panel-heading"><div class="panel-title">',
      '<span class="heading-icon"><svg viewBox="0 0 24 24" aria-hidden="true">' +
      '<path d="M3 19V5m0 14h18M6 15l4-5 4 3 6-7"/></svg></span>Live Flow Trend · ',
      escapeHtml(trendDevice
        ? flowUnit(trendDevice, latestByDevice.get(String(trendDevice.deviceId || "")))
        : "flow rate"), "</div>",
      '<select class="filter-select" id="trend-device-select" aria-label="Select flowmeter for trend">',
      list.map(function (device) {
        var id = String(device.deviceId || "");
        return '<option value="' + escapeHtml(id) + '"' +
          (id === selectedTrendDeviceId ? " selected" : "") + ">" +
          escapeHtml(device.name || id) + "</option>";
      }).join(""),
      "</select></div>",
      '<div class="legend"><span><i></i>Current flow</span></div>',
      '<div class="chart-wrap">', trendDevice ? liveTrend(trendDevice) :
        '<div class="empty-state">No flowmeters are assigned to your account.</div>', "</div></article>",
      '<article class="panel status-panel"><div class="panel-heading"><div class="panel-title">',
      '<span class="heading-icon"><svg viewBox="0 0 24 24" aria-hidden="true">' +
      '<path d="M4 20V4m0 16h16M7 15l4-4 3 2 5-7"/></svg></span>Flowmeter Status</div></div>',
      '<div class="status-content"><div class="donut">', statusDonutMarkup(reporting.length, total),
      '<span class="donut-label">', String(total), "<small>Total</small></span></div>",
      '<div class="status-legend"><div class="status-row"><i class="status-dot online"></i>Online <b>',
      String(reporting.length), "</b></div><div class=\"status-row\"><i class=\"status-dot offline\"></i>",
      "Offline <b>", String(total - reporting.length), "</b></div></div></div></article>",
      '<article class="panel activity-panel"><div class="panel-heading"><div class="panel-title">',
      '<span class="heading-icon">◷</span>Recent Readings</div></div>',
      '<div class="activity-list">',
      recentReadings.length ? recentReadings.map(function (entry) {
        var reading = entry.reading;
        var timestamp = Number(reading.timestamp);
        var online = readingIsFresh(reading);
        return '<div class="activity-item"><span class="activity-dot ' +
          (online ? "" : "offline") + '"></span><div class="activity-copy"><strong>' +
          escapeHtml(entry.device.name || entry.device.deviceId) +
          (online ? " · Flow updated" : " · Offline") + "</strong><small>" +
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
      '<option value="offline">Offline</option></select>',
      '<div class="view-toggle"><button class="button small ',
      (deviceView === "cards" ? "primary" : ""), '" data-device-view="cards" type="button">▦ Cards</button>',
      '<button class="button small ', (deviceView === "table" ? "primary" : ""),
      '" data-device-view="table" type="button">☷ Table</button></div></div></div>',
      '<div class="panel-body"><div id="device-list"></div></div></section>',
      '<p class="production-note">Last dashboard check: ', escapeHtml(lastRefresh),
      ' · Authorized data refreshes every ', String(deviceRefreshIntervalMs / 1000), ' seconds.</p>'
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

  function pageHeadingMarkup(title, description, icon, actions) {
    return '<div class="page-heading"><div class="heading-title"><span class="heading-icon">' +
      icon + "</span><div><h1>" + escapeHtml(title) + "</h1><p>" +
      escapeHtml(description) + "</p></div></div>" +
      (actions ? '<div class="heading-actions">' + actions + "</div>" : "") + "</div>";
  }

  function historyDeviceOptions() {
    return companyDevices().map(function (device) {
      var id = String(device.deviceId || "");
      return '<option value="' + escapeHtml(id) + '"' +
        (id === selectedHistoryDeviceId ? " selected" : "") + ">" +
        escapeHtml(device.name || id) + "</option>";
    }).join("");
  }

  function historyControlsMarkup() {
    return '<div class="history-controls">' +
      '<label>Flowmeter<select class="filter-select" id="history-device-select" aria-label="Select flowmeter">' +
      historyDeviceOptions() + "</select></label>" +
      '<label>Report type<select class="filter-select" id="history-kind-select">' +
      '<option value="telemetry"' + (historyKind === "telemetry" ? " selected" : "") +
      '>Flow readings</option><option value="alarms"' +
      (historyKind === "alarms" ? " selected" : "") + '>Alarm events</option></select></label>' +
      '<label>Period<select class="filter-select" id="history-range-select">' +
      '<option value="24"' + (historyRangeHours === 24 ? " selected" : "") + '>Last 24 hours</option>' +
      '<option value="168"' + (historyRangeHours === 168 ? " selected" : "") + '>Last 7 days</option>' +
      "</select></label>" +
      '<button class="button primary small" id="load-history-button" type="button"' +
      (historyLoading ? ' disabled aria-busy="true"' : "") + ">" +
      (historyLoading
        ? '<span class="loading-spinner button-spinner" aria-hidden="true"></span>Loading…'
        : "Load report") + "</button>" +
      "</div>";
  }

  function historyResultMarkup() {
    if (historyLoading) {
      return '<div class="empty-state loading-state" role="status" aria-live="polite">' +
        '<span class="loading-spinner" aria-hidden="true"></span>' +
        "<span>Loading authorized history…</span>" +
        "<small>This may take a little while for a full 7-day range.</small></div>";
    }
    if (historyError) {
      return '<div class="empty-state error-state" role="alert">' + escapeHtml(historyError) + "</div>";
    }
    if (!historyResult) {
      return '<div class="empty-state">Choose a flowmeter and period, then load data from the authorized history API.</div>';
    }
    if (historyResult.items.length === 0) {
      return '<div class="empty-state">The API returned no records for this device and period.</div>';
    }
    if (historyResult.kind === "telemetry") {
      var rows = historyResult.items.slice(0, 100).map(function (item) {
        return "<tr><td>" + escapeHtml(formatTime(item.timestamp)) + "</td><td>" +
          escapeHtml(formatNumber(displayFlowRate(item), 2)) + " " +
          escapeHtml(flowUnit(historyResult.device, item)) + "</td><td>" +
          escapeHtml(formatNumber(item.totalizer, 3)) + " " +
          escapeHtml(volumeUnit(item.volumeUnit)) + "</td></tr>";
      }).join("");
      return '<section class="stats-grid history-stats">' +
        historyMetrics(historyResult.device, historyResult.items, historyResult.summary) + "</section>" +
        '<article class="panel"><div class="panel-heading"><div class="panel-title">Flow trend · ' +
        escapeHtml(flowUnit(historyResult.device, historyResult.items[0])) +
        '</div></div>' +
        '<div class="report-chart">' + historyChart(historyResult.device, historyResult.items) + "</div></article>" +
        '<article class="panel wide-panel"><div class="panel-heading"><div class="panel-title">Readings</div>' +
        '<span class="refresh-summary">Showing ' + formatNumber(Math.min(100, historyResult.items.length), 0) +
        " of " + formatNumber(historyResult.items.length, 0) + " records</span></div>" +
        '<div class="table-wrap"><table class="data-table"><thead><tr><th>Timestamp</th><th>Current flow</th>' +
        "<th>Totalizer</th></tr></thead><tbody>" +
        rows + "</tbody></table></div></article>";
    }

    var alarmRows = historyResult.items.slice(0, 100).map(function (item) {
      return "<tr><td>" + escapeHtml(formatTime(item.timestamp)) + "</td><td>" +
        escapeHtml(item.alarmCode || "—") + "</td><td>" +
        escapeHtml(item.alarmValue == null ? "—" : item.alarmValue) + "</td><td>" +
        escapeHtml(item.sequence == null ? "—" : item.sequence) + "</td></tr>";
    }).join("");
    return '<article class="panel wide-panel"><div class="panel-heading"><div class="panel-title">Alarm events</div>' +
      '<span class="refresh-summary">' + formatNumber(historyResult.items.length, 0) + " records</span></div>" +
      '<div class="table-wrap"><table class="data-table"><thead><tr><th>Timestamp</th><th>Alarm code</th>' +
      "<th>Value</th><th>Sequence</th></tr></thead><tbody>" + alarmRows +
      "</tbody></table></div></article>";
  }

  function renderFlowmetersPage() {
    ensureHistoryDevice();
    refreshTodayFlow(companyDevices());
    app.innerHTML = [
      pageHeadingMarkup(
        "Flowmeters",
        "Live readings and connectivity for assigned devices",
        "◉",
        '<a class="button small" href="?display=tv" target="_blank" rel="noopener noreferrer" ' +
          'aria-label="Open TV display in a new tab">▣ TV view</a>'
      ),
      '<section class="panel device-overview"><div class="panel-heading">',
      '<div class="panel-title">Device overview</div><div class="toolbar">',
      '<label class="search-box"><span>⌕</span><input id="device-search" type="search" ' +
        'placeholder="Search flowmeters..." value="' + escapeHtml(deviceSearch) + '"></label>',
      '<select class="filter-select" id="device-status-filter" aria-label="Filter by device status">',
      '<option value="all">All devices</option><option value="online">Online</option>',
      '<option value="offline">Offline</option></select>',
      '<div class="view-toggle"><button class="button small ' +
        (deviceView === "cards" ? "primary" : "") +
        '" data-device-view="cards" type="button">▦ Cards</button>' +
        '<button class="button small ' + (deviceView === "table" ? "primary" : "") +
        '" data-device-view="table" type="button">☷ Table</button></div></div></div>',
      '<div class="panel-body"><div id="device-list"></div></div></section>',
      '<p class="production-note">Live status uses the latest authorized telemetry received within two minutes.</p>',
      tvDisplay ? '<footer class="tv-brand-footer">Aggavant Tech Pvt Ltd</footer>' : ""
    ].join("");
    document.getElementById("device-status-filter").value = deviceStatusFilter;
    renderDeviceList();
  }

  function renderReportsPage() {
    ensureHistoryDevice();
    app.innerHTML = [
      pageHeadingMarkup("Reports", "Generate a report from authorized device history", "▤"),
      '<section class="panel history-panel"><div class="panel-heading"><div class="panel-title">',
      "Report criteria</div>", historyControlsMarkup(),
      '<div class="view-toggle report-actions">',
      '<button class="button small" id="export-history-button" type="button"' +
        (historyResult ? "" : " disabled") + '>Export CSV</button>',
      '<button class="button small" id="print-report-button" type="button"' +
        (historyResult ? "" : " disabled") + '>Print / Save PDF</button></div></div>',
      '<div class="panel-body history-results">', historyResultMarkup(), "</div></section>",
      '<p class="production-note">Exports contain real API records for the selected device and period; no sample values are included.</p>'
    ].join("");
  }

  function firmwareExecutionIsTerminal(execution) {
    var terminalStatuses = ["SUCCEEDED", "FAILED", "TIMED_OUT", "CANCELED", "REJECTED", "REMOVED"];
    return terminalStatuses.indexOf(String(execution.status || "").toUpperCase()) !== -1;
  }

  function firmwareExecutionsAreTerminal(executions) {
    return executions.length > 0 && executions.every(firmwareExecutionIsTerminal);
  }

  function renderFirmwareStatusBadge(status) {
    var normalizedStatus = String(status || "UNKNOWN").toUpperCase();
    var statusClass = "pending";
    if (normalizedStatus === "NA") {
      statusClass = "na";
    } else if (normalizedStatus === "IN_PROGRESS") {
      statusClass = "in-progress";
    } else if (["COMPLETED", "SUCCEEDED"].indexOf(normalizedStatus) !== -1) {
      statusClass = "completed";
    } else if (["FAILED", "TIMED_OUT", "REJECTED"].indexOf(normalizedStatus) !== -1) {
      statusClass = "failed";
    } else if (["CANCELED", "REMOVED"].indexOf(normalizedStatus) !== -1) {
      statusClass = "canceled";
    }
    return '<span class="firmware-status-badge firmware-status-' + statusClass + '">' +
      escapeHtml(normalizedStatus.replace(/_/g, " ")) + "</span>";
  }

  function firmwareJobIsActive() {
    if (!firmwareJobId) return false;
    if (!firmwareJobStatus) return true;

    var status = String(firmwareJobStatus.status || "QUEUED").toUpperCase();
    var terminalJobStatuses = [
      "COMPLETED", "FAILED", "TIMED_OUT", "CANCELED", "REJECTED", "REMOVED", "SUCCEEDED"
    ];
    if (terminalJobStatuses.indexOf(status) !== -1) return false;

    var executions = Array.isArray(firmwareJobStatus.executions)
      ? firmwareJobStatus.executions : [];
    if (executions.length > 0) return !firmwareExecutionsAreTerminal(executions);

    return true;
  }

  function firmwareBatchIsLocked() {
    return Boolean(firmwareBatch &&
      ["running", "paused"].indexOf(firmwareBatch.state) !== -1);
  }

  function persistFirmwareBatch() {
    if (firmwareBatch) {
      sessionStorage.setItem("aggavant_firmware_batch", JSON.stringify(firmwareBatch));
    } else {
      sessionStorage.removeItem("aggavant_firmware_batch");
    }
  }

  function firmwareBatchDevice(deviceId) {
    if (!firmwareBatch || !Array.isArray(firmwareBatch.devices)) return null;
    return firmwareBatch.devices.find(function (item) {
      return String(item.deviceId || "") === String(deviceId || "");
    }) || null;
  }

  function updateFirmwareDeviceManagementLock() {
    var locked = firmwareBatchIsLocked() || firmwareJobIsActive();
    app.setAttribute("aria-busy", locked ? "true" : "false");
    app.querySelectorAll("input, button, select, textarea").forEach(function (control) {
      if (control.classList.contains("firmware-batch-prompt-choice")) return;
      if (locked && !control.disabled) {
        control.disabled = true;
        control.setAttribute("data-firmware-lock-disabled", "true");
      } else if (!locked && control.hasAttribute("data-firmware-lock-disabled")) {
        control.disabled = false;
        control.removeAttribute("data-firmware-lock-disabled");
      }
    });
  }

  function updateFirmwareActionButtons() {
    var uploadButton = document.getElementById("firmware-upload-button");
    var scheduleButton = document.getElementById("firmware-schedule-button");
    var uploadVersionInput = document.getElementById("firmware-version-input");
    var uploadImageInput = document.getElementById("firmware-image-input");
    var catalogSelect = document.getElementById("firmware-catalog-input");
    var uploadFile = uploadImageInput && uploadImageInput.files
      ? uploadImageInput.files[0] : null;
    var hasValidUploadVersion = uploadVersionInput &&
      isValidFirmwareVersion(uploadVersionInput.value);
    var hasValidUploadFile = isValidFirmwareImageFile(uploadFile);
    var selectedFirmware = firmwareCatalog && firmwareCatalog.find(function (firmware) {
      return catalogSelect && firmware.firmwareKey === catalogSelect.value;
    });
    selectedFirmwareDeviceIds = selectedFirmwareDeviceIds.filter(function (deviceId) {
      return adminDevices.some(function (device) {
        return device.state !== "inactive" &&
          String(device.deviceId || "") === deviceId &&
          readingIsFresh(latestByDevice.get(deviceId));
      });
    });
    var hasSelectedTargets = selectedFirmwareDeviceIds.length > 0;
    var jobActive = firmwareJobIsActive();
    var batchLocked = firmwareBatchIsLocked();
    var actionInProgress = firmwareActionInProgress || jobActive || batchLocked;
    var blockedTitle = batchLocked
      ? "Device management is locked while the firmware sequence runs."
      : (jobActive
      ? "Wait for the current firmware job to finish before starting another firmware action."
      : (firmwareActionInProgress ? "A firmware action is already in progress." : ""));

    if (uploadButton) {
      uploadButton.disabled = actionInProgress || !hasValidUploadVersion || !hasValidUploadFile;
      uploadButton.textContent = firmwareActionType === "upload" && firmwareActionInProgress
        ? "Uploading…" : "Upload firmware";
      var uploadTitle = blockedTitle || (!hasValidUploadVersion
        ? "Enter a valid firmware version in X.Y.Z format."
        : (!hasValidUploadFile
          ? "Choose a .bin image between 1 byte and 1,900,000 bytes." : ""));
      if (uploadTitle) uploadButton.title = uploadTitle;
      else uploadButton.removeAttribute("title");
      if (actionInProgress) uploadButton.setAttribute("aria-busy", "true");
      else uploadButton.removeAttribute("aria-busy");
    }

    if (scheduleButton) {
      scheduleButton.disabled = actionInProgress || !selectedFirmware || !hasSelectedTargets;
      scheduleButton.textContent = firmwareActionType === "schedule" && firmwareActionInProgress
        ? "Scheduling…" : (batchLocked ? "Sequence in progress" :
          (jobActive ? "Update in progress" : "Schedule update"));
      scheduleButton.title = blockedTitle || (!selectedFirmware
        ? "Select saved firmware before scheduling an update."
        : (!hasSelectedTargets ? "Select at least one online flowmeter." : ""));
      if (scheduleButton.title) scheduleButton.setAttribute("title", scheduleButton.title);
      else scheduleButton.removeAttribute("title");
      if (actionInProgress) scheduleButton.setAttribute("aria-busy", "true");
      else scheduleButton.removeAttribute("aria-busy");
    }
    app.querySelectorAll(".firmware-target-checkbox").forEach(function (checkbox) {
      var isOnline = readingIsFresh(latestByDevice.get(checkbox.value));
      if (!isOnline) checkbox.checked = false;
      checkbox.disabled = actionInProgress || !isOnline;
      if (!isOnline) {
        checkbox.title = "Offline flowmeters cannot be selected for firmware updates.";
      } else {
        checkbox.removeAttribute("title");
      }
    });
    updateFirmwareDeviceManagementLock();
  }

  function firmwareVersionForDevice(deviceId) {
    var reading = latestByDevice.get(String(deviceId || ""));
    var version = reading && typeof reading.firmwareVersion === "string"
      ? reading.firmwareVersion.trim()
      : "";
    return version || "NA";
  }

  function isValidFirmwareVersion(version) {
    return /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(
      String(version || "").trim());
  }

  function isValidFirmwareImageFile(file) {
    return Boolean(file && typeof file.name === "string" &&
      /\.bin$/i.test(file.name) && file.size >= 1 && file.size <= 1900000);
  }

  function updateFirmwareTargetVersions() {
    document.querySelectorAll("[data-firmware-version-for]").forEach(function (cell) {
      var version = firmwareVersionForDevice(cell.getAttribute("data-firmware-version-for"));
      cell.textContent = version;
      cell.title = version;
    });
  }

  function firmwareTargetStatusMarkup(deviceId) {
    var normalizedDeviceId = String(deviceId || "");
    var batchDevice = firmwareBatchDevice(normalizedDeviceId);
    var executions = firmwareJobStatus && Array.isArray(firmwareJobStatus.executions)
      ? firmwareJobStatus.executions : [];
    var execution = executions.find(function (item) {
      return String(item.deviceId || "") === normalizedDeviceId;
    });
    var status = batchDevice ? batchDevice.status : execution && execution.status;
    if (!status && firmwareJobId && firmwareJobTargetDeviceId === normalizedDeviceId) {
      status = firmwareJobStatus
        ? firmwareJobStatus.status || "QUEUED"
        : "CHECKING";
    }
    var normalizedStatus = String(status || "NA").toUpperCase();
    var statusDetails = batchDevice && batchDevice.statusDetails
      ? batchDevice.statusDetails
      : execution && execution.statusDetails ? execution.statusDetails : null;
    var installPercent = normalizedStatus === "IN_PROGRESS" && statusDetails
      ? statusDetails.installPercent : null;
    var progressMarkup = "";
    if (installPercent !== undefined && installPercent !== null && installPercent !== "") {
      var percent = Number(installPercent);
      if (Number.isFinite(percent)) {
        percent = Math.max(0, Math.min(100, Math.round(percent)));
        progressMarkup = '<div class="firmware-install-progress">' +
          '<progress max="100" value="' + percent +
          '" aria-label="Installation progress for ' + escapeHtml(normalizedDeviceId) +
          '"></progress><span>' + percent + "%</span></div>";
      }
    }
    var refreshErrorMarkup = firmwareStatusError && firmwareJobId &&
      firmwareJobTargetDeviceId === normalizedDeviceId
      ? '<small class="firmware-status-error" role="alert" title="' +
        escapeHtml(firmwareStatusError) + '">Progress refresh failed; retrying.</small>'
      : "";
    return '<div class="firmware-target-status">' +
      (progressMarkup || renderFirmwareStatusBadge(
        normalizedStatus === "PENDING" ? "QUEUED" : normalizedStatus)) +
      refreshErrorMarkup + "</div>";
  }

  function updateFirmwareTargetStatuses() {
    document.querySelectorAll("[data-firmware-status-for]").forEach(function (cell) {
      cell.innerHTML = firmwareTargetStatusMarkup(cell.getAttribute("data-firmware-status-for"));
    });
  }

  function renderFirmwareBatchPrompt() {
    if (!firmwareBatch || firmwareBatch.state !== "paused" || !firmwareBatch.failure) {
      return "";
    }
    var failure = firmwareBatch.failure;
    return '<div class="firmware-batch-backdrop"><section class="firmware-batch-dialog" ' +
      'role="alertdialog" aria-modal="true" aria-labelledby="firmware-batch-prompt-title">' +
      '<h2 id="firmware-batch-prompt-title">Firmware update needs your decision</h2>' +
      '<p>Update for <strong>' + escapeHtml(failure.deviceId) + "</strong> stopped with status " +
      "<strong>" + escapeHtml(failure.status || "FAILED") + "</strong>.</p>" +
      (failure.message
        ? '<p class="firmware-batch-error">' + escapeHtml(failure.message) + "</p>" : "") +
      "<p>Continue with the remaining selected devices, or stop the sequence?</p>" +
      '<div class="firmware-batch-prompt-actions">' +
      '<button class="button primary firmware-batch-prompt-choice" type="button" ' +
      'data-firmware-batch-continue>Continue remaining</button>' +
      '<button class="button firmware-batch-prompt-choice" type="button" ' +
      'data-firmware-batch-stop>Stop sequence</button></div></section></div>';
  }

  function renderFirmwareUpdatePanelsMarkup() {
    var activeFirmwareDevices = adminDevices.filter(function (device) {
      return device.state !== "inactive";
    });
    selectedFirmwareDeviceIds = selectedFirmwareDeviceIds.filter(function (deviceId) {
      return activeFirmwareDevices.some(function (device) {
        return String(device.deviceId || "") === deviceId &&
          readingIsFresh(latestByDevice.get(deviceId));
      });
    });
    var firmwareTargetRows = activeFirmwareDevices.map(function (device) {
      var deviceId = String(device.deviceId || "");
      var deviceName = String(device.name || deviceId);
      var deviceLocation = String(device.plant || "—");
      var firmwareVersion = firmwareVersionForDevice(deviceId);
      var firmwareStatus = firmwareTargetStatusMarkup(deviceId);
      var isSelected = selectedFirmwareDeviceIds.indexOf(deviceId) !== -1;
      var isOnline = readingIsFresh(latestByDevice.get(deviceId));
      return "<tr><td><input type=\"checkbox\" class=\"firmware-target-checkbox\" name=\"deviceIds\" " +
        'value="' + escapeHtml(deviceId) + '" aria-label="Select ' + escapeHtml(deviceName) +
        ' for firmware update"' + (!isOnline
          ? ' disabled title="Offline flowmeters cannot be selected for firmware updates."' : "") +
        (isSelected ? " checked" : "") +
        '></td><td title="' + escapeHtml(deviceName) + '">' + escapeHtml(deviceName) +
        '</td><td title="' + escapeHtml(deviceId) + '">' + escapeHtml(deviceId) +
        '</td><td title="' + escapeHtml(deviceLocation) + '">' + escapeHtml(deviceLocation) +
        '</td><td data-firmware-version-for="' + escapeHtml(deviceId) + '" title="' +
        escapeHtml(firmwareVersion) + '">' + escapeHtml(firmwareVersion) +
        '</td><td data-firmware-status-for="' + escapeHtml(deviceId) + '">' +
        firmwareStatus + "</td></tr>";
    }).join("");

    return [
      '<section class="panel firmware-update-panel firmware-upload-panel">',
      '<div class="panel-heading"><div class="panel-title">Upload firmware</div>',
      '<button id="firmware-upload-button" class="button primary" type="submit" ' +
      'form="firmware-upload-form" disabled>Upload firmware</button></div>',
      '<form id="firmware-upload-form" class="firmware-workflow-section" ' +
      'data-admin-form="firmware-upload" novalidate>',
      '<div class="firmware-upload-fields">',
      '<div class="form-field"><label for="firmware-version-input">Firmware version</label>',
      '<input id="firmware-version-input" name="version" maxlength="64" required placeholder="1.1.1" ' +
      'pattern="(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)"></div>',
      '<div class="form-field"><label for="firmware-image-input">Firmware image (.bin)</label>',
      '<div class="company-logo-file-picker firmware-image-file-picker">',
      '<span class="company-logo-file-button" aria-hidden="true">Choose File</span>',
      '<span id="firmware-image-file-name" class="company-logo-file-name" aria-live="polite">No file chosen</span>',
      '<input id="firmware-image-input" class="company-logo-file-input" name="firmwareImage" type="file" ' +
      'accept=".bin,application/octet-stream" required></div>',
      '<small id="firmware-image-help" class="company-logo-help">Maximum 1,900,000 bytes; use an OTA-compatible partition scheme. Stored as &lt;version&gt;.bin; uploading the same version replaces its image. Schedule it separately from the saved list.</small></div>',
      '<small id="firmware-upload-feedback" class="firmware-upload-feedback" role="status" aria-live="polite"></small>',
      '</div>',
      '</form>',
      '</section>',
      '<section class="panel firmware-update-panel firmware-schedule-panel">',
      '<div class="panel-heading"><div class="panel-title">Schedule firmware update</div></div>',
      '<form class="firmware-workflow-section" data-admin-form="firmware" novalidate>',
      '<div class="firmware-schedule-fields">',
      '<div class="form-field firmware-catalog-field"><label for="firmware-catalog-input">Select firmware</label>',
      '<div class="firmware-schedule-select-row">',
      '<select id="firmware-catalog-input" class="firmware-catalog-select" name="firmwareKey" required>',
      renderFirmwareCatalogOptions(),
      '</select>',
      '<button id="firmware-schedule-button" class="button primary" type="submit" disabled>Schedule update</button>',
      '</div>' +
      (firmwareCatalogError
        ? '<small id="firmware-catalog-help" class="error-state" role="alert">' +
          escapeHtml(firmwareCatalogError) + '</small>'
        : '<small id="firmware-catalog-help" class="company-logo-help">Upload a new image first, then select its saved version here.</small>') +
      '</div>',
      '<div class="form-field"><div class="firmware-target-heading"><span class="firmware-target-label">Target flowmeters</span></div>',
      '<div class="firmware-target-list" role="group" aria-label="Select target flowmeters">',
      '<table class="firmware-target-table"><thead><tr><th scope="col">Select</th>',
      '<th scope="col">Name</th><th scope="col">Device ID</th><th scope="col">Location</th>',
      '<th scope="col">Firmware Version</th>',
      '<th scope="col">Status</th></tr></thead><tbody>',
      (firmwareTargetRows || '<tr><td colspan="6">No active flowmeters available</td></tr>'),
      '</tbody></table></div></div>',
      '</div>',
      '</form>',
      "</section>"
    ].join("");
  }

  function firmwareCatalogOptionLabel(firmware) {
    return String(firmware.version || "Unknown version");
  }

  function firmwareUploadHelpText(version) {
    var fileVersion = String(version || "").trim() || "<version>";
    return "Maximum 1,900,000 bytes; use an OTA-compatible partition scheme. Stored as " +
      fileVersion + ".bin; uploading the same version replaces its image. Uploading only saves it; schedule it afterward.";
  }

  function renderFirmwareCatalogOptions() {
    if (firmwareCatalog === null) {
      return '<option value="" disabled>Loading saved firmware…</option>';
    }
    if (firmwareCatalogError) {
      return '<option value="" disabled>Saved firmware unavailable</option>';
    }
    if (firmwareCatalog.length === 0) {
      return '<option value="" disabled>No saved firmware yet</option>';
    }
    return '<option value="" selected disabled>Select firmware version</option>' +
      firmwareCatalog.map(function (firmware) {
        return '<option value="' + escapeHtml(firmware.firmwareKey) + '">' +
          escapeHtml(firmwareCatalogOptionLabel(firmware)) + "</option>";
      }).join("");
  }

  function renderOrganizationsPage() {
    var companyId = companySelect.value;
    var selectedCompanyOption = companySelect.options[companySelect.selectedIndex];
    var selectedCompanyName = companyId && selectedCompanyOption
      ? selectedCompanyOption.textContent : "No organization selected";
    app.innerHTML = [
      pageHeadingMarkup("Organization Management", "Create organizations and manage their branding", "▣"),
      adminError ? '<p class="empty-state error-state" role="alert">' + escapeHtml(adminError) + "</p>" : "",
      '<section class="organization-page-grid">',
      '<form class="panel form-panel organization-create-form" data-admin-form="company"><h3>Add organization</h3>',
      '<div class="form-field"><label for="company-id-input">Organization ID</label>',
      '<input id="company-id-input" name="companyId" maxlength="80" required pattern="[A-Za-z0-9][A-Za-z0-9_\\x2d]*"></div>',
      '<div class="form-field"><label for="company-name-input">Organization name</label>',
      '<input id="company-name-input" name="companyName" maxlength="120" required></div>',
      '<button class="button primary" type="submit">Add organization</button></form>',
      '<form class="panel form-panel company-logo-form" data-admin-form="company-logo">',
      '<h3>Company logo</h3>',
      '<p class="company-logo-help">Upload a logo for ' + escapeHtml(selectedCompanyName) +
      '. It appears in the header for this organization’s users.</p>',
      '<div class="form-field"><label for="company-logo-input">Logo image</label>',
      '<div class="company-logo-file-picker"><span class="company-logo-file-button" aria-hidden="true">Choose File</span>',
      '<span id="company-logo-file-name" class="company-logo-file-name" aria-live="polite">No file chosen</span>',
      '<input id="company-logo-input" class="company-logo-file-input" name="companyLogo" type="file" ' +
      'accept="image/png,image/jpeg,image/webp" required></div></div>',
      '<small class="company-logo-help">PNG, JPEG, or WebP · maximum 2 MB</small>',
      '<button class="button primary" type="submit"' + (companyId ? "" : " disabled") +
      '>Upload logo</button></form></section>',
      '<p class="production-note">Choose the organization from the selector in the top bar before uploading its logo.</p>'
    ].join("");
  }

  function renderAdminDevicesPage() {
    app.classList.remove("firmware-page-active");
    var companyId = companySelect.value;
    var rows = adminDevices.map(function (device) {
      var inactive = device.state === "inactive";
      var storeInDynamo = device.storeInDynamo !== false;
      var storeInS3 = device.storeInS3 !== false;
      return "<tr><td><strong>" + escapeHtml(device.deviceId) + "</strong></td><td>" +
        escapeHtml(device.name || "—") + "</td><td>" + escapeHtml(device.plant || "—") +
        "</td><td>" + escapeHtml(device.model || "—") + "</td><td>" +
        escapeHtml(device.simPhoneNumber || "—") + "</td><td>" +
        escapeHtml(device.simExpiryDate || "—") + simExpiryIndicatorMarkup(device) + "</td><td>" +
        escapeHtml(inactive ? "Inactive" : "Active") + "</td><td>" +
        '<button type="button" class="storage-switch" role="switch" aria-checked="' +
        storeInDynamo + '" aria-label="' + (storeInDynamo ? "Disable" : "Enable") +
        ' DynamoDB storage for ' + escapeHtml(device.deviceId) + '" data-storage-toggle="storeInDynamo" ' +
        'data-device-id="' + escapeHtml(device.deviceId) + '"' +
        (storeInS3 ? ' disabled title="Turn off S3 archival before disabling DynamoDB storage."' : "") +
        "><span></span></button></td><td>" +
        '<button type="button" class="storage-switch" role="switch" aria-checked="' +
        storeInS3 + '" aria-label="' + (storeInS3 ? "Disable" : "Enable") +
        ' S3 archival for ' + escapeHtml(device.deviceId) + '" data-storage-toggle="storeInS3" ' +
        'data-device-id="' + escapeHtml(device.deviceId) + '"' +
        (!storeInDynamo ? ' disabled title="Enable DynamoDB storage before S3 archival."' : "") +
        "><span></span></button></td><td><div class=\"table-actions\">" +
        '<button type="button" class="button small" data-edit-device="' +
        escapeHtml(device.deviceId) + '">Edit</button><button type="button" class="button small" ' +
        'data-device-state="' + (inactive ? "active" : "inactive") + '" data-device-id="' +
        escapeHtml(device.deviceId) + '">' + (inactive ? "Reactivate" : "Deactivate") +
        '</button><button type="button" class="button small" data-open-parameter-dialog="' +
        escapeHtml(device.deviceId) + '"' +
        (inactive ? ' disabled title="Reactivate this flowmeter before changing parameters."' : "") +
        ">Change parameters</button></div></td></tr>";
    }).join("");
    var editing = adminDevices.find(function (device) {
      return device.deviceId === editingDeviceId;
    });
    var deviceFormOpen = Boolean(editing || addingDevice);
    var deviceFormValues = editing || (addingDevice && deviceFormDraft) || {};
    var editingBatchPreferences = batchPreferencesForDevice(editing);
    var deviceBatchStartTime = deviceFormValues.batchStartTime || editingBatchPreferences.startTime;
    var deviceBatchCount = Number(deviceFormValues.batchCount) || editingBatchPreferences.count;
    var deviceFormMarkup = deviceFormOpen ? [
      '<div class="device-edit-dialog-backdrop" role="presentation">',
      '<div class="device-edit-dialog" role="dialog" aria-modal="true" ' +
      'aria-labelledby="device-form-dialog-title">',
      '<button type="button" class="parameter-dialog-close" data-close-device-edit ' +
      'aria-label="Close flowmeter form"><svg viewBox="0 0 16 16" aria-hidden="true">' +
      '<path d="m4 4 8 8m0-8-8 8"></path></svg></button>',
      adminError ? '<p class="empty-state error-state" role="alert">' +
        escapeHtml(adminError) + "</p>" : "",
      '<form class="panel form-panel" data-admin-form="device"><h3 id="device-form-dialog-title">' +
      (editing ? "Edit flowmeter" : "Add flowmeter") + "</h3>",
      '<div class="form-field"><label for="device-id-input">Device ID</label><input id="device-id-input" ' +
      'name="deviceId" maxlength="80" required pattern="[A-Za-z0-9][A-Za-z0-9_\\x2d]*" value="' +
      escapeHtml(deviceFormValues.deviceId || "") + '"' + (editing ? " disabled" : "") + "></div>",
      '<div class="form-field"><label for="device-name-input">Name</label><input id="device-name-input" ' +
      'name="name" maxlength="120" value="' + escapeHtml(deviceFormValues.name || "") + '"></div>',
      '<div class="form-field"><label for="device-plant-input">Plant / location</label><input id="device-plant-input" ' +
      'name="plant" maxlength="120" value="' + escapeHtml(deviceFormValues.plant || "") + '"></div>',
      '<div class="form-field"><label for="device-model-input">Model</label><input id="device-model-input" ' +
      'name="model" maxlength="80" value="' + escapeHtml(deviceFormValues.model || "") + '"></div>',
      '<div class="form-field"><label for="device-sim-phone-input">SIM phone number</label><input id="device-sim-phone-input" ' +
      'name="simPhoneNumber" type="tel" maxlength="32" autocomplete="off" ' +
      'pattern="\\+?[0-9][0-9 ()-]{4,30}" title="Enter an international phone number with 6-15 digits." value="' +
      escapeHtml(deviceFormValues.simPhoneNumber || "") + '"></div>',
      '<div class="form-field"><label for="device-sim-expiry-input">SIM expiry date</label><input id="device-sim-expiry-input" ' +
      'name="simExpiryDate" type="date" value="' +
      escapeHtml(deviceFormValues.simExpiryDate || "") + '"></div>',
      '<div class="form-field"><label for="device-batch-start">Operating day starts</label>',
      '<input id="device-batch-start" name="batchStartTime" type="time" required value="' +
      escapeHtml(deviceBatchStartTime) + '">',
      '<small>Batch boundaries use the organization time zone.</small></div>',
      '<div class="form-field"><label for="device-batch-count">Batches per operating day</label>',
      '<select id="device-batch-count" name="batchCount">' +
      [1, 2, 3, 4].map(function (count) {
        return '<option value="' + count + '"' +
          (deviceBatchCount === count ? " selected" : "") +
          ">" + count + (count === 1 ? " batch" : " batches") + "</option>";
      }).join("") + "</select>",
      '<small>This flowmeter’s operating day is divided evenly into these batches.</small></div>',
      '<div class="view-toggle"><button class="button primary" type="submit">' +
      (editing ? "Save changes" : "Add flowmeter") + "</button>" +
      '<button class="button" type="button" data-cancel-device>Cancel</button>' +
      "</div></form></div></div>"
    ].join("") : "";
    app.innerHTML = [
      pageHeadingMarkup("Device Management", "Provision flowmeters and manage their registry status", "◷",
        '<button type="button" class="button primary" data-add-device>Add Flowmeter</button>'),
      adminError && !deviceFormOpen
        ? '<p class="empty-state error-state" role="alert">' + escapeHtml(adminError) + "</p>" : "",
      '<section class="device-management-form">',
      deviceFormMarkup,
      "</section>",
      '<section class="panel wide-panel"><div class="panel-heading"><div class="panel-title">Flowmeters · ' +
      escapeHtml(companySelect.options[companySelect.selectedIndex]
        ? companySelect.options[companySelect.selectedIndex].text : companyId || "No organization") +
      '</div><span class="refresh-summary">' + (adminLoading ? "Loading…" : adminDevices.length + " records") +
      '</span></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Device ID</th>' +
      "<th>Name</th><th>Location</th><th>Model</th><th>SIM phone</th><th>SIM expiry / alert</th>" +
      "<th>State</th><th>DynamoDB</th>" +
      '<th>S3 archive</th><th class="actions-column-heading">Actions</th></tr></thead><tbody>' +
      (rows || '<tr><td colspan="10">No flowmeters are registered for this organization.</td></tr>') +
      "</tbody></table></div></section>",
      '<p class="production-note">Batch start time and batch count are configured independently for each flowmeter; all batch boundaries use the organization time zone. SIM expiry reminders appear beside the affected device starting 7 days before expiry and continue after expiry. They are shown in the dashboard only; no email is sent. These controls apply to future periodic summary telemetry; alarm records keep their existing DynamoDB handling. Storage is enabled by default for new and existing flowmeters. A setting change is sent to the device and applies when it receives the update; if it is offline, the retained setting is applied after reconnecting. DynamoDB summaries expire after about 90 days. When S3 is enabled, the existing Firehose pipeline archives summaries to S3 after its normal buffer interval (up to about 15 minutes), not after 90 days. S3 requires DynamoDB storage. Adding a flowmeter creates a registry record only; provision its AWS IoT Thing and unique certificate separately.</p>',
      renderParameterDialog()
    ].join("");
    updateFirmwareDeviceManagementLock();
  }

  function renderFirmwareUpdatePage() {
    app.classList.add("firmware-page-active");
    app.innerHTML = [
      pageHeadingMarkup(
        "Firmware Update",
        "Upload firmware and schedule updates for online flowmeters",
        "↻"),
      adminError ? '<p class="empty-state error-state" role="alert">' +
        escapeHtml(adminError) + "</p>" : "",
      renderFirmwareUpdatePanelsMarkup(),
      '<p class="production-note">OTA requires each flowmeter to be online over SIM/GPRS or previously provisioned Wi-Fi. Selected flowmeters are updated one at a time; device-management actions stay locked while an update sequence is running.</p>',
      renderFirmwareBatchPrompt()
    ].join("");
    updateFirmwareActionButtons();
  }

  function renderAuthorizedDeviceManagementPage() {
    var rows = companyDevices().map(function (device) {
      var deviceId = String(device.deviceId || "");
      var inactive = device.state === "inactive";
      return "<tr><td><strong>" + escapeHtml(deviceId) + "</strong></td><td>" +
        escapeHtml(device.name || "—") + "</td><td>" + escapeHtml(device.plant || "—") +
        "</td><td>" + escapeHtml(device.model || "—") + "</td><td>" +
        escapeHtml(inactive ? "Inactive" : readingIsFresh(latestByDevice.get(deviceId)) ? "Online" : "Offline") +
        '</td><td><button type="button" class="button small" data-open-parameter-dialog="' +
        escapeHtml(deviceId) + '"' +
        (inactive ? ' disabled title="Reactivate this flowmeter before changing parameters."' : "") +
        ">Change parameters</button></td></tr>";
    }).join("");
    app.innerHTML = [
      pageHeadingMarkup("Device Management", "View authorized flowmeters and change their parameters", "◷"),
      '<section class="panel wide-panel"><div class="panel-heading"><div class="panel-title">Authorized flowmeters</div>',
      '<span class="refresh-summary">' + companyDevices().length + " devices</span></div>",
      '<div class="table-wrap"><table class="data-table"><thead><tr><th>Device ID</th><th>Name</th>',
      "<th>Location</th><th>Model</th><th>Status</th><th>Actions</th></tr></thead><tbody>",
      (rows || '<tr><td colspan="6">No flowmeters are assigned to your account.</td></tr>'),
      "</tbody></table></div></section>",
      '<p class="production-note">Device administration is restricted to SuperAdmins. Parameter access follows your existing device permissions.</p>',
      renderParameterDialog()
    ].join("");
  }

  function renderAdminUsersPage() {
    var userDraft = addingUser ? userCreateDraft : null;
    var selectedRole = isSuperAdmin && userDraft && userDraft.role === "Dealer"
      ? "Dealer" : "EndUser";
    var allDevices = !userDraft || userDraft.allDevices !== false;
    var selectedDeviceIds = new Set(userDraft ? userDraft.assignedDeviceIds : []);
    var options = adminDevices.filter(function (device) {
      return device.state !== "inactive";
    }).map(function (device) {
      return '<option value="' + escapeHtml(device.deviceId) + '"' +
        (selectedDeviceIds.has(String(device.deviceId)) ? " selected" : "") + ">" +
        escapeHtml(device.name || device.deviceId) + " · " + escapeHtml(device.deviceId) + "</option>";
    }).join("");
    var rows = adminUsers.map(function (user, index) {
      var isDealerMembership = user.role === "Dealer";
      var isCognitoSuperAdmin = user.cognitoRole === "SuperAdmin";
      var assigned = !isDealerMembership && Array.isArray(user.assignedDeviceIds)
        ? user.assignedDeviceIds.join(", ")
        : "*";
      var formId = "admin-user-form-" + index;
      var preferredUsername = user.preferredUsername || "";
      var preferredUsernameMarkup = isSuperAdmin
        ? '<div class="preferred-username-cell"><div class="preferred-username-display"><span>' +
          escapeHtml(preferredUsername || "Preferred username not set") +
          '</span><button class="preferred-username-pencil" type="button" data-edit-preferred-username ' +
          'aria-label="Edit preferred username" title="Edit preferred username">&#9998;</button></div>' +
          '<div class="preferred-username-editor" hidden><input class="preferred-username-input" form="' +
          formId + '" name="preferredUsername" aria-label="Preferred username" maxlength="128" value="' +
          escapeHtml(preferredUsername) + '" placeholder="Preferred username" disabled>' +
          '<button class="preferred-username-cancel" type="button" data-cancel-preferred-username ' +
          'aria-label="Cancel preferred username edit">×</button></div></div>'
        : '<span>' + escapeHtml(preferredUsername || "Preferred username not set") + "</span>";
      var roleControl = isSuperAdmin
        ? '<select class="user-role-select" form="' + formId + '" data-user-role name="role" ' +
          'aria-label="User role"' +
          (isCognitoSuperAdmin
            ? ' disabled aria-disabled="true" title="Cognito SuperAdmin role cannot be changed"'
            : "") + ">" +
          (isCognitoSuperAdmin
            ? '<option value="SuperAdmin" selected>Super admin</option>'
            : '<option value="Dealer"' + (user.role === "Dealer" ? " selected" : "") + '>Dealer</option>' +
              '<option value="EndUser"' + (user.role !== "Dealer" ? " selected" : "") + '>End user</option>') +
          "</select>"
        : '<span class="user-role-label">End user</span>';
      return '<tr><td>' + preferredUsernameMarkup + '</td><td>' +
        escapeHtml(user.email || "—") + '</td><td>' + roleControl + '</td><td>' +
        '<select class="user-status-select" form="' + formId + '" name="state" aria-label="User status"' +
        (isCognitoSuperAdmin
          ? ' disabled aria-disabled="true" title="Cognito SuperAdmin status cannot be changed"'
          : "") + "><option value=\"active\"" +
        (user.state !== "inactive" ? " selected" : "") + '>Active</option><option value="inactive"' +
        (user.state === "inactive" ? " selected" : "") + '>Inactive</option></select></td><td>' +
        '<span class="user-assignment-label" data-user-assignment-all' +
        (isDealerMembership ? "" : " hidden") + '>All company flowmeters</span>' +
        '<input class="user-assignment-input" id="user-assignment-' + index + '" form="' + formId +
        '" name="assignedDeviceIds" aria-label="Assigned device IDs" value="' +
        escapeHtml(assigned) + '" placeholder="* for all or comma-separated IDs"' +
        (isDealerMembership ? " hidden disabled" : "") + '>' +
        '</td><td><form id="' + formId + '" class="inline-user-form" data-user-form="' +
        escapeHtml(user.userId) + '"><input type="hidden" name="companyId" value="' +
        escapeHtml(companySelect.value) + '"><button class="button small" type="submit">Save</button>' +
        '</form></td></tr>';
    }).join("");
    var roleField = isSuperAdmin
      ? '<div class="form-field"><label for="user-role-input">Role</label><select id="user-role-input" name="role">' +
        '<option value="Dealer"' + (selectedRole === "Dealer" ? " selected" : "") +
        '>Dealer</option><option value="EndUser"' + (selectedRole === "EndUser" ? " selected" : "") +
        '>End user</option></select></div>'
      : '<div class="form-field"><label>Role</label><p>End user (Dealer-managed)</p></div>';
    var description = isSuperAdmin
      ? "Create accounts and maintain company and device access"
      : "Create EndUsers and manage access within your company";
    var userCreateDialogMarkup = addingUser ? [
      '<div class="user-create-dialog-backdrop" role="presentation">',
      '<div class="user-create-dialog" role="dialog" aria-modal="true" ' +
      'aria-labelledby="user-create-dialog-title">',
      '<button type="button" class="parameter-dialog-close" data-close-user-create ' +
      'aria-label="Close Add User dialog"><svg viewBox="0 0 16 16" aria-hidden="true">' +
      '<path d="m4 4 8 8m0-8-8 8"></path></svg></button>',
      adminError ? '<p class="empty-state error-state" role="alert">' +
        escapeHtml(adminError) + "</p>" : "",
      '<form class="panel form-panel admin-user-create" data-admin-form="user">' +
      '<h3 id="user-create-dialog-title">Add user</h3>',
      '<div class="form-field"><label for="user-name-input">Full name / Preferred username</label><input id="user-name-input" ' +
      'name="displayName" maxlength="120" required value="' +
      escapeHtml(userDraft && userDraft.displayName || "") + '"></div>',
      '<div class="form-field"><label for="user-email-input">Email address</label><input id="user-email-input" ' +
      'name="email" type="email" maxlength="254" required value="' +
      escapeHtml(userDraft && userDraft.email || "") + '"></div>',
      roleField,
      '<div id="user-device-assignment"' + (selectedRole === "Dealer" ? " hidden" : "") + '>',
      '<label class="assignment-all"><input id="user-all-devices" type="checkbox"' +
      (allDevices ? " checked" : "") + '> Access all flowmeters in this organization</label>',
      '<div class="form-field"><label for="user-assigned-devices">Or select assigned flowmeters</label>',
      '<select id="user-assigned-devices" name="assignedDeviceIds" multiple size="4"' +
      (allDevices ? " disabled" : "") + '>' +
      (options || '<option disabled>No active flowmeters</option>') + '</select></div>',
      '</div>',
      '<div class="view-toggle"><button class="button primary" type="submit">Create user and send invitation</button>' +
      '<button class="button" type="button" data-cancel-user-create>Cancel</button></div></form></div></div>'
    ].join("") : "";
    app.innerHTML = [
      pageHeadingMarkup("User Management", description, "♙",
        '<button type="button" class="button primary" data-add-user' +
        (companySelect.value && canManageCompanyUsers() ? "" : " disabled") + '>Add User</button>'),
      adminError && !addingUser
        ? '<p class="empty-state error-state" role="alert">' + escapeHtml(adminError) + "</p>" : "",
      userCreateDialogMarkup,
      '<section class="panel wide-panel"><div class="panel-heading"><div class="panel-title">Users · ' +
      escapeHtml(companySelect.options[companySelect.selectedIndex]
        ? companySelect.options[companySelect.selectedIndex].text : companySelect.value || "No organization") +
      '</div><div class="user-list-actions"><span class="refresh-summary">' +
      (adminLoading ? "Loading…" : adminUsers.length + " users") +
      '</span><button class="button small" type="button" data-refresh-admin-users' +
      (adminLoading ? " disabled" : "") + '>↻ Refresh</button></div></div>' +
      '<div class="table-wrap"><table class="data-table user-management-table"><thead><tr>' +
      "<th>User Name</th><th>Email Address</th><th>Role</th><th>Status</th>" +
      "<th>Assignments</th><th>Actions</th></tr></thead><tbody>" +
      (rows || '<tr><td colspan="6">' +
        (isSuperAdmin ? "No users are assigned to this organization." : "No EndUsers are assigned to this organization.") +
        "</td></tr>") +
      "</tbody></table></div></section>",
      '<p class="production-note">New Cognito users receive an invitation email. Deactivation blocks access to this company; sign-in is disabled only when the user has no other active company memberships.</p>'
    ].join("");
  }

  function renderSettingsPage() {
    app.innerHTML = [
      pageHeadingMarkup("Organization Settings", "Manage organization-wide display preferences", "⚙"),
      settingsError ? '<p class="empty-state error-state" role="alert">' + escapeHtml(settingsError) + "</p>" : "",
      settingsNotice ? '<p class="settings-notice" role="status">' + escapeHtml(settingsNotice) + "</p>" : "",
      '<section class="panel settings-form"><form data-admin-form="preferences"><h3>Display preferences</h3>',
      '<div class="form-field"><label for="organization-timezone">Time zone</label>',
      '<input id="organization-timezone" name="timezone" maxlength="64" required value="' +
      escapeHtml(organizationPreferences.timezone) + '" placeholder="Asia/Kolkata">',
      '<small>Use an IANA time zone such as Asia/Kolkata or America/Chicago.</small></div>',
      '<div class="form-field"><label for="organization-locale">Date and number locale</label>',
      '<select id="organization-locale" name="dateLocale"><option value="en-IN"' +
      (organizationPreferences.dateLocale === "en-IN" ? " selected" : "") +
      '>India (en-IN)</option><option value="en-US"' +
      (organizationPreferences.dateLocale === "en-US" ? " selected" : "") +
      '>United States (en-US)</option></select></div>',
      '<button class="button primary" type="submit"' + (settingsLoading ? " disabled" : "") +
      '>Save organization preferences</button></form></section>',
      '<p class="production-note">The organization time zone controls timestamps and batch boundaries. Configure each flowmeter’s operating day start and batch count in Device Management.</p>'
    ].join("");
  }

  function showToast(message) {
    var toast = document.getElementById("toast");
    toast.textContent = message;
    toast.classList.add("visible");
    window.setTimeout(function () { toast.classList.remove("visible"); }, 2800);
  }

  async function refreshFirmwareJobStatus(jobId) {
    if (!jobId || firmwareJobId !== jobId) return;
    try {
      firmwareJobStatus = await apiRequest(
        "/v1/admin/firmware/jobs/" + encodeURIComponent(jobId));
      firmwareStatusError = "";
      var isBatchJob = firmwareBatch && firmwareBatch.state === "running" &&
        firmwareBatch.currentJobId === jobId;
      if (isBatchJob) {
        var batchDevice = firmwareBatchDevice(firmwareBatch.currentDeviceId);
        var execution = firmwareJobStatus.executions && firmwareJobStatus.executions.find(function (item) {
          return String(item.deviceId || "") === firmwareBatch.currentDeviceId;
        });
        if (batchDevice) {
          batchDevice.status = execution && execution.status
            ? execution.status : firmwareJobStatus.status || batchDevice.status;
          batchDevice.statusDetails = execution && execution.statusDetails
            ? execution.statusDetails : {};
          persistFirmwareBatch();
        }
      }
      updateFirmwareTargetStatuses();
      updateFirmwareActionButtons();
      if (!firmwareJobIsActive()) {
        if (isBatchJob) finishFirmwareBatchJob(jobId);
        return;
      }
      if (firmwareJobIsActive()) {
        firmwarePollTimer = window.setTimeout(function () {
          refreshFirmwareJobStatus(jobId);
        }, 5000);
      }
    } catch (error) {
      firmwareStatusError = "Could not refresh firmware job status: " + error.message;
      updateFirmwareTargetStatuses();
      firmwarePollTimer = window.setTimeout(function () {
        refreshFirmwareJobStatus(jobId);
      }, 10000);
    }
  }

  function clearCurrentFirmwareJob() {
    firmwareJobId = "";
    firmwareJobTargetDeviceId = "";
    firmwareJobStatus = null;
    firmwareStatusError = "";
    sessionStorage.removeItem("aggavant_firmware_job_id");
    sessionStorage.removeItem("aggavant_firmware_job_target_device_id");
  }

  function finishFirmwareBatchJob(jobId) {
    if (!firmwareBatch || firmwareBatch.state !== "running" ||
        firmwareBatch.currentJobId !== jobId) return;
    var deviceId = firmwareBatch.currentDeviceId;
    var batchDevice = firmwareBatchDevice(deviceId);
    var executions = firmwareJobStatus && Array.isArray(firmwareJobStatus.executions)
      ? firmwareJobStatus.executions : [];
    var execution = executions.find(function (item) {
      return String(item.deviceId || "") === deviceId;
    });
    if (!batchDevice) {
      firmwareBatch.state = "paused";
      firmwareBatch.failure = {
        deviceId: deviceId,
        status: "UNKNOWN",
        message: "The completed job could not be matched to its selected device."
      };
    } else {
      batchDevice.status = execution && execution.status
        ? execution.status : firmwareJobStatus.status || "UNKNOWN";
      batchDevice.statusDetails = execution && execution.statusDetails
        ? execution.statusDetails : {};
      if (batchDevice.status === "SUCCEEDED") {
        firmwareBatch.failure = null;
      } else {
        firmwareBatch.state = "paused";
        firmwareBatch.failure = {
          deviceId: deviceId,
          status: batchDevice.status,
          message: execution && execution.statusDetails
            ? execution.statusDetails.statusMessage || "" : ""
        };
      }
    }

    firmwareBatch.currentDeviceId = "";
    firmwareBatch.currentJobId = "";
    clearCurrentFirmwareJob();
    if (firmwareBatch.state === "running") {
      var hasPendingDevices = firmwareBatch.devices.some(function (item) {
        return item.status === "PENDING";
      });
      if (!hasPendingDevices) {
        firmwareBatch.state = firmwareBatch.devices.every(function (item) {
          return item.status === "SUCCEEDED";
        }) ? "completed" : "completed_with_failures";
        persistFirmwareBatch();
        updateFirmwareTargetStatuses();
        updateFirmwareActionButtons();
        showToast(firmwareBatch.state === "completed"
          ? "Firmware sequence completed." : "Firmware sequence completed with failures.");
        return;
      }
    }

    persistFirmwareBatch();
    updateFirmwareTargetStatuses();
    updateFirmwareActionButtons();
    if (firmwareBatch.state === "paused") {
      if (activePage === "firmware") renderFirmwareUpdatePage();
      return;
    }
    startNextFirmwareBatchJob();
  }

  async function startNextFirmwareBatchJob() {
    if (!firmwareBatch || firmwareBatch.state !== "running" ||
        firmwareBatch.currentJobId || firmwareActionInProgress) return;
    var nextDevice = firmwareBatch.devices.find(function (item) {
      return item.status === "PENDING";
    });
    if (!nextDevice) {
      firmwareBatch.state = firmwareBatch.devices.every(function (item) {
        return item.status === "SUCCEEDED";
      }) ? "completed" : "completed_with_failures";
      persistFirmwareBatch();
      updateFirmwareActionButtons();
      showToast(firmwareBatch.state === "completed"
        ? "Firmware sequence completed." : "Firmware sequence completed with failures.");
      return;
    }

    firmwareBatch.currentDeviceId = nextDevice.deviceId;
    nextDevice.status = "QUEUED";
    nextDevice.statusDetails = {};
    persistFirmwareBatch();
    firmwareActionInProgress = true;
    firmwareActionType = "schedule";
    updateFirmwareTargetStatuses();
    updateFirmwareActionButtons();

    try {
      var firmwareJob = await apiRequest("/v1/admin/firmware/jobs", "POST", {
        companyId: firmwareBatch.companyId,
        version: firmwareBatch.firmware.version,
        firmwareKey: firmwareBatch.firmware.firmwareKey,
        sha256: firmwareBatch.firmware.sha256,
        deviceIds: [nextDevice.deviceId]
      });
      if (!firmwareJob.jobId) {
        throw new Error("The service did not return a firmware job ID for " +
          nextDevice.deviceId + ".");
      }
      if (firmwarePollTimer) window.clearTimeout(firmwarePollTimer);
      firmwareJobId = firmwareJob.jobId;
      firmwareJobTargetDeviceId = nextDevice.deviceId;
      firmwareBatch.currentJobId = firmwareJob.jobId;
      nextDevice.jobId = firmwareJob.jobId;
      nextDevice.status = firmwareJob.status || "QUEUED";
      firmwareJobStatus = {
        jobId: firmwareJob.jobId,
        status: firmwareJob.status || "QUEUED",
        executions: []
      };
      sessionStorage.setItem("aggavant_firmware_job_id", firmwareJobId);
      sessionStorage.setItem("aggavant_firmware_job_target_device_id", firmwareJobTargetDeviceId);
      persistFirmwareBatch();
      updateFirmwareTargetStatuses();
      refreshFirmwareJobStatus(firmwareJobId);
    } catch (error) {
      nextDevice.status = "FAILED";
      nextDevice.error = error.message;
      firmwareBatch.state = "paused";
      firmwareBatch.failure = {
        deviceId: nextDevice.deviceId,
        status: "FAILED",
        message: error.message
      };
      firmwareBatch.currentDeviceId = "";
      firmwareBatch.currentJobId = "";
      clearCurrentFirmwareJob();
      persistFirmwareBatch();
      updateFirmwareTargetStatuses();
      if (activePage === "firmware") renderFirmwareUpdatePage();
    } finally {
      firmwareActionInProgress = false;
      firmwareActionType = "";
      updateFirmwareActionButtons();
    }
  }

  async function loadFirmwareCatalog() {
    firmwareCatalog = null;
    firmwareCatalogError = "";
    var companyId = companySelect.value;
    if (!companyId) {
      firmwareCatalog = [];
      return;
    }
    try {
      var response = await apiRequest(
        "/v1/admin/firmware?companyId=" + encodeURIComponent(companyId));
      if (companyId !== companySelect.value) return;
      if (!Array.isArray(response.firmware)) {
        throw new Error("The service returned an invalid firmware list.");
      }
      firmwareCatalog = response.firmware;
    } catch (error) {
      if (companyId !== companySelect.value) return;
      firmwareCatalog = [];
      firmwareCatalogError = "Could not load saved firmware: " + error.message;
    }
  }

  async function loadAdminDevices() {
    adminLoading = true;
    adminError = "";
    if (activePage === "firmware") renderFirmwareUpdatePage();
    else renderAdminDevicesPage();
    if (!companySelect.value) {
      adminDevices = [];
      adminError = "Select or create an organization first.";
    } else {
      try {
        var response = await apiRequest(
          "/v1/admin/devices?companyId=" + encodeURIComponent(companySelect.value));
        adminDevices = Array.isArray(response.devices) ? response.devices : [];
      } catch (error) {
        adminError = error.message;
      }
    }
    await loadFirmwareCatalog();
    adminLoading = false;
    if (activePage === "devices" || activePage === "firmware") {
      if (activePage === "firmware") renderFirmwareUpdatePage();
      else renderAdminDevicesPage();
      if (firmwareBatch && firmwareBatch.state === "running" &&
          firmwareBatch.currentJobId && firmwareJobId && !firmwareJobStatus) {
        refreshFirmwareJobStatus(firmwareJobId);
      } else if (firmwareBatch && firmwareBatch.state === "running" &&
          !firmwareBatch.currentJobId && !firmwareBatch.currentDeviceId) {
        startNextFirmwareBatchJob();
      } else if (!firmwareBatch && firmwareJobId && !firmwareJobStatus) {
        refreshFirmwareJobStatus(firmwareJobId);
      }
    }
  }

  function setFirmwareUploadFeedback(message, isError) {
    var feedback = document.getElementById("firmware-upload-feedback");
    if (!feedback) return;
    feedback.textContent = message;
    feedback.classList.toggle("error-state", isError);
    feedback.classList.toggle("success", Boolean(message) && !isError);
  }

  async function uploadFirmwareImage(form) {
    if (firmwareActionInProgress) return;
    if (firmwareJobIsActive() || firmwareBatchIsLocked()) {
      setFirmwareUploadFeedback(
        "Wait for the current firmware job to finish before uploading another image.",
        true);
      return;
    }

    var versionInput = form.querySelector("#firmware-version-input");
    var imageInput = form.querySelector("#firmware-image-input");
    var imageName = document.getElementById("firmware-image-file-name");
    var file = imageInput.files && imageInput.files[0];
    var version = String(versionInput.value || "").trim();

    try {
      if (!isValidFirmwareVersion(version)) {
        throw new Error("Enter a firmware version in X.Y.Z format, such as 1.1.1.");
      }
      if (!isValidFirmwareImageFile(file)) {
        throw new Error("Choose a .bin firmware image between 1 byte and 1,900,000 bytes.");
      }
      if (!window.crypto || !window.crypto.subtle) {
        throw new Error("Secure firmware upload requires opening the dashboard over HTTPS.");
      }

      firmwareActionInProgress = true;
      firmwareActionType = "upload";
      updateFirmwareActionButtons();
      setFirmwareUploadFeedback("Uploading firmware to secure storage…", false);

      var firmwareBytes = await file.arrayBuffer();
      var firmwareDigestBytes = await window.crypto.subtle.digest("SHA-256", firmwareBytes);
      var firmwareSha256 = Array.from(new Uint8Array(firmwareDigestBytes)).map(function (value) {
        return value.toString(16).padStart(2, "0");
      }).join("");
      var firmwareUpload = await apiRequest("/v1/admin/firmware/uploads", "POST", {
        companyId: companySelect.value,
        version: version,
        sizeBytes: file.size,
        sha256: firmwareSha256
      });
      if (!firmwareUpload.uploadUrl || !firmwareUpload.firmwareKey) {
        throw new Error("The service returned an invalid firmware upload response.");
      }
      var firmwarePutResponse = await fetch(firmwareUpload.uploadUrl, {
        method: "PUT",
        headers: firmwareUpload.requiredHeaders,
        body: file
      });
      if (!firmwarePutResponse.ok) {
        throw new Error("Firmware upload failed (HTTP " + firmwarePutResponse.status + ").");
      }

      await loadFirmwareCatalog();
      if (firmwareCatalogError) {
        throw new Error("Firmware uploaded, but the saved list could not be refreshed: " +
          firmwareCatalogError);
      }
      if (!firmwareCatalog.some(function (firmware) {
        return firmware.firmwareKey === firmwareUpload.firmwareKey;
      })) {
        throw new Error("Firmware uploaded, but it is not visible in the saved list yet. Refresh and check again.");
      }

      var catalogSelect = document.getElementById("firmware-catalog-input");
      if (!catalogSelect) throw new Error("The saved firmware selector is unavailable.");
      catalogSelect.innerHTML = renderFirmwareCatalogOptions();
      var catalogHelp = document.getElementById("firmware-catalog-help");
      if (catalogHelp) {
        catalogHelp.textContent = "Upload complete. Select " + version +
          " here, choose target flowmeters, then schedule the update.";
        catalogHelp.className = "company-logo-help";
      }
      imageInput.value = "";
      if (imageName) imageName.textContent = "No file chosen";
      updateFirmwareActionButtons();
      setFirmwareUploadFeedback(
        "Upload complete. Select " + version + " in Select firmware, then choose target flowmeters and click Schedule update.",
        false);
      showToast("Firmware " + version + " uploaded.");
    } catch (error) {
      setFirmwareUploadFeedback(error.message, true);
    } finally {
      firmwareActionInProgress = false;
      firmwareActionType = "";
      updateFirmwareActionButtons();
    }
  }

  async function loadAdminUsers() {
    if (!companySelect.value || !canManageCompanyUsers()) {
      adminUsers = [];
      adminDevices = [];
      adminError = companySelect.value
        ? "User management is available only for companies where your membership role is Dealer."
        : "Select or create an organization first.";
      renderAdminUsersPage();
      return;
    }
    adminLoading = true;
    adminError = "";
    renderAdminUsersPage();
    try {
      var companyId = encodeURIComponent(companySelect.value);
      var userResponse = await apiRequest("/v1/admin/users?companyId=" + companyId);
      adminUsers = Array.isArray(userResponse.users) ? userResponse.users : [];
      if (isSuperAdmin) {
        var deviceResponse = await apiRequest("/v1/admin/devices?companyId=" + companyId);
        adminDevices = Array.isArray(deviceResponse.devices) ? deviceResponse.devices : [];
      } else {
        adminDevices = companyDevices();
      }
    } catch (error) {
      adminError = error.message;
    } finally {
      adminLoading = false;
      if (activePage === "users") renderAdminUsersPage();
    }
  }

  async function loadOrganizationPreferences() {
    if (!companySelect.value) {
      settingsError = "Select or create an organization first.";
      renderSettingsPage();
      return;
    }
    settingsLoading = true;
    settingsError = "";
    settingsNotice = "";
    renderSettingsPage();
    try {
      var response = await apiRequest(
        "/v1/companies/" + encodeURIComponent(companySelect.value) + "/preferences");
      organizationPreferences = response.preferences || organizationPreferences;
      preferencesByCompany.set(companySelect.value, organizationPreferences);
      dateLocale = organizationPreferences.dateLocale || "en-IN";
      timezone = organizationPreferences.timezone || "Asia/Kolkata";
    } catch (error) {
      settingsError = error.message;
    } finally {
      settingsLoading = false;
      if (activePage === "settings") renderSettingsPage();
    }
  }

  function loadActiveAdminPage() {
    if (activePage === "users" && canManageCompanyUsers()) return loadAdminUsers();
    if (activePage === "devices" || activePage === "firmware") {
      return isSuperAdmin ? loadAdminDevices() : Promise.resolve();
    }
    if (!isSuperAdmin) return;
    if (activePage === "organizations") return Promise.resolve();
    if (activePage === "settings") return loadOrganizationPreferences();
    return Promise.resolve();
  }

  function ensureHistoryDevice() {
    var list = companyDevices();
    if (!list.some(function (device) {
      return String(device.deviceId || "") === selectedHistoryDeviceId;
    })) {
      selectedHistoryDeviceId = list.length ? String(list[0].deviceId || "") : "";
      historyResult = null;
    }
  }

  function render() {
    if (activePage === "firmware") app.classList.add("firmware-page-active");
    else app.classList.remove("firmware-page-active");
    document.querySelectorAll(".side-nav .nav-item").forEach(function (item) {
      item.classList.toggle("active", item.dataset.page === activePage);
    });
    if (activePage === "flowmeters") {
      renderFlowmetersPage();
    } else if (activePage === "reports") {
      renderReportsPage();
    } else if (activePage === "devices") {
      if (isSuperAdmin) renderAdminDevicesPage();
      else renderAuthorizedDeviceManagementPage();
    } else if (activePage === "organizations") {
      if (isSuperAdmin) renderOrganizationsPage();
      else renderDashboard();
    } else if (activePage === "firmware") {
      if (isSuperAdmin) renderFirmwareUpdatePage();
      else renderDashboard();
    } else if (activePage === "users") {
      renderAdminUsersPage();
    } else if (activePage === "settings") {
      renderSettingsPage();
    } else {
      renderDashboard();
    }
  }

  async function loadReadings(preferredCompanyId, forceMetadataRefresh) {
    try {
      var refreshMetadata = Boolean(forceMetadataRefresh);
      if (refreshMetadata) {
        adminCompanies = null;
        userCompaniesCache = null;
        adminDevicesCache.clear();
      }

      var companies;
      if (isSuperAdmin) {
        if (!adminCompanies && refreshMetadata) {
          var companyResult = await apiRequest("/v1/admin/companies");
          adminCompanies = Array.isArray(companyResult.companies) ? companyResult.companies : [];
        }
        companies = (adminCompanies || []).map(function (company) {
          return [company.companyId, company.companyName || company.companyId, company.logoKey || ""];
        });
      } else {
        if (!userCompaniesCache && refreshMetadata) {
          var results = await Promise.all([
            apiRequest("/v1/devices"),
            apiRequest("/v1/companies")
          ]);
          devices = Array.isArray(results[0].devices) ? results[0].devices : [];
          userCompaniesCache = Array.isArray(results[1].companies)
            ? results[1].companies : [];
          companyRoles = new Map(userCompaniesCache.map(function (company) {
            return [company.companyId, company.role];
          }));
        }
        companies = (userCompaniesCache || []).map(function (company) {
          return [company.companyId, company.companyName || company.companyId, company.logoKey || ""];
        });
      }
      var selectedCompany = preferredCompanyId || savedSelectedCompanyId() || companySelect.value;
      companySelect.innerHTML = companies.map(function (company) {
        return '<option value="' + escapeHtml(company[0]) + '" data-logo-key="' +
          escapeHtml(company[2]) + '">' + escapeHtml(company[1]) + "</option>";
      }).join("");
      if (companies.some(function (company) { return company[0] === selectedCompany; })) {
        companySelect.value = selectedCompany;
      } else if (companies.length > 0) {
        companySelect.value = companies[0][0];
      } else {
        companySelect.innerHTML = '<option value="">No assigned company</option>';
      }
      saveSelectedCompanyId(companySelect.value);
      companySelect.disabled = companies.length === 0;
      updateCompanyHeader();
      updateNavigation();

      if (companySelect.value) {
        var cachedPreferences = preferencesByCompany.get(companySelect.value);
        if (!cachedPreferences) {
          var preferenceResponse = await apiRequest(
            (isSuperAdmin ? "/v1/admin/companies/" : "/v1/companies/") +
            encodeURIComponent(companySelect.value) + "/preferences");
          cachedPreferences = preferenceResponse.preferences || organizationPreferences;
          preferencesByCompany.set(companySelect.value, cachedPreferences);
        }
        organizationPreferences = cachedPreferences;
        dateLocale = organizationPreferences.dateLocale || "en-IN";
        timezone = organizationPreferences.timezone || "Asia/Kolkata";
      }

      if (isSuperAdmin && companySelect.value) {
        var cachedAdminDevices = adminDevicesCache.get(companySelect.value);
        if (!cachedAdminDevices && refreshMetadata) {
          var adminDeviceResult = await apiRequest(
            "/v1/admin/devices?companyId=" + encodeURIComponent(companySelect.value));
          cachedAdminDevices = Array.isArray(adminDeviceResult.devices)
            ? adminDeviceResult.devices.filter(function (device) { return device.state !== "inactive"; })
            : [];
          adminDevicesCache.set(companySelect.value, cachedAdminDevices);
        }
        devices = cachedAdminDevices || [];
      }

      var nextReadings = new Map();
      try {
        if (!companySelect.value) throw new Error("No organization selected");
        var batchReadings = await apiRequest(
          "/v1/devices/latest?companyId=" + encodeURIComponent(companySelect.value));
        (Array.isArray(batchReadings.items) ? batchReadings.items : []).forEach(function (item) {
          var id = String(item.deviceId || "");
          if (id) nextReadings.set(id, item);
        });
      } catch (error) {
        if (error.message.indexOf("HTTP 404") === -1) throw error;
        await Promise.all(devices.map(async function (device) {
          var id = String(device.deviceId || "");
          if (!id) return;
          try {
            var latest = await apiRequest("/v1/devices/" + encodeURIComponent(id) + "/latest");
            if (latest.item) nextReadings.set(id, latest.item);
          } catch (latestError) {
            if (latestError.message.indexOf("HTTP 404") === -1) throw latestError;
          }
        }));
      }
      applyParameterUnitOverrides(nextReadings);
      recordTrendSamples(nextReadings);
      latestByDevice = nextReadings;
      updateFirmwareTargetVersions();
      if (activePage === "firmware" && isSuperAdmin) updateFirmwareActionButtons();
      lastRefreshAt = Date.now();
      if (["devices", "firmware", "users", "settings"].indexOf(activePage) === -1) render();
      else if (activePage === "devices" && !isSuperAdmin) renderAuthorizedDeviceManagementPage();
      document.querySelector(".live-status").innerHTML = "<i></i>Connected";
    } catch (error) {
      console.error("Dashboard data request failed:", error);
      if (!accessToken && !refreshToken && !sessionStorage.getItem("aggavant_refresh_token")) {
        renderSignIn("Your session expired. Please sign in again.");
        return;
      }
      app.innerHTML = '<section class="panel auth-panel"><h1>Unable to load dashboard data</h1>' +
        "<p>" + escapeHtml(error.message) + '</p><button class="button primary" id="retry-button">Retry</button></section>';
      document.getElementById("retry-button").addEventListener("click", function () {
        loadReadings(undefined, true);
      });
      document.querySelector(".live-status").innerHTML = "<i></i>API unavailable";
    }
  }

  async function handleAdminFormSubmission(form) {
    var formType = form.dataset.adminForm;
    var values = new FormData(form);
    adminError = "";
    try {
      if (formType === "company-logo") {
        var companyId = companySelect.value;
        if (!companyId) throw new Error("Select a company before uploading its logo.");
        var logoInput = form.querySelector('input[type="file"]');
        var logoFile = logoInput.files && logoInput.files[0];
        if (!logoFile) throw new Error("Choose a logo image to upload.");
        if (["image/png", "image/jpeg", "image/webp"].indexOf(logoFile.type) === -1) {
          throw new Error("Choose a PNG, JPEG, or WebP logo image.");
        }
        if (logoFile.size === 0 || logoFile.size > 2 * 1024 * 1024) {
          throw new Error("Logo images must be larger than 0 bytes and no more than 2 MB.");
        }
        var logoDataUrl = await readFileAsDataUrl(logoFile);
        var logoSeparator = logoDataUrl.indexOf(",");
        if (logoSeparator < 0 || logoDataUrl.slice(0, logoSeparator).indexOf(";base64") === -1) {
          throw new Error("The selected logo image could not be encoded.");
        }
        var logoResponse = await apiRequest(
          "/v1/admin/companies/" + encodeURIComponent(companyId) + "/logo",
          "PUT",
          {
            contentType: logoFile.type,
            imageBase64: logoDataUrl.slice(logoSeparator + 1)
          });
        if (!logoResponse.logoKey) throw new Error("The service did not return the saved company logo.");
        adminCompanies = null;
        var selectedOption = companySelect.options[companySelect.selectedIndex];
        if (selectedOption) selectedOption.setAttribute("data-logo-key", logoResponse.logoKey);
        updateCompanyHeader();
        showToast("Company logo updated.");
        await loadReadings(companyId, true);
        await loadActiveAdminPage();
        return;
      }
      if (formType === "firmware") {
        if (firmwareJobIsActive() || firmwareBatchIsLocked()) {
          throw new Error("Wait for the current firmware sequence to finish before scheduling another update.");
        }
        var existingFirmwareKey = String(values.get("firmwareKey") || "");
        var selectedFirmware = existingFirmwareKey
          ? firmwareCatalog.find(function (firmware) {
            return firmware.firmwareKey === existingFirmwareKey;
          })
          : null;
        if (!selectedFirmware) {
          throw new Error("Upload the firmware first, then select it from the saved firmware list.");
        }
        var firmwareVersion = selectedFirmware.version;
        var targetDeviceIds = values.getAll("deviceIds").map(function (deviceId) {
          return String(deviceId);
        });
        if (!isValidFirmwareVersion(firmwareVersion)) {
          throw new Error("Enter a firmware version in X.Y.Z format, such as 1.1.1.");
        }
        if (targetDeviceIds.length < 1 || targetDeviceIds.length > 50) {
          throw new Error("Select between 1 and 50 active flowmeters.");
        }
        if (targetDeviceIds.some(function (deviceId) {
          return !adminDevices.some(function (device) {
            return device.state !== "inactive" && String(device.deviceId || "") === deviceId &&
              readingIsFresh(latestByDevice.get(deviceId));
          });
        })) {
          throw new Error("Choose only online flowmeters in this organization.");
        };
        clearCurrentFirmwareJob();
        firmwareBatch = {
          version: 1,
          state: "running",
          companyId: companySelect.value,
          firmware: {
            version: firmwareVersion,
            firmwareKey: selectedFirmware.firmwareKey,
            sha256: selectedFirmware.sha256
          },
          devices: targetDeviceIds.map(function (deviceId) {
            return { deviceId: deviceId, status: "PENDING" };
          }),
          currentDeviceId: "",
          currentJobId: "",
          failure: null
        };
        persistFirmwareBatch();
        adminError = "";
        showToast("Sequential firmware updates started for " +
          targetDeviceIds.length + " flowmeters.");
        updateFirmwareActionButtons();
        startNextFirmwareBatchJob();
        return;
      }
      if (formType === "company") {
        var companyResponse = await apiRequest("/v1/admin/companies", "POST", {
          companyId: values.get("companyId"),
          companyName: values.get("companyName")
        });
        adminCompanies = null;
        await loadReadings(companyResponse.company.companyId, true);
        await loadActiveAdminPage();
        showToast("Organization created.");
        return;
      }
      if (formType === "device") {
        var deviceBody = {
          name: values.get("name"),
          plant: values.get("plant"),
          model: values.get("model"),
          simPhoneNumber: values.get("simPhoneNumber"),
          simExpiryDate: values.get("simExpiryDate"),
          batchStartTime: values.get("batchStartTime"),
          batchCount: Number(values.get("batchCount"))
        };
        if (!editingDeviceId) {
          deviceFormDraft = {
            deviceId: values.get("deviceId"),
            name: values.get("name"),
            plant: values.get("plant"),
            model: values.get("model"),
            simPhoneNumber: values.get("simPhoneNumber"),
            simExpiryDate: values.get("simExpiryDate"),
            batchStartTime: values.get("batchStartTime"),
            batchCount: Number(values.get("batchCount"))
          };
        }
        if (editingDeviceId) {
          await apiRequest("/v1/admin/devices/" + encodeURIComponent(editingDeviceId), "PATCH", deviceBody);
          editingDeviceId = "";
          showToast("Flowmeter updated.");
        } else {
          deviceBody.deviceId = values.get("deviceId");
          deviceBody.companyId = companySelect.value;
          await apiRequest("/v1/admin/devices", "POST", deviceBody);
          addingDevice = false;
          deviceFormDraft = null;
          showToast("Flowmeter added.");
        }
        await loadReadings(undefined, true);
        if (activePage === "devices") await loadAdminDevices();
        return;
      }
      if (formType === "user") {
        var assignment = { companyId: companySelect.value };
        var requestedRole = isSuperAdmin ? values.get("role") : "EndUser";
        var allDevicesCheckbox = form.querySelector("#user-all-devices");
        var selectedIds = Array.from(form.querySelectorAll(
            "#user-assigned-devices option:checked")).map(function (option) { return option.value; });
        userCreateDraft = {
          displayName: values.get("displayName"),
          email: values.get("email"),
          role: requestedRole,
          allDevices: allDevicesCheckbox.checked,
          assignedDeviceIds: selectedIds
        };
        if (requestedRole !== "Dealer" && !allDevicesCheckbox.checked) {
          if (selectedIds.length === 0) {
            throw new Error("Select at least one flowmeter or enable access to all flowmeters.");
          }
          assignment.assignedDeviceIds = selectedIds;
        }
        await apiRequest("/v1/admin/users", "POST", {
          companyId: assignment.companyId,
          email: values.get("email"),
          displayName: values.get("displayName"),
          role: requestedRole,
          assignedDeviceIds: requestedRole === "Dealer" ? undefined : assignment.assignedDeviceIds
        });
        addingUser = false;
        userCreateDraft = null;
        showToast("User invitation sent.");
        await loadAdminUsers();
        return;
      }
      if (formType === "preferences") {
        var preferenceResponse = await apiRequest(
          "/v1/admin/companies/" + encodeURIComponent(companySelect.value) + "/preferences",
          "PUT",
          {
            timezone: values.get("timezone"),
            dateLocale: values.get("dateLocale")
          });
        organizationPreferences = preferenceResponse.preferences;
        preferencesByCompany.set(companySelect.value, organizationPreferences);
        dateLocale = organizationPreferences.dateLocale;
        timezone = organizationPreferences.timezone;
        todayFlowState.requestId += 1;
        todayFlowState.updatedAt = 0;
        todayFlowState.batchesByDevice = new Map();
        settingsNotice = "Organization preferences saved.";
        renderSettingsPage();
        return;
      }
    } catch (error) {
      if (formType === "firmware") {
        firmwareActionInProgress = false;
        firmwareActionType = "";
      }
      if (formType === "preferences") {
        settingsError = error.message;
        settingsNotice = "";
        renderSettingsPage();
      } else if ((formType === "company" || formType === "company-logo") &&
          activePage === "organizations") {
        adminError = error.message;
        renderOrganizationsPage();
      } else {
        adminError = error.message;
        if (formType === "device") renderAdminDevicesPage();
        else if (formType === "user") renderAdminUsersPage();
        else if (formType === "firmware" && activePage === "firmware") renderFirmwareUpdatePage();
        else renderAdminDevicesPage();
      }
    } finally {
      if (formType === "firmware") {
        firmwareActionInProgress = false;
        firmwareActionType = "";
        if (activePage === "firmware") renderFirmwareUpdatePage();
      }
    }
  }

  async function handleUserUpdate(form) {
    var values = new FormData(form);
    var preferredUsername = String(values.get("preferredUsername") || "").trim();
    var payload = {
      companyId: values.get("companyId")
    };
    if (values.has("state")) payload.state = values.get("state");
    if (values.has("role")) payload.role = values.get("role");
    if (preferredUsername) payload.preferredUsername = preferredUsername;
    if (values.has("assignedDeviceIds")) {
      var assignedText = String(values.get("assignedDeviceIds") || "").trim();
      if (assignedText === "*") {
        payload.assignedDeviceIds = null;
      } else {
        payload.assignedDeviceIds = assignedText
          ? assignedText.split(",").map(function (id) { return id.trim(); }).filter(Boolean)
          : [];
      }
    }
    try {
      await apiRequest("/v1/admin/users/" + encodeURIComponent(form.dataset.userForm), "PATCH", payload);
      showToast("User access updated.");
      await loadAdminUsers();
    } catch (error) {
      adminError = error.message;
      renderAdminUsersPage();
    }
  }

  async function updateDeviceState(deviceId, state) {
    try {
      await apiRequest("/v1/admin/devices/" + encodeURIComponent(deviceId), "PATCH", { state: state });
      if (editingDeviceId === deviceId && state === "inactive") editingDeviceId = "";
      showToast(state === "inactive" ? "Flowmeter deactivated." : "Flowmeter reactivated.");
      await loadReadings(undefined, true);
      if (activePage === "devices") await loadAdminDevices();
    } catch (error) {
      adminError = error.message;
      renderAdminDevicesPage();
    }
  }

  async function updateDeviceStorage(deviceId, field, enabled, toggle) {
    toggle.disabled = true;
    try {
      await apiRequest(
        "/v1/admin/devices/" + encodeURIComponent(deviceId),
        "PATCH",
        { [field]: enabled });
      showToast((field === "storeInDynamo" ? "DynamoDB storage " : "S3 archival ") +
        (enabled ? "enabled." : "disabled."));
      await loadAdminDevices();
    } catch (error) {
      adminError = error.message;
      renderAdminDevicesPage();
    }
  }

  async function signOut() {
    var authMode = sessionStorage.getItem(authModeKey);
    await clearSession();
    sessionStorage.removeItem(tvDisplayStorageKey);
    if (authMode === "srp") {
      window.location.assign(redirectUri());
      return;
    }
    var logout = new URL("/logout", config.hostedUiDomain);
    logout.search = new URLSearchParams({
      client_id: config.userPoolClientId,
      logout_uri: redirectUri()
    }).toString();
    window.location.assign(logout.toString());
  }

  async function startAuthenticatedSession() {
    isSuperAdmin = tokenIsSuperAdmin(accessToken);
    isDealer = tokenGroups(accessToken).indexOf("Dealer") !== -1;
    var profile = userProfile(idToken || accessToken);
    document.getElementById("profile-avatar").textContent = profile.initials;
    document.getElementById("profile-name").textContent = profile.displayName;
    document.getElementById("profile-role").textContent = tokenRoleLabel(accessToken) + " · Sign out";
    document.getElementById("profile-role").hidden = false;
    updateNavigation();
    if (tvDisplay) activePage = "flowmeters";

    await loadReadings(undefined, true);
    refreshTimer = window.setInterval(function () {
      loadReadings();
    }, deviceRefreshIntervalMs);
  }

  async function start() {
    cognitoAuth.configure(config);
    companySelect.replaceChildren(new Option("Loading organizations…", ""));
    updateNavigation();
    document.getElementById("profile-name").textContent = "Sign in";
    document.getElementById("profile-role").textContent = "";
    document.getElementById("profile-role").hidden = true;
    document.querySelector(".live-status").innerHTML = "<i></i>Sign in required";
    document.getElementById("notification-button").hidden = true;
    function updateClock() {
      document.getElementById("current-time").textContent = new Intl.DateTimeFormat(dateLocale, {
        day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
        timeZone: timezone
      }).format(new Date());
    }
    updateClock();
    window.setInterval(updateClock, 60000);
    document.querySelectorAll(".side-nav .nav-item").forEach(function (item) {
      item.addEventListener("click", function () {
        if (item.disabled || item.hidden) return;
        parameterDialogDeviceId = "";
        editingDeviceId = "";
        addingDevice = false;
        deviceFormDraft = null;
        addingUser = false;
        userCreateDraft = null;
        activePage = item.dataset.page;
        historyResult = null;
        historyError = "";
        adminError = "";
        render();
        loadActiveAdminPage();
        document.getElementById("sidebar").classList.remove("open");
      });
    });
    document.getElementById("profile-button").addEventListener("click", function () {
      if (accessToken || refreshToken) {
        signOut();
      } else {
        renderSignIn();
        var emailInput = document.getElementById("sign-in-email");
        if (emailInput) emailInput.focus();
      }
    });
    var sidebarElement = document.getElementById("sidebar");
    var menuButton = document.getElementById("menu-button");
    menuButton.addEventListener("click", function () {
      sidebarElement.classList.toggle("open");
    });
    var sidebarNarrowQuery = window.matchMedia("(max-width: 1180px)");
    window.addEventListener("resize", function () {
      if (sidebarNarrowQuery.matches) {
        sidebarElement.classList.remove("open");
      }
    });
    document.addEventListener("click", function (event) {
      if (sidebarNarrowQuery.matches &&
          !sidebarElement.contains(event.target) &&
          !menuButton.contains(event.target)) {
        sidebarElement.classList.remove("open");
      }
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") {
        if (addingUser) closeUserCreateDialog();
        else if (editingDeviceId || addingDevice) closeDeviceFormDialog();
        else if (parameterDialogDeviceId) closeParameterDialog();
      }
    });
    companySelect.addEventListener("change", async function () {
      parameterDialogDeviceId = "";
      editingDeviceId = "";
      addingDevice = false;
      deviceFormDraft = null;
      addingUser = false;
      userCreateDraft = null;
      saveSelectedCompanyId(companySelect.value);
      updateCompanyHeader();
      historyResult = null;
      historyError = "";
      settingsError = "";
      settingsNotice = "";
      await loadReadings(undefined, true);
      await loadActiveAdminPage();
    });
    app.addEventListener("click", function (event) {
      var target = event.target.closest(
        "#refresh-button, [data-device-view], #load-history-button, #export-history-button, #print-report-button, " +
        "[data-add-user], [data-close-user-create], [data-cancel-user-create], .user-create-dialog-backdrop, " +
        "[data-add-device], [data-edit-device], [data-device-state], [data-storage-toggle], [data-cancel-device], " +
        "[data-edit-preferred-username], [data-cancel-preferred-username], [data-refresh-admin-users], " +
        "[data-firmware-batch-continue], [data-firmware-batch-stop], " +
        "[data-parameter-action], [data-open-parameter-dialog], [data-close-parameter-dialog], " +
        "[data-close-device-edit], .device-edit-dialog-backdrop, .parameter-dialog-backdrop");
      if (!target) return;
      if (target.hasAttribute("data-firmware-batch-continue")) {
        if (!firmwareBatch || firmwareBatch.state !== "paused") return;
        firmwareBatch.state = "running";
        firmwareBatch.failure = null;
        persistFirmwareBatch();
        showToast("Continuing firmware sequence.");
        renderFirmwareUpdatePage();
        startNextFirmwareBatchJob();
      } else if (target.hasAttribute("data-firmware-batch-stop")) {
        if (!firmwareBatch || firmwareBatch.state !== "paused") return;
        firmwareBatch.devices.forEach(function (item) {
          if (item.status === "PENDING") item.status = "CANCELED";
        });
        firmwareBatch.state = "stopped";
        firmwareBatch.currentDeviceId = "";
        firmwareBatch.currentJobId = "";
        firmwareBatch.failure = null;
        clearCurrentFirmwareJob();
        persistFirmwareBatch();
        showToast("Firmware sequence stopped.");
        renderFirmwareUpdatePage();
      } else if (target.classList.contains("parameter-dialog-backdrop")) {
        if (event.target === target) {
          closeParameterDialog();
        }
      } else if (target.classList.contains("user-create-dialog-backdrop")) {
        if (event.target === target) closeUserCreateDialog();
      } else if (target.classList.contains("device-edit-dialog-backdrop")) {
        if (event.target === target) closeDeviceFormDialog();
      } else if (target.hasAttribute("data-open-parameter-dialog")) {
        parameterDialogDeviceId = target.getAttribute("data-open-parameter-dialog");
        renderParameterPage();
        var closeButton = app.querySelector("[data-close-parameter-dialog]");
        if (closeButton) closeButton.focus();
      } else if (target.hasAttribute("data-close-parameter-dialog")) {
        closeParameterDialog();
      } else if (target.hasAttribute("data-close-user-create") ||
          target.hasAttribute("data-cancel-user-create")) {
        closeUserCreateDialog();
      } else if (target.hasAttribute("data-close-device-edit")) {
        closeDeviceFormDialog();
      } else if (target.id === "refresh-button") {
        batchReportForceRefresh = true;
        loadReadings(undefined, true);
      } else if (target.getAttribute("data-parameter-action") === "read") {
        requestDeviceParameters(parameterDialogDeviceId, "read");
      } else if (target.id === "load-history-button") {
        loadHistory();
      } else if (target.id === "export-history-button") {
        exportHistoryCsv();
      } else if (target.id === "print-report-button") {
        window.print();
      } else if (target.hasAttribute("data-add-user")) {
        addingUser = true;
        userCreateDraft = null;
        adminError = "";
        renderAdminUsersPage();
        var userNameInput = app.querySelector("#user-name-input");
        if (userNameInput) userNameInput.focus();
      } else if (target.hasAttribute("data-add-device")) {
        editingDeviceId = "";
        addingDevice = true;
        deviceFormDraft = null;
        adminError = "";
        renderAdminDevicesPage();
        var deviceIdInput = app.querySelector("#device-id-input");
        if (deviceIdInput) deviceIdInput.focus();
      } else if (target.hasAttribute("data-edit-device")) {
        editingDeviceId = target.getAttribute("data-edit-device");
        addingDevice = false;
        deviceFormDraft = null;
        renderAdminDevicesPage();
        var editCloseButton = app.querySelector("[data-close-device-edit]");
        if (editCloseButton) editCloseButton.focus();
      } else if (target.hasAttribute("data-device-state")) {
        updateDeviceState(target.getAttribute("data-device-id"), target.getAttribute("data-device-state"));
      } else if (target.hasAttribute("data-storage-toggle")) {
        updateDeviceStorage(
          target.getAttribute("data-device-id"),
          target.getAttribute("data-storage-toggle"),
          target.getAttribute("aria-checked") !== "true",
          target);
      } else if (target.hasAttribute("data-cancel-device")) {
        closeDeviceFormDialog();
      } else if (target.hasAttribute("data-edit-preferred-username")) {
        var cell = target.closest(".preferred-username-cell");
        var display = cell.querySelector(".preferred-username-display");
        var editor = cell.querySelector(".preferred-username-editor");
        var input = editor.querySelector("input");
        input.disabled = false;
        display.hidden = true;
        editor.hidden = false;
        input.focus();
      } else if (target.hasAttribute("data-cancel-preferred-username")) {
        var cell = target.closest(".preferred-username-cell");
        var display = cell.querySelector(".preferred-username-display");
        var editor = cell.querySelector(".preferred-username-editor");
        var input = editor.querySelector("input");
        input.disabled = true;
        display.hidden = false;
        editor.hidden = true;
      } else if (target.hasAttribute("data-refresh-admin-users")) {
        if (!adminLoading) loadAdminUsers();
      } else {
        deviceView = target.getAttribute("data-device-view");
        render();
      }
    });
    app.addEventListener("submit", function (event) {
      var form = event.target;
      if ((firmwareBatchIsLocked() || firmwareJobIsActive()) &&
          (form.id === "device-parameters-form" ||
            form.matches("[data-admin-form], [data-user-form]"))) {
        event.preventDefault();
        showToast("Device management is locked while the firmware sequence runs.");
        return;
      }
      if (form.id === "device-parameters-form") {
        event.preventDefault();
        var state = deviceParameterState(parameterDialogDeviceId);
        var values = {
          flowUnit: Number(document.getElementById("parameter-flow-unit").value),
          volumeUnit: Number(document.getElementById("parameter-volume-unit").value),
          damping: Number(document.getElementById("parameter-damping").value),
          minFlow: Number(document.getElementById("parameter-min-flow").value),
          maxFlow: Number(document.getElementById("parameter-max-flow").value)
        };
        if (values.minFlow > values.maxFlow) {
          state.status = "failed";
          state.message = "Minimum flow must be less than or equal to maximum flow.";
          renderParameterPage();
          return;
        }
        requestDeviceParameters(parameterDialogDeviceId, "write", {
          flowUnit: values.flowUnit,
          volumeUnit: values.volumeUnit,
          damping: values.damping,
          minFlow: values.minFlow,
          maxFlow: values.maxFlow
        });
      } else if (form.matches("[data-admin-form]")) {
        event.preventDefault();
        if (form.dataset.adminForm === "firmware-upload") {
          if (firmwareActionInProgress) {
            setFirmwareUploadFeedback("A firmware action is already in progress.", true);
            return;
          }
          if (firmwareJobIsActive()) {
            setFirmwareUploadFeedback(
              "Wait for the current firmware job to finish before uploading or scheduling another update.",
              true);
            return;
          }
          uploadFirmwareImage(form);
        } else if (form.dataset.adminForm === "firmware") {
          if (firmwareActionInProgress || firmwareJobIsActive()) {
            showToast("Wait for the current firmware action to finish.");
            return;
          }
          handleAdminFormSubmission(form);
        } else {
          handleAdminFormSubmission(form);
        }
      } else if (form.matches("[data-user-form]")) {
        event.preventDefault();
        handleUserUpdate(form);
      }
    });
    app.addEventListener("input", function (event) {
      if (event.target.id === "firmware-version-input") {
        var firmwareHelp = document.getElementById("firmware-image-help");
        if (firmwareHelp && !event.target.readOnly) {
          firmwareHelp.textContent = firmwareUploadHelpText(event.target.value);
        }
        updateFirmwareActionButtons();
        return;
      }
      if (event.target.id === "device-search") {
        deviceSearch = event.target.value;
        renderDeviceList();
        return;
      }
      var parameterField = {
        "parameter-damping": "damping",
        "parameter-min-flow": "minFlow",
        "parameter-max-flow": "maxFlow"
      }[event.target.id];
      if (parameterField) {
        var state = deviceParameterState(parameterDialogDeviceId);
        if (state.values) {
          state.values[parameterField] = event.target.value === ""
            ? "" : Number(event.target.value);
        }
        if (event.target.id === "parameter-damping") {
          var dampingDisplay = document.getElementById("parameter-damping-display");
          if (dampingDisplay) dampingDisplay.textContent = event.target.value;
        }
      }
    });
    app.addEventListener("change", function (event) {
      if (event.target.id === "company-logo-input") {
        var selectedLogo = event.target.files && event.target.files[0];
        document.getElementById("company-logo-file-name").textContent =
          selectedLogo ? selectedLogo.name : "No file chosen";
      } else if (event.target.id === "firmware-image-input") {
        var selectedFirmwareImage = event.target.files && event.target.files[0];
        document.getElementById("firmware-image-file-name").textContent =
          selectedFirmwareImage ? selectedFirmwareImage.name : "No file chosen";
        updateFirmwareActionButtons();
      } else if (event.target.classList.contains("firmware-target-checkbox")) {
        selectedFirmwareDeviceIds = Array.from(
          app.querySelectorAll(".firmware-target-checkbox:checked")).map(function (checkbox) {
          return checkbox.value;
        });
        updateFirmwareActionButtons();
      } else if (event.target.id === "firmware-catalog-input") {
        updateFirmwareActionButtons();
      } else if (event.target.id === "parameter-unit-category") {
        var parameterState = deviceParameterState(parameterDialogDeviceId);
        if (!parameterState.values) return;
        var flowUnitSelect = document.getElementById("parameter-flow-unit");
        var availableUnits = parameterUnitCategories[event.target.value];
        var selectedUnit = availableUnits.indexOf(parameterState.values.flowUnit) !== -1
          ? parameterState.values.flowUnit : availableUnits[0];
        flowUnitSelect.innerHTML = parameterUnitOptions(event.target.value, selectedUnit);
        parameterState.values.flowUnit = selectedUnit;
      } else if (event.target.id === "parameter-flow-unit") {
        var flowState = deviceParameterState(parameterDialogDeviceId);
        if (flowState.values) flowState.values.flowUnit = Number(event.target.value);
      } else if (event.target.id === "parameter-volume-unit") {
        var volumeState = deviceParameterState(parameterDialogDeviceId);
        if (volumeState.values) volumeState.values.volumeUnit = Number(event.target.value);
      } else if (event.target.id === "user-role-input") {
        var assignmentPanel = document.getElementById("user-device-assignment");
        if (assignmentPanel) assignmentPanel.hidden = event.target.value === "Dealer";
      } else if (event.target.hasAttribute("data-user-role")) {
        var userRow = event.target.closest("tr");
        var assignmentInput = userRow.querySelector(".user-assignment-input");
        var allCompanyLabel = userRow.querySelector("[data-user-assignment-all]");
        var dealerMembership = event.target.value === "Dealer";
        assignmentInput.hidden = dealerMembership;
        assignmentInput.disabled = dealerMembership;
        allCompanyLabel.hidden = !dealerMembership;
      } else if (event.target.id === "device-status-filter") {
        deviceStatusFilter = event.target.value;
        renderDeviceList();
      } else if (event.target.id === "trend-device-select") {
        selectedTrendDeviceId = event.target.value;
        render();
      } else if (event.target.id === "history-device-select") {
        selectedHistoryDeviceId = event.target.value;
        historyResult = null;
        historyError = "";
        render();
      } else if (event.target.id === "history-range-select") {
        historyRangeHours = Number(event.target.value);
        historyResult = null;
        historyError = "";
        render();
      } else if (event.target.id === "history-kind-select") {
        historyKind = event.target.value;
        historyResult = null;
        historyError = "";
        render();
      } else if (event.target.id === "user-all-devices") {
        document.getElementById("user-assigned-devices").disabled = event.target.checked;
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
        await clearSession();
        renderSignIn(error.message);
        return;
      }
    } else if (sessionStorage.getItem(authModeKey) === "srp") {
      try {
        await refreshAccessToken();
      } catch (error) {
        try {
          await clearSession();
        } catch (clearError) {
          console.error("Could not clear the expired Cognito session:",
            clearError && clearError.name ? clearError.name : "UnknownError");
        }
        renderSignIn("Your session expired. Please sign in again.");
        return;
      }
    } else {
      refreshToken = sessionStorage.getItem("aggavant_refresh_token");
    }

    if (!accessToken && !refreshToken) {
      renderSignIn();
      return;
    }

    try {
      if (!accessToken) await refreshAccessToken();
    } catch (error) {
      try {
        await clearSession();
      } catch (clearError) {
        console.error("Could not clear the expired Cognito session:",
          clearError && clearError.name ? clearError.name : "UnknownError");
      }
      renderSignIn(error.message);
      return;
    }
    await startAuthenticatedSession();
  }

  window.startAggavantProductionApp = start;
})();
