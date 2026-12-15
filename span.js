var fs = require("fs");
var http = require("http");
var net = require("net");
var crypto = require("crypto");
var cp = require("child_process");
var path = require("path");

var historyPath = "";
var rows = [];
var state = { ready: false, pending: 0, error: "" };
var port = 9337;

function sleep(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

function pad(n) {
  return (n < 10 ? "0" : "") + n;
}

function iso(date) {
  return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
}

function load() {
  try {
    var parsed = JSON.parse(fs.readFileSync(historyPath, "utf8"));
    rows = Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    rows = [];
  }
}

function save() {
  rows.sort(function (a, b) {
    return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
  });
  if (rows.length > 420) rows = rows.slice(rows.length - 420);
  fs.writeFileSync(historyPath, JSON.stringify(rows));
}

function upsert(sample) {
  var date = sample.postedAt ? sample.postedAt.slice(0, 10) : "";
  if (!date) return rows;
  var row = { date: date, rates: sample.rates, round: sample.round || "", postedAt: sample.postedAt };
  var idx = -1;
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].date === date) idx = i;
  }
  if (idx >= 0) rows[idx] = row;
  else rows.push(row);
  save();
  return rows;
}

function weekdayStamps() {
  var end = new Date();
  end.setHours(12, 0, 0, 0);
  var start = new Date(end.getTime());
  start.setMonth(start.getMonth() - 15);
  var dates = [];
  for (var cursor = new Date(start.getTime()); cursor.getTime() <= end.getTime(); cursor.setDate(cursor.getDate() + 1)) {
    var day = cursor.getDay();
    if (day === 0 || day === 6) continue;
    dates.push(iso(cursor).replace(/-/g, ""));
  }
  return dates;
}

function missingDates() {
  var have = {};
  for (var i = 0; i < rows.length; i++) have[String(rows[i].date || "").replace(/-/g, "")] = 1;
  var dates = weekdayStamps();
  var missing = [];
  for (var d = 0; d < dates.length; d++) {
    if (!have[dates[d]]) missing.push(dates[d]);
  }
  return missing;
}

function maskFrame(text) {
  var payload = Buffer.from(text, "utf8");
  var mask = crypto.randomBytes(4);
  var header;
  if (payload.length < 126) {
    header = Buffer.from([0x81, payload.length | 0x80]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126 | 0x80;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127 | 0x80;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(payload.length, 6);
  }
  var masked = Buffer.alloc(payload.length);
  for (var i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, masked]);
}

function readFrame(buf) {
  if (buf.length < 2) return null;
  var len = buf[1] & 0x7f;
  var offset = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2);
    offset = 4;
  } else if (len === 127) {
    if (buf.length < 10) return null;
    len = buf.readUInt32BE(6);
    offset = 10;
  }
  if (buf.length < offset + len) return null;
  return { opcode: buf[0] & 0x0f, text: buf.slice(offset, offset + len).toString("utf8"), bytes: offset + len };
}

function connect(wsUrl) {
  var parsed = require("url").parse(wsUrl);
  return new Promise(function (resolve, reject) {
    var socket = net.connect(Number(parsed.port), parsed.hostname);
    var key = crypto.randomBytes(16).toString("base64");
    var headerDone = false;
    var leftover = Buffer.alloc(0);
    var pending = {};
    var nextId = 1;
    socket.on("error", reject);
    socket.on("data", function (chunk) {
      leftover = Buffer.concat([leftover, chunk]);
      if (!headerDone) {
        var cut = leftover.indexOf("\r\n\r\n");
        if (cut < 0) return;
        headerDone = true;
        leftover = leftover.slice(cut + 4);
        resolve(api);
      }
      while (true) {
        var frame = readFrame(leftover);
        if (!frame) break;
        leftover = leftover.slice(frame.bytes);
        if (frame.opcode !== 1) continue;
        try {
          var msg = JSON.parse(frame.text);
          if (msg.id && pending[msg.id]) {
            pending[msg.id](msg);
            delete pending[msg.id];
          }
        } catch (error) {}
      }
    });
    var api = {
      call: function (method, params, timeoutMs) {
        var id = nextId++;
        socket.write(maskFrame(JSON.stringify({ id: id, method: method, params: params || {} })));
        return new Promise(function (res, rej) {
          var timer = setTimeout(function () {
            delete pending[id];
            rej(new Error("고시 기간 조회가 지연되었습니다."));
          }, timeoutMs || 90000);
          pending[id] = function (msg) {
            clearTimeout(timer);
            res(msg);
          };
        });
      },
      close: function () {
        socket.end();
      },
    };
    socket.write(
      "GET " +
        parsed.path +
        " HTTP/1.1\r\nHost: " +
        parsed.host +
        "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: " +
        key +
        "\r\nSec-WebSocket-Version: 13\r\n\r\n"
    );
  });
}

