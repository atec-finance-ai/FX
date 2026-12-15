var http = require("http");
var fs = require("fs");
var path = require("path");
var cp = require("child_process");

var span = require("./span");
var root = __dirname;
var port = 8765;
var chromePath = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
var historyPath = path.join(root, "shinhan-history.json");
var rateCache = null;
var ratePending = null;
var RATE_CACHE_MS = 20000;
var parseShinhan = require("./shinhan").parseShinhan;
var pushRecent = require("./shinhan").pushRecent;
var recentRounds = [];

function loadShinhan() {
  if (rateCache && Date.now() - rateCache.fetchedAt < RATE_CACHE_MS) {
    return Promise.resolve(rateCache);
  }
  if (ratePending) return ratePending;
  ratePending = new Promise(function (resolve, reject) {
    var profile = path.join(process.env.TEMP || root, "atec-shinhan-profile");
    var args = [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--user-data-dir=" + profile,
      "--virtual-time-budget=20000",
      "--timeout=35000",
      "--dump-dom",
      "https://bank.shinhan.com/rib/easy/index.jsp#210501000000",
    ];
    var child = cp.spawn(chromePath, args, { windowsHide: true });
    var out = [];
    var settled = false;
    function finish(error, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    }
    var timer = setTimeout(function () {
      cp.spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
      finish(new Error("신한은행 조회가 시간 안에 끝나지 않았습니다."));
    }, 40000);
    child.stdout.on("data", function (chunk) {
      out.push(chunk);
    });
    child.on("error", function (error) {
      finish(error);
    });
    child.on("close", function () {
      var html = Buffer.concat(out).toString("utf8");
      var parsed = parseShinhan(html);
      if (!parsed.rates.USD) {
        finish(new Error("신한은행 고시표에서 달러 매매기준율을 찾지 못했습니다."));
        return;
      }
      parsed.source = "신한은행";
      parsed.kind = "매매기준율";
      parsed.board = "https://bank.shinhan.com/rib/easy/index.jsp#210501000000";
      parsed.fetchedAt = Date.now();
      var status = span.status();
      parsed.history = span.upsert(parsed);
      recentRounds = pushRecent(recentRounds, parsed, 30);
      parsed.recent = recentRounds;
      parsed.spanReady = status.ready;
      parsed.spanPending = status.pending;
      if (status.error) parsed.spanError = status.error;
      rateCache = parsed;
      finish(null, parsed);
    });
  });
  var current = ratePending;
  current.then(
    function () {
      if (ratePending === current) ratePending = null;
    },
    function () {
      if (ratePending === current) ratePending = null;
    }
  );
  return current;
}

function windowsToast(title, message) {
  var t = String(title).replace(/'/g, "''").slice(0, 80);
  var b = String(message).replace(/'/g, "''").slice(0, 180);
  var script =
    "$t='" +
    t +
    "'; $b='" +
    b +
    "'; Add-Type -AssemblyName System.Windows.Forms; $n = New-Object System.Windows.Forms.NotifyIcon; $n.Icon = [System.Drawing.SystemIcons]::Information; $n.Visible = $true; $n.BalloonTipTitle = $t; $n.BalloonTipText = $b; $n.ShowBalloonTip(12000); Start-Sleep -Seconds 13; $n.Dispose()";
  var encoded = Buffer.from(script, "utf16le").toString("base64");
  cp.spawn(
    "powershell.exe",
    ["-NoProfile", "-STA", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
    { windowsHide: true, detached: true, stdio: "ignore" }
  ).unref();
}

function send(res, code, type, body) {
  res.writeHead(code, { "Content-Type": type });
  res.end(body);
}

var server = http.createServer(function (req, res) {
  if (req.method === "GET" && req.url.split("?")[0] === "/history") {
    var status = span.status();
    send(
      res,
      200,
      "application/json; charset=utf-8",
      JSON.stringify({
        history: span.list(),
        spanReady: status.ready,
        spanPending: status.pending,
        spanError: status.error,
      })
    );
    return;
  }

  if (req.method === "GET" && req.url.split("?")[0] === "/rates") {
    loadShinhan().then(
      function (data) {
        send(res, 200, "application/json; charset=utf-8", JSON.stringify(data));
      },
      function (error) {
        send(
          res,
          502,
          "application/json; charset=utf-8",
          JSON.stringify({ ok: false, message: error.message || "신한은행 고시환율을 받지 못했습니다." })
        );
      }
    );
    return;
  }

  if (req.method === "POST" && req.url.split("?")[0] === "/notify") {
    var fromOutside = Boolean(req.headers["cf-connecting-ip"] || req.headers["x-forwarded-for"]);
    var chunks = [];
    var tooBig = false;
    req.on("data", function (chunk) {
      chunks.push(chunk);
      if (Buffer.concat(chunks).length > 2000) tooBig = true;
    });
    req.on("end", function () {
      if (tooBig) {
        send(res, 413, "application/json", '{"ok":false}');
        return;
      }
      var payload = {};
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      } catch (error) {
        send(res, 400, "application/json", '{"ok":false}');
        return;
      }
      if (!fromOutside) {
        windowsToast(payload.title || "ATEC 환율", payload.body || "설정한 환율에 닿았습니다.");
      }
      send(res, 200, "application/json; charset=utf-8", JSON.stringify({ ok: true, local: !fromOutside }));
    });
    return;
  }

  var urlPath = decodeURIComponent(req.url.split("?")[0]);
  if (urlPath === "/") urlPath = "/index.html";
  var file = path.join(root, urlPath);
  if (file.indexOf(root) !== 0) {
    send(res, 403, "text/plain; charset=utf-8", "forbidden");
    return;
  }
  fs.readFile(file, function (err, data) {
    if (err) {
      send(res, 404, "text/plain; charset=utf-8", "not found");
      return;
    }
    var type = file.slice(-5) === ".html" ? "text/html; charset=utf-8" : "text/plain; charset=utf-8";
    send(res, 200, type, data);
  });
});

server.listen(port, "127.0.0.1", function () {
  console.log("listening on http://127.0.0.1:" + port);
  span.init(historyPath);
  span.start(chromePath);
});
