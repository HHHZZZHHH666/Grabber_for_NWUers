// lib/schedule.js — 上课时间/周次解析与冲突判定（从 选课助手.user.js 移植，纯逻辑）
'use strict';

var DAY_MAP = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 };

// 严格周次规格串 -> Set<周数> 或 null（任一 token 无法完整解析或结果为空均返回 null）
// 支持：1-16 / 1-16(单) / 2-16(双) / 1-6(双) / 2-6(单) / 1-16(1-16) / 多段逗号分隔
function parseWeeksStrict(spec) {
  if (spec == null) return null;
  var raw = String(spec).trim();
  if (!raw) return null;
  var weeks = new Set();
  var tokens = raw.split(/[,，]/);
  for (var idx = 0; idx < tokens.length; idx++) {
    var t = tokens[idx].trim().replace(/周/g, '');
    if (!t) return null;
    var added = 0;

    var m = t.match(/^(\d+)(?:-(\d+))?$/);
    if (m) {
      var a = parseInt(m[1], 10);
      var b = m[2] ? parseInt(m[2], 10) : a;
      if (a < 1 || a > b) return null;
      for (var w = a; w <= b; w++) { weeks.add(w); added++; }
      if (!added) return null;
      continue;
    }

    var single = t.match(/^(\d+)(?:-(\d+))?\(单\)$/);
    if (single) {
      var s1 = parseInt(single[1], 10);
      var s2 = single[2] ? parseInt(single[2], 10) : s1;
      if (s1 < 1 || s1 > s2) return null;
      for (var w1 = s1; w1 <= s2; w1++) {
        if (w1 % 2 === 1) { weeks.add(w1); added++; }
      }
      if (!added) return null;
      continue;
    }

    var dual = t.match(/^(\d+)(?:-(\d+))?\(双\)$/);
    if (dual) {
      var d1 = parseInt(dual[1], 10);
      var d2 = dual[2] ? parseInt(dual[2], 10) : d1;
      if (d1 < 1 || d1 > d2) return null;
      for (var w2 = d1; w2 <= d2; w2++) {
        if (w2 % 2 === 0) { weeks.add(w2); added++; }
      }
      if (!added) return null;
      continue;
    }

    var every = t.match(/^(\d+)-(\d+)\((\d+)-(\d+)\)$/);
    if (every) {
      var e1 = parseInt(every[1], 10), e2 = parseInt(every[2], 10);
      var e3 = parseInt(every[3], 10), e4 = parseInt(every[4], 10);
      if (e1 < 1 || e1 > e2 || e3 < 1 || e3 > e4) return null;
      for (var w3 = e3; w3 <= e4; w3++) { weeks.add(w3); added++; }
      if (!added) return null;
      continue;
    }

    return null;
  }
  return weeks.size ? weeks : null;
}

// 周次规格串 -> Set<周数>（兼容旧调用方，无法完整解析时返回空 Set）
function parseWeeks(spec) {
  return parseWeeksStrict(spec) || new Set();
}

// 教学班时间串（可含多个 <br> 或 ;）-> [{day,start,end,weeks}]，任一片段或周次无法完整解析均返回 null
function parseSchedule(str) {
  if (!str) return null;
  var rawParts = String(str).split(/<br\s*\/?>|[;；\r\n]+/i);
  var parts = [];
  for (var p = 0; p < rawParts.length; p++) {
    var trimmed = rawParts[p].trim();
    if (trimmed) parts.push(trimmed);
  }
  if (!parts.length) return null;

  var segs = [];
  for (var i = 0; i < parts.length; i++) {
    var m = parts[i].match(/^星期([一二三四五六日天])第(\d+)(?:-(\d+))?节\{([^}]+)\}$/);
    if (!m) return null;
    var start = parseInt(m[2], 10);
    var end = m[3] ? parseInt(m[3], 10) : start;
    if (start < 1 || start > end) return null;
    var weeks = parseWeeksStrict(m[4]);
    if (!weeks) return null;
    segs.push({
      day: DAY_MAP[m[1]],
      start: start,
      end: end,
      weeks: weeks
    });
  }
  return segs.length ? segs : null;
}

// 两段课表是否时间重叠（同天 + 节次区间相交 + 周次有交集）
function schedulesOverlap(a, b) {
  for (var i = 0; i < a.length; i++) {
    for (var j = 0; j < b.length; j++) {
      var x = a[i], y = b[j];
      if (x.day !== y.day) continue;
      if (!(x.start <= y.end && y.start <= x.end)) continue;
      var has = false;
      x.weeks.forEach(function (w) { if (y.weeks.has(w)) has = true; });
      if (has) return true;
    }
  }
  return false;
}

module.exports = {
  DAY_MAP: DAY_MAP,
  parseWeeksStrict: parseWeeksStrict,
  parseWeeks: parseWeeks,
  parseSchedule: parseSchedule,
  schedulesOverlap: schedulesOverlap
};
