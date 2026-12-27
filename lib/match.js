// lib/match.js — 目标解析、课程粗筛与教学班(教师/班号/时间)精筛
//
// 支持两种 config.targets 写法：
// 1) 推荐（数组，每门课一条独立规则，规则内已填字段为 AND 关系，单字段内逗号分隔为 OR/优先级）：
//    "targets": [
//      { "kch": "12003190", "kw": "大学物理", "teacher": "张三,李四", "cls": "02", "jxbmc": "", "sksj": "星期二", "jxb": "", "njdm_id": "" }
//    ]
// 2) 兼容旧版（单个对象）：
//    "targets": { "kch": "", "jxb": "", "kw": "", "njdm_id": "", "teacher": "", "cls": "", "jxbmc": "", "sksj": "" }
'use strict';

function isKch(v) { return /^\d+$/.test(String(v)); }

function isJxb(v) { return /^[0-9A-Fa-f]{32}$/.test(String(v)); }

// 字段值（字符串 / 数组）拆成条目列表，逗号、中文逗号、换行皆可分隔
function splitList(v) {
  if (v == null) return [];
  if (Array.isArray(v)) {
    var arr = [];
    for (var i = 0; i < v.length; i++) {
      var s = String(v[i] == null ? '' : v[i]).trim();
      if (s) arr.push(s);
    }
    return arr;
  }
  return String(v).split(/[,，\r\n]+/).map(function (s) { return s.trim(); }).filter(Boolean);
}

// 规范化班号：去前导零，'02' 与 '2' 等价
function normCls(s) {
  var digits = String(s == null ? '' : s).replace(/\D+/g, '');
  if (!digits) return '';
  return digits.replace(/^0+(?=\d)/, '');
}

// 从教学班名称 jxbmc 提取末尾班号，如 "(2026-2027-2)-12003190-02" -> "2"
function extractClassSeq(jxbmc) {
  var s = String(jxbmc == null ? '' : jxbmc).trim();
  if (!s) return '';
  var idx = s.lastIndexOf('-');
  if (idx > -1) {
    var tail = normCls(s.slice(idx + 1));
    if (tail) return tail;
  }
  var m = s.match(/(\d+)\s*班?$/);
  return m ? normCls(m[1]) : '';
}

// 解析正方 9.0 详情接口的 jsxx 字段：
// 形如 "00123/张三/教授;00456/李四/讲师" -> ["张三", "李四"]
function parseTeachers(jsxx) {
  var s = String(jsxx == null ? '' : jsxx).trim();
  if (!s) return [];
  var out = [];
  var parts = s.split(/[;；]+/);
  for (var i = 0; i < parts.length; i++) {
    var item = parts[i].trim();
    if (!item) continue;
    var segs = item.split('/');
    var name = segs.length >= 2 ? segs[1].trim() : segs[0].trim();
    if (name && name !== '--' && out.indexOf(name) === -1) out.push(name);
  }
  return out;
}

// 兼容旧 API：从单个对象生成旧版 { list, njdm }
function buildTargets(fields) {
  fields = fields || {};
  var out = [];
  splitList(fields.kch).forEach(function (v) { out.push({ type: 'kch', value: String(v) }); });
  splitList(fields.jxb).forEach(function (v) { out.push({ type: 'jxb', value: String(v).toUpperCase() }); });
  splitList(fields.kw).forEach(function (v) { out.push({ type: 'kw', value: v }); });
  return { list: out, njdm: splitList(fields.njdm_id) };
}

// 兼容旧 API：任一目标命中即返回 true
function matchTarget(targets, course, njdm) {
  if (njdm && njdm.length) {
    var cg = String(course.njdm_id || '');
    if (cg && njdm.indexOf(cg) === -1) return false;
  }
  var kcmc = String(course.kcmc || '');
  var jxbmc = String(course.jxbmc || '');
  var kch = String(course.kch || course.kch_id || '');
  var jxb = String(course.jxb_id || '').toUpperCase();
  return targets.some(function (t) {
    if (t.type === 'kch') return kch === t.value;
    if (t.type === 'jxb') return jxb === t.value;
    return kcmc.indexOf(t.value) > -1 || jxbmc.indexOf(t.value) > -1;
  });
}

