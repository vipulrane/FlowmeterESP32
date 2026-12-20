(function () {
  function loadScript(source) {
    return new Promise(function (resolve, reject) {
      var script = document.createElement("script");
      script.src = source;
      script.onload = resolve;
      script.onerror = function () {
        reject(new Error("Could not load " + source));
      };
      document.head.appendChild(script);
    });
  }

  var config = window.AGGAVANT_CONFIG || {};
  if (config.apiBaseUrl && config.userPoolId && config.userPoolClientId && config.hostedUiDomain) {
    loadScript("cognito-auth.js")
      .then(function () {
        return loadScript("production-app.js");
      })
      .then(function () {
        window.startAggavantProductionApp();
      })
      .catch(function (error) {
        console.error(error);
        document.getElementById("app-content").textContent =
          "The dashboard could not start. Contact your administrator.";
      });
    return;
  }

  loadScript("data.js")
    .then(function () {
      return loadScript("app.js");
    })
    .catch(function (error) {
      console.error(error);
      document.getElementById("app-content").textContent =
        "The dashboard preview could not start.";
    });
})();
