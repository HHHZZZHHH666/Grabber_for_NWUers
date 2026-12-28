// grab.js — 选课抢课独立工具主流程（已针对 NWU 正方教务 9.0 适配加固）
// CLI 和 desktop/worker/runner.cjs 传入配置与档案，createGrabber 返回任务接口。切页间隔由 cfg.tabSwitchIntervalSec（秒）指定。
// 分项由 lib/discovery 解析，tabs / tab_query_start / tab_query 事件供桌面 TaskController 消费。
//
// 流程：载入配置/模板/会话 → （无会话则）弹出浏览器登录 + 采集页面隐藏参数/页签/请求模板 →
// 保存会话 → 用纯 HTTP 请求（带 JSESSIONID/route cookie + ?gnmkdm=N253512）跑抢课循环。
//
// 安全约束：登录出现验证码由用户人工处理；
// 默认 autoDropOnConflict=false，开启后也仅退 kklxdm=10 且 rwlx=2 的可退选修课。
'use strict';
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');
var notifyMod = require('./lib/notify');
var params = require('./lib/params');
var matchLib = require('./lib/match');
var conflictLib = require('./lib/conflict');
var discoveryLib = require('./lib/discovery');

var _playwrightCache = null;
function getPlaywright() {
  if (_playwrightCache) return _playwrightCache;
  try { _playwrightCache = require('playwright'); return _playwrightCache; }
  catch (e) {
    throw new Error('缺少依赖 playwright。请在 grabber 目录运行: npm install');
  }
}

function SessionError(message) { this.name = 'SessionError'; this.message = message || '会话失效'; }
SessionError.prototype = Object.create(Error.prototype);
SessionError.prototype.constructor = SessionError;

function NoClassError(message) { this.name = 'NoClassError'; this.message = message || '无可用教学班'; }
NoClassError.prototype = Object.create(Error.prototype);
NoClassError.prototype.constructor = NoClassError;

function CancelledError(message) { this.name = 'CancelledError'; this.message = message || '任务已取消'; }
CancelledError.prototype = Object.create(Error.prototype);
CancelledError.prototype.constructor = CancelledError;

function normalizeScopeBase(baseUrl) {
  var raw = String(baseUrl || '').trim().replace(/\/+$/, '');
  try {
    var u = new URL(raw);
    return (u.origin + u.pathname).replace(/\/+$/, '').toLowerCase();
  } catch (e) {
    return raw.toLowerCase();
  }
}

function computeScopeDir(dataDir, baseUrl, accountScope) {
  var normBase = normalizeScopeBase(baseUrl);
  var normAcct = String(accountScope || 'default').trim().toLowerCase() || 'default';
  var hash = crypto.createHash('sha256').update(normBase + '|' + normAcct).digest('hex').slice(0, 16);
  return path.join(path.resolve(String(dataDir)), 'sites', hash);
}

function saveJsonAtomic(filePath, obj) {
  var dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  var tmp = filePath + '.' + process.pid + '.' + Date.now() + '.' + Math.random().toString(16).slice(2, 8) + '.tmp';
  var content = JSON.stringify(obj, null, 2);
  try {
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (e) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e2) {}
    throw new Error('原子写入失败(' + path.basename(filePath) + '): ' + e.message);
  }
}

function sanitizeEventValue(val) {
  if (val == null) return val;
  if (typeof val === 'string') return notifyMod.sanitizeLogText(val);
  if (Array.isArray(val)) return val.map(sanitizeEventValue);
  if (typeof val === 'object') {
    var clean = discoveryLib.sanitizeObject(val);
    var out = {};
    var keys = Object.keys(clean);
    for (var i = 0; i < keys.length; i++) {
      out[keys[i]] = sanitizeEventValue(clean[keys[i]]);
    }
    return out;
  }
  return val;
}

function createMemoryLogger() {
  var lines = [];
  var notifications = [];
  function log(msg, level) {
    lines.push({ t: Date.now(), level: level || 'info', msg: String(msg) });
  }
  function notify(title, body) {
    notifications.push({ t: Date.now(), title: String(title || ''), body: String(body || '') });
    log('[通知] ' + title + (body ? ' - ' + body : ''), 'warn');
  }
  return { log: log, notify: notify, lines: lines, notifications: notifications };
}

function cancellableSleep(ms) {
  return new Promise(function (resolve) {
    var t = setTimeout(function () {
      clearTimeout(t);
      resolve();
    }, ms);
  });
}

function resolveStrictBool(obj, key, defaultVal) {
  if (!obj || !Object.prototype.hasOwnProperty.call(obj, key) || obj[key] === undefined) {
    return defaultVal;
  }
  var v = obj[key];
  if (typeof v !== 'boolean') {
    throw new Error('配置项 ' + key + ' 只允许布尔值(true/false)，当前值非法: ' +
      (v === null ? 'null' : JSON.stringify(v)));
  }
  return v;
}

function validateConfig(rawCfg) {
  var cfg = Object.assign({}, rawCfg || {});
  cfg.base = String(cfg.base || '').replace(/\/+$/, '');
  if (!cfg.base) throw new Error('config.json 缺少 base');
  cfg.indexPath = cfg.indexPath || '/xsxk/zzxkyzb_cxZzxkYzbIndex.html';
  cfg.gnmkdm = cfg.gnmkdm || 'N253512';
  cfg.dryRun = resolveStrictBool(cfg, 'dryRun', true);
  cfg.autoDropOnConflict = resolveStrictBool(cfg, 'autoDropOnConflict', false);
  cfg.checkSeat = resolveStrictBool(cfg, 'checkSeat', true);
  // 兼容未配置间隔的旧档案，非法值沿用默认值，避免影响分项查询。
  if (!Number.isFinite(cfg.tabSwitchIntervalSec) || cfg.tabSwitchIntervalSec < 0) {
    cfg.tabSwitchIntervalSec = 0.7;
  }
  matchLib.validateTargets(cfg.targets);
  return cfg;
}

function trimId(v) {
  return v == null ? '' : String(v).trim();
}

function isSameCourse(a, b) {
  if (!a || !b) return false;
  var aId = trimId(a.kch_id);
  var bId = trimId(b.kch_id);
  if (aId && bId) return aId === bId;
  var aKch = trimId(a.kch);
  var bKch = trimId(b.kch);
  if (aKch && bKch) return aKch === bKch;
  return false;
}

function getCourseKey(course) {
  if (!course) return '';
  var kch = trimId(course.kch);
  if (kch) return kch;
  var kchId = trimId(course.kch_id);
  if (kchId) return kchId;
  return trimId(course.jxb_id) || trimId(course.kcmc);
}

function parseNonNegInt(v) {
  if (typeof v === 'number') {
    return Number.isInteger(v) && v >= 0 ? v : null;
  }
  if (typeof v === 'string') {
    var s = v.trim();
    if (!/^\d+$/.test(s)) return null;
    var n = Number(s);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  }
  return null;
}

function computeSeat(detail) {
  var cap = parseNonNegInt(detail && detail.jxbrl);
  var used = parseNonNegInt(detail && detail.yxzrs);
  if (cap === null || used === null) return { known: false, cap: null, used: null, seat: null };
  return { known: true, cap: cap, used: used, seat: Math.max(0, cap - used) };
}

function classifyCandidates(matched, checkSeat, minSeat) {
  var stats = { noCred: 0, unknownSeat: 0, lowSeat: 0 };
  var list = Array.isArray(matched) ? matched : [];
  var threshold = Math.max(1, parseInt(minSeat, 10) || 1);
  for (var i = 0; i < list.length; i++) {
    var d = list[i];
    if (!d || !d.do_jxb_id || !String(d.do_jxb_id).trim()) {
      stats.noCred++;
      continue;
    }
    var seatInfo = computeSeat(d);
    if (!seatInfo.known) {
      stats.unknownSeat++;
    } else if (checkSeat && seatInfo.seat < threshold) {
      stats.lowSeat++;
    }
  }
  return stats;
}

function formatSkipSummary(stats) {
  stats = stats || { noCred: 0, unknownSeat: 0, lowSeat: 0 };
  var parts = [];
  if (stats.noCred > 0) parts.push('缺少提交凭据 ' + stats.noCred + ' 个');
  if (stats.unknownSeat > 0) parts.push('余量未知 ' + stats.unknownSeat + ' 个');
  if (stats.lowSeat > 0) parts.push('余量不足 ' + stats.lowSeat + ' 个');

  if (parts.length === 1) {
    if (stats.noCred > 0) return { tag: '[缺少提交凭据]', level: 'warn', text: parts[0] };
    if (stats.unknownSeat > 0) return { tag: '[余量未知]', level: 'warn', text: parts[0] };
    return { tag: '[余量不足]', level: 'dim', text: parts[0] };
  }
  if (parts.length > 1) {
    return { tag: '[候选班未就绪]', level: 'warn', text: parts.join('、') };
  }
  return { tag: '[候选班未就绪]', level: 'dim', text: '无可用候选班' };
}

function stripTemplateSecrets(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  var out = params.deepCopy(obj);
  if (out && typeof out === 'object') {
    delete out.jxb_ids;
    delete out.do_jxb_id;
  }
  return out;
}

function loadConfigFile() {
  var file = path.join(__dirname, 'config.json');
  var cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    console.error('无法读取 config.json: ' + e.message);
    process.exit(1);
  }
  return cfg;
}