// 校验 targets 配置：拒绝旧版单对象混填多个定位字段（kch / jxb / kw / jxbmc），单字段旧对象与新版数组规则放行
function validateTargets(targetsCfg) {
  if (targetsCfg == null || Array.isArray(targetsCfg)) return;
  if (typeof targetsCfg !== 'object') return;
  var locatorKeys = ['kch', 'jxb', 'kw', 'jxbmc'];
  var filled = [];
  for (var i = 0; i < locatorKeys.length; i++) {
    if (splitList(targetsCfg[locatorKeys[i]]).length > 0) filled.push(locatorKeys[i]);
  }
  if (filled.length > 1) {
    throw new Error('旧版单对象 targets 不允许混填多个定位字段(' + filled.join(', ') +
      ')，请拆分为独立的数组规则 targets: [{...}, {...}]');
  }
}

// 新版统一规则构建：同时支持数组规则与旧版单对象配置
function buildRules(targetsCfg, opts) {
  if (opts && opts.strictLegacy) validateTargets(targetsCfg);
  var rules = [];
  if (Array.isArray(targetsCfg)) {
    for (var i = 0; i < targetsCfg.length; i++) {
      var r = normalizeRule(targetsCfg[i], 'rule_' + (i + 1), false);
      if (r) rules.push(r);
    }
    var groups = new Map();
    for (const rule of rules) {
      if (!rule.group) continue;
      if (!groups.has(rule.group)) groups.set(rule.group, []);
      const members = groups.get(rule.group);
      if (members.length && members[0].limit !== rule.limit) throw new Error('同组选课上限不一致');
      members.push(rule);
    }
    for (const members of groups.values()) members.sort((left, right) => left.priority - right.priority);
    return rules.map(rule => rule.group ? groups.get(rule.group).shift() : rule);
  }
  if (targetsCfg && typeof targetsCfg === 'object') {
    var legacy = normalizeRule(targetsCfg, 'rule_1', true);
    if (legacy) rules.push(legacy);
  }
  return rules;
}

function normalizeRule(obj, id, isLegacyOrMode) {
  if (!obj || typeof obj !== 'object') return null;
  var kch = splitList(obj.kch);
  var jxb = splitList(obj.jxb).map(function (v) { return v.toUpperCase(); });
  var kw = splitList(obj.kw);
  var teacher = splitList(obj.teacher);
  var cls = splitList(obj.cls).map(normCls).filter(Boolean);
  var jxbmc = splitList(obj.jxbmc);
  var sksj = splitList(obj.sksj);
  var jxdd = splitList(obj.jxdd);
  var njdm = splitList(obj.njdm_id);
  // 至少要配置一个课程定位条件（kch / jxb / kw / jxbmc）
  if (!kch.length && !jxb.length && !kw.length && !jxbmc.length) return null;
  const group = String(obj.group || '').trim();
  const limit = obj.limit ?? 1;
  const priority = obj.priority ?? 1;
  if (group && (group.length > 32 || !Number.isInteger(limit) || limit < 1 || limit > 999 ||
      !Number.isInteger(priority) || priority < 1 || priority > 999)) throw new Error('选课组上限或优先级无效');
  return {
    ...(group ? { group, limit, priority } : {}),
    id: String(obj.id || id),
    legacyOrMode: !!isLegacyOrMode,
    kch: kch,
    jxb: jxb,
    kw: kw,
    teacher: teacher,
    cls: cls,
    jxbmc: jxbmc,
    sksj: sksj,
    jxdd: jxdd,
    njdm: njdm
  };
}

