// desktop/worker/runner.cjs — 受管任务进程（CommonJS），复用根仓 grab.js
// 接收 TaskController 的 runId、配置及可选分项 key，转发核心事件与命令结果。
'use strict';

var path = require('path');

var coreDir = process.env.GRABBER_CORE_DIR
  ? path.resolve(process.env.GRABBER_CORE_DIR)
  : path.resolve(__dirname, '../..');

var grab = require(path.join(coreDir, 'grab.js'));
var notifyMod = require(path.join(coreDir, 'lib', 'notify.js'));

var isUtilityProcess = !!(process.parentPort && typeof process.parentPort.postMessage === 'function');

function sendToParent(msg) {
  try {
    if (isUtilityProcess) {
      process.parentPort.postMessage(msg);
    } else if (typeof process.send === 'function') {
      process.send(msg);
    }
  } catch (e) {}
}

var activeRun = null;
// 每个档案独立记录最近切换时间，防止连续单项刷新因创建新实例而丢失冷却。
var lastSwitchByScope = new Map();

function createTaskLogger(cfg, logDir) {
  return notifyMod.makeLogger(cfg, {
    dataDir: logDir,
    silentConsole: true,
    writeFile: true,
    maxLines: 500
  });
}

function createInstance(payload) {
  var runId = String(payload.runId || '');
  var cfg = payload.cfg || {};
  var dataDir = payload.dataDir || '';
  var accountScope = payload.accountScope != null ? String(payload.accountScope).trim() : '';
  var storageDir = payload.storageDir
    ? path.resolve(String(payload.storageDir))
    : (dataDir ? grab.computeScopeDir(dataDir, cfg.base || '', accountScope) : '');
  var logDir = storageDir || dataDir;
  var beepEnabled = !!(cfg && cfg.notify && cfg.notify.beep);
  var taskLogger = createTaskLogger(cfg, logDir);
  var resolveDone;
  var donePromise = new Promise(function (resolve) { resolveDone = resolve; });
  var instance = grab.createGrabber({
    cfg: cfg,
    dataDir: dataDir,
    storageDir: storageDir || undefined,
    lastSwitchAt: lastSwitchByScope.get(storageDir) || 0,
    onTabSwitch: function (time) { lastSwitchByScope.set(storageDir, time); },
    accountScope: accountScope,
    noPersist: !!payload.noPersist,
    logger: taskLogger,
    beep: function () {
      if (!beepEnabled) return;
      sendToParent({ type: 'event', runId: runId, event: { type: 'beep', ts: Date.now() } });
    },
    bindProcessExit: false,
    onEvent: function (evt) {
      sendToParent({ type: 'event', runId: runId, event: evt });
    }
  });
  return {
    runId: runId,
    instance: instance,
    logger: taskLogger,
    donePromise: donePromise,
    markDone: resolveDone,
    stoppingPromise: null
  };
}

function formatActionableError(err) {
  var msg = err && err.message ? String(err.message) : String(err || '未知错误');
  if (/Executable doesn't exist|Failed to launch|cannot find.*chrome|cannot find.*edge|无法启动浏览器|browserType\.launch/i.test(msg)) {
    return '未检测到可用的 Chrome / Microsoft Edge 或 Playwright 浏览器：请安装最新版 Chrome 或 Edge 浏览器，或在「设置」中切换登录浏览器偏好后重试。（原始信息：' + msg + '）';
  }
  return msg;
}

function waitWithTimeout(promise, ms) {
  return new Promise(function (resolve) {
    var settled = false;
    var timer = setTimeout(function () {
      if (!settled) {
        settled = true;
        resolve({ timedOut: true });
      }
    }, ms);
    Promise.resolve(promise).then(function () {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ timedOut: false });
      }
    }).catch(function () {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ timedOut: false });
      }
    });
  });
}

async function stopActiveRun(targetRun, reason) {
  if (!targetRun) return { stopped: true, idle: true };
  if (targetRun.stoppingPromise) return targetRun.stoppingPromise;
  targetRun.stoppingPromise = (async function () {
    await targetRun.instance.stop(reason || '用户停止');
    var waitRes = await waitWithTimeout(targetRun.donePromise, 8000);
    if (waitRes.timedOut) {
      throw new Error('等待任务清理完成超时');
    }
    return { stopped: true, runId: targetRun.runId };
  })();
  return targetRun.stoppingPromise;
}

