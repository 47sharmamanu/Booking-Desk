// Booking Desk bridge: replaces the claude.ai connector with direct Google API calls.
// The Android app signs the user in and hands this page a short-lived access token.
// Nothing about any sheet or user is stored in the code: the user signs in and picks a sheet on the phone.
//
// Start-up flow:
//   1. Welcome + "Sign in with Google"      (only when no account is saved)
//   2. Choose your sheet (list from Drive)  (only when no sheet is saved, or from Settings > Change sheet)
//   3. Loading                              (until the first read of the sheet finishes)
//   4. Main app (index.html)
(function () {
  var N = window.BDNative || null;
  var cbs = {}, seq = 0, tok = null, tokAt = 0;
  var SHEETS = "https://sheets.googleapis.com/v4/spreadsheets/";
  var DRIVE = "https://www.googleapis.com/drive/v3/files";
  var README = "https://github.com/47sharmamanu/Booking-Desk#the-sheet";

  window.BD_SHEET = N ? (N.getSheetId() || "") : "";
  window.BD_SHEET_NAME = "";
  window.BD_ACCESS = "editor"; // "editor" or "viewer", checked on every app open
  window.BD_BOOKINGS_GID = null;
  window.BD_SHEET_URL = function () { return "https://docs.google.com/spreadsheets/d/" + window.BD_SHEET + "/edit"; };

  // ---------- tokens ----------
  window.__bdToken = function (id, t, err) {
    var c = cbs[id]; delete cbs[id]; if (!c) return;
    if (t) c.res(t); else { var e = new Error(err || "Google sign-in failed."); e.code = "signin"; c.rej(e); }
  };
  function nativeCall(fn) {
    return new Promise(function (res, rej) {
      var id = "t" + (++seq);
      cbs[id] = { res: function (t) { tok = t; tokAt = Date.now(); res(t); }, rej: rej };
      fn(id);
    });
  }
  function getToken(force) {
    if (!N) { var e = new Error("This page only works inside the Booking Desk app."); e.code = "signin"; return Promise.reject(e); }
    if (!force && tok && Date.now() - tokAt < 45 * 60 * 1000) return Promise.resolve(tok);
    return nativeCall(function (id) { N.requestToken(id); });
  }
  function signIn() { tok = null; return nativeCall(function (id) { N.signIn(id); }); }

  // ---------- HTTP ----------
  function http(method, url, body, write, retried) {
    return getToken(!!retried).catch(function (e) {
      // No signal: the token can't be refreshed. That is "offline", not a sign-in problem.
      if (navigator.onLine === false) { var o = new Error("offline"); o.code = "offline"; throw o; }
      throw e;
    }).then(function (t) {
      return fetch(url, {
        method: method,
        headers: { "Authorization": "Bearer " + t, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined
      }).catch(function () { var e = new Error("offline"); e.code = "offline"; throw e; });
    }).then(function (r) {
      if (r.status === 401 && !retried) return http(method, url, body, write, true);
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.ok) return j;
        var msg = (j.error && j.error.message) || ("HTTP " + r.status);
        var e = new Error(msg);
        if (r.status === 403 && /insufficient|scope/i.test(msg)) e.code = "scope";
        else if (r.status === 403 && /has not been used|is disabled|accessNotConfigured/i.test(msg)) e.code = "api_off";
        else e.code = r.status === 403 ? (write ? "view_only" : "no_access") : r.status === 404 ? "sheet_not_found" : "tool_error";
        throw e;
      });
    });
  }
  function api(method, path, body, write) { return http(method, SHEETS + window.BD_SHEET + path, body, write); }
  function rng(r) { return "/values/" + encodeURIComponent(r); }

  var tools = {
    get_values: function (i) {
      // Another sheet (such as the costs book) can be read by giving its id; the bookings sheet is the default.
      var url = SHEETS + (i.spreadsheetId || window.BD_SHEET) + rng(i.range);
      return http("GET", url, null, false).then(function (j) { return { values: j.values || [] }; });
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

  // ---------- sheet checks ----------
  // Opens a sheet: checks the Bookings and Payments tabs, remembers the Bookings tab id,
  // and asks Drive whether this account can edit it (Viewer = read-only mode).
  function openSheet(id) {
    window.BD_SHEET = id;
    var meta = api("GET", "?fields=properties.title,sheets.properties(sheetId,title)", null, false);
    var cap = http("GET", DRIVE + "/" + encodeURIComponent(id) + "?fields=capabilities(canEdit)&supportsAllDrives=true", null, false)
      .then(function (j) { return !!(j.capabilities && j.capabilities.canEdit); })
      .catch(function () { return null; }); // unknown: allow editing, a write error still explains itself
    return Promise.all([meta, cap]).then(function (r) {
      var j = r[0], tabs = {};
      (j.sheets || []).forEach(function (s) { tabs[s.properties.title] = s.properties.sheetId; });
      window.BD_SHEET_NAME = (j.properties && j.properties.title) || "Untitled sheet";
      if (tabs.Bookings === undefined || tabs.Payments === undefined) {
        var e = new Error("“" + window.BD_SHEET_NAME + "” doesn't have the Bookings and Payments tabs Booking Desk needs.");
        e.code = "tabs"; throw e;
      }
      window.BD_BOOKINGS_GID = tabs.Bookings;
      window.BD_ACCESS = r[1] === false ? "viewer" : "editor";
      try { localStorage.setItem("bd_meta_" + id, JSON.stringify({ name: window.BD_SHEET_NAME, gid: tabs.Bookings, access: window.BD_ACCESS })); } catch (e) {}
    });
  }
  // Offline start: use what was learned the last time this sheet opened. Returns false if nothing was kept.
  function restoreMeta(id) {
    try {
      var m = JSON.parse(localStorage.getItem("bd_meta_" + id) || "null");
      if (!m) return false;
      window.BD_SHEET = id; window.BD_SHEET_NAME = m.name || "Saved sheet"; window.BD_BOOKINGS_GID = m.gid; window.BD_ACCESS = m.access === "viewer" ? "viewer" : "editor";
      return true;
    } catch (e) { return false; }
  }

  function friendly(e) {
    var c = e && e.code, m = (e && e.message) || "Something went wrong.";
    if (/code 10\b/.test(m)) return m + " The app's Google sign-in setup doesn't match this build: check the Android client's package name and SHA-1 in Google Cloud.";
    if (c === "scope") return "Google didn't give the app permission to see your sheets. Sign in again and allow every permission on Google's screen.";
    if (c === "api_off") return "The Google Drive or Sheets API is turned off in the app's Google Cloud project. Turn it on, then try again.";
    if (c === "no_access") return "Your Google account can't open this sheet. Ask the owner to share it with you.";
    if (c === "sheet_not_found") return "That sheet no longer exists or was moved to the bin.";
    if (c === "offline") return "No internet connection.";
    return m;
  }

  // ---------- full-screen panels ----------
  var CSS =
    ".bdp{position:fixed;inset:0;z-index:50;background:#fff;color:#222;font-family:var(--f,sans-serif);display:flex;flex-direction:column;" +
    "padding:max(28px,env(safe-area-inset-top,0px)) 24px calc(24px + env(safe-area-inset-bottom,0px));overflow-y:auto}" +
    ".bdp h1{font-size:1.75rem;font-weight:800;margin:0;letter-spacing:-.02em}" +
    ".bdp p{margin:0;line-height:1.45}.bdp .mut{color:#717171}.bdp .err{color:#c13515}.bdp .err:empty{display:none}" +
    ".bdp .btn{font:inherit;font-weight:700;font-size:1rem;padding:15px;border:0;border-radius:12px;color:#fff;background:linear-gradient(90deg,#e61e4d,#d70466);cursor:pointer;width:100%}" +
    ".bdp .btn:disabled{opacity:.5}.bdp .lnk{font:inherit;font-weight:700;background:none;border:0;padding:0;color:#222;text-decoration:underline;cursor:pointer}" +
    ".bdp .logo{width:72px;height:72px;border-radius:20px;background:linear-gradient(135deg,#ff385c,#d70466);display:grid;place-items:center;color:#fff}" +
    ".bdp .logo svg{width:38px;height:38px}" +
    ".bdp .srch{font:inherit;font-size:16px;padding:13px 14px;border:1px solid #b0b0b0;border-radius:12px;width:100%;box-sizing:border-box}" +
    ".bdp ul{list-style:none;margin:0;padding:0;display:grid;gap:8px}" +
    ".bdp li button{all:unset;box-sizing:border-box;width:100%;display:grid;grid-template-columns:40px 1fr auto;gap:12px;align-items:center;padding:12px;border:1px solid #ddd;border-radius:12px;cursor:pointer}" +
    ".bdp li button:active{background:#f7f7f7}.bdp li .ic{width:40px;height:40px;border-radius:10px;background:#e6f4ea;color:#188038;display:grid;place-items:center}" +
    ".bdp li .ic svg{width:22px;height:22px}.bdp li b{display:block;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
    ".bdp li small{display:block;color:#717171;font-size:.8rem;margin-top:2px}.bdp li .st{font-size:.8rem;color:#717171}" +
    ".bdp .spin{width:28px;height:28px;border:3px solid #eee;border-top-color:#ff385c;border-radius:50%;animation:bdspin .9s linear infinite}" +
    "@keyframes bdspin{to{transform:rotate(360deg)}}";
  function panel(html) {
    if (!document.getElementById("bdcss")) { var st = document.createElement("style"); st.id = "bdcss"; st.textContent = CSS; document.head.appendChild(st); }
    var old = document.getElementById("bdpanel"); if (old) old.remove();
    var box = document.createElement("div"); box.id = "bdpanel"; box.className = "bdp"; box.innerHTML = html;
    document.body.appendChild(box); return box;
  }
  function closePanel() { var p = document.getElementById("bdpanel"); if (p) p.remove(); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  var ICON_CAL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="17" rx="3"/><path d="M3 9h18M8 2v4M16 2v4"/></svg>';
  var ICON_SHEET = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M4 9h16M4 15h16M10 9v12"/></svg>';

  // Screen 1: welcome + sign in.
  function welcome(errMsg) {
    return new Promise(function (resolve) {
      var box = panel(
        '<div style="flex:1;display:flex;flex-direction:column;justify-content:center;gap:18px">' +
          '<div class="logo">' + ICON_CAL + '</div>' +
          '<h1>Booking Desk</h1>' +
          '<p class="mut">Today\'s guests, every booking and one-tap calling, straight from your own Google Sheet.</p>' +
        '</div>' +
        '<div style="display:grid;gap:12px">' +
          '<p class="err" role="alert" id="bderr"></p>' +
          '<button class="btn" id="bdgo" type="button">Sign in with Google</button>' +
          '<p class="mut" style="font-size:.85rem;text-align:center">Next, you\'ll pick the sheet that holds your bookings.</p>' +
        '</div>');
      var go = box.querySelector("#bdgo"), err = box.querySelector("#bderr");
      if (errMsg) err.textContent = errMsg;
      go.addEventListener("click", function () {
        go.disabled = true; go.textContent = "Signing in…"; err.textContent = "";
        signIn().then(function () { resolve(); }).catch(function (e) {
          err.textContent = friendly(e); go.disabled = false; go.textContent = "Sign in with Google";
        });
      });
    });
  }

  // Screen 2: choose a sheet from the user's Drive.
  function picker(errMsg, canCancel, opts) {
    return new Promise(function (resolve) {
      var email = N.getAccount();
      var box = panel(
        '<div style="display:grid;gap:16px">' +
          (canCancel ? '<div><button class="lnk" id="bdcancel" type="button">‹ Back</button></div>' : '') +
          '<div style="display:grid;gap:6px"><h1>' + (opts ? 'Choose your costs sheet' : 'Choose your sheet') + '</h1>' +
          '<p class="mut">Signed in as <b style="color:#222">' + esc(email) + '</b>' + (opts ? '' : ' · <button class="lnk" id="bdswitch" type="button">Switch</button>') + '</p></div>' +
          '<input class="srch" id="bdq" type="search" placeholder="Search your Google Sheets" autocomplete="off" aria-label="Search your Google Sheets">' +
          '<p class="err" role="alert" id="bderr"></p>' +
          '<ul id="bdlist" aria-label="Your Google Sheets"></ul>' +
          '<div id="bdmore"></div>' +
        '</div>');
      var list = box.querySelector("#bdlist"), err = box.querySelector("#bderr"), q = box.querySelector("#bdq"), more = box.querySelector("#bdmore");
      var busy = false, reqNo = 0;
      function showErr(m, withTemplate) {
        err.innerHTML = esc(m) + (withTemplate ? ' <a href="' + README + '" style="color:inherit;font-weight:700">See what the sheet needs</a>' : "");
      }
      if (errMsg) showErr(errMsg, /tabs/.test(errMsg));
      if (canCancel) box.querySelector("#bdcancel").addEventListener("click", function () {
        if (busy) return;
        if (opts) { closePanel(); resolve(null); return; }
        history.replaceState(null, "", location.pathname + "#dashboard"); location.reload();
      });
      var sw = box.querySelector("#bdswitch");
      if (sw) sw.addEventListener("click", function () {
        if (busy) return;
        signIn().then(function () { location.reload(); }).catch(function (e) { showErr(friendly(e)); });
      });

      function when(iso) {
        if (!iso) return "";
        var d = new Date(iso), days = Math.floor((Date.now() - d.getTime()) / 86400000);
        if (days < 1) return "Edited today";
        if (days < 2) return "Edited yesterday";
        return "Edited " + d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
      }
      function row(f) {
        var li = document.createElement("li");
        var owner = f.owners && f.owners[0] && !f.owners[0].me ? " · " + f.owners[0].displayName : "";
        li.innerHTML = '<button type="button"><span class="ic">' + ICON_SHEET + '</span><span style="min-width:0"><b>' + esc(f.name) + '</b><small>' + esc(when(f.modifiedTime) + owner) + '</small></span><span class="st"></span></button>';
        var b = li.querySelector("button"), st = li.querySelector(".st");
        b.addEventListener("click", function () {
          if (busy) return;
          if (opts) { closePanel(); resolve({ id: f.id, name: f.name }); return; }
          busy = true; err.textContent = ""; st.textContent = "Checking…";
          openSheet(f.id).then(function () {
            N.setSheetId(f.id); resolve();
          }).catch(function (e) {
            busy = false; st.textContent = ""; showErr(friendly(e), e.code === "tabs");
            err.scrollIntoView({ block: "center" });
          });
        });
        return li;
      }
      function load(term, pageToken) {
        var my = ++reqNo;
        var qs = "mimeType='application/vnd.google-apps.spreadsheet' and trashed=false";
        if (term) qs += " and name contains '" + term.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
        var url = DRIVE + "?q=" + encodeURIComponent(qs) + "&orderBy=" + encodeURIComponent("modifiedTime desc") +
          "&pageSize=50&fields=" + encodeURIComponent("nextPageToken,files(id,name,modifiedTime,owners(displayName,me))") +
          "&supportsAllDrives=true&includeItemsFromAllDrives=true" + (pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : "");
        if (!pageToken) list.innerHTML = '<li style="display:grid;place-items:center;padding:24px"><div class="spin"></div></li>';
        more.innerHTML = "";
        http("GET", url, null, false).then(function (j) {
          if (my !== reqNo) return;
          if (!pageToken) list.innerHTML = "";
          (j.files || []).forEach(function (f) { list.appendChild(row(f)); });
          if (!list.children.length) {
            list.innerHTML = '<li class="mut" style="padding:8px 2px">' + (term ? "No sheets match “" + esc(term) + "”." :
              'No Google Sheets in this account yet. <a href="' + README + '" style="color:#222;font-weight:700">See what the sheet needs</a>') + "</li>";
          }
          if (j.nextPageToken) {
            var m = document.createElement("button"); m.className = "lnk"; m.type = "button"; m.textContent = "Show more";
            m.addEventListener("click", function () { load(term, j.nextPageToken); });
            more.appendChild(m);
          }
        }).catch(function (e) {
          if (my !== reqNo) return;
          list.innerHTML = ""; showErr(friendly(e));
          var r = document.createElement("button"); r.className = "lnk"; r.type = "button"; r.textContent = "Try again";
          r.addEventListener("click", function () { err.textContent = ""; load(term); });
          more.appendChild(r);
        });
      }
      var qt = null;
      q.addEventListener("input", function () { clearTimeout(qt); qt = setTimeout(function () { load(q.value.trim()); }, 300); });
      load("");
    });
  }

  // Screen 3: loading, removed by the app once the first read of the sheet finishes.
  function loading() {
    panel('<div style="flex:1;display:flex;flex-direction:column;justify-content:center;align-items:center;gap:16px;text-align:center">' +
      '<div class="spin"></div><p class="mut">' + (window.BD_SHEET_NAME ? 'Loading bookings from<br><b style="color:#222">' + esc(window.BD_SHEET_NAME) + '</b>' : 'Loading your bookings…') + '</p></div>');
  }

  // ---------- used by index.html (Settings, viewer mode, loading) ----------
  window.BDApp = {
    info: function () {
      return { email: N ? N.getAccount() : "", sheetName: window.BD_SHEET_NAME, sheetUrl: window.BD_SHEET_URL(),
               access: window.BD_ACCESS, version: N ? N.version() : "" };
    },
    loaded: function () { closePanel(); },
    pickCostSheet: function () { return picker("", true, { costs: true }); },
    changeSheet: function () { location.replace(location.pathname + "#pick"); location.reload(); },
    switchAccount: function () { return signIn().then(function () { location.replace(location.pathname + "#dashboard"); location.reload(); }); },
    signOut: function () { if (N) N.signOut(); location.replace(location.pathname + "#dashboard"); location.reload(); }
  };

  function start() {
    var wantPick = location.hash === "#pick";
    var signedIn = N.getAccount() ? Promise.resolve() : welcome("");
    return signedIn.then(function () {
      if (window.BD_SHEET && !wantPick) {
        loading();
        return openSheet(window.BD_SHEET).catch(function (e) {
          if (e.code === "offline" && restoreMeta(window.BD_SHEET)) return;
          if (e.code === "signin") return welcome(friendly(e)).then(start);
          return picker(friendly(e), false);
        });
      }
      return picker("", wantPick && !!window.BD_SHEET);
    }).then(function () {
      if (location.hash === "#pick") history.replaceState(null, "", location.pathname + "#dashboard");
      loading();
      var a = document.getElementById("bdsheetlink"); if (a) a.href = window.BD_SHEET_URL();
    });
  }

  window.claude = {
    use: function () {
      if (!N) return Promise.resolve(null);
      return start().then(function () { return mcp; });
    }
  };
})();
