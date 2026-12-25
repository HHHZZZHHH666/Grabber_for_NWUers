// lib/notify.js — 日志（控制台/文件/webhook）与通知（含日志脱敏与 dataDir 支持）
'use strict';
var fs = require('fs');
var path = require('path');
var http = require('http');
var https = require('https');

var LEVEL_COLOR = {
  info: '\x1b[36m', // cyan
  hit: '\x1b[33m',  // yellow
  ok: '\x1b[32m',   // green
  err: '\x1b[31m',  // red
  warn: '\x1b[35m', // magenta（与黄色命中区分）
  dim: '\x1b[90m'
};
var RESET = '\x1b[0m';

function beep() { try { process.stdout.write('\x07'); } catch (e) {} }

function ts() { return new Date().toLocaleString('zh-CN', { hour12: false }); }

function sanitizeLogText(input) {
  var s = String(input == null ? '' : input);
  if (!s) return s;
  // Cookie / 会话令牌脱敏
  s = s.replace(/\b(JSESSIONID|route|csrftoken|access_token|refresh_token)\s*=\s*[^;\s"'&]+/gi, '$1=[REDACTED]');
  s = s.replace(/(Cookie|Set-Cookie|Authorization)\s*:\s*[^\r\n]+/gi, '$1: [REDACTED]');
  // 提交凭据与密码字段脱敏（query / JSON / key=value）
  s = s.replace(/("?(?:do_jxb_id|jxb_ids|password|pwd|hidMm|mm|token|secret)"?\s*[:=]\s*"?)([^"&,\s}\]]+)("?)/gi, '$1[REDACTED]$3');
  return s;
}

function resolveLogFile(cfg, opts) {
  var raw = (cfg && cfg.logFile) ? String(cfg.logFile) : 'grab.log';
  if (path.isAbsolute(raw)) return raw;
  var baseDir = (opts && opts.dataDir) || (cfg && cfg.dataDir) || path.resolve(__dirname, '..');
  return path.resolve(baseDir, raw);
}

function makeLogger(cfg, opts) {
  cfg = cfg || {};
  opts = opts || {};
  var logFile = resolveLogFile(cfg, opts);
  var stream = null;
  if (opts.writeFile !== false) {
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      stream = fs.createWriteStream(logFile, { flags: 'a', encoding: 'utf8' });
    } catch (e) {
      stream = null;
    }
  }
  var lines = [];
  var maxLines = Math.max(200, parseInt(opts.maxLines, 10) || 500);
  var onLog = typeof opts.onLog === 'function' ? opts.onLog : null;
  var silentConsole = !!opts.silentConsole;

  function log(msg, level) {
    level = level || 'info';
    var safeMsg = sanitizeLogText(msg);
    var nowStr = ts();
    var line = '[' + nowStr + '] ' + safeMsg;
    if (!silentConsole) {
      var color = LEVEL_COLOR[level] || '';
      console.log(color ? color + line + RESET : line);
    }
    if (stream) { try { stream.write(line + '\n'); } catch (e) {} }
    var entry = { t: nowStr, level: level, msg: safeMsg };
    lines.push(entry);
    if (lines.length > maxLines) lines.shift();
    if (onLog) {
      try { onLog(entry); } catch (e) {}
    }
  }

  function notify(title, body) {
    var safeTitle = sanitizeLogText(title);
    var safeBody = sanitizeLogText(body || '');
    log('[通知] ' + safeTitle + (safeBody ? ' - ' + safeBody : ''), 'warn');
    if (cfg.notify && cfg.notify.webhook) {
      postWebhook(cfg.notify.webhook, safeTitle, safeBody);
    }
    if (cfg.notify && cfg.notify.beep) beep();
  }

  function close() {
    if (!stream) return Promise.resolve();
    var s = stream;
    stream = null;
    return new Promise(function (resolve) {
      try {
        s.end(function () { resolve(); });
      } catch (e) {
        resolve();
      }
    });
  }

  return { log: log, notify: notify, lines: lines, logFile: logFile, close: close };
}

// 通用 webhook：POST JSON {title, desp}。兼容 ServerChan / PushPlus 类推送。
function postWebhook(url, title, body) {
  var lib = /^https:/.test(url) ? https : http;
  var u;
  try { u = new URL(url); } catch (e) { return; }
  var payload = JSON.stringify({ title: title, desp: body });
  var options = {
    hostname: u.hostname,
    port: u.port || (lib === https ? 443 : 80),
    path: u.pathname + u.search,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload)
    }
  };
  var req = lib.request(options, function (res) {
    res.resume();
    res.on('end', function () {});
  });
  req.on('error', function () {});
  req.setTimeout(5000, function () { req.destroy(); });
  req.end(payload);
}

module.exports = { makeLogger: makeLogger, beep: beep, sanitizeLogText: sanitizeLogText };