function getJson(urlPath) {
  return new Promise(function (resolve, reject) {
    var req = http.get({ host: "127.0.0.1", port: port, path: urlPath }, function (res) {
      var chunks = [];
      res.on("data", function (d) {
        chunks.push(d);
      });
      res.on("end", function () {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on("error", reject);
  });
}

function buildExpr(dates) {
  return (
    "(async function(){" +
    "var dates=" +
    JSON.stringify(dates) +
    ";var out=[];var want={USD:1,EUR:1,JPY:1,CNY:1,GBP:1};" +
    "for (var i=0;i<dates.length;i++){" +
    "var body={dataHeader:{trxCd:'RSHRC0213A01',language:'ko',subChannel:'51',channelGbn:'D0'},dataBody:{ricInptRootInfo:{serviceType:'GU',serviceCode:'F3730',language:'ko',menuCode:'210501000000',webUri:'/rib/easy/index.jsp',isRule:'N'}," +
    JSON.stringify("조회구분") +
    ":''," +
    JSON.stringify("조회일자") +
    ":dates[i]," +
    JSON.stringify("고시회차") +
    ":''}};try{var res=await fetch('/serviceEndpoint/httpDigital',{method:'POST',headers:{Accept:'application/json','Content-Type':'application/json; charset=UTF-8',submissionid:'sbm_F3730'},body:JSON.stringify(body)});var data=await res.json();" +
    "if(!data.dataHeader||data.dataHeader.result!=='SUCCESS') continue;" +
    "var list=(data.dataBody&&data.dataBody.R_RIBF3730_1)||[];var rates={};" +
    "for(var r=0;r<list.length;r++){var code=list[r][" +
    JSON.stringify("통화CODE") +
    "];if(want[code]) rates[code]=Number(list[r][" +
    JSON.stringify("매매기준환율") +
    "]);}" +
    "if(!rates.USD) continue;var head=(data.dataBody&&data.dataBody.R_RIBF3730)||{};" +
    "out.push({date:dates[i].slice(0,4)+'-'+dates[i].slice(4,6)+'-'+dates[i].slice(6,8),rates:rates,round:String(head[" +
    JSON.stringify("고시회차") +
    "]||'')});}catch(e){}}" +
    "return JSON.stringify(out);})()"
  );
}

function merge(items) {
  var index = {};
  for (var i = 0; i < rows.length; i++) index[rows[i].date] = i;
  for (var n = 0; n < items.length; n++) {
    var item = items[n];
    if (!item || !item.date || !item.rates || !item.rates.USD) continue;
    if (index[item.date] == null) {
      index[item.date] = rows.length;
      rows.push(item);
    } else if (!rows[index[item.date]].postedAt) {
      rows[index[item.date]] = item;
    }
  }
  save();
}

function waitForList() {
  var tries = 0;
  function once() {
    return getJson("/json").then(
      function (list) {
        return list;
      },
      function () {
        tries += 1;
        if (tries > 20) throw new Error("고시 기간 화면을 열지 못했습니다.");
        return sleep(400).then(once);
      }
    );
  }
  return once();
}

function pull(chromePath, dates) {
  var profile = path.join(process.env.TEMP || ".", "atec-shinhan-span");
  var child = cp.spawn(
    chromePath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--remote-debugging-port=" + port,
      "--remote-allow-origins=*",
      "--user-data-dir=" + profile,
      "https://bank.shinhan.com/rib/easy/index.jsp#210501000000",
    ],
    { windowsHide: true }
  );
  function stop() {
    cp.spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
  }
  return sleep(1500)
    .then(waitForList)
    .then(function (list) {
      var page = null;
      for (var i = 0; i < list.length; i++) {
        if (list[i].type === "page" && list[i].webSocketDebuggerUrl) page = list[i];
      }
      if (!page) throw new Error("고시 기간 화면이 없습니다.");
      return connect(page.webSocketDebuggerUrl);
    })
    .then(function (cdp) {
      return sleep(7000)
        .then(function () {
          var chain = Promise.resolve();
          for (var offset = 0; offset < dates.length; offset += 24) {
            (function (chunk) {
              chain = chain.then(function () {
                return cdp
                  .call(
                    "Runtime.evaluate",
                    { expression: buildExpr(chunk), awaitPromise: true, returnByValue: true },
                    120000
                  )
                  .then(function (msg) {
                    var value = msg.result && msg.result.result && msg.result.result.value;
                    var items = [];
                    try {
                      items = JSON.parse(value || "[]");
                    } catch (error) {
                      items = [];
                    }
                    merge(items);
                    state.pending = Math.max(0, state.pending - chunk.length);
                    console.log("span " + rows.length + " days, pending " + state.pending);
                  });
              });
            })(dates.slice(offset, offset + 24));
          }
          return chain.then(function () {
            cdp.close();
            stop();
          });
        })
        .catch(function (error) {
          try {
            cdp.close();
          } catch (e) {}
          stop();
          throw error;
        });
    })
    .catch(function (error) {
      stop();
      throw error;
    });
}

function init(file) {
  historyPath = file;
  load();
}

function start(chromePath) {
  var missing = missingDates();
  state.pending = missing.length;
  if (!missing.length) {
    state.ready = true;
    console.log("span ready " + rows.length);
    return;
  }
  console.log("span backfill " + missing.length);
  pull(chromePath, missing).then(
    function () {
      state.ready = true;
      state.pending = 0;
      console.log("span done " + rows.length);
    },
    function (error) {
      state.ready = true;
      state.error = error.message || "1년 3개월 고시를 끝까지 받지 못했습니다.";
      console.log("span error " + state.error);
    }
  );
}

module.exports = {
  init: init,
  list: function () {
    return rows;
  },
  upsert: upsert,
  start: start,
  status: function () {
    return { ready: state.ready, pending: state.pending, error: state.error };
  },
};