async function handleCommand(msg) {
  if (!msg || typeof msg !== 'object') return;
  var cmd = String(msg.command || '');
  var requestId = msg.requestId || '';
  var runId = String(msg.runId || '');

  if (cmd === 'ping') {
    sendToParent({ type: 'response', requestId: requestId, ok: true, result: { pong: true, coreDir: coreDir } });
    return;
  }

  if (cmd === 'stop') {
    if (!activeRun) {
      sendToParent({ type: 'response', requestId: requestId, ok: true, result: { stopped: true, idle: true } });
      return;
    }
    if (runId && activeRun.runId !== runId) {
      sendToParent({
        type: 'response',
        requestId: requestId,
        ok: true,
        result: { stopped: false, stale: true, activeRunId: activeRun.runId }
      });
      return;
    }
    var target = activeRun;
    try {
      var stopRes = await stopActiveRun(target, msg.reason || '用户停止');
      sendToParent({ type: 'response', requestId: requestId, ok: true, result: stopRes });
    } catch (e) {
      sendToParent({ type: 'response', requestId: requestId, ok: false, error: e && e.message ? e.message : String(e) });
    }
    return;
  }

  if (activeRun) {
    sendToParent({
      type: 'response',
      requestId: requestId,
      ok: false,
      error: '当前已有运行中的任务，请先停止后再发起新操作'
    });
    return;
  }

  if (cmd === 'connect') {
    var createdConnect;
    try {
      createdConnect = createInstance(msg);
    } catch (e) {
      sendToParent({ type: 'response', requestId: requestId, ok: false, error: e && e.message ? e.message : String(e) });
      return;
    }
    activeRun = createdConnect;
    try {
      var connectRes = await createdConnect.instance.connect({
        forceLogin: !!msg.forceLogin,
        queryCounts: !!msg.queryCounts,
        returnOnNotOpen: msg.returnOnNotOpen !== false
      });
      sendToParent({ type: 'response', requestId: requestId, ok: true, result: connectRes });
    } catch (e) {
      sendToParent({ type: 'response', requestId: requestId, ok: false, error: formatActionableError(e) });
    } finally {
      if (createdConnect.logger && typeof createdConnect.logger.close === 'function') {
        try { await createdConnect.logger.close(); } catch (e) {}
      }
      if (activeRun === createdConnect) activeRun = null;
      createdConnect.markDone();
    }
    return;
  }

  if (cmd === 'refreshTabs') {
    var createdRefresh;
    try {
      createdRefresh = createInstance(msg);
    } catch (e) {
      sendToParent({ type: 'response', requestId: requestId, ok: false, error: e && e.message ? e.message : String(e) });
      return;
    }
    activeRun = createdRefresh;
    try {
      var refRes = await createdRefresh.instance.refreshTabs({
        allowLogin: !!msg.allowLogin,
        forceLogin: !!msg.forceLogin,
        queryCounts: msg.queryCounts !== false,
        kklxdm: msg.kklxdm,
        tabKey: msg.tabKey
      });
      sendToParent({ type: 'response', requestId: requestId, ok: true, result: refRes });
    } catch (e) {
      sendToParent({ type: 'response', requestId: requestId, ok: false, error: formatActionableError(e) });
    } finally {
      if (createdRefresh.logger && typeof createdRefresh.logger.close === 'function') {
        try { await createdRefresh.logger.close(); } catch (e) {}
      }
      if (activeRun === createdRefresh) activeRun = null;
      createdRefresh.markDone();
    }
    return;
  }

  if (cmd === 'start') {
    var createdStart;
    try {
      createdStart = createInstance(msg);
    } catch (e) {
      sendToParent({ type: 'response', requestId: requestId, ok: false, error: e && e.message ? e.message : String(e) });
      return;
    }
    activeRun = createdStart;
    sendToParent({ type: 'response', requestId: requestId, ok: true, result: { started: true, runId: runId } });
    createdStart.instance.main().then(function () {
      sendToParent({
        type: 'run_finished',
        runId: runId,
        ok: true,
        exitCode: createdStart.instance.state.exitCode || 0
      });
    }).catch(function (e) {
      var errMsg = formatActionableError(e);
      sendToParent({
        type: 'event',
        runId: runId,
        event: { type: 'error', ts: Date.now(), code: 'RUN_FAILED', message: errMsg, recoverable: true }
      });
      sendToParent({
        type: 'run_finished',
        runId: runId,
        ok: false,
        error: errMsg,
        exitCode: createdStart.instance.state.exitCode || 1
      });
    }).finally(async function () {
      if (createdStart.logger && typeof createdStart.logger.close === 'function') {
        try { await createdStart.logger.close(); } catch (e) {}
      }
      if (activeRun === createdStart) activeRun = null;
      createdStart.markDone();
    });
    return;
  }

  sendToParent({ type: 'response', requestId: requestId, ok: false, error: '未知任务命令: ' + cmd });
}

function handleProcessExitSignal(reason) {
  if (!activeRun) {
    process.exit(0);
    return;
  }
  stopActiveRun(activeRun, reason).finally(function () {
    process.exit(0);
  });
}

process.once('SIGTERM', function () { handleProcessExitSignal('进程终止(SIGTERM)'); });
process.once('SIGINT', function () { handleProcessExitSignal('进程终止(SIGINT)'); });
process.once('disconnect', function () { handleProcessExitSignal('父进程断开连接'); });

if (isUtilityProcess) {
  process.parentPort.on('message', function (ev) {
    handleCommand(ev && ev.data ? ev.data : ev);
  });
} else {
  process.on('message', function (msg) {
    handleCommand(msg);
  });
}

sendToParent({ type: 'ready', coreDir: coreDir });