// 第一步（列表层 PartDisplay 粗筛）：判断一门课程行是否命中某条规则
// 注意：PartDisplay 不含教师姓名与上课时间，teacher/sksj/jxdd 留到详情层 filterDetails 精筛
function matchCourse(rule, course) {
  if (!rule || !course) return false;
  if (rule.njdm.length) {
    var cg = String(course.njdm_id || '');
    if (cg && rule.njdm.indexOf(cg) === -1) return false;
  }
  var kcmc = String(course.kcmc || '');
  var jxbmc = String(course.jxbmc || '');
  var kch = String(course.kch || '');
  var kchId = String(course.kch_id || '');
  var jxb = String(course.jxb_id || '').toUpperCase();

  var kchHit = !rule.kch.length || rule.kch.indexOf(kch) > -1 || rule.kch.indexOf(kchId) > -1;
  var jxbHit = !rule.jxb.length || rule.jxb.indexOf(jxb) > -1;
  var kwHit = !rule.kw.length || rule.kw.some(function (w) {
    return kcmc.indexOf(w) > -1 || jxbmc.indexOf(w) > -1;
  });
  var jxbmcHit = !rule.jxbmc.length || rule.jxbmc.some(function (w) {
    return jxbmc.indexOf(w) > -1;
  });

  if (rule.legacyOrMode) {
    // 兼容旧版单对象：kch/jxb/kw 只要填了其中多个，任一命中即可
    var checks = [];
    if (rule.kch.length) checks.push(kchHit);
    if (rule.jxb.length) checks.push(jxbHit);
    if (rule.kw.length) checks.push(kwHit);
    if (rule.jxbmc.length) checks.push(jxbmcHit);
    return checks.some(Boolean);
  }

  // 新版数组规则：同一条规则内所有已填课程条件均为 AND
  return kchHit && jxbHit && kwHit && jxbmcHit;
}

// 判断规则是否为无精确课程标识(kch/jxb)的模糊规则
function isFuzzyRule(rule) {
  return !!(rule && !rule.kch.length && !rule.jxb.length);
}

// 对单条教学班详情按规则做精筛并计算显式优先级向量与确定性次序键
function scoreDetail(rule, d, idx, tabInfo) {
  if (!rule || !d) return null;

  // 1) jxb_id 精确过滤
  var jxbRank = 0;
  if (rule.jxb.length) {
    var djxb = String(d.jxb_id || '').toUpperCase();
    var jxbIdx = rule.jxb.indexOf(djxb);
    if (jxbIdx === -1) return null;
    jxbRank = jxbIdx;
  }

  // 2) 班号 cls 过滤（如 "02" 匹配 "...-02"，支持顺序优先级）
  var mc = String(d.jxbmc || '');
  var seq = extractClassSeq(mc);
  var clsRank = 0;
  if (rule.cls.length) {
    var clsIdx = seq ? rule.cls.indexOf(seq) : -1;
    if (clsIdx === -1) return null;
    clsRank = clsIdx;
  }

  // 3) 教学班名 jxbmc 包含过滤
  var jxbmcRank = 0;
  if (rule.jxbmc.length) {
    var jmIdx = -1;
    for (var ji = 0; ji < rule.jxbmc.length; ji++) {
      if (mc.indexOf(rule.jxbmc[ji]) > -1) { jmIdx = ji; break; }
    }
    if (jmIdx === -1) return null;
    jxbmcRank = jmIdx;
  }

  // 4) 任课教师 teacher 过滤（并记录优先级索引，靠前的老师优先抢）
  var teacherRank = 0;
  if (rule.teacher.length) {
    var teachers = parseTeachers(d.jsxx || d.jsxm || '');
    var bestIdx = -1;
    for (var ti = 0; ti < rule.teacher.length; ti++) {
      var want = rule.teacher[ti];
      var hit = teachers.some(function (name) { return name.indexOf(want) > -1; });
      if (hit) { bestIdx = ti; break; }
    }
    if (bestIdx === -1) return null;
    teacherRank = bestIdx;
  }

  // 5) 上课时间 sksj 过滤（记录匹配顺位）
  var sksjStr = String(d.sksj || '');
  var sksjRank = 0;
  if (rule.sksj.length) {
    var skIdx = -1;
    for (var si = 0; si < rule.sksj.length; si++) {
      if (sksjStr.indexOf(rule.sksj[si]) > -1) { skIdx = si; break; }
    }
    if (skIdx === -1) return null;
    sksjRank = skIdx;
  }

  // 6) 教学地点/校区 jxdd 过滤（记录匹配顺位）
  var locStr = String(d.jxdd || '') + ' ' + String(d.xqumc || '');
  var jxddRank = 0;
  if (rule.jxdd.length) {
    var ddIdx = -1;
    for (var di = 0; di < rule.jxdd.length; di++) {
      if (locStr.indexOf(rule.jxdd[di]) > -1) { ddIdx = di; break; }
    }
    if (ddIdx === -1) return null;
    jxddRank = ddIdx;
  }

  var clsNum = seq ? parseInt(seq, 10) : 999999;
  if (isNaN(clsNum)) clsNum = 999999;

  return {
    detail: d,
    prio: [teacherRank, clsRank, sksjRank, jxddRank, jxbmcRank, jxbRank],
    clsNum: clsNum,
    jxbmcStr: mc,
    sksjStr: sksjStr,
    jxddStr: locStr.trim(),
    tabKklxdm: String((tabInfo && tabInfo.kklxdm) || d.kklxdm || ''),
    idx: idx || 0,
    tab: tabInfo || null
  };
}