function createGrabber(options) {
  options = options || {};
  var cfg = validateConfig(options.cfg || {});
  var logger = options.logger || createMemoryLogger();
  var rawLog = logger.log;
  var rawNotify = logger.notify;
  var beep = typeof options.beep === 'function' ? options.beep : function () {};
  var clock = options.clock || {};
  var now = typeof clock.now === 'function' ? clock.now : function () { return Date.now(); };
  var onEvent = typeof options.onEvent === 'function' ? options.onEvent : null;
  var dataDir = options.dataDir ? path.resolve(String(options.dataDir)) : '';
  var accountScope = options.accountScope != null
    ? String(options.accountScope).trim()
    : (cfg.login && cfg.login.username ? String(cfg.login.username).trim() : '');
  var noPersist = !!options.noPersist;
  var storageDir = options.storageDir
    ? path.resolve(String(options.storageDir))
    : (dataDir ? computeScopeDir(dataDir, cfg.base, accountScope) : __dirname);
  var eventSeq = 0;

  function emitEvent(type, payload) {
    var safePayload = sanitizeEventValue(payload || {});
    var evt = Object.assign({ seq: ++eventSeq, ts: now(), type: String(type) }, safePayload);
    if (onEvent) {
      try { onEvent(evt); } catch (e) {}
    }
    return evt;
  }

  function log(msg, level) {
    var lv = level || 'info';
    var safeMsg = notifyMod.sanitizeLogText(msg);
    rawLog(safeMsg, lv);
    emitEvent('log', { level: lv, msg: safeMsg });
  }

  function notify(title, body) {
    var safeTitle = notifyMod.sanitizeLogText(title);
    var safeBody = notifyMod.sanitizeLogText(body || '');
    rawNotify(safeTitle, safeBody);
  }

  var activeTimers = new Set();
  function clearAllTimers() {
    activeTimers.forEach(function (entry) {
      clearTimeout(entry.timer);
      activeTimers.delete(entry);
      try { entry.resolve(); } catch (e) {}
    });
  }
  function managedSleep(ms) {
    if (state && state.stopped) return Promise.resolve();
    return new Promise(function (resolve) {
      var entry = { timer: null, resolve: resolve };
      entry.timer = setTimeout(function () {
        activeTimers.delete(entry);
        resolve();
      }, ms);
      activeTimers.add(entry);
    });
  }
  var sleep = typeof clock.sleep === 'function' ? clock.sleep : managedSleep;
  var maxRounds = Math.max(0, parseInt(options.maxRounds, 10) || 0);
  var bindProcessExit = !!options.bindProcessExit;
  var ensureLoginOverride = typeof options.ensureLogin === 'function' ? options.ensureLogin : null;
  var discoverOverride = typeof options.discover === 'function' ? options.discover : null;
  var launchBrowserOverride = typeof options.launchBrowser === 'function' ? options.launchBrowser : null;
  var makeRequestContextOverride = typeof options.makeRequestContext === 'function' ? options.makeRequestContext : null;

  var activeBrowser = null;
  var activeContext = null;
  var activeRc = null;
  var inFlightSubmits = Object.create(null);
  var stopPromise = null;
  var stoppedEmitted = false;
  var currentPhase = 'idle';
  var tabRuntimeInfo = Object.create(null);

  function setPhase(phase, message) {
    currentPhase = phase;
    emitEvent('phase', { phase: phase, message: message || '' });
  }

  function emitStopped(reason) {
    if (stoppedEmitted) return;
    stoppedEmitted = true;
    var holds = Object.keys(state.manualHold).filter(function (k) { return !!state.manualHold[k]; });
    setPhase('stopped', reason || '已停止');
    emitEvent('stopped', {
      reason: reason || 'stopped',
      exitCode: state.exitCode,
      pendingManualHold: holds
    });
  }

  function toPublicTab(tab) {
    var key = tab && tab.key ? String(tab.key) : '';
    var rt = key && tabRuntimeInfo[key] ? tabRuntimeInfo[key] : null;
    return {
      key: key,
      kklxdm: String((tab && tab.kklxdm) || ''),
      name: String((tab && tab.name) || ('类别' + ((tab && tab.kklxdm) || ''))),
      count: rt && typeof rt.count === 'number' ? rt.count : null,
      status: rt ? rt.status : 'idle',
      updatedAt: rt ? rt.updatedAt : (tab && tab.capturedAt ? Number(tab.capturedAt) : 0),
      error: rt && rt.error ? rt.error : ''
    };
  }

  function emitTabsSnapshot(source) {
    var tabs = discovery.getCandidateTabs().map(toPublicTab);
    emitEvent('tabs', {
      tabs: tabs,
      source: source || 'discovery',
      discoveredAt: now()
    });
    return tabs;
  }

  function emitTargetStatus(rule, course, status, summary, extra) {
    extra = extra || {};
    var courseKey = course ? getCourseKey(course) : String(extra.courseKey || '');
    emitEvent('target_status', {
      ruleId: rule && rule.id ? String(rule.id) : String(extra.ruleId || ''),
      courseKey: courseKey,
      kch_id: course ? String(course.kch_id || '') : String(extra.kch_id || ''),
      kch: course ? String(course.kch || course.kch_id || '') : String(extra.kch || ''),
      kcmc: course ? String(course.kcmc || '') : String(extra.kcmc || ''),
      status: status,
      summary: summary || '',
      candidates: Array.isArray(extra.candidates) ? extra.candidates.slice(0, 8) : undefined,
      updatedAt: now()
    });
  }

  var initTpl = options.templates || {};
  var discovery = discoveryLib.createDiscovery({ now: now, initialTemplates: initTpl });
  var templates = {
    ctx: null,
    query: null,
    submit: null,
    xkkz: null,
    pageParams: null,
    tabs: [],
    tabParamsByKey: {}
  };
  discovery.syncToTemplates(templates);

  var manualHoldsFileName = cfg.manualHoldsFile || 'manual-holds.json';
  var persistManualHoldsOverride = typeof options.persistManualHolds === 'function' ? options.persistManualHolds : null;
  var shouldPersistManualHolds = !noPersist && (!!dataDir || !!options.storageDir || !!options.persistManualHold || !!persistManualHoldsOverride);
  var manualHoldRecords = [];
  var manualHoldsCorrupted = false;
  var manualHoldsError = '';

  function buildCorruptedHoldMessage(targetPath, detail) {
    return '待核对记录文件不可读或格式损坏（' + targetPath + '：' + (detail || '格式异常') + '）。已保留原文件并阻止该档案的正式写操作（仍允许只读核对）；请先登录教务系统核对课表，再手动检查、备份并修复或移走该文件后重试。';
  }

  function inspectManualHoldsFile(filePath) {
    if (!fs.existsSync(filePath)) {
      return { exists: false, ok: true, corrupted: false, holds: [], error: '' };
    }
    var rawText;
    try {
      rawText = fs.readFileSync(filePath, 'utf8');
    } catch (e) {
      return { exists: true, ok: false, corrupted: true, holds: [], error: e && e.message ? e.message : String(e) };
    }
    var parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (e) {
      return { exists: true, ok: false, corrupted: true, holds: [], error: 'JSON 解析失败: ' + (e && e.message ? e.message : String(e)) };
    }
    var arr = null;
    if (Array.isArray(parsed)) {
      arr = parsed;
    } else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.holds)) {
      arr = parsed.holds;
    } else {
      return { exists: true, ok: false, corrupted: true, holds: [], error: '缺少有效的 holds 数组结构' };
    }
    for (var i = 0; i < arr.length; i++) {
      var item = arr[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return { exists: true, ok: false, corrupted: true, holds: [], error: '第 ' + (i + 1) + ' 条待核对记录不是有效对象' };
      }
      var hasId = !!(trimId(item.holdId) || trimId(item.kch_id) || trimId(item.kch) || trimId(item.jxb_id) || trimId(item.kcmc));
      if (!hasId) {
        return { exists: true, ok: false, corrupted: true, holds: [], error: '第 ' + (i + 1) + ' 条待核对记录缺少课程标识' };
      }
      if (item.status != null && item.status !== 'pending_write' && item.status !== 'manual_hold') {
        return { exists: true, ok: false, corrupted: true, holds: [], error: '第 ' + (i + 1) + ' 条待核对记录状态非法(' + String(item.status) + ')' };
      }
    }
    return { exists: true, ok: true, corrupted: false, holds: arr, error: '' };
  }

  function makeHoldIdentity(course, detail, rule, status, reason) {
    var kchId = trimId(course && course.kch_id);
    var kch = trimId(course && course.kch);
    var kcmc = trimId(course && course.kcmc);
    var jxbId = trimId((detail && detail.jxb_id) || (course && course.jxb_id)).toUpperCase();
    var holdId = kchId || kch || jxbId || kcmc || getCourseKey(course);
    var ts = now();
    return {
      holdId: holdId,
      kch_id: kchId,
      kch: kch,
      kcmc: kcmc,
      jxb_id: jxbId || undefined,
      status: status === 'pending_write' ? 'pending_write' : 'manual_hold',
      reason: String(reason || '存在未确认的选/退课操作，请人工核对课表'),
      createdAt: ts,
      updatedAt: ts,
      ruleId: rule && rule.id ? String(rule.id) : undefined
    };
  }

  function holdRecordMatchesCourse(rec, course) {
    if (!rec || !course) return false;
    if (isSameCourse(rec, course)) return true;
    var cKch = trimId(course.kch);
    var cId = trimId(course.kch_id);
    if (cKch && rec.kch_id && cKch === trimId(rec.kch_id)) return true;
    if (cId && rec.kch && cId === trimId(rec.kch)) return true;
    if (!trimId(rec.kch_id) && !trimId(rec.kch)) {
      var cKey = getCourseKey(course);
      if (cKey && rec.holdId === cKey) return true;
    }
    return false;
  }

  function syncManualHoldFlags() {
    for (var i = 0; i < manualHoldRecords.length; i++) {
      var r = manualHoldRecords[i];
      if (!r) continue;
      if (r.kch) state.manualHold[r.kch] = true;
      if (r.kch_id) state.manualHold[r.kch_id] = true;
      if (r.holdId) state.manualHold[r.holdId] = true;
    }
  }

  function persistManualHoldsStrict() {
    if (manualHoldsCorrupted) {
      throw new Error(manualHoldsError || '待核对记录文件损坏或不可读，已保留原文件并拒绝覆盖写入');
    }
    if (persistManualHoldsOverride) {
      persistManualHoldsOverride(manualHoldRecords.slice());
      return;
    }
    if (!shouldPersistManualHolds) return;
    var targetPath = resolveDataPath(manualHoldsFileName);
    var existing = inspectManualHoldsFile(targetPath);
    if (existing.corrupted) {
      manualHoldsCorrupted = true;
      manualHoldsError = buildCorruptedHoldMessage(targetPath, existing.error);
      throw new Error(manualHoldsError);
    }
    saveJsonAtomic(targetPath, {
      version: 1,
      updatedAt: now(),
      holds: manualHoldRecords
    });
  }

  function loadManualHoldsFromDisk() {
    if (!shouldPersistManualHolds && !Array.isArray(options.initialManualHolds)) return;
    var loaded = [];
    if (Array.isArray(options.initialManualHolds)) {
      loaded = options.initialManualHolds.slice();
    } else if (shouldPersistManualHolds && !persistManualHoldsOverride) {
      var targetPath = resolveDataPath(manualHoldsFileName);
      var inspected = inspectManualHoldsFile(targetPath);
      if (inspected.corrupted) {
        manualHoldsCorrupted = true;
        manualHoldsError = buildCorruptedHoldMessage(targetPath, inspected.error);
        manualHoldRecords = [];
        log('[存储保护] ' + manualHoldsError, 'err');
        return;
      }
      loaded = inspected.holds;
    }
    var promoted = false;
    manualHoldRecords = [];
    for (var i = 0; i < loaded.length; i++) {
      var item = loaded[i];
      if (!item || typeof item !== 'object') continue;
      var rec = makeHoldIdentity(item, item, { id: item.ruleId }, item.status, item.reason);
      if (item.holdId) rec.holdId = String(item.holdId);
      if (typeof item.createdAt === 'number') rec.createdAt = item.createdAt;
      if (typeof item.updatedAt === 'number') rec.updatedAt = item.updatedAt;
      if (rec.status === 'pending_write') {
        rec.status = 'manual_hold';
        rec.reason = rec.reason + '（上次任务在请求发出后异常中断，结果未知，已恢复待核对暂停）';
        rec.updatedAt = now();
        promoted = true;
      }
      manualHoldRecords.push(rec);
    }
    syncManualHoldFlags();
    if (promoted) {
      try { persistManualHoldsStrict(); } catch (e) {}
    }
  }

  function findManualHoldRecord(course) {
    if (!course) return null;
    for (var i = 0; i < manualHoldRecords.length; i++) {
      if (holdRecordMatchesCourse(manualHoldRecords[i], course)) return manualHoldRecords[i];
    }
    return null;
  }

  function isCourseInManualHold(course) {
    if (!course) return false;
    var kch = getCourseKey(course);
    if (kch && state.manualHold[kch]) return true;
    var kchId = trimId(course.kch_id);
    if (kchId && state.manualHold[kchId]) return true;
    return !!findManualHoldRecord(course);
  }

  function recordPendingWriteStrict(course, detail, rule, reason) {
    if (manualHoldsCorrupted) {
      var corruptMsg = manualHoldsError || '待核对记录文件不可读或已损坏，已保留原件并阻止写操作';
      log('[存储保护] ' + corruptMsg, 'err');
      emitEvent('error', { code: 'MANUAL_HOLD_STORAGE_CORRUPTED', message: corruptMsg, recoverable: false });
      emitTargetStatus(rule, course, 'error', corruptMsg);
      throw new Error(corruptMsg);
    }
    var rec = makeHoldIdentity(course, detail, rule, 'pending_write', reason);
    var prevIdx = -1;
    var prevCopy = null;
    for (var i = 0; i < manualHoldRecords.length; i++) {
      if (holdRecordMatchesCourse(manualHoldRecords[i], course)) {
        prevIdx = i;
        prevCopy = Object.assign({}, manualHoldRecords[i]);
        manualHoldRecords[i] = Object.assign({}, manualHoldRecords[i], {
          kch_id: rec.kch_id || manualHoldRecords[i].kch_id,
          kch: rec.kch || manualHoldRecords[i].kch,
          kcmc: rec.kcmc || manualHoldRecords[i].kcmc,
          jxb_id: rec.jxb_id || manualHoldRecords[i].jxb_id,
          status: manualHoldRecords[i].status === 'manual_hold' ? 'manual_hold' : 'pending_write',
          reason: rec.reason,
          updatedAt: now(),
          ruleId: rec.ruleId || manualHoldRecords[i].ruleId
        });
        break;
      }
    }
    if (prevIdx === -1) manualHoldRecords.push(rec);
    try {
      persistManualHoldsStrict();
    } catch (e) {
      // 回滚内存状态并明确告警，阻止对应写操作发出
      if (prevIdx === -1) manualHoldRecords.pop();
      else manualHoldRecords[prevIdx] = prevCopy;
      var errMsg = '存储失败：无法可靠记录未决写操作，已阻止本次选/退课写入（' + (e && e.message ? e.message : String(e)) + '）';
      log('[存储保护] ' + errMsg, 'err');
      emitEvent('error', { code: 'MANUAL_HOLD_STORAGE_FAILED', message: errMsg, recoverable: true });
      emitTargetStatus(rule, course, 'error', errMsg);
      throw new Error(errMsg);
    }
  }

  function promoteManualHold(course, rule, reason, detail, opts) {
    opts = opts || {};
    var rec = makeHoldIdentity(course, detail, rule, 'manual_hold', reason);
    var found = false;
    for (var i = 0; i < manualHoldRecords.length; i++) {
      if (holdRecordMatchesCourse(manualHoldRecords[i], course)) {
        manualHoldRecords[i] = Object.assign({}, manualHoldRecords[i], {
          kch_id: rec.kch_id || manualHoldRecords[i].kch_id,
          kch: rec.kch || manualHoldRecords[i].kch,
          kcmc: rec.kcmc || manualHoldRecords[i].kcmc,
          jxb_id: rec.jxb_id || manualHoldRecords[i].jxb_id,
          status: 'manual_hold',
          reason: rec.reason,
          updatedAt: now(),
          ruleId: rec.ruleId || manualHoldRecords[i].ruleId
        });
        found = true;
        break;
      }
    }
    if (!found) manualHoldRecords.push(rec);
    syncManualHoldFlags();
    try {
      persistManualHoldsStrict();
    } catch (e) {
      log('[存储警告] 持久化待核对状态失败: ' + (e && e.message ? e.message : String(e)), 'err');
      emitEvent('error', { code: 'MANUAL_HOLD_STORAGE_FAILED', message: '存储待核对状态失败：' + (e && e.message ? e.message : String(e)), recoverable: true });
    }
    if (!opts.silent) {
      emitTargetStatus(rule, course, 'manual_hold', rec.reason);
    }
  }

  function clearPendingWrite(course) {
    var changed = false;
    var next = [];
    for (var i = 0; i < manualHoldRecords.length; i++) {
      var r = manualHoldRecords[i];
      if (holdRecordMatchesCourse(r, course) && r.status === 'pending_write') {
        changed = true;
        continue;
      }
      next.push(r);
    }
    if (!changed) return;
    manualHoldRecords = next;
    try { persistManualHoldsStrict(); } catch (e) {}
  }

  function clearConflictHold(course) {
    var kchKey = getCourseKey(course);
    var kchId = trimId(course && course.kch_id);
    if (kchKey) delete state.manualHold[kchKey];
    if (kchId) delete state.manualHold[kchId];
    var next = [];
    var changed = false;
    for (var i = 0; i < manualHoldRecords.length; i++) {
      if (holdRecordMatchesCourse(manualHoldRecords[i], course)) {
        changed = true;
        continue;
      }
      next.push(manualHoldRecords[i]);
    }
    if (changed) {
      manualHoldRecords = next;
      try { persistManualHoldsStrict(); } catch (e) {}
    }
  }

  var kklxOverrideStr = cfg.kklxdm != null ? String(cfg.kklxdm).trim() : '';
  var state = {
    rules: matchLib.buildRules(cfg.targets, { strictLegacy: true }),
    querying: false,
    dryRun: cfg.dryRun,
    checkSeat: cfg.checkSeat,
    minSeat: Math.max(1, parseInt(cfg.minSeat, 10) || 1),
    autoDropOnConflict: cfg.autoDropOnConflict,
    interval: cfg.intervalSec >= 1 ? cfg.intervalSec : 2.5,
    tabSwitchIntervalMs: Math.round(cfg.tabSwitchIntervalSec * 1000),
    pageSize: Math.max(10, parseInt(cfg.pageSize, 10) || 50),
    maxPages: Math.max(1, parseInt(cfg.maxPages, 10) || 10),
    kklxdm: kklxOverrideStr,
    activeTabKey: '',
    lastSwitchAt: options.lastSwitchAt || 0,
    tabParams: {},          // 从 zzxkyzb_cxZzxkYzbDisplay.html 返回 HTML 解析出的当前页签隐藏参数
    tabCooldown: {},        // tabKey -> 时间戳（单页签切换/查询失败冷却，不阻塞其他页签）
    claim: {},              // courseKey -> true（仅明确成功或核实已选时置 true）
    selecting: {},          // courseKey -> true（处理中互斥锁，异常与提前返回均在 finally 释放）
    manualHold: {},         // courseKey -> true（退课后重选未确认，等待人工核对）
    cooldown: {},           // courseKey -> 时间戳（课程级冷却：无班/异常/冲突/满员）
    ruleCooldown: {},       // ruleId::courseKey -> 时间戳（规则级过滤未命中冷却）
    stopped: false,
    discoveryReminded: false,
    allDoneReminded: false,
    exitCode: 0
  };
  var roundSeq = 0;
  function createRoundContext() {
    return {
      id: ++roundSeq,
      detailCache: {},
      freshDetails: typeof WeakMap === 'function' ? new WeakMap() : null
    };
  }
  function isSubmitArmed() {
    return state.dryRun === false && !state.stopped;
  }
  Object.defineProperty(state, 'submitArmed', {
    get: isSubmitArmed,
    enumerable: true,
    configurable: false
  });
  var disposedContexts = typeof WeakSet === 'function' ? new WeakSet() : null;
  loadManualHoldsFromDisk();

  function getActiveTimerCount() {
    return activeTimers.size;
  }

  function resolveDataPath(file) {
    var f = String(file || '');
    if (path.isAbsolute(f)) return f;
    return path.join(storageDir, f);
  }

  function getDataPaths() {
    return {
      dataDir: dataDir || __dirname,
      storageDir: storageDir,
      stateFile: resolveDataPath(cfg.stateFile || 'state.json'),
      templatesFile: resolveDataPath(cfg.templatesFile || 'templates.json')
    };
  }

  async function closeActiveBrowser() {
    var b = activeBrowser;
    activeBrowser = null;
    activeContext = null;
    if (b && typeof b.close === 'function') {
      try { await b.close(); } catch (e) {}
    }
  }

  function stop(reason) {
    state.stopped = true;
    clearAllTimers();
    if (stopPromise) return stopPromise;
    var stopReason = reason || '用户停止';
    if (!stoppedEmitted) {
      setPhase('stopping', '正在停止并清理本次任务资源…');
    }
    var pendingKeys = Object.keys(inFlightSubmits);
    for (var i = 0; i < pendingKeys.length; i++) {
      var kchKey = pendingKeys[i];
      var inflight = inFlightSubmits[kchKey];
      if (!inflight) continue;
      var c = inflight.course || {};
      var holdMsg = '停止时选课请求已发出且结果未知，已标记待核对，请登录教务系统确认课表，切勿自动重发';
      log('[人工核对] [' + kchKey + '] ' + (c.kcmc || '') + ' ' + holdMsg, 'warn');
      promoteManualHold(c, inflight.rule, holdMsg, inflight.detail);
      emitEvent('submit_result', {
        ruleId: inflight.rule && inflight.rule.id ? inflight.rule.id : '',
        courseKey: kchKey,
        kch_id: String(c.kch_id || ''),
        kch: String(c.kch || c.kch_id || kchKey),
        kcmc: String(c.kcmc || ''),
        outcome: 'uncertain',
        message: holdMsg
      });
    }
    stopPromise = (async function () {
      await closeActiveBrowser();
      if (activeRc) {
        var rcToClose = activeRc;
        activeRc = null;
        await disposeRc(rcToClose);
      }
      if (logger && typeof logger.close === 'function') {
        try { await logger.close(); } catch (e) {}
      }
      emitStopped(stopReason);
    })();
    return stopPromise;
  }

/* ---------------------------- 配置/状态读写 ---------------------------- */

function loadJson(file) {
  try { return JSON.parse(fs.readFileSync(resolveDataPath(file), 'utf8')); } catch (e) { return null; }
}

function saveJson(file, obj) {
  if (noPersist) return false;
  var targetPath = resolveDataPath(file);
  try {
    saveJsonAtomic(targetPath, obj);
    return true;
  } catch (e) {
    log('[存储警告] ' + e.message, 'warn');
    emitEvent('error', { code: 'STORAGE_WRITE_FAILED', message: e.message, recoverable: true });
    return false;
  }
}

