// Booking Desk bridge: replaces the claude.ai connector with direct Google Sheets API calls.
// The Android app signs the user in and hands this page a short-lived access token.
// Nothing about any sheet or user is stored in the code: the sheet link is entered on the phone.
(function () {
  var N = window.BDNative || null;
  var cbs = {}, seq = 0, tok = null, tokAt = 0;
  var BASE = "https://sheets.googleapis.com/v4/spreadsheets/";

  window.BD_SHEET = N ? (N.getSheetId() || "") : "";
  window.BD_BOOKINGS_GID = null;
  window.BD_SHEET_URL = function () { return "https://docs.google.com/spreadsheets/d/" + window.BD_SHEET + "/edit"; };

  window.__bdToken = function (id, t, err) {
    var c = cbs[id]; delete cbs[id]; if (!c) return;
    if (t) c.res(t); else { var e = new Error(err || "Google sign-in failed."); e.code = "signin"; c.rej(e); }
  };
  function getToken(force) {
    if (!N) { var e = new Error("This page only works inside the Booking Desk app."); e.code = "signin"; return Promise.reject(e); }
    if (!force && tok && Date.now() - tokAt < 45 * 60 * 1000) return Promise.resolve(tok);
    return new Promise(function (res, rej) {
      var id = "t" + (++seq);
      cbs[id] = { res: function (t) { tok = t; tokAt = Date.now(); res(t); }, rej: rej };
      N.requestToken(id);
    });
  }

  function api(method, path, body, write, retried) {
    return getToken(!!retried).then(function (t) {
      return fetch(BASE + window.BD_SHEET + path, {
        method: method,
        headers: { "Authorization": "Bearer " + t, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined
      }).catch(function () { var e = new Error("offline"); e.code = "offline"; throw e; });
    }).then(function (r) {
      if (r.status === 401 && !retried) return api(method, path, body, write, true);
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.ok) return j;
        var e = new Error((j.error && j.error.message) || ("HTTP " + r.status));
        e.code = r.status === 403 ? (write ? "view_only" : "no_access") : r.status === 404 ? "sheet_not_found" : "tool_error";
        throw e;
      });
    });
  }
  function rng(r) { return "/values/" + encodeURIComponent(r); }

  var tools = {
    get_values: function (i) {
      return api("GET", rng(i.range), null, false).then(function (j) { return { values: j.values || [] }; });
    },
    update_formulas: function (i) {
      return api("PUT", rng(i.range) + "?valueInputOption=USER_ENTERED",
        { range: i.range, majorDimension: "ROWS", values: i.formulas }, true);
    },
    update_spreadsheet: function (i) {
      return api("POST", ":batchUpdate", { requests: i.requests }, true);
    },
    insert_dimension: function (i) {
      return api("POST", ":batchUpdate", { requests: [{ insertDimension: {
        range: { sheetId: i.sheetId, dimension: i.dimension, startIndex: i.startIndex, endIndex: i.endIndex },
        inheritFromBefore: !!i.inheritFromBefore } }] }, true);
    }
  };
  var mcp = {
    callTool: function (server, tool, input) {
      if (!tools[tool]) return Promise.reject(Object.assign(new Error("Unknown action " + tool), { code: "tool_error" }));
      return tools[tool](input).then(function (p) { return { payload: p }; });
    }
  };

  // Checks the chosen sheet has the Bookings and Payments tabs, and remembers the Bookings tab's id.
  function checkSheet() {
    return api("GET", "?fields=sheets.properties(sheetId,title)", null, false).then(function (j) {
      var tabs = {}; (j.sheets || []).forEach(function (s) { tabs[s.properties.title] = s.properties.sheetId; });
      if (tabs.Bookings === undefined || tabs.Payments === undefined) {
        var e = new Error("This sheet needs a Bookings tab and a Payments tab (see the template in the app's README)."); e.code = "signin"; throw e;
      }
      window.BD_BOOKINGS_GID = tabs.Bookings;
    });
  }

  function sheetIdFrom(text) {
    text = (text || "").trim();
    var m = /\/d\/([A-Za-z0-9_-]{20,})/.exec(text);
    if (m) return m[1];
    return /^[A-Za-z0-9_-]{20,}$/.test(text) ? text : "";
  }

  function friendly(e) {
    var m = (e && e.message) || "Something went wrong.";
    if (/code 10\b/.test(m)) m += " (The app's Google sign-in key doesn't match this build. Check the Android client's package name and SHA-1.)";
    if (e && e.code === "no_access") m = "Your Google account can't open this sheet. Ask the owner to share it with you, or check the link.";
    if (e && e.code === "sheet_not_found") m = "No sheet found at that link.";
    if (e && e.code === "offline") m = "No internet connection.";
    return m;
  }

  function setupScreen(errMsg) {
    return new Promise(function (resolve) {
      var old = document.getElementById("bdsetup"); if (old) old.remove();
      var box = document.createElement("div");
      box.id = "bdsetup";
      box.setAttribute("style", "position:fixed;inset:0;z-index:9999;background:#fff;display:flex;flex-direction:column;justify-content:center;padding:28px 24px;gap:14px;font-family:inherit;color:#222");
      box.innerHTML =
        '<h1 style="margin:0;font-size:26px">Booking Desk</h1>' +
        '<p style="margin:0;color:#717171;line-height:1.45">Paste the link of your bookings Google Sheet. It needs Bookings and Payments tabs. You\'ll sign in with Google next.</p>' +
        '<input id="bdlink" type="url" placeholder="https://docs.google.com/spreadsheets/d/..." style="font:inherit;font-size:16px;padding:14px;border:1px solid #b0b0b0;border-radius:12px">' +
        '<p id="bderr" role="alert" style="margin:0;color:#c13515;line-height:1.4"></p>' +
        '<button id="bdgo" type="button" style="font:inherit;font-size:16px;font-weight:700;padding:14px;border:0;border-radius:12px;color:#fff;background:linear-gradient(90deg,#e61e4d,#d70466)">Sign in and open</button>';
      document.body.appendChild(box);
      var input = box.querySelector("#bdlink"), err = box.querySelector("#bderr"), go = box.querySelector("#bdgo");
      if (window.BD_SHEET) input.value = window.BD_SHEET_URL();
      if (errMsg) err.textContent = errMsg;
      go.addEventListener("click", function () {
        var id = sheetIdFrom(input.value);
        if (!id) { err.textContent = "That doesn't look like a Google Sheets link."; return; }
        go.disabled = true; go.textContent = "Opening…"; err.textContent = "";
        window.BD_SHEET = id;
        checkSheet().then(function () {
          N.setSheetId(id); box.remove(); resolve();
        }).catch(function (e) {
          err.textContent = friendly(e); go.disabled = false; go.textContent = "Sign in and open";
        });
      });
    });
  }

  function decorateFooter() {
    var a = document.getElementById("bdsheetlink"); if (a) a.href = window.BD_SHEET_URL();
    var foot = document.getElementById("bdfoot");
    if (foot && !document.getElementById("bdchange")) {
      var c = document.createElement("a");
      c.id = "bdchange"; c.href = "#"; c.textContent = "Change sheet";
      c.style.marginLeft = "16px";
      c.addEventListener("click", function (ev) {
        ev.preventDefault(); if (N) N.clearSheet(); window.BD_SHEET = ""; location.hash = ""; location.reload();
      });
      foot.appendChild(c);
    }
  }

  window.claude = {
    use: function () {
      if (!N) return Promise.resolve(null);
      var ready = window.BD_SHEET
        ? checkSheet().catch(function (e) { return setupScreen(friendly(e)); })
        : setupScreen("");
      return ready.then(function () { decorateFooter(); return mcp; });
    }
  };
})();
