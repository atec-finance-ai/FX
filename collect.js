// GitHub Actions에서 신한은행 고시표를 읽어 rates.json / history.json으로 저장합니다.
var cp = require("child_process");
var fs = require("fs");
var os = require("os");
var path = require("path");

var shinhan = require("./shinhan");
var span = require("./span");

var root = __dirname;
var chromePath = process.env.CHROME_PATH || "google-chrome";

function dumpBoard() {
  return new Promise(function (resolve, reject) {
    var args = [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--user-data-dir=" + path.join(os.tmpdir(), "atec-shinhan-profile"),
      "--virtual-time-budget=20000",
      "--timeout=35000",
      "--dump-dom",
      shinhan.BOARD,
    ];
    var child = cp.spawn(chromePath, args);
    var out = [];
    var timer = setTimeout(function () {
      child.kill("SIGKILL");
      reject(new Error("신한은행 조회가 시간 안에 끝나지 않았습니다."));
    }, 60000);
    child.stdout.on("data", function (chunk) {
      out.push(chunk);
    });
    child.on("error", function (error) {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", function () {
      clearTimeout(timer);
      resolve(Buffer.concat(out).toString("utf8"));
    });
  });
}

dumpBoard()
  .then(function (html) {
    var parsed = shinhan.parseShinhan(html);
    if (!parsed.rates.USD) {
      throw new Error("신한은행 고시표에서 달러 매매기준율을 찾지 못했습니다. (받은 길이 " + html.length + ")");
    }
    span.init(path.join(root, "shinhan-history.json"));
    var history = span.upsert(parsed);
    parsed.source = "신한은행";
    parsed.kind = "매매기준율";
    parsed.board = shinhan.BOARD;
    parsed.fetchedAt = Date.now();
    parsed.history = history;
    parsed.spanReady = true;
    parsed.spanPending = 0;
    var prev = {};
    try {
      prev = JSON.parse(fs.readFileSync(path.join(root, "rates.json"), "utf8"));
    } catch (error) {}
    parsed.recent = shinhan.pushRecent(prev.recent, parsed, 30);
    fs.writeFileSync(path.join(root, "rates.json"), JSON.stringify(parsed));
    fs.writeFileSync(
      path.join(root, "history.json"),
      JSON.stringify({ history: history, spanReady: true, spanPending: 0 })
    );
    console.log("saved round " + parsed.round + " USD " + parsed.rates.USD + " at " + parsed.postedAt);
  })
  .catch(function (error) {
    console.error(error.message || error);
    process.exit(1);
  });