// 仅比较用户规则中的显式偏好优先级（0 表示并列无法区分优先级）
function compareCandidatePriority(a, b) {
  var pa = (a && a.prio) || [];
  var pb = (b && b.prio) || [];
  var len = Math.max(pa.length, pb.length);
  for (var i = 0; i < len; i++) {
    var va = pa[i] || 0;
    var vb = pb[i] || 0;
    if (va !== vb) return va - vb;
  }
  return 0;
}

function cmpStr(a, b) {
  var sa = String(a || '');
  var sb = String(b || '');
  if (sa < sb) return -1;
  if (sa > sb) return 1;
  return 0;
}

// 稳定排序：显式优先级 → 班号 → 教学班名 → 上课时间 → 地点 → 页签类别 → 原索引
function compareRankedCandidates(a, b) {
  var p = compareCandidatePriority(a, b);
  if (p !== 0) return p;
  if (a.clsNum !== b.clsNum) return a.clsNum - b.clsNum;
  var jm = cmpStr(a.jxbmcStr, b.jxbmcStr);
  if (jm !== 0) return jm;
  var sk = cmpStr(a.sksjStr, b.sksjStr);
  if (sk !== 0) return sk;
  var dd = cmpStr(a.jxddStr, b.jxddStr);
  if (dd !== 0) return dd;
  var tk = cmpStr(a.tabKklxdm, b.tabKklxdm);
  if (tk !== 0) return tk;
  return (a.idx || 0) - (b.idx || 0);
}

function rankDetails(rule, details, tabInfo) {
  if (!rule || !Array.isArray(details) || !details.length) return [];
  var matched = [];
  for (var i = 0; i < details.length; i++) {
    var scored = scoreDetail(rule, details[i], i, tabInfo);
    if (scored) matched.push(scored);
  }
  matched.sort(compareRankedCandidates);
  return matched;
}

// 第二步（详情层 cxJxbWithKchZzxkYzb 精筛）：按 jxb / cls / jxbmc / teacher(含优先级) / sksj / jxdd 筛选教学班
function filterDetails(rule, details) {
  return rankDetails(rule, details, null).map(function (x) { return x.detail; });
}

function describeRule(rule) {
  if (!rule) return '';
  var parts = [];
  if (rule.kch.length) parts.push('课程号=' + rule.kch.join('/'));
  if (rule.kw.length) parts.push('关键词=' + rule.kw.join('/'));
  if (rule.teacher.length) parts.push('教师=' + rule.teacher.join('>'));
  if (rule.cls.length) parts.push('班号=' + rule.cls.join('/'));
  if (rule.jxbmc.length) parts.push('教学班=' + rule.jxbmc.join('/'));
  if (rule.sksj.length) parts.push('时间=' + rule.sksj.join('/'));
  if (rule.jxdd.length) parts.push('地点=' + rule.jxdd.join('/'));
  if (rule.jxb.length) parts.push('jxb=' + rule.jxb.map(function (x) { return x.slice(0, 8) + '…'; }).join('/'));
  return parts.join(' | ');
}

module.exports = {
  isKch: isKch,
  isJxb: isJxb,
  splitList: splitList,
  normCls: normCls,
  extractClassSeq: extractClassSeq,
  parseTeachers: parseTeachers,
  buildTargets: buildTargets,
  matchTarget: matchTarget,
  validateTargets: validateTargets,
  buildRules: buildRules,
  isFuzzyRule: isFuzzyRule,
  matchCourse: matchCourse,
  scoreDetail: scoreDetail,
  compareCandidatePriority: compareCandidatePriority,
  compareRankedCandidates: compareRankedCandidates,
  rankDetails: rankDetails,
  filterDetails: filterDetails,
  describeRule: describeRule
};