function loadTemplatesFromDisk() {
  var saved = loadJson(cfg.templatesFile || 'templates.json');
  if (!saved || typeof saved !== 'object') return null;
  var expectedBase = normalizeScopeBase(cfg.base);
  var expectedAcct = String(accountScope || 'default').trim().toLowerCase() || 'default';
  if (saved._scopeBase && normalizeScopeBase(saved._scopeBase) !== expectedBase) {
    return null;
  }
  if (accountScope) {
    if (!saved._scopeAccount || String(saved._scopeAccount).toLowerCase() !== expectedAcct) {
      return null;
    }
  } else if (saved._scopeAccount && String(saved._scopeAccount).toLowerCase() !== expectedAcct) {
    return null;
  }
  return saved;
}

function saveTemplatesToDisk() {
  if (noPersist) return false;
  var snap = discovery.getSnapshot();
  snap._scopeBase = normalizeScopeBase(cfg.base);
  snap._scopeAccount = String(accountScope || 'default').trim().toLowerCase() || 'default';
  return saveJson(cfg.templatesFile || 'templates.json', snap);
}

function loadState() { return loadJson(cfg.stateFile || 'state.json'); }

function apiHeaders() {
  return {
    'Accept': 'application/json, text/javascript, */*; q=0.01',
    'X-Requested-With': 'XMLHttpRequest',
    'Origin': params.getOrigin(cfg.base),
    'Referer': cfg.base + cfg.indexPath + '?gnmkdm=' + cfg.gnmkdm
  };
}

// 用会话 cookie 建一个独立的请求上下文（抢课循环走纯 HTTP，不依赖页面）
async function makeRequestContext() {
  if (makeRequestContextOverride) {
    return await makeRequestContextOverride({
      stateFile: resolveDataPath(cfg.stateFile || 'state.json'),
      hasState: !!loadState(),
      headers: apiHeaders()
    });
  }
  var opts = { extraHTTPHeaders: apiHeaders() };
  var st = loadState();
  var stPath = resolveDataPath(cfg.stateFile || 'state.json');
  if (st && Array.isArray(st.cookies) && st.cookies.length && fs.existsSync(stPath)) {
    opts.storageState = stPath;
  }
  return await getPlaywright().request.newContext(opts);
}

async function persistRequestContextState(rc) {
  if (noPersist || !rc || typeof rc.storageState !== 'function') return;
  try {
    await rc.storageState({ path: resolveDataPath(cfg.stateFile || 'state.json') });
  } catch (e) {
    log('[会话保存] 刷新后的登录状态未能写回本地，将在下次刷新时重试: ' + (e && e.message ? e.message : String(e)), 'warn');
  }
}

/* ---------------------------- 请求与响应解析 ---------------------------- */

function parseRes(text) {
  var t = String(text || '').trim();
  if (!t) return null;
  try { return JSON.parse(t); } catch (e) { return t; }
}

