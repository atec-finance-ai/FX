var BOARD = "https://bank.shinhan.com/rib/easy/index.jsp#210501000000";

function parseShinhan(html) {
  var wanted = { USD: 1, EUR: 1, JPY: 1, CNY: 1, GBP: 1 };
  var rates = {};
  var re = /<tr[\s\S]*?<\/tr>/g;
  var row;
  while ((row = re.exec(html))) {
    var htmlRow = row[0];
    if (htmlRow.indexOf('col_id="통화CODE"') < 0) continue;
    var code = /col_id="통화CODE"[\s\S]*?<p[^>]*>([A-Z]{3})<\/p>/.exec(htmlRow);
    var rate = /col_id="매매기준환율_display"[\s\S]*?<nobr[^>]*>([^<]+)<\/nobr>/.exec(htmlRow);
    if (!code || !rate || !wanted[code[1]]) continue;
    var num = Number(String(rate[1]).replace(/,/g, ""));
    if (num) rates[code[1]] = num;
  }
  var round = "";
  var postedClock = "";
  var opt = /<option>(\d+)회차\s*\(\s*(\d{2}:\d{2}:\d{2})\s*\)/.exec(html);
  if (opt) {
    round = opt[1];
    postedClock = opt[2];
  }
  var postedAt = "";
  var day = /class="w2textbox time">(\d{4})\.(\d{2})\.(\d{2})\s+(\d{2}:\d{2}:\d{2})/.exec(html);
  if (day) postedAt = day[1] + "-" + day[2] + "-" + day[3] + "T" + (postedClock || day[4]) + "+09:00";
  return { rates: rates, round: round, postedAt: postedAt };
}

// 최근 회차 기록: 새 회차를 맨 앞에 넣고 최대 keep개만 남깁니다.
function pushRecent(list, sample, keep) {
  var out = Array.isArray(list) ? list.slice() : [];
  if (!sample || !sample.round || !sample.postedAt) return out;
  var key = sample.postedAt.slice(0, 10) + "#" + sample.round;
  out = out.filter(function (r) {
    return r && r.postedAt && r.postedAt.slice(0, 10) + "#" + r.round !== key;
  });
  out.unshift({ round: sample.round, postedAt: sample.postedAt, rates: sample.rates });
  out.sort(function (a, b) {
    return a.postedAt < b.postedAt ? 1 : a.postedAt > b.postedAt ? -1 : 0;
  });
  return out.slice(0, keep || 30);
}

module.exports = { BOARD: BOARD, parseShinhan: parseShinhan, pushRecent: pushRecent };