function looksLikeLoginHtml(html) {
  var s = String(html || '');
  return /login_slogin|id=["']yhm["']|用户登录/i.test(s);
}

async function apiPost(rc, pathname, obj, opts) {
  opts = opts || {};
  if (state.stopped) throw new CancelledError('任务已停止');
  var form = params.flatten(obj || {});
  var fullPath = params.withGnmkdm(pathname, cfg.gnmkdm);
  var res = await rc.post(cfg.base + fullPath, { form: form });
  var status = res.status();
  var text = await res.text();
  if (status < 200 || status >= 300) throw new Error('HTTP ' + status);
  var t = String(text || '').trim();
  if (opts.expectHtml) {
    if (looksLikeLoginHtml(t)) {
      throw new SessionError('切页签返回登录页（可能登录失效/会话过期）');
    }
    return t;
  }
  if (t.charAt(0) === '<') {
    throw new SessionError('收到HTML响应（可能登录失效/会话过期），长度' + t.length);
  }
  return parseRes(t);
}

async function apiGetHtml(rc, pathname) {
  if (state.stopped) throw new CancelledError('任务已停止');
  if (!rc || typeof rc.get !== 'function') return null;
  var fullPath = params.withGnmkdm(pathname, cfg.gnmkdm);
  var res = await rc.get(cfg.base + fullPath);
  var status = res.status();
  var text = await res.text();
  if (status < 200 || status >= 300) throw new Error('HTTP ' + status);
  var t = String(text || '').trim();
  if (looksLikeLoginHtml(t)) {
    throw new SessionError('自动发现页签返回登录页（可能登录失效/会话过期）');
  }
  return t;
}

async function tryDiscoverRuntime(rc, reason) {
  if (state.stopped) throw new CancelledError('已停止发现分项');
  if (discoverOverride) {
    var customRes = await discoverOverride(rc, discovery, reason || 'auto');
    discovery.syncToTemplates(templates);
    emitTabsSnapshot(reason || 'auto');
    if (customRes && typeof customRes === 'object') return customRes;
    var tabsAfterCustom = discovery.getCandidateTabs(cfg.kklxdm);
    return { ok: tabsAfterCustom.length > 0, tabCount: tabsAfterCustom.length };
  }
  if (!rc || typeof rc.get !== 'function') {
    return { ok: false, tabCount: discovery.getCandidateTabs(cfg.kklxdm).length };
  }
  var indexPathWithLayout = cfg.indexPath + '?gnmkdm=' + cfg.gnmkdm + '&layout=default';
  var html = await apiGetHtml(rc, indexPathWithLayout);
  if (!html) return { ok: false, tabCount: 0 };
  var res = discovery.ingestIndexHtml(html, reason === 'refresh_tabs');
  discovery.syncToTemplates(templates);
  if (res.parsedTabCount > 0) {
    log('[自动发现] 已从选课页自动发现 ' + res.parsedTabCount + ' 个候选页签: ' +
        discovery.getCandidateTabs(cfg.kklxdm).map(function (t) {
          return t.name + '(kklxdm=' + t.kklxdm + ')';
        }).join(' / '), 'ok');
    emitTabsSnapshot(reason || 'html');
  }
  return res;
}

/* ---------------------------- 模板与页签采集（网络层 + DOM） ---------------------------- */

var XH_KINDS = [
  ['jxb', /JxbWithKch/],
  ['part', /PartDisplay/],
  ['choosed', /ChoosedDisplay/],
  ['batch', /xkBcZypx/],
  ['submit', /xkBcZyZzxkYzb/],
  ['title', /cxXkTitleMsg/],
  ['tuik', /tuikBc/],
  ['checkwin', /xkJcInXksj/]
];

function classify(url) {
  for (var i = 0; i < XH_KINDS.length; i++) {
    if (XH_KINDS[i][1].test(url)) return XH_KINDS[i][0];
  }
  return null;
}

function observe(kind, o) {
  if (!o) return;
  var hadCtx = !!(templates.ctx && templates.ctx.jg_id);
  var hadXkkz = !!templates.xkkz;
  discovery.observeRequest(kind, o);
  discovery.syncToTemplates(templates);
  if (!hadCtx && templates.ctx && templates.ctx.jg_id) {
    log('✓ 上下文 ctx 已采集', 'ok');
  }
  if (kind === 'part') {
    log('✓ 查询模板已采集', 'ok');
  }
  if (kind === 'submit') {
    log('✓ 提交模板已采集（真实选课参数，已剥离一次性凭据）', 'ok');
  }
  if (kind === 'jxb') {
    log('[观察] 页面教学班详情请求参数已捕获', 'dim');
  }
  if (!hadXkkz && templates.xkkz) {
    log('✓ xkkz_id 已采集', 'ok');
  }
}

function attachCapture(page) {
  page.on('request', function (req) {
    try {
      var kind = classify(req.url());
      if (!kind) return;
      var body = req.postData();
      if (!body) return;
      observe(kind, params.qsParse(body));
    } catch (e) {}
  });
}

// 从选课页 DOM 读取全部隐藏域参数与所有课程页签（kklxdm / xkkz_id 等）
async function capturePageMeta(page) {
  try {
    var meta = await page.evaluate(function () {
      var hidden = {};
      var inputs = document.querySelectorAll('input[type="hidden"], input[id]');
      for (var i = 0; i < inputs.length; i++) {
        var el = inputs[i];
        var type = (el.getAttribute('type') || '').toLowerCase();
        if (type && type !== 'hidden') continue;
        var k = el.id || el.name;
        if (k && el.value !== undefined) hidden[k] = String(el.value);
      }
      var rawTabs = [];
      var anchors = document.querySelectorAll('#nav_tab a');
      if (!anchors.length) anchors = document.querySelectorAll('a[id^="tab_kklx_"]');
      for (var j = 0; j < anchors.length; j++) {
        rawTabs.push({
          onclick: anchors[j].getAttribute('onclick') || '',
          name: (anchors[j].textContent || '').trim()
        });
      }
      var iskxkEl = document.getElementById('iskxk');
      var isinxksjEl = document.getElementById('isinxksj');
      var nodataEl = document.querySelector('.nodata');
      var pageStatus = {
        iskxk: iskxkEl ? String(iskxkEl.value || '') : '',
        isinxksj: isinxksjEl ? String(isinxksjEl.value || '') : '',
        nodata: nodataEl ? String(nodataEl.textContent || '').replace(/\s+/g, ' ').trim() : '',
        isXsxkDom: !!(iskxkEl || document.getElementById('kklxdm') || document.getElementById('searchBox') || nodataEl)
      };
      return { hidden: hidden, rawTabs: rawTabs, url: location.href, pageStatus: pageStatus };
    });

    var prevTabCount = templates.tabs.length;
    var capRes = discovery.ingestDomMeta(meta, 'dom');
    discovery.syncToTemplates(templates);
    if (templates.tabs.length && prevTabCount !== templates.tabs.length) {
      log('✓ 已识别选课页签 (' + templates.tabs.length + '个): ' + templates.tabs.map(function (t) {
        return t.name + '(kklxdm=' + t.kklxdm + ')';
      }).join(' / '), 'ok');
    }
    return {
      ok: capRes.ok,
      status: (meta && meta.pageStatus) || null
    };
  } catch (e) {
    return { ok: false, status: null };
  }
}

// 用 config 里 login.username/password 预填登录表单
// 修复 Playwright page.evaluate 只接受单参数对象、等待 NWU body 显示与 RSA 公钥就绪
async function autoFillLogin(page, isPubKeyReady) {
  var user = cfg.login && cfg.login.username;
  var pass = cfg.login && cfg.login.password;
  if (!user && !pass) return;
  try {
    await page.waitForLoadState('domcontentloaded', { timeout: 15000 });
    var loginPath = cfg.base + '/xtgl/login_slogin.html';
    var expected = new URL(loginPath);
    function onLoginPage() {
      var current = new URL(page.url());
      return !state.stopped && current.protocol === 'https:' && current.origin === expected.origin &&
        current.pathname === expected.pathname && !current.username && !current.password;
    }
    if (!onLoginPage()) {
      if (new URL(page.url()).origin !== expected.origin) log('已跳转到其他站点，请在浏览器中手动登录。', 'warn');
      return;
    }
    // NWU 登录页 body 初始 display:none，等 login.js ready 执行 $("body").show() 后 #yhm 才可见
    try {
      await page.waitForSelector('#yhm', { state: 'visible', timeout: 10000 });
    } catch (e) {
      // 可能会话未过期已直接进入选课页，无登录框则静默跳过
      return;
    }

    if (!onLoginPage()) return;
    var filled = await page.evaluate(function (creds) {
      if (location.origin + location.pathname !== creds.loginPath) return null;
      function find(selectors) {
        for (var i = 0; i < selectors.length; i++) {
          var el = document.querySelector(selectors[i]);
          if (el) return el;
        }
        return null;
      }
      function setVal(el, v, isPwd) {
        try { el.focus(); } catch (e) {}
        if (isPwd) { try { el.type = 'password'; } catch (e) {} }
        el.value = v;
        for (var evName of ['input', 'change']) {
          try {
            var evt = document.createEvent('HTMLEvents');
            evt.initEvent(evName, true, true);
            el.dispatchEvent(evt);
          } catch (e) {}
        }
      }
      var un = find(['#yhm', 'input[name="yhm"]', 'input[placeholder*="用户名"]', 'input[placeholder*="账号"]']);
      var pw = find(['#mm', 'input.form-control[name="mm"]', 'input[type="password"]:not(#hidMm)']);
      if (!un || !pw || !un.form || un.form !== pw.form || new URL(un.form.action, location.href).origin !== location.origin) return null;
      var form = un.form;
      function markAttempt() { form.grabberLoginAttempted = true; }
      form.addEventListener('submit', markAttempt, { capture: true, once: true });
      form.addEventListener('click', function (event) {
        if (event.target.closest('#dl, button, input[type="submit"], input[value*="登录"]')) markAttempt();
      }, true);
      if (creds.u && un) setVal(un, creds.u, false);
      if (creds.p && pw) setVal(pw, creds.p, true);
      return { user: !!(creds.u && un), pass: !!(creds.p && pw) };
    }, { u: String(user || ''), p: String(pass || ''), loginPath: loginPath });
    if (!filled) {
      log('未识别到本站登录表单，请手动登录。', 'warn');
      return;
    }
    log('登录表单自动填充: 用户名' + (filled.user ? '✓' : '✗') + ' 密码' + (filled.pass ? '✓' : '✗'),
        filled.user && filled.pass ? 'ok' : 'warn');

    // 等待正方 RSA 公钥接口 (/xtgl/login_getPublicKey.html) 返回并完成赋值
    if (typeof isPubKeyReady === 'function') {
      var waitEnd = Date.now() + 4000;
      while (!state.stopped && !isPubKeyReady() && Date.now() < waitEnd) {
        await params.sleep(100);
      }
      await params.sleep(100);
    }

    if (filled.user && filled.pass && onLoginPage()) {
      var tryLogin = function (trustedPath) {
        if (location.origin + location.pathname !== trustedPath) return false;
        var form = document.querySelector('#yhm')?.form;
        if (!form || new URL(form.action, location.href).origin !== location.origin) return false;
        if (form.grabberLoginAttempted) return 'attempted';
        var checks = document.querySelectorAll('#yzm, input[name*="yzm"], input[placeholder*="验证码"], input[autocomplete="one-time-code"], iframe[src*="captcha"], [id*="captcha"]');
        for (var index = 0; index < checks.length; index++) {
          var field = checks[index];
          if (field.getClientRects().length > 0 && window.getComputedStyle(field).visibility !== 'hidden') return 'challenge';
        }
        var el = form.querySelector('#dl') || form.querySelector('input[type="submit"][value*="登录"], input[type="button"][value*="登录"]');
        if (!el) {
          var btns = form.querySelectorAll('button, a');
          for (var i = 0; i < btns.length; i++) {
            var txt = String(btns[i].textContent || '').replace(/\s+/g, '');
            if (txt === '登录') { el = btns[i]; break; }
          }
        }
        if (!el || el.disabled || !el.getClientRects().length) return 'waiting';
        if ((el.form && el.form !== form) || (el.hasAttribute('formaction') && new URL(el.formAction).origin !== location.origin)) return false;
        el.click();
        return true;
      };
      var buttonDeadline = Date.now() + 2000;
      var clicked = await page.evaluate(tryLogin, loginPath);
      while (clicked === 'waiting' && Date.now() < buttonDeadline) {
        await params.sleep(100);
        if (!onLoginPage()) return;
        clicked = await page.evaluate(tryLogin, loginPath);
      }
      if (clicked === 'attempted') return;
      if (clicked === 'challenge') log('需要额外验证，请在浏览器中完成验证并登录。', 'warn');
      else if (clicked === true) log('已自动点击登录按钮（若弹出验证码，手动补填即可）', 'info');
      else if (clicked === 'waiting') log('登录按钮尚不可用，请在浏览器中手动登录。', 'warn');
      else log('登录表单或提交地址已变化，请核对页面后手动登录。', 'warn');
    }
  } catch (e) {
    if (!state.stopped) log('自动登录未完成，请在浏览器中手动登录。', 'warn');
  }
}

// 登录后若页面没自动发查询请求（NWU autoSearch=false），只触发 #searchBox 选课查询，绝不误点顶部导航栏
async function tryTriggerQuery(page) {
  try {
    var how = await page.evaluate(function () {
      var sbBtn = document.querySelector('#searchBox button[name="query"], #searchBox [name="query"]');
      if (sbBtn) { sbBtn.click(); return '#searchBox query按钮'; }
      if (window.jQuery && window.jQuery('#searchBox').length) {
        window.jQuery('#searchBox').trigger('searchResult');
        return 'searchBox.searchResult事件';
      }
      var qBtn = document.querySelector('button[name="query"]');
      if (qBtn) { qBtn.click(); return 'button[name=query]'; }
      return '';
    });
    if (how) log('已触发选课列表查询 (' + how + ')', 'info');
  } catch (e) {}
}

// 启动浏览器：优先使用配置 channel 或 Playwright 内置 Chromium，缺失时自动回退系统 Chrome / Edge
async function launchBrowser() {
  var headless = !!cfg.headless;
  var tries = [];
  if (cfg.browserChannel) {
    tries.push({ headless: headless, channel: cfg.browserChannel });
  }
  tries.push({ headless: headless });
  if (cfg.browserChannel !== 'chrome') tries.push({ headless: headless, channel: 'chrome' });
  if (cfg.browserChannel !== 'msedge') tries.push({ headless: headless, channel: 'msedge' });

  var lastErr = null;
  for (var i = 0; i < tries.length; i++) {
    try {
      var opt = tries[i];
      var b = await getPlaywright().chromium.launch(opt);
      log('已启动浏览器' + (opt.channel ? ' (' + opt.channel + ')' : ' (Playwright Chromium)'), 'info');
      return b;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('无法启动浏览器');
}

/* ---------------------------- 登录与会话 ---------------------------- */

async function ensureLogin(loginOpts) {
  loginOpts = loginOpts || {};
  if (state.stopped) throw new CancelledError('任务已停止');
  if (loginOpts.forceLogin) {
    discovery.invalidateCache();
    discovery.syncToTemplates(templates);
    state.activeTabKey = '';
    state.tabParams = {};
    state.tabCooldown = {};
    state.lastSwitchAt = 0;
    state.discoveryReminded = false;
    return doLogin({ forceLogin: true, readOnly: !!loginOpts.readOnly });
  }
  // 1) 已有模板缓存 + 会话 → 先做轻量有效性探测，失效时自动回退重新采集
  var savedTpl = loadTemplatesFromDisk();
  if (savedTpl) {
    discovery.ingestTemplates(savedTpl, 'template');
    discovery.syncToTemplates(templates);
  }
  if (loadState()) {
    var rc = await makeRequestContext();
    activeRc = rc;
    try {
      if (state.stopped) throw new CancelledError('任务已停止');
      if (discovery.hasUsableCache()) {
        log('发现已保存模板缓存与会话，正在进行轻量有效性探测…', 'info');
        var probeRes = await apiPost(rc, '/xsxk/zzxkyzb_cxZzxkYzbChoosedDisplay.html', params.fetchChoosedParams(templates));
        if (probeRes === 0 || probeRes === '0' || (probeRes && probeRes.flag === '0')) {
          throw new Error('已保存模板探测返回失效状态');
        }
        if (!templates.tabs.length) {
          await tryDiscoverRuntime(rc, 'cache_supplement');
        }
        emitEvent('login', { status: 'authenticated', message: '会话与缓存有效，已复用登录状态' });
        emitTabsSnapshot('cache');
        log('✓ 会话与缓存有效，直接进入自动发现与轮询', 'ok');
        return rc;
      }
      log('发现已保存会话，尝试直接自动发现选课页签与参数…', 'info');
      var discRes = await tryDiscoverRuntime(rc, 'session_discover');
      if (discRes && discRes.tabCount > 0) {
        saveTemplatesToDisk();
        emitEvent('login', { status: 'authenticated', message: '会话有效且分项发现成功' });
        log('✓ 会话有效且页签自动发现成功，无需重新登录', 'ok');
        return rc;
      }
      if (activeRc === rc) activeRc = null;
      await disposeRc(rc);
    } catch (e) {
      if (e instanceof CancelledError) {
        if (activeRc === rc) activeRc = null;
        await disposeRc(rc);
        throw e;
      }
      if (!(e instanceof SessionError)) {
        log('模板缓存轻量探测失败，尝试自动回退页面参数发现: ' + e.message, 'warn');
        discovery.invalidateCache();
        discovery.syncToTemplates(templates);
        try {
          var fallbackRes = await tryDiscoverRuntime(rc, 'probe_fallback');
          if (fallbackRes && fallbackRes.tabCount > 0) {
            saveTemplatesToDisk();
            emitEvent('login', { status: 'authenticated', message: '缓存失效后已自动重新发现分项' });
            log('✓ 缓存失效已自动回退页面重新采集成功', 'ok');
            return rc;
          }
        } catch (eFallback) {
          if (eFallback instanceof CancelledError) {
            if (activeRc === rc) activeRc = null;
            await disposeRc(rc);
            throw eFallback;
          }
          log('页面参数自动回退发现失败，转为浏览器登录采集: ' + eFallback.message, 'warn');
        }
      } else {
        emitEvent('login', { status: 'expired', message: '已保存会话过期，需要重新登录' });
        log('会话已过期，需要重新登录', 'warn');
      }
      if (activeRc === rc) activeRc = null;
      await disposeRc(rc);
    }
  }
  if (state.stopped) throw new CancelledError('任务已停止');
  return doLogin({ forceLogin: false, readOnly: !!loginOpts.readOnly });
}

async function doLogin(loginOpts) {
  loginOpts = loginOpts || {};
  if (state.stopped) throw new CancelledError('用户已取消登录');
  var targetIndexUrl = cfg.base + cfg.indexPath + '?gnmkdm=' + cfg.gnmkdm + '&layout=default';
  setPhase('waiting_login', '请在打开的浏览器窗口中完成登录');
  emitEvent('login', { status: 'waiting', message: '已请求打开浏览器进行登录' });
  log('== 需要登录 ==', 'info');
  log('即将弹出浏览器打开选课页（注意：重新登录可能会使本机 Chrome 中的同一账号下线）。', 'info');
  if (cfg.loginUnavailable) {
    log('已保存的登录信息不可用，请手动登录并在档案管理中重新设置。', 'warn');
  } else if (cfg.login && cfg.login.username) {
    log('已配置账号，将尝试自动填充登录表单。', 'info');
  } else {
    log('未配置预设账号，请在弹出窗口手动登录。', 'info');
  }
  log('登录后脚本会自动跳转至「自主选课」页并采集页签与隐藏参数模板。', 'info');

  var browser = launchBrowserOverride ? await launchBrowserOverride() : await launchBrowser();
  activeBrowser = browser;
  var st = loginOpts.forceLogin ? null : loadState();
  var statePath = resolveDataPath(cfg.stateFile || 'state.json');
  var context = null;
  var waitingOpenReported = false;
  try {
    if (state.stopped) {
      emitEvent('login', { status: 'cancelled', message: '用户已取消登录' });
      throw new CancelledError('用户已取消登录');
    }
    var hasStateFile = !!(st && st.cookies && st.cookies.length && fs.existsSync(statePath));
    context = await browser.newContext(hasStateFile ? { storageState: statePath } : {});
    activeContext = context;
    var page = await context.newPage();
    attachCapture(page);
    var pubKeyLoaded = false;
    if (typeof page.on === 'function') {
      page.on('response', function (res) {
        try {
          if (/login_getPublicKey/i.test(res.url()) && res.status() === 200) pubKeyLoaded = true;
        } catch (e) {}
      });
    }
    try {
      await page.goto(targetIndexUrl, { timeout: 60000 });
    } catch (e) {
      if (state.stopped) throw new CancelledError('用户已取消登录');
      log('打开选课页异常（请在浏览器里处理并刷新）: ' + e.message, 'warn');
    }
    if (state.stopped) {
      emitEvent('login', { status: 'cancelled', message: '用户已取消登录' });
      throw new CancelledError('用户已取消登录');
    }
    await autoFillLogin(page, function () { return pubKeyLoaded; });

    var deadline = now() + (cfg.loginTimeoutMin || 5) * 60000;
    var triggered = 0;
    var jumpedToXsxk = false;
    var stateSavedOnce = false;
    var deadlineExtended = false;
    var lastNotOpenLog = 0;
    var lastRefreshAt = now();
    var refreshSec = Math.max(3, parseInt(cfg.waitOpenRefreshSec, 10) || 5);

    while (now() < deadline && !state.stopped) {
      var curUrl = '';
      try { curUrl = page.url(); } catch (e) {}
      if (state.stopped) break;

      // NWU 登录成功后通常先跳 /xtgl/index_initMenu.html，自动帮跳到自主选课页
      if (!jumpedToXsxk && /index_initMenu\.html/i.test(curUrl)) {
        jumpedToXsxk = true;
        log('检测到已登录成功，自动跳转至自主选课页…', 'info');
        try { await page.goto(targetIndexUrl, { timeout: 60000 }); }
        catch (e) {
          if (state.stopped) break;
          log('自动跳转选课页失败，请手动点进「自主选课」: ' + e.message, 'warn');
        }
      }

      if (state.stopped) break;

      if ((templates.pageParams && templates.tabs.length) || (templates.ctx && templates.query)) {
        if (!templates.pageParams || !templates.tabs.length) {
          await capturePageMeta(page);
        }
        if (templates.pageParams && (templates.tabs.length || (templates.ctx && templates.query))) break;
      } else if (/zzxkyzb_cxZzxkYzbIndex/i.test(curUrl) && !/login_slogin/i.test(curUrl)) {
        var cap = await capturePageMeta(page);
        if (state.stopped) break;
        if (cap && cap.status && cap.status.isXsxkDom) {
          if (!stateSavedOnce) {
            if (!noPersist) {
              fs.mkdirSync(path.dirname(statePath), { recursive: true });
              await context.storageState({ path: statePath });
            }
            stateSavedOnce = true;
            emitEvent('login', { status: 'authenticated', message: '已登录进入选课页，会话已验证' });
            log('✓ 已登录进入选课页，会话已提前保存', 'ok');
          }
          if (!deadlineExtended) {
            deadline = now() + Math.max(cfg.loginTimeoutMin || 5, cfg.waitOpenMin || 30) * 60000;
            deadlineExtended = true;
          }
          var notOpen = cap.status.iskxk === '0' || (!templates.ctx && !templates.query && (
            cap.status.isinxksj === '0' || /不属于选课|不可选课|未开放|不在选课/.test(cap.status.nodata || '')
          ));
          if (notOpen) {
            var notOpenMsg = cap.status.nodata || '当前不在选课时间(iskxk=0)';
            if (!waitingOpenReported) {
              waitingOpenReported = true;
              setPhase('waiting_open', '等待开放：' + notOpenMsg);
              emitEvent('login', { status: 'waiting_open', message: '登录成功，等待开放', detail: notOpenMsg });
            }
            if (loginOpts.readOnly && loginOpts.returnOnNotOpen) {
              return { __waitingOpen: true, message: notOpenMsg };
            }
            if (now() - lastNotOpenLog >= 15000) {
              lastNotOpenLog = now();
              log('[蹲守开选] 教务系统当前提示: 「' + notOpenMsg + '」—— 每 ' +
                  refreshSec + 's 自动刷新蹲守，选课一开放将自动采集并开抢', 'warn');
            }
            if (now() - lastRefreshAt >= refreshSec * 1000) {
              lastRefreshAt = now();
              triggered = 0;
              try { await page.goto(targetIndexUrl, { timeout: 30000 }); } catch (e) {}
            }
          } else if (!templates.query && triggered < 4) {
            await tryTriggerQuery(page);
            triggered++;
          }
        }
      }
      if (state.stopped) break;
      await sleep(1000);
    }

    if (state.stopped) {
      emitEvent('login', { status: 'cancelled', message: '用户已取消登录或等待开放' });
      throw new CancelledError('用户已取消登录');
    }

    if (!templates.pageParams || (!templates.tabs.length && (!templates.ctx || !templates.query))) {
      log('超时未检测到可用页签或运行参数：请确认已登录并进入自主选课页、当前处于选课开放时段。', 'err');
      emitEvent('login', { status: 'failed', message: '登录采集超时：未发现可用选课页签或运行参数' });
      throw new Error('登录采集超时：未发现可用选课页签或运行参数');
    }
    if (!templates.pageParams || !templates.tabs.length) {
      await capturePageMeta(page);
    }

    log('自动发现参数已就绪，保存会话与脱敏缓存…', 'ok');
    if (!noPersist) {
      fs.mkdirSync(path.dirname(statePath), { recursive: true });
      await context.storageState({ path: statePath });
      saveTemplatesToDisk();
    }
    var rc = await makeRequestContext();
    activeRc = rc;
    emitEvent('login', { status: 'authenticated', message: '登录成功并已采集分项信息' });
    emitTabsSnapshot('dom');
    log('会话已保存。下次运行将自动探测缓存并在失效时自动重采。', 'ok');
    return rc;
  } finally {
    await closeActiveBrowser();
  }
}

/* ---------------------------- 服务端页签切换 ---------------------------- */

// 切到目标页签对应的服务端页签，并解析该页签的隐藏域（rwlx/rlkz/rlzlkz/xklc 等）
async function ensureServerTab(rc, tabOrKklxdm) {
  var tab = params.resolveTab(templates, tabOrKklxdm);
  if (!tab && tabOrKklxdm && typeof tabOrKklxdm === 'object') {
    tab = tabOrKklxdm;
  }
  if (!tab) return state.tabParams || {};
  if (tab.requiresSwitch === false) {
    return discovery.getTabParams(tab.key) || state.tabParams || {};
  }
  if (state.activeTabKey === tab.key) {
    var cachedTp = discovery.getTabParams(tab.key);
    if (Object.keys(cachedTp).length) state.tabParams = cachedTp;
    return state.tabParams || {};
  }

  // 从上次切换请求结束时计时，只补足剩余间隔，单页签失败冷却独立处理。
  if (state.lastSwitchAt) {
    var wait = state.tabSwitchIntervalMs - (now() - state.lastSwitchAt);
    if (wait > 0) await sleep(wait);
  }
  if (state.stopped) throw new CancelledError('切换页签等待期间已停止');

  log('[页签] 切换服务端页签 → ' + tab.name + ' (kklxdm=' + tab.kklxdm + ', xkkz_id=' + String(tab.xkkz_id || '').slice(0, 8) + '…)', 'info');
  var p = params.buildDisplayParams(templates, tab);
  var html;
  try {
    html = await apiPost(rc, '/xsxk/zzxkyzb_cxZzxkYzbDisplay.html', p, { expectHtml: true });
  } finally {
    state.lastSwitchAt = now();
    // 桌面每条命令新建实例，连续刷新和切换任务仍须遵守同一档案的切页间隔。
    if (options.onTabSwitch) options.onTabSwitch(state.lastSwitchAt);
  }
  state.activeTabKey = tab.key;
  templates.xkkz = tab.xkkz_id;

  var parsed = params.parseHiddenInputs(html);
  if (Object.keys(parsed).length) {
    discovery.setTabParams(tab.key, parsed);
    discovery.syncToTemplates(templates);
    state.tabParams = discovery.getTabParams(tab.key);
    log('[页签] 已同步该页签参数: rwlx=' + (state.tabParams.rwlx || '?') + ' xklc=' + (state.tabParams.xklc || '?') +
        ' rlkz=' + (state.tabParams.rlkz || '?') + ' rlzlkz=' + (state.tabParams.rlzlkz || '?') + ' cdrlkz=' + (state.tabParams.cdrlkz || '?'), 'dim');
  } else {
    state.tabParams = discovery.getTabParams(tab.key);
  }
  return state.tabParams;
}

function isTabInCooldown(tab) {
  if (!tab || !tab.key) return false;
  var until = state.tabCooldown[tab.key];
  return !!(until && now() < until);
}

function markTabCooldown(tab, ms) {
  if (!tab || !tab.key) return;
  state.tabCooldown[tab.key] = now() + (ms || 15000);
}

function formatTabTag(tab) {
  if (!tab) return '类别=' + (state.kklxdm || '自动');
  return (tab.name ? tab.name + '(kklxdm=' + tab.kklxdm + ')' : ('kklxdm=' + tab.kklxdm));
}

/* ---------------------------- 抢课循环 ---------------------------- */

function getRuleCooldownKey(rule, course) {
  var kch = getCourseKey(course);
  var rid = rule && rule.id ? String(rule.id) : '';
  return (rid && kch) ? (rid + '::' + kch) : '';
}

function canAttempt(course, rule) {
  var kch = getCourseKey(course);
  if (!kch) return false;
  if (state.claim[kch] || isCourseInManualHold(course) || state.selecting[kch]) return false;
  var cd = state.cooldown[kch];
  if (cd && now() < cd) return false;
  if (rule) {
    var rKey = getRuleCooldownKey(rule, course);
    var rcd = rKey ? state.ruleCooldown[rKey] : 0;
    if (rcd && now() < rcd) return false;
  }
  return true;
}

function markCooldown(course, ms) {
  var kch = getCourseKey(course);
  if (!kch) return;
  state.cooldown[kch] = now() + ms;
}

function markRuleCooldown(rule, course, ms) {
  var rKey = getRuleCooldownKey(rule, course);
  if (!rKey) return;
  state.ruleCooldown[rKey] = now() + ms;
}

// 分页查询单个页签的全部课程（突破原版只拉前 50 门的限制）
async function doQueryForTab(rc, tab, tabParams) {
  var all = [];
  var seen = {};
  var kklxArg = tab || state.kklxdm || '10';
  var tp = tabParams || state.tabParams || {};
  for (var pg = 0; pg < state.maxPages; pg++) {
    if (state.stopped) throw new CancelledError('查询分项期间已停止');
    var ks = pg * state.pageSize + 1;
    var js = (pg + 1) * state.pageSize;
    var p = params.buildQueryParams(templates, kklxArg, ks, js, tp);
    var res = await apiPost(rc, '/xsxk/zzxkyzb_cxZzxkYzbPartDisplay.html', p);
    if (res === 0 || res === '0' || (res && res.flag === '0')) {
      throw new Error('列表接口拒绝访问: ' + (res && res.msg ? res.msg : String(res)));
    }
    var list = (res && res.tmpList) || [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var key = item.jxb_id || ((item.kch_id || item.kch || '') + '|' + (item.jxbmc || i));
      if (!seen[key]) {
        seen[key] = true;
        all.push(item);
      }
    }
    if (list.length < state.pageSize) break;
    await sleep(150);
  }
  return all;
}

async function doQuery(rc, tabOpt) {
  var tab = tabOpt || null;
  if (!tab) {
    var cands = discovery.getCandidateTabs(cfg.kklxdm);
    if (!cands.length) {
      await tryDiscoverRuntime(rc, 'do_query');
      cands = discovery.getCandidateTabs(cfg.kklxdm);
    }
    tab = cands[0] || null;
  }
  var tp = tab ? await ensureServerTab(rc, tab) : (state.tabParams || {});
  return await doQueryForTab(rc, tab, tp);
}

function buildJxbNameMap(list) {
  var jxbNameMap = {};
  for (var m = 0; m < list.length; m++) {
    if (list[m].jxb_id && list[m].jxbmc) {
      jxbNameMap[String(list[m].jxb_id).toUpperCase()] = list[m].jxbmc;
    }
  }
  return jxbNameMap;
}

function formatDetailBrief(d) {
  var teachers = matchLib.parseTeachers(d && (d.jsxx || d.jsxm || ''));
  var tStr = teachers.length ? teachers.join('/') : '未知教师';
  var seq = matchLib.extractClassSeq(d && d.jxbmc);
  var clsStr = seq ? (seq.length < 2 ? '0' + seq : seq) + '班' : (d && d.jxbmc ? d.jxbmc : '未知班');
  var seatInfo = computeSeat(d);
  var seatStr = seatInfo.known ? ('余' + seatInfo.seat + '(' + seatInfo.used + '/' + seatInfo.cap + ')') : '余量未知';
  var timeStr = d && d.sksj ? String(d.sksj).replace(/<br\s*\/?>/gi, ' ') : '';
  return clsStr + ' ' + tStr + ' ' + seatStr + (timeStr ? ' @ ' + timeStr : '');
}

async function queryCandidateTabs(rc, allowRediscover) {
  var candidateTabs = discovery.getCandidateTabs(cfg.kklxdm);
  if (!candidateTabs.length) {
    await tryDiscoverRuntime(rc, 'no_tabs');
    candidateTabs = discovery.getCandidateTabs(cfg.kklxdm);
    if (!candidateTabs.length) {
      log('[自动发现] 当前尚未发现可用选课页签，将按刷新周期继续检查…', 'warn');
      return { buckets: [], noTabs: true };
    }
  }

  var buckets = [];
  var failedTabs = [];
  var skippedCooldownCount = 0;
  for (var ti = 0; ti < candidateTabs.length; ti++) {
    if (state.stopped) throw new CancelledError('查询分项期间已停止');
    var tab = candidateTabs[ti];
    if (isTabInCooldown(tab)) {
      skippedCooldownCount++;
      tabRuntimeInfo[tab.key] = {
        status: 'cooldown',
        count: tabRuntimeInfo[tab.key] ? tabRuntimeInfo[tab.key].count : null,
        updatedAt: now(),
        error: '冷却中'
      };
      emitEvent('tab_query', {
        tabKey: tab.key,
        kklxdm: tab.kklxdm,
        name: tab.name,
        status: 'cooldown',
        count: tabRuntimeInfo[tab.key].count,
        updatedAt: now()
      });
      continue;
    }
    try {
      var tp = await ensureServerTab(rc, tab);
      if (state.stopped) throw new CancelledError('查询分项期间已停止');
      var list = await doQueryForTab(rc, tab, tp);
      log('[查询] ' + formatTabTag(tab) + ' 返回 ' + list.length + ' 条教学班记录', 'info');
      var qStatus = list.length === 0 ? 'empty' : 'ok';
      tabRuntimeInfo[tab.key] = { status: qStatus, count: list.length, updatedAt: now(), error: '' };
      emitEvent('tab_query', {
        tabKey: tab.key,
        kklxdm: tab.kklxdm,
        name: tab.name,
        status: qStatus,
        count: list.length,
        updatedAt: now()
      });
      buckets.push({
        tab: tab,
        tabParams: tp,
        list: list,
        jxbNameMap: buildJxbNameMap(list)
      });
    } catch (tabErr) {
      if (tabErr instanceof SessionError || tabErr instanceof CancelledError) throw tabErr;
      failedTabs.push({ tab: tab, err: tabErr });
      markTabCooldown(tab, 15000);
      tabRuntimeInfo[tab.key] = { status: 'failed', count: null, updatedAt: now(), error: tabErr.message || '查询失败' };
      emitEvent('tab_query', {
        tabKey: tab.key,
        kklxdm: tab.kklxdm,
        name: tab.name,
        status: 'failed',
        count: null,
        updatedAt: now(),
        error: tabErr.message || '查询失败'
      });
      log('[页签冷却] ' + formatTabTag(tab) + ' 切换或查询失败，当前页签冷却 15s（不阻塞其他页签）: ' + tabErr.message, 'warn');
    }
  }

  // 若全部非冷却页签均失败且具备页面重采能力，自动失效旧缓存并回退页面重新发现一次
  var canRediscover = allowRediscover !== false && (discoverOverride || (rc && typeof rc.get === 'function'));
  if (!buckets.length && failedTabs.length > 0 && failedTabs.length === (candidateTabs.length - skippedCooldownCount) && canRediscover) {
    log('[自动发现] 缓存页签查询全部失败，自动失效旧缓存并回退页面重新采集…', 'warn');
    discovery.invalidateCache();
    discovery.syncToTemplates(templates);
    state.activeTabKey = '';
    state.tabParams = {};
    state.tabCooldown = {};
    state.discoveryReminded = false;
    var reDisc = await tryDiscoverRuntime(rc, 'all_tabs_failed');
    if (reDisc && reDisc.tabCount > 0) {
      return await queryCandidateTabs(rc, false);
    }
  }

  if (buckets.length > 0 && !state.discoveryReminded) {
    state.discoveryReminded = true;
    emitTabsSnapshot('query');
    log('[自动发现完成] 已就绪候选页签 ' + buckets.length + ' 个(' +
        buckets.map(function (b) { return formatTabTag(b.tab); }).join(' / ') + ')，运行参数已自动同步', 'ok');
  }

  return { buckets: buckets, noTabs: false };
}

function hasPriorityTie(allMatched, targetCand) {
  var count = 0;
  for (var i = 0; i < allMatched.length; i++) {
    if (matchLib.compareCandidatePriority(allMatched[i], targetCand) === 0) {
      count++;
      if (count > 1) return true;
    }
  }
  return false;
}

const acceptedByGroup = new Map();

function buildGroupIndex(buckets, selected) {
  const groups = new Map();
  const courses = buckets.flatMap(bucket => bucket.list);
  for (const rule of state.rules) {
    if (!rule.group) continue;
    if (!groups.has(rule.group)) {
      groups.set(rule.group, { members: [], courses: new Map(), taken: new Set(acceptedByGroup.get(rule.group)), limit: rule.limit });
    }
    const group = groups.get(rule.group);
    group.members.push(rule);
    for (const course of courses) {
      if (matchLib.matchCourse(rule, course)) group.courses.set(getCourseKey(course), course);
    }
  }
  for (const group of groups.values()) {
    for (const row of selected || []) {
      const known = [...group.courses.values()].find(course => isSameCourse(course, row));
      if (known || group.members.some(rule => matchLib.matchCourse(rule, row) ||
          rule.kch.includes(trimId(row.kch)) || rule.kch.includes(trimId(row.kch_id)))) {
        group.taken.add(getCourseKey(known || row));
      }
    }
  }
  return groups;
}

function groupGate(group) {
  const taken = new Set(group.taken);
  for (const [key, course] of group.courses) {
    if (state.claim[key]) taken.add(key);
    if (isCourseInManualHold(course)) return 'hold';
  }
  if (manualHoldRecords.some(record => group.members.some(rule =>
      rule.id === record.ruleId || matchLib.matchCourse(rule, record)))) return 'hold';
  if (taken.size >= group.limit) return 'full';
  return '';
}

async function scanOnce(rc) {
  if (state.querying) return [];
  state.querying = true;
  try {
    var qRes = await queryCandidateTabs(rc, true);
    var buckets = qRes.buckets || [];
    if (!buckets.length) return [];

    var roundCtx = createRoundContext();
    var detailCache = roundCtx.detailCache;
    var choosedCache = null;
    const grouped = isSubmitArmed() && state.rules.some(rule => rule.group);
    let unavailable = false;
    if (grouped) {
      try {
        choosedCache = await apiPost(rc, '/xsxk/zzxkyzb_cxZzxkYzbChoosedDisplay.html', params.fetchChoosedParams(templates));
        if (!Array.isArray(choosedCache) || choosedCache.some(row => !row || !getCourseKey(row))) {
          throw new Error('课表格式异常');
        }
      } catch (error) {
        if (error instanceof SessionError || error instanceof CancelledError) throw error;
        unavailable = true;
        choosedCache = null;
        log('[选课组] 已选课表暂不可用，本轮暂停分组目标', 'warn');
      }
    }
    const groups = grouped ? buildGroupIndex(buckets, choosedCache) : new Map();
    var allHits = [];
    var matchedTotal = 0;
    var unclaimedAfter = 0;

    for (var ri = 0; ri < state.rules.length; ri++) {
      var rule = state.rules[ri];
      var courseGroups = [];
      var groupIndexByKey = {};

      for (var bi = 0; bi < buckets.length; bi++) {
        var bucket = buckets[bi];
        var list = bucket.list;
        var seenInBucket = {};
        for (var ci = 0; ci < list.length; ci++) {
          var c = list[ci];
          if (!matchLib.matchCourse(rule, c)) continue;
          var dedupKey = String(c.kch_id || c.kch || ('row_' + ci));
          if (seenInBucket[dedupKey]) continue;
          seenInBucket[dedupKey] = true;

          var courseKey = getCourseKey(c) || dedupKey;
          var gIdx = groupIndexByKey[courseKey];
          if (gIdx === undefined) {
            gIdx = courseGroups.length;
            groupIndexByKey[courseKey] = gIdx;
            courseGroups.push({
              courseKey: courseKey,
              course: c,
              entries: []
            });
          }
          courseGroups[gIdx].entries.push({ bucket: bucket, course: c });
        }
      }

      if (!courseGroups.length) {
        emitTargetStatus(rule, null, 'unmatched', '当前分项未匹配到课程', { ruleId: rule.id });
        continue;
      }
      matchedTotal += courseGroups.length;

      for (var ai = 0; ai < courseGroups.length; ai++) {
        allHits.push(courseGroups[ai].course);
      }

      if (!isSubmitArmed()) {
        log('[命中课程] ' + courseGroups.map(function (g) {
          var tabsDesc = g.entries.map(function (e) { return formatTabTag(e.bucket.tab); }).join('+');
          return '[' + (g.course.kch || g.course.kch_id) + ']' + g.course.kcmc + '(' + tabsDesc + ')';
        }).join(' / ') + '  ← 规则: ' + matchLib.describeRule(rule), 'hit');
        if (matchLib.isFuzzyRule(rule) && courseGroups.length > 1) {
          var fuzzyCands = courseGroups.map(function (g) {
            return '[' + (g.course.kch || g.course.kch_id) + '] ' + (g.course.kcmc || '');
          });
          log('[模糊命中告警] 规则(' + matchLib.describeRule(rule) + ') 同时命中 ' + courseGroups.length +
              ' 门课程（干跑仅输出详情，实跑将暂停防随机提交）', 'warn');
          emitTargetStatus(rule, courseGroups[0].course, 'multi_candidate', '模糊匹配命中多门课程(' + courseGroups.length + '门)，实跑将暂停', {
            candidates: fuzzyCands
          });
        }
        for (var di = 0; di < courseGroups.length; di++) {
          var gDry = courseGroups[di];
          for (var ei = 0; ei < gDry.entries.length; ei++) {
            var enDry = gDry.entries[ei];
            await dryRunInspect(rc, enDry.course, rule, enDry.bucket.jxbNameMap, detailCache, roundCtx, enDry.bucket.tab, enDry.bucket.tabParams);
          }
        }
        continue;
      }

      var pendingGroups = courseGroups.filter(function (g) {
        return !state.claim[g.courseKey];
      });

      // 决策 4-A：模糊规则同时命中多门不同课程，无法唯一定位 → 输出脱敏候选摘要并进入规则冷却，禁止随机提交
      if (matchLib.isFuzzyRule(rule) && courseGroups.length > 1) {
        if (pendingGroups.length) {
          var courseSummary = courseGroups.map(function (g) {
            var tabsStr = g.entries.map(function (e) { return formatTabTag(e.bucket.tab); }).join('+');
            return '[' + (g.course.kch || g.course.kch_id) + '] ' + (g.course.kcmc || '') + ' (' + tabsStr + ')';
          }).join(' ; ');
          log('[模糊命中暂停] 规则(' + matchLib.describeRule(rule) + ') 模糊匹配到 ' + courseGroups.length +
              ' 门课程，无法唯一定位，已暂停提交并进入冷却: ' + courseSummary, 'warn');
          emitTargetStatus(rule, pendingGroups[0].course, 'multi_candidate', '模糊匹配命中多门课程，已暂停提交', {
            candidates: courseGroups.map(function (g) { return '[' + (g.course.kch || g.course.kch_id) + '] ' + (g.course.kcmc || ''); })
          });
          for (var fi = 0; fi < pendingGroups.length; fi++) {
            markRuleCooldown(rule, pendingGroups[fi].course, 60000);
          }
        }
        unclaimedAfter += pendingGroups.length;
        continue;
      }

      if (pendingGroups.length) {
        log('[命中课程] ' + pendingGroups.map(function (g) {
          var tabsDesc = g.entries.map(function (e) { return formatTabTag(e.bucket.tab); }).join('+');
          return '[' + (g.course.kch || g.course.kch_id) + ']' + g.course.kcmc + '(' + tabsDesc + ')';
        }).join(' / ') + '  ← 规则: ' + matchLib.describeRule(rule), 'hit');
        for (var hi = 0; hi < pendingGroups.length; hi++) {
          if (state.stopped) throw new CancelledError('扫描期间已停止');
          var pg = pendingGroups[hi];
          const related = [...groups.values()].filter(group => group.courses.has(pg.courseKey));
          if (related.length && !isCourseInManualHold(pg.course)) {
            const gate = unavailable ? 'unknown' : related.length > 1 || !rule.group ? 'overlap' : groupGate(related[0]);
            if (gate && !(choosedCache || []).some(row => isSameCourse(row, pg.course))) {
              const messages = { unknown: '课表不可用，本轮暂停', overlap: '课程与其他组或独立目标重叠，请调整',
                full: '已达组内上限', hold: '组内有待核对课程，已暂停' };
              emitTargetStatus(rule, pg.course, gate === 'full' ? 'group_full' : 'error',
                (rule.group || '分组') + ' · ' + messages[gate]);
              continue;
            }
          }
          if (isCourseInManualHold(pg.course)) {
            var holdRec = findManualHoldRecord(pg.course);
            var holdSummary = (holdRec && holdRec.reason) || '该课程处于待核对暂停状态，人工解除前禁止提交';
            log('[人工核对暂停] [' + (pg.course.kch || pg.course.kch_id || '') + '] ' + (pg.course.kcmc || '') + ' ' + holdSummary, 'warn');
            emitTargetStatus(rule, pg.course, 'manual_hold', holdSummary);
            continue;
          }
          choosedCache = await maybeAutoSelectGroup(rc, pg, rule, detailCache, choosedCache, roundCtx);
          if (rule.group && state.claim[pg.courseKey]) {
            if (!acceptedByGroup.has(rule.group)) acceptedByGroup.set(rule.group, new Set());
            acceptedByGroup.get(rule.group).add(pg.courseKey);
          }
        }
      }

      for (var ui = 0; ui < courseGroups.length; ui++) {
        if (!state.claim[courseGroups[ui].courseKey] &&
            !(rule.group && !unavailable && groupGate(groups.get(rule.group)) === 'full')) unclaimedAfter++;
      }
    }

    if (isSubmitArmed()) {
      if (matchedTotal > 0 && unclaimedAfter === 0) {
        if (!state.allDoneReminded) {
          state.allDoneReminded = true;
          log('[完成提醒] 自动提交完成：当前已命中的目标课程均已完成选课，保留持续监控（如需结束请手动关闭程序）', 'ok');
          emitEvent('all_done', { message: '目标已完成，监控仍在运行' });
        }
      } else if (unclaimedAfter > 0) {
        state.allDoneReminded = false;
      }
    }

    return allHits;
  } catch (e) {
    if (e instanceof SessionError || e instanceof CancelledError) throw e;
    log('[查询] 失败: ' + e.message, 'err');
    emitEvent('error', { code: 'QUERY_ERROR', message: e.message, recoverable: true });
    return [];
  } finally {
    state.querying = false;
  }
}

// 增强干跑：不提交选课，拉取该课程下全部老师的教学班并标注哪些命中了你的教师/班号/时间筛选
async function dryRunInspect(rc, course, rule, jxbNameMap, detailCache, roundCtx, tab, tabParams) {
  var desc = '[' + (course.kch || course.kch_id) + '] ' + course.kcmc;
  try {
    var details = await fetchJxbList(rc, course, jxbNameMap, detailCache, roundCtx, tab, tabParams);
    var ranked = matchLib.rankDetails(rule, details, tab);
    var matched = ranked.map(function (x) { return x.detail; });
    var matchedSet = new Set(matched);

    log('[干跑详情✓] ' + desc + ' 共 ' + details.length + ' 个教学班，命中筛选 ' + matched.length + ' 个（dryRun=true 不提交）：', matched.length ? 'ok' : 'warn');
    for (var j = 0; j < details.length; j++) {
      var d = details[j];
      var hit = matchedSet.has(d);
      var tok = (d && d.do_jxb_id && String(d.do_jxb_id).trim()) ? ('已带凭据(长' + String(d.do_jxb_id).length + ')') : '缺少提交凭据';
      var seatHint = (hit && state.checkSeat && !computeSeat(d).known) ? ' | 提示: 无法确认最低余量(实跑将继续尝试)' : '';
      log('   ' + (hit ? '★ 命中' : '  跳过') + ' | ' + formatDetailBrief(d) + ' | ' + tok +
          (d.jxb_id ? (' | jxb=' + d.jxb_id) : '') + seatHint, hit ? 'ok' : 'dim');
    }

    if (isCourseInManualHold(course)) {
      emitTargetStatus(rule, course, 'manual_hold', '处于待核对暂停状态（仅只读核对，未解除前禁止正式提交）', {
        candidates: matched.map(formatDetailBrief)
      });
    } else if (!matched.length) {
      emitTargetStatus(rule, course, 'unmatched', '找到课程但无符合条件的教学班');
    } else if (ranked.length > 1 && hasPriorityTie(ranked, ranked[0])) {
      emitTargetStatus(rule, course, 'multi_candidate', '命中多个同优先级候选班，实跑将暂停', {
        candidates: ranked.map(function (x) { return formatDetailBrief(x.detail); })
      });
    } else {
      var stats = classifyCandidates(matched, state.checkSeat, state.minSeat);
      var hasReadyKnown = matched.some(function (m) {
        var hasC = !!(m && m.do_jxb_id && String(m.do_jxb_id).trim());
        var si = computeSeat(m);
        return hasC && si.known && (!state.checkSeat || si.seat >= state.minSeat);
      });
      if (hasReadyKnown) {
        emitTargetStatus(rule, course, 'waiting', '模拟检查命中可选教学班（未提交）', {
          candidates: matched.map(formatDetailBrief)
        });
      } else if (stats.unknownSeat > 0) {
        emitTargetStatus(rule, course, 'unknown_seat', '命中候选班但余量未知（模拟未提交）', {
          candidates: matched.map(formatDetailBrief)
        });
      } else if (stats.lowSeat > 0 && stats.noCred === 0) {
        emitTargetStatus(rule, course, 'low_seat', '命中候选班余量不足（模拟未提交）', {
          candidates: matched.map(formatDetailBrief)
        });
      } else if (stats.noCred > 0) {
        emitTargetStatus(rule, course, 'no_cred', '命中候选班缺少提交凭据', {
          candidates: matched.map(formatDetailBrief)
        });
      } else {
        emitTargetStatus(rule, course, 'waiting', '模拟检查已命中（未提交）');
      }
    }
  } catch (e) {
    if (e instanceof SessionError || e instanceof CancelledError) throw e;
    log('[干跑详情✗] ' + desc + ' → ' + e.message, 'warn');
    emitTargetStatus(rule, course, 'unmatched', e.message);
  }
}

async function maybeAutoSelectGroup(rc, group, rule, detailCache, choosedCache, roundCtx) {
  if (!isSubmitArmed()) return choosedCache;
  var course = group.course;
  var kch = group.courseKey || getCourseKey(course);
  if (!canAttempt(course, rule)) return choosedCache;
  var desc = '[' + kch + '] ' + course.kcmc;
  state.selecting[kch] = true; // 处理中锁，与完成标志 state.claim 彻底分离
  try {
    // 已选检测：目标已在已选课表中 → 明确提示并标记完成，不再反复抢
    try {
      if (choosedCache == null) {
        choosedCache = await apiPost(rc, '/xsxk/zzxkyzb_cxZzxkYzbChoosedDisplay.html', params.fetchChoosedParams(templates));
      }
      var already = Array.isArray(choosedCache) && choosedCache.some(function (c) {
        return isSameCourse(c, course);
      });
      if (already) {
        log('[已选] ' + desc + ' 已在你的已选课表中，无需重复抢，标记完成', 'ok');
        notify('已选课程', course.kcmc + ' 已在已选课表中');
        state.claim[kch] = true;
        state.cooldown[kch] = 0;
        emitTargetStatus(rule, course, 'selected', '课表已核实（同课已在已选课表中）');
        return choosedCache;
      }
    } catch (e) {
      if (e instanceof SessionError || e instanceof CancelledError) throw e;
      log('[已选检测] 查询已选课失败（忽略，继续尝试）: ' + e.message, 'warn');
    }

    try {
      await selectFlowGroup(rc, group, rule, detailCache, roundCtx);
    } catch (e) {
      if (e instanceof SessionError || e instanceof CancelledError) throw e;
      log('[选课] ' + desc + ' 流程异常: ' + e.message, 'err');
      if (!isCourseInManualHold(course)) {
        emitTargetStatus(rule, course, 'error', e.message);
      }
      markCooldown(course, 15000);
    }
    return choosedCache;
  } finally {
    state.selecting[kch] = false;
  }
}

async function maybeAutoSelect(rc, course, rule, jxbNameMap, detailCache, choosedCache, roundCtx, tab, tabParams) {
  var singleGroup = {
    courseKey: getCourseKey(course),
    course: course,
    entries: [{
      course: course,
      bucket: { tab: tab || null, tabParams: tabParams || state.tabParams, jxbNameMap: jxbNameMap || {} }
    }]
  };
  return await maybeAutoSelectGroup(rc, singleGroup, rule, detailCache, choosedCache, roundCtx);
}

// 拉取该课程下的全部教学班详情，并补齐来自列表的 jxbmc
async function fetchJxbList(rc, course, jxbNameMap, detailCache, roundCtx, tab, tabParams) {
  var tabScope = (tab && (tab.key || tab.kklxdm)) ? String(tab.key || tab.kklxdm) : (state.kklxdm || 'default');
  var cacheKey = tabScope + '::' + String(course.kch_id || course.kch || '');
  if (detailCache && cacheKey && detailCache[cacheKey]) return detailCache[cacheKey];

  var p = params.fetchJxbParams(templates, course, tab || state.kklxdm, tabParams || state.tabParams);
  var res = await apiPost(rc, '/xsxk/zzxkyzbjk_cxJxbWithKchZzxkYzb.html', p);
  // 服务端对"无可用可选教学班"或校验不通过返回 "0" 或空数组
  if (res === '0' || res === 0) throw new NoClassError('教学班详情返回"0"：该课当前无可用可选教学班或参数未对齐');
  var arr = Array.isArray(res) ? res : [];
  if (!arr.length) throw new NoClassError('教学班详情为空：该课当前无可用可选教学班');

  for (var i = 0; i < arr.length; i++) {
    var jid = String(arr[i].jxb_id || '').toUpperCase();
    if (!arr[i].jxbmc && jxbNameMap && jid && jxbNameMap[jid]) {
      arr[i].jxbmc = jxbNameMap[jid];
    }
    var cred = arr[i] && arr[i].do_jxb_id ? String(arr[i].do_jxb_id).trim() : '';
    if (cred && roundCtx && roundCtx.freshDetails) {
      roundCtx.freshDetails.set(arr[i], { roundId: roundCtx.id, cred: cred });
    }
  }
  if (detailCache && cacheKey) detailCache[cacheKey] = arr;
  return arr;
}

async function submitSelect(rc, course, detail, roundCtx, tab, tabParams, rule, submitOpts) {
  submitOpts = submitOpts || {};
  if (!isSubmitArmed()) {
    throw new Error('当前未武装实跑模式(dryRun=true或已停止)，禁止提交选课请求');
  }
  if (manualHoldsCorrupted) {
    throw new Error(manualHoldsError || '待核对记录文件损坏或不可读，已保留原件并阻止提交选课请求');
  }
  var kchKey = getCourseKey(course);
  if (!kchKey) {
    throw new Error('拒绝提交：目标课程缺少有效标识');
  }
  if (state.claim[kchKey]) {
    throw new Error('拒绝提交：目标课程已完成选课');
  }
  if (!submitOpts.allowDuringConflictReselect && isCourseInManualHold(course)) {
    throw new Error('拒绝提交：目标课程处于人工核对暂停状态');
  }
  var cd = state.cooldown[kchKey];
  if (cd && now() < cd) {
    throw new Error('拒绝提交：目标课程处于课程冷却期');
  }
  var cred = detail && detail.do_jxb_id ? String(detail.do_jxb_id).trim() : '';
  if (!cred) {
    throw new Error('拒绝提交：缺少当前轮次有效提交凭据');
  }
  var freshRec = roundCtx && roundCtx.freshDetails ? roundCtx.freshDetails.get(detail) : null;
  if (!freshRec || freshRec.roundId !== roundCtx.id || freshRec.cred !== cred) {
    throw new Error('拒绝提交：提交凭据非当前轮次详情响应最新获取');
  }
  var effectiveTabParams = tabParams || state.tabParams;
  if (tab && tab.requiresSwitch !== false && state.activeTabKey !== tab.key) {
    effectiveTabParams = await ensureServerTab(rc, tab);
    if (!isSubmitArmed()) {
      throw new Error('提交前页签重验后已退出实跑武装状态，中止提交');
    }
  }
  var p = params.buildSubmitParams(templates, course, detail, tab || state.kklxdm, effectiveTabParams);
  // 发出写请求前可靠记录未决操作，存储失败时直接阻止对应写操作
  recordPendingWriteStrict(course, detail, rule, '选课提交请求在途，等待服务器明确结果');
  inFlightSubmits[kchKey] = { rule: rule || null, course: course, detail: detail || null, dispatchedAt: now() };
  try {
    return await apiPost(rc, '/xsxk/zzxkyzbjk_xkBcZyZzxkYzb.html', p);
  } catch (e) {
    if (state.stopped) {
      var holdMsg = '请求已发出但因停止未能确认响应，请登录教务系统人工核对，切勿自动重发';
      promoteManualHold(course, rule, holdMsg, detail);
      emitEvent('submit_result', {
        ruleId: rule && rule.id ? rule.id : '',
        courseKey: kchKey,
        kch_id: String(course.kch_id || ''),
        kch: String(course.kch || course.kch_id || kchKey),
        kcmc: String(course.kcmc || ''),
        outcome: 'uncertain',
        message: holdMsg
      });
      throw new CancelledError(holdMsg);
    }
    var errHoldMsg = '选课请求已发出但未收到明确响应（' + (e && e.message ? e.message : String(e)) + '），已暂停等待人工核对课表';
    promoteManualHold(course, rule, errHoldMsg, detail);
    emitEvent('submit_result', {
      ruleId: rule && rule.id ? rule.id : '',
      courseKey: kchKey,
      kch_id: String(course.kch_id || ''),
      kch: String(course.kch || course.kch_id || kchKey),
      kcmc: String(course.kcmc || ''),
      outcome: 'uncertain',
      message: errHoldMsg
    });
    throw e;
  } finally {
    delete inFlightSubmits[kchKey];
  }
}

async function selectFlowGroup(rc, group, rule, detailCache, roundCtx) {
  if (!roundCtx) roundCtx = createRoundContext();
  var course = group.course;
  var kchKey = group.courseKey || getCourseKey(course);
  var desc = '[' + kchKey + '] ' + course.kcmc;

  var allDetails = [];
  var combinedMatched = [];
  var lastNoClassErr = null;
  var successEntries = 0;

  for (var ei = 0; ei < group.entries.length; ei++) {
    var entry = group.entries[ei];
    var tab = entry.bucket && entry.bucket.tab ? entry.bucket.tab : null;
    var tp = entry.bucket && entry.bucket.tabParams ? entry.bucket.tabParams : state.tabParams;
    var jxbNameMap = entry.bucket && entry.bucket.jxbNameMap ? entry.bucket.jxbNameMap : {};
    try {
      var details = await fetchJxbList(rc, entry.course, jxbNameMap, detailCache, roundCtx, tab, tp);
      successEntries++;
      for (var dIdx = 0; dIdx < details.length; dIdx++) allDetails.push(details[dIdx]);
      var ranked = matchLib.rankDetails(rule, details, tab);
      for (var rIdx = 0; rIdx < ranked.length; rIdx++) {
        ranked[rIdx].course = entry.course;
        ranked[rIdx].bucket = entry.bucket;
        combinedMatched.push(ranked[rIdx]);
      }
    } catch (e) {
      if (e instanceof SessionError) throw e;
      if (e instanceof NoClassError) {
        lastNoClassErr = e;
        continue;
      }
      throw e;
    }
  }

  if (successEntries === 0 && lastNoClassErr) {
    log('[选课] ' + desc + '：' + lastNoClassErr.message + '（降频 60s 后重试）', 'warn');
    emitTargetStatus(rule, course, 'unmatched', lastNoClassErr.message);
    markCooldown(course, 60000);
    return;
  }

  // 按显式优先级 + 班号/时间/地点稳定排序跨页签候选班
  combinedMatched.sort(matchLib.compareRankedCandidates);

  if (!combinedMatched.length) {
    var allTeachers = [];
    for (var t = 0; t < allDetails.length; t++) {
      var ts = matchLib.parseTeachers(allDetails[t].jsxx || allDetails[t].jsxm || '');
      for (var k = 0; k < ts.length; k++) {
        if (allTeachers.indexOf(ts[k]) === -1) allTeachers.push(ts[k]);
      }
    }
    log('[过滤未命中] ' + desc + ' 共 ' + allDetails.length + ' 个教学班，无一满足 (' + matchLib.describeRule(rule) +
        ')；当前可选教师: ' + (allTeachers.join(' / ') || '无'), 'warn');
    emitTargetStatus(rule, course, 'unmatched', '当前可选教师不满足筛选条件');
    markRuleCooldown(rule, course, 30000);
    return;
  }

  // 统计候选班凭据与余量就绪状态
  var skipStats = { noCred: 0, unknownSeat: 0, lowSeat: 0 };
  var eligible = [];
  for (var i = 0; i < combinedMatched.length; i++) {
    var cand = combinedMatched[i];
    var d = cand.detail;
    if (!d || !d.do_jxb_id || !String(d.do_jxb_id).trim()) {
      skipStats.noCred++;
      continue;
    }
    if (state.checkSeat) {
      var seatInfo = computeSeat(d);
      if (seatInfo.known && seatInfo.seat < state.minSeat) {
        skipStats.lowSeat++;
        continue;
      }
      if (!seatInfo.known) {
        skipStats.unknownSeat++;
      }
    }
    eligible.push(cand);
  }

  if (!eligible.length) {
    var summary = formatSkipSummary(skipStats);
    log(summary.tag + ' ' + desc + ' | ' + summary.text + ' | ' +
        combinedMatched.map(function (c) { return formatDetailBrief(c.detail); }).join(' ; ') + '，继续监控…', summary.level);
    var skipStatus = (skipStats.noCred > 0 && skipStats.lowSeat === 0) ? 'no_cred' : 'low_seat';
    emitTargetStatus(rule, course, skipStatus, summary.text, {
      candidates: combinedMatched.map(function (c) { return formatDetailBrief(c.detail); })
    });
    return;
  }

  var tried = 0;
  var lastOutcome = '';
  for (var eIdx = 0; eIdx < eligible.length; eIdx++) {
    if (state.stopped) throw new CancelledError('选课流程已停止');
    var pick = eligible[eIdx];

    // 决策 3-A / 4-A：存在同优先级并列候选教学班无法唯一区分时暂停提交，输出脱敏候选摘要并进入冷却
    if (hasPriorityTie(combinedMatched, pick)) {
      var candSummaryList = combinedMatched.map(function (x) {
        var tabLabel = x.bucket && x.bucket.tab ? (' [' + formatTabTag(x.bucket.tab) + ']') : '';
        return formatDetailBrief(x.detail) + tabLabel;
      });
      var candSummary = candSummaryList.join(' ; ');
      if (matchLib.isFuzzyRule(rule)) {
        log('[模糊命中暂停] ' + desc + ' 仅凭模糊条件命中 ' + combinedMatched.length +
            ' 个无法唯一定位的教学班，已暂停提交并进入冷却: ' + candSummary + '（规则: ' + matchLib.describeRule(rule) + '）', 'warn');
      } else {
        log('[多候选暂停] ' + desc + ' 存在多个同优先级候选教学班，无法唯一区分最高优先级，已暂停自动提交: ' +
            candSummary + '（规则: ' + matchLib.describeRule(rule) + '）', 'warn');
      }
      emitTargetStatus(rule, course, 'multi_candidate', '存在多个同优先级候选教学班，已暂停提交', {
        candidates: candSummaryList
      });
      markRuleCooldown(rule, course, 60000);
      return;
    }

    var detail = pick.detail;
    var pickCourse = pick.course || course;
    var pickTab = pick.bucket && pick.bucket.tab ? pick.bucket.tab : null;
    var pickTabParams = pick.bucket && pick.bucket.tabParams ? pick.bucket.tabParams : state.tabParams;

    if (state.checkSeat && !computeSeat(detail).known) {
      log('[余量未知] ' + desc + ' | ' + formatDetailBrief(detail) +
          ' — 无法确认最低余量(minSeat=' + state.minSeat + ')，继续尝试提交', 'warn');
      emitTargetStatus(rule, pickCourse, 'unknown_seat', '余量未知，继续尝试提交');
    }

    // 多页签串行提交前重验当前服务端页签与会话有效性
    var verifiedTabParams = pickTabParams;
    if (pickTab && pickTab.requiresSwitch !== false && state.activeTabKey !== pickTab.key) {
      verifiedTabParams = await ensureServerTab(rc, pickTab);
    }
    if (state.stopped) throw new CancelledError('提交前已停止');

    tried++;
    log('[选课] 命中目标班，提交: ' + desc + ' | ' + formatDetailBrief(detail) +
        (pickTab ? (' | 页签: ' + formatTabTag(pickTab)) : '') +
        ' | 规则: ' + matchLib.describeRule(rule), 'info');
    var res = await submitSelect(rc, pickCourse, detail, roundCtx, pickTab, verifiedTabParams, rule);
    lastOutcome = await handleSubmitResult(rc, pickCourse, detail, res, eIdx < eligible.length - 1, roundCtx, pickTab, verifiedTabParams, rule);
    if (lastOutcome === 'ok' || lastOutcome === 'manual_hold') return;
    if (lastOutcome === 'conflict' && eIdx < eligible.length - 1) {
      log('[选课] 当前候选班时间冲突，尝试下一顺位候选班…', 'warn');
      continue;
    }
  }

  if (tried === 0) return;

  // 若所有有余量的候选班均未成功，按最后一次结果冷却
  if (lastOutcome === 'conflict') markCooldown(course, 60000);
  else if (lastOutcome === 'full') markCooldown(course, Math.max(5000, Math.round(state.interval * 2000)));
  else markCooldown(course, 30000);
}

async function selectFlow(rc, course, rule, jxbNameMap, detailCache, roundCtx, tab, tabParams) {
  var singleGroup = {
    courseKey: getCourseKey(course),
    course: course,
    entries: [{
      course: course,
      bucket: { tab: tab || null, tabParams: tabParams || state.tabParams, jxbNameMap: jxbNameMap || {} }
    }]
  };
  return await selectFlowGroup(rc, singleGroup, rule, detailCache, roundCtx);
}

function describeUnknownSubmitResponse(res) {
  if (res === null || res === undefined) return '空响应体';
  if (typeof res === 'string') {
    var snippet = res.replace(/\s+/g, ' ').trim().slice(0, 60);
    return snippet ? ('异常文本: ' + snippet) : '空响应体';
  }
  if (Array.isArray(res)) return '异常数组响应';
  if (typeof res === 'object') {
    var keys = Object.keys(res);
    if (!keys.length) return '空对象{}';
    if (res.flag != null && String(res.flag).trim() !== '') {
      return '未知结果码(flag=' + String(res.flag).trim() + ')';
    }
    return '缺少结果码(' + keys.slice(0, 4).join(',') + ')';
  }
  return '异常响应(' + typeof res + ')';
}

async function handleSubmitResult(rc, course, detail, res, hasMoreCandidates, roundCtx, tab, tabParams, rule) {
  var kchKey = getCourseKey(course);
  var desc = '[' + kchKey + '] ' + course.kcmc + ' (' + formatDetailBrief(detail) + ')';
  var isPlainObj = !!res && typeof res === 'object' && !Array.isArray(res);
  var flag = isPlainObj && res.flag != null ? String(res.flag).trim() : '';
  var msg = isPlainObj && res.msg != null ? String(res.msg).trim() : '';
  // NWU zzxkYzbChoosedZy.js:1437 认定 flag 1(成功) / 3(成功且免费学分达上限) / 6(已选中) 均为成功
  // 但只有已选列表(ChoosedDisplay)实际匹配后才标记 selected("课表已核实")，此处仅标 submitted 并保留 claim 防重复提交
  if (flag === '1' || flag === '3' || flag === '6') {
    clearPendingWrite(course);
    log('[成功] 抢课成功(flag=' + flag + '): ' + desc, 'ok');
    notify('抢课成功', desc + ' 已选上');
    beep();
    state.claim[kchKey] = true;
    state.cooldown[kchKey] = 0;
    var okSummary = flag === '6'
      ? ('服务器返回已选中(flag=6，待课表核实)：' + formatDetailBrief(detail))
      : ('服务器返回成功(flag=' + flag + '，待课表核实)：' + formatDetailBrief(detail));
    emitTargetStatus(rule, course, 'submitted', okSummary);
    emitEvent('submit_result', {
      ruleId: rule && rule.id ? rule.id : '',
      courseKey: kchKey,
      kch_id: String(course.kch_id || ''),
      kch: String(course.kch || course.kch_id || kchKey),
      kcmc: String(course.kcmc || ''),
      outcome: 'ok',
      flag: flag,
      message: okSummary
    });
    return 'ok';
  }
  if (flag === '2' || (flag === '0' && /冲突/.test(msg))) {
    log('[失败] ' + desc + (msg ? ' - ' + msg : ' - flag=' + flag), 'err');
    clearPendingWrite(course);
    if (state.autoDropOnConflict && isSubmitArmed()) {
      var cr = await conflictLib.resolveConflict(deps(rc, roundCtx, tab, tabParams, rule), course, detail, msg);
      if (cr && cr.status === 'reselect_ok') {
        clearConflictHold(course);
        log('[成功] 退选重选抢课成功(flag=' + cr.flag + '): ' + desc, 'ok');
        notify('抢课成功', desc + ' 已选上');
        beep();
        state.claim[kchKey] = true;
        state.cooldown[kchKey] = 0;
        var reselectSummary = String(cr.flag || '') === '6'
          ? '退选重选服务器返回已选中(flag=6，待课表核实)'
          : ('退选重选服务器返回成功(flag=' + cr.flag + '，待课表核实)');
        emitTargetStatus(rule, course, 'submitted', reselectSummary);
        emitEvent('submit_result', {
          ruleId: rule && rule.id ? rule.id : '',
          courseKey: kchKey,
          kch_id: String(course.kch_id || ''),
          kch: String(course.kch || course.kch_id || kchKey),
          kcmc: String(course.kcmc || ''),
          outcome: 'ok',
          flag: String(cr.flag || ''),
          message: '退选重选成功'
        });
        return 'ok';
      }
      if (cr && cr.status === 'manual_hold') {
        var holdSummary = (cr && cr.message) || '原课已退但重选未确认，请人工核对';
        emitTargetStatus(rule, course, 'manual_hold', holdSummary);
        emitEvent('submit_result', {
          ruleId: rule && rule.id ? rule.id : '',
          courseKey: kchKey,
          kch_id: String(course.kch_id || ''),
          kch: String(course.kch || course.kch_id || kchKey),
          kcmc: String(course.kcmc || ''),
          outcome: 'manual_hold',
          message: holdSummary
        });
        return 'manual_hold';
      }
      emitTargetStatus(rule, course, 'conflict', msg || '存在时间冲突');
      return 'conflict';
    }
    if (!hasMoreCandidates) {
      log('[冲突] 检测到时间冲突（autoDropOnConflict=false，不自动退课），60s 后重试', 'warn');
      notify('选课时间冲突', desc + ' 与已选课时间冲突');
      emitTargetStatus(rule, course, 'conflict', msg || '检测到时间冲突，未自动退课');
    }
    emitEvent('submit_result', {
      ruleId: rule && rule.id ? rule.id : '',
      courseKey: kchKey,
      kch_id: String(course.kch_id || ''),
      kch: String(course.kch || course.kch_id || kchKey),
      kcmc: String(course.kcmc || ''),
      outcome: 'conflict',
      flag: flag,
      message: msg || '时间冲突'
    });
    return 'conflict';
  }
  if (flag === '-1') {
    log('[失败] ' + desc + (msg ? ' - ' + msg : ' - flag=' + flag), 'err');
    clearPendingWrite(course);
    emitTargetStatus(rule, course, 'low_seat', msg || '名额已满(flag=-1)');
    emitEvent('submit_result', {
      ruleId: rule && rule.id ? rule.id : '',
      courseKey: kchKey,
      kch: String(course.kch || course.kch_id || kchKey),
      kcmc: String(course.kcmc || ''),
      outcome: 'full',
      flag: flag,
      message: msg || '满员'
    });
    return 'full';
  }
  if (flag === '0') {
    log('[失败] ' + desc + (msg ? ' - ' + msg : ' - flag=0'), 'err');
    clearPendingWrite(course);
    notify('选课失败', msg || 'flag=0');
    emitTargetStatus(rule, course, 'error', msg || '选课失败(flag=0)');
    emitEvent('submit_result', {
      ruleId: rule && rule.id ? rule.id : '',
      courseKey: kchKey,
      kch: String(course.kch || course.kch_id || kchKey),
      kcmc: String(course.kcmc || ''),
      outcome: 'err',
      flag: flag,
      message: msg || 'flag=0'
    });
    return 'err';
  }
  // 只有明确的业务结果码才可清除未决记录；对空体、空对象、异常文本和未知结果码一律保留待核对暂停并终止候选遍历
  var unknownDesc = describeUnknownSubmitResponse(res);
  var uncertainMsg = '选课请求已发出但未收到明确业务结果（' + unknownDesc + '），已暂停等待人工核对课表，切勿自动重发';
  log('[人工核对] ' + desc + ' - ' + uncertainMsg, 'err');
  notify('选课结果未确认', desc + ' 未收到明确业务结果，请人工核对课表');
  promoteManualHold(course, rule, uncertainMsg, detail);
  emitEvent('submit_result', {
    ruleId: rule && rule.id ? rule.id : '',
    courseKey: kchKey,
    kch_id: String(course.kch_id || ''),
    kch: String(course.kch || course.kch_id || kchKey),
    kcmc: String(course.kcmc || ''),
    outcome: 'uncertain',
    flag: flag,
    message: uncertainMsg
  });
  return 'manual_hold';
}

function deps(rc, roundCtx, tab, tabParams, rule) {
  return {
    api: {
      post: function (pathname, obj) {
        if (/tuikBc|xkBcZyZzxkYzb/i.test(String(pathname || '')) && !isSubmitArmed()) {
          return Promise.reject(new Error('当前未武装实跑模式，禁止执行选退课请求'));
        }
        return apiPost(rc, pathname, obj);
      },
      submit: function (course, detail, submitOpts) { return submitSelect(rc, course, detail, roundCtx, tab, tabParams, rule, submitOpts); }
    },
    templates: templates,
    state: state,
    tabParams: tabParams || state.tabParams,
    log: log,
    notify: notify,
    markCooldown: markCooldown,
    recordPendingWrite: function (course, detail, reason) { recordPendingWriteStrict(course, detail, rule, reason); },
    promoteManualHold: function (course, reason, detail, opts) { promoteManualHold(course, rule, reason, detail, opts); },
    clearPendingWrite: clearPendingWrite,
    clearConflictHold: clearConflictHold,
    handleSubmitResult: function (c, d, r) { return handleSubmitResult(rc, c, d, r, false, roundCtx, tab, tabParams, rule); },
    sleep: sleep
  };
}

async function disposeRc(rc) {
  if (!rc || typeof rc.dispose !== 'function') return;
  if (disposedContexts) {
    if (disposedContexts.has(rc)) return;
    disposedContexts.add(rc);
  } else {
    if (rc.__grabberDisposed) return;
    rc.__grabberDisposed = true;
  }
  try { await rc.dispose(); } catch (e) {}
}

function handleSessionExpired() {
  log('== 会话已过期 ==', 'err');
  log(cfg.headless
    ? '服务器场景：请在本机重跑一次登录生成新的 ' + (cfg.stateFile || 'state.json') + ' 后传回服务器。'
    : '请重新运行本工具并手动登录（会话会自动复用已保存模板）。', 'warn');
  notify('选课工具会话过期', '需要重新登录');
  emitEvent('login', { status: 'expired', message: '会话已过期，需要重新登录' });
  state.exitCode = 2;
  if (bindProcessExit) process.exitCode = 2;
}

async function connect(connectOpts) {
  connectOpts = connectOpts || {};
  if (state.stopped) {
    return { ok: false, authenticated: false, waitingOpen: false, cancelled: true, tabs: [], message: '任务已取消' };
  }
  var loginFn = ensureLoginOverride || ensureLogin;
  var rc = null;
  try {
    setPhase('waiting_login', '正在检查或建立登录会话…');
    var res = await loginFn({
      forceLogin: !!connectOpts.forceLogin,
      attempt: 0,
      readOnly: true,
      returnOnNotOpen: !!connectOpts.returnOnNotOpen
    });
    if (state.stopped) {
      return { ok: false, authenticated: false, waitingOpen: false, cancelled: true, tabs: [], message: '已取消登录' };
    }
    if (res && res.__waitingOpen) {
      return {
        ok: true,
        authenticated: true,
        waitingOpen: true,
        cancelled: false,
        tabs: [],
        message: res.message || '登录成功，当前等待开放'
      };
    }
    rc = res;
    activeRc = rc;
    if (!templates.tabs.length) {
      setPhase('discovering', '正在发现选课分项…');
      await tryDiscoverRuntime(rc, 'connect');
    }
    var tabs = emitTabsSnapshot('connect');
    if (connectOpts.queryCounts && tabs.length) {
      await queryTabsReadOnly(rc, connectOpts.kklxdm);
      tabs = emitTabsSnapshot('connect_counts');
    }
    setPhase('idle', '已登录并同步分项');
    return {
      ok: true,
      authenticated: true,
      waitingOpen: false,
      cancelled: false,
      tabs: tabs,
      message: tabs.length ? ('已登录，发现 ' + tabs.length + ' 个分项') : '已登录，暂未发现开放分项'
    };
  } catch (e) {
    if (e instanceof CancelledError || state.stopped) {
      emitEvent('login', { status: 'cancelled', message: '已取消登录' });
      return { ok: false, authenticated: false, waitingOpen: false, cancelled: true, tabs: [], message: '已取消登录' };
    }
    var msg = e && e.message ? e.message : String(e);
    emitEvent('error', { code: 'CONNECT_FAILED', message: msg, recoverable: true });
    setPhase('error', msg);
    return { ok: false, authenticated: false, waitingOpen: false, cancelled: false, tabs: [], message: msg };
  } finally {
    if (rc) {
      if (activeRc === rc) activeRc = null;
      await disposeRc(rc);
    }
  }
}

// 单项按完整 key 匹配，避免同类别的多条分项被一起查询。进度先于等待和网络请求发送。
async function queryTabsReadOnly(rc, kklxFilter, tabKey) {
  var candidateTabs = discovery.getCandidateTabs(kklxFilter);
  if (tabKey) {
    candidateTabs = candidateTabs.filter(function (candidate) { return candidate.key === tabKey; });
    if (!candidateTabs.length) throw new Error('当前分项已变更，请刷新全部分项');
  }
  for (var i = 0; i < candidateTabs.length; i++) {
    if (state.stopped) throw new CancelledError('刷新分项已取消');
    var tab = candidateTabs[i];
    emitEvent('tab_query_start', { tabKey: tab.key, completed: i, total: candidateTabs.length });
    try {
      var tp = await ensureServerTab(rc, tab);
      if (state.stopped) throw new CancelledError('刷新分项已取消');
      var list = await doQueryForTab(rc, tab, tp);
      var st = list.length === 0 ? 'empty' : 'ok';
      tabRuntimeInfo[tab.key] = { status: st, count: list.length, updatedAt: now(), error: '' };
      emitEvent('tab_query', {
        tabKey: tab.key,
        kklxdm: tab.kklxdm,
        name: tab.name,
        status: st,
        count: list.length,
        updatedAt: now()
      });
    } catch (tabErr) {
      if (tabErr instanceof SessionError || tabErr instanceof CancelledError) throw tabErr;
      tabRuntimeInfo[tab.key] = { status: 'failed', count: null, updatedAt: now(), error: tabErr.message || '查询失败' };
      emitEvent('tab_query', {
        tabKey: tab.key,
        kklxdm: tab.kklxdm,
        name: tab.name,
        status: 'failed',
        count: null,
        updatedAt: now(),
        error: tabErr.message || '查询失败'
      });
    }
  }
}

async function refreshTabs(refreshOpts) {
  refreshOpts = refreshOpts || {};
  if (state.stopped) {
    return { ok: false, cancelled: true, tabs: [], updatedAt: now(), error: '任务已取消' };
  }
  var rc = null;
  var sessionStateConfirmed = false;
  try {
    setPhase('discovering', '正在发现选课分项…');
    if (refreshOpts.rc) {
      rc = refreshOpts.rc;
    } else if (ensureLoginOverride) {
      rc = await ensureLoginOverride({ forceLogin: !!refreshOpts.forceLogin, attempt: 0, readOnly: true });
    } else if (refreshOpts.allowLogin) {
      rc = await ensureLogin({ forceLogin: !!refreshOpts.forceLogin, attempt: 0, readOnly: true });
    } else {
      var savedTpl = loadTemplatesFromDisk();
      if (savedTpl) {
        discovery.ingestTemplates(savedTpl, 'template');
        discovery.syncToTemplates(templates);
      }
      if (!loadState()) {
        emitEvent('login', { status: 'required', message: '尚未登录，请先使用浏览器登录' });
        setPhase('idle', '尚未登录');
        return { ok: false, cancelled: false, needsLogin: true, tabs: [], updatedAt: now(), error: '尚未登录，请先使用浏览器登录' };
      }
      rc = await makeRequestContext();
    }
    if (state.stopped) throw new CancelledError('刷新分项已取消');
    activeRc = rc;

    // 发现阶段先发布列表，计数仍在同一上下文中串行完成，取消和过期沿用原清理路径。
    var discRes = await tryDiscoverRuntime(rc, 'refresh_tabs');
    if (discRes && discRes.isNotOpen && !discRes.parsedTabCount) {
      sessionStateConfirmed = true;
      setPhase('waiting_open', '登录有效，当前未开放选课');
      emitEvent('login', { status: 'waiting_open', message: '登录有效，当前未开放选课' });
      return { ok: true, waitingOpen: true, cancelled: false, tabs: [], updatedAt: now() };
    }
    if (!state.stopped && discovery.getCandidateTabs().length) {
      saveTemplatesToDisk();
    }
    if (refreshOpts.queryCounts !== false) {
      await queryTabsReadOnly(rc, refreshOpts.kklxdm, refreshOpts.tabKey);
    }
    if (state.stopped) throw new CancelledError('刷新分项已取消');
    sessionStateConfirmed = true;
    var tabs = emitTabsSnapshot('refresh_tabs');
    setPhase('idle', '分项已更新');
    return { ok: true, cancelled: false, tabs: tabs, updatedAt: now() };
  } catch (e) {
    if (e instanceof CancelledError || state.stopped) {
      return { ok: false, cancelled: true, tabs: discovery.getCandidateTabs().map(toPublicTab), updatedAt: now(), error: '已取消' };
    }
    if (e instanceof SessionError) {
      emitEvent('login', { status: 'expired', message: '会话已过期，请重新登录' });
      setPhase('idle', '会话已过期');
      return { ok: false, cancelled: false, needsLogin: true, tabs: [], updatedAt: now(), error: '会话已过期，请重新登录' };
    }
    var msg = e && e.message ? e.message : String(e);
    emitEvent('error', { code: 'REFRESH_TABS_FAILED', message: msg, recoverable: true });
    setPhase('error', msg);
    return { ok: false, cancelled: false, tabs: discovery.getCandidateTabs().map(toPublicTab), updatedAt: now(), error: msg };
  } finally {
    if (rc && !refreshOpts.rc) {
      if (sessionStateConfirmed) await persistRequestContextState(rc);
      if (activeRc === rc) activeRc = null;
      await disposeRc(rc);
    }
  }
}

async function runLoop(rc, loopOpts) {
  loopOpts = loopOpts || {};
  var loopMaxRounds = loopOpts.maxRounds != null ? loopOpts.maxRounds : maxRounds;
  activeRc = rc;
  try {
    if (state.stopped) return;
    if (!state.rules.length) {
      // 仅 dryRun=true 时允许空 targets：执行一次列表连通性自检后退出
      setPhase('running', '执行列表连通性自检…');
      var sample = await doQuery(rc);
      log('[自检成功] 选课列表接口连通正常，当前类别(kklxdm=' + state.kklxdm + ')共返回 ' + sample.length + ' 条记录', 'ok');
      var showN = Math.min(5, sample.length);
      for (var s = 0; s < showN; s++) {
        var item = sample[s];
        log('  示例 ' + (s + 1) + ': [' + (item.kch || item.kch_id || '') + '] ' + (item.kcmc || '') + ' (' + (item.jxbmc || '') + ')', 'dim');
      }
      log('连通性干跑完成！请在 config.json 的 targets 中填写目标课程与老师后再次运行。', 'ok');
      return;
    }
    setPhase('running', isSubmitArmed() ? '正式选课监控运行中' : '模拟检查运行中');
    log('======================================', 'info');
    log('开始' + (isSubmitArmed() ? '实跑' : '干跑(含详情与教师筛选验证)') + '：间隔 ' + state.interval + 's | 页签范围=' + (state.kklxdm ? ('指定覆盖(' + state.kklxdm + ')') : '自动发现全部候选页签') +
        ' | 目标规则 ' + state.rules.length + ' 条 | 余量检测=' + (state.checkSeat ? '开' : '关') +
        ' | 冲突退课=' + (state.autoDropOnConflict ? '开' : '关'), 'info');
    for (var i = 0; i < state.rules.length; i++) {
      log('  目标 ' + (i + 1) + ': ' + matchLib.describeRule(state.rules[i]), 'info');
    }

    var rounds = 0;
    while (!state.stopped) {
      try {
        await scanOnce(rc);
      } catch (e) {
        if (e instanceof SessionError || e instanceof CancelledError) throw e;
        log('[循环] 异常: ' + e.message, 'err');
      }
      if (typeof loopOpts.onRoundDone === 'function') loopOpts.onRoundDone();
      if (state.stopped) break;
      if (loopMaxRounds > 0 && ++rounds >= loopMaxRounds) break;
      await sleep(Math.round(state.interval * 1000));
    }
  } catch (e) {
    if (e instanceof CancelledError) {
      return;
    }
    if (e instanceof SessionError) {
      if (loopOpts.managedRelogin) throw e;
      handleSessionExpired();
      return;
    }
    throw e;
  } finally {
    clearAllTimers();
    if (activeRc === rc) activeRc = null;
    await disposeRc(rc);
  }
}

async function main() {
  state.rules = matchLib.buildRules(cfg.targets, { strictLegacy: true });
  if (manualHoldsCorrupted) {
    if (isSubmitArmed()) {
      log('[存储保护] ' + manualHoldsError, 'err');
      emitEvent('error', { code: 'MANUAL_HOLD_STORAGE_CORRUPTED', message: manualHoldsError, recoverable: false });
      for (var crIdx = 0; crIdx < state.rules.length; crIdx++) {
        emitTargetStatus(state.rules[crIdx], null, 'error', manualHoldsError, { ruleId: state.rules[crIdx].id });
      }
      state.exitCode = 1;
      if (bindProcessExit) process.exitCode = 1;
      emitStopped('待核对记录文件损坏，已阻止正式选课');
      return;
    }
    log('[存储保护] 检测到待核对记录文件损坏，当前仅执行只读核对且不会覆盖原文件：' + manualHoldsError, 'warn');
    emitEvent('error', { code: 'MANUAL_HOLD_STORAGE_CORRUPTED', message: manualHoldsError, recoverable: true });
  }
  if (!state.rules.length) {
    if (isSubmitArmed()) {
      log('实跑模式(dryRun=false)下没有配置目标课程：请先编辑 config.json 的 targets 后再启动。', 'err');
      throw new Error('实跑模式(dryRun=false)下没有配置目标课程：请先编辑 config.json 的 targets 后再启动。');
    }
    log('[提示] config.json 尚未填写 targets 目标课程；本次干跑将在选课开放后执行 1 次列表连通性自检。', 'warn');
  }
  var maxReloginAttempts = cfg.maxReloginAttempts != null
    ? Math.max(0, parseInt(cfg.maxReloginAttempts, 10) || 0)
    : 2;
  var reloginAttempt = 0;
  var roundsDone = 0;
  var loginFn = ensureLoginOverride || ensureLogin;
  try {
    var rc = await loginFn({ forceLogin: false, attempt: 0 });
    while (!state.stopped) {
      var remRounds = maxRounds > 0 ? Math.max(1, maxRounds - roundsDone) : 0;
      try {
        await runLoop(rc, {
          managedRelogin: true,
          maxRounds: remRounds,
          onRoundDone: function () { roundsDone++; }
        });
        return;
      } catch (e) {
        if (e instanceof CancelledError) return;
        if (!(e instanceof SessionError)) throw e;
        if (state.stopped || reloginAttempt >= maxReloginAttempts) {
          handleSessionExpired();
          return;
        }
        reloginAttempt++;
        emitEvent('login', { status: 'relogin', message: '会话已过期，正在重新登录（第 ' + reloginAttempt + ' 次）' });
        log('== 会话已过期，正在自动重新打开登录页等待人工完成登录（第 ' + reloginAttempt + ' 次） ==', 'warn');
        notify('选课工具会话过期', '已自动打开登录页，请人工完成登录后继续');
        state.activeTabKey = '';
        state.tabParams = {};
        state.tabCooldown = {};
        state.lastSwitchAt = 0;
        state.discoveryReminded = false;
        try {
          rc = await loginFn({ forceLogin: true, attempt: reloginAttempt });
          if (state.stopped) {
            await disposeRc(rc);
            return;
          }
          if (!rc) throw new Error('重新登录未返回有效请求上下文');
        } catch (reErr) {
          if (reErr instanceof CancelledError || state.stopped) return;
          log('自动重新登录失败: ' + (reErr && reErr.message ? reErr.message : String(reErr)), 'err');
          handleSessionExpired();
          return;
        }
        state.exitCode = 0;
        emitEvent('login', { status: 'authenticated', message: '重新登录成功，继续监控' });
        log('✓ 重新登录成功，已保留已完成与人工核对状态，继续自动发现与选课循环', 'ok');
        if (maxRounds > 0 && roundsDone >= maxRounds) {
          await disposeRc(rc);
          return;
        }
      }
    }
  } catch (e) {
    if (e instanceof CancelledError || state.stopped) {
      return;
    }
    throw e;
  } finally {
    await closeActiveBrowser();
    if (activeRc) {
      var remRc = activeRc;
      activeRc = null;
      await disposeRc(remRc);
    }
    emitStopped(state.stopped ? '已停止' : '任务结束');
  }
}

  return {
    cfg: cfg,
    state: state,
    templates: templates,
    discovery: discovery,
    logger: logger,
    isSubmitArmed: isSubmitArmed,
    getDataPaths: getDataPaths,
    getManualHoldStorageState: function () { return { corrupted: manualHoldsCorrupted, error: manualHoldsError }; },
    getTabs: function () { return discovery.getCandidateTabs().map(toPublicTab); },
    tryDiscoverRuntime: tryDiscoverRuntime,
    connect: connect,
    refreshTabs: refreshTabs,
    apiPost: apiPost,
    doQuery: doQuery,
    scanOnce: scanOnce,
    dryRunInspect: dryRunInspect,
    maybeAutoSelect: maybeAutoSelect,
    selectFlow: selectFlow,
    submitSelect: submitSelect,
    handleSubmitResult: handleSubmitResult,
    handleSessionExpired: handleSessionExpired,
    disposeRc: disposeRc,
    stop: stop,
    getActiveTimerCount: getActiveTimerCount,
    runLoop: runLoop,
    main: main
  };
}

function runCli() {
  var rawCfg = loadConfigFile();
  var validCfg;
  try {
    validCfg = validateConfig(rawCfg);
  } catch (e) {
    console.error('配置校验失败: ' + e.message);
    process.exit(1);
  }
  var realLogger = notifyMod.makeLogger(validCfg);
  var app = createGrabber({
    cfg: validCfg,
    logger: realLogger,
    beep: notifyMod.beep,
    bindProcessExit: true
  });
  var onSignal = function (sig) {
    realLogger.log('收到退出信号(' + sig + ')，正在停止轮询并清理资源…', 'warn');
    app.stop();
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  app.main().catch(function (e) {
    if (e instanceof SessionError) {
      app.handleSessionExpired();
      return;
    }
    realLogger.log('致命错误: ' + e.message, 'err');
    if (e.stack) realLogger.log(e.stack.split('\n').slice(0, 3).join(' | '), 'dim');
    process.exit(1);
  });
}

if (require.main === module) {
  runCli();
}

module.exports = {
  createGrabber: createGrabber,
  validateConfig: validateConfig,
  isSameCourse: isSameCourse,
  computeSeat: computeSeat,
  classifyCandidates: classifyCandidates,
  formatSkipSummary: formatSkipSummary,
  computeScopeDir: computeScopeDir,
  saveJsonAtomic: saveJsonAtomic,
  SessionError: SessionError,
  NoClassError: NoClassError,
  CancelledError: CancelledError
};
