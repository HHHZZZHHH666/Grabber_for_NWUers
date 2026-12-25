// lib/conflict.js — 冲突源定位 + 可退判定 + 退选重选（从 选课助手.user.js 移植）
//
// 安全铁律：只退"唯一且可退的选修课"（kklxdm=10 且 rwlx=2），多源/混合/不可退/时间未完整解析一律只告警不动手；
// 严禁递归退课；退课成功后重选未确认时标记 manualHold 暂停该目标等待人工核对。
// 依赖通过 deps 注入：{ api, templates, state, log, notify, markCooldown, sleep }
'use strict';

var schedule = require('./schedule');
var params = require('./params');

function isDroppable(c) {
  var kl = String(c.kklxdm || '');
  var rw = String(c.rwlx || '');
  return kl === '10' && rw === '2';
}

function trimId(v) {
  return v == null ? '' : String(v).trim();
}

function isSameCourse(a, b) {
  if (!a || !b) return false;
  var aId = trimId(a.kch_id), bId = trimId(b.kch_id);
  if (aId && bId) return aId === bId;
  var aKch = trimId(a.kch), bKch = trimId(b.kch);
  if (aKch && bKch) return aKch === bKch;
  return false;
}

function getCourseKey(course) {
  if (!course) return '';
  return trimId(course.kch) || trimId(course.kch_id) || trimId(course.jxb_id) || trimId(course.kcmc);
}

async function fetchChoosed(deps) {
  if (!deps.templates || (!deps.templates.ctx && !deps.templates.pageParams)) return [];
  var p = params.fetchChoosedParams(deps.templates);
  return await deps.api.post('/xsxk/zzxkyzb_cxZzxkYzbChoosedDisplay.html', p);
}

function describeUnknownDropResponse(res) {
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

function classifyDropResponse(res) {
  if (res === 1 || res === '1') {
    return { status: 'ok', code: '1', msg: '' };
  }
  if (
    res === 0 || res === '0' ||
    res === 2 || res === '2' ||
    res === 3 || res === '3' ||
    res === 4 || res === '4' ||
    res === 5 || res === '5'
  ) {
    return { status: 'failed', code: String(res), msg: '' };
  }
  if (res && typeof res === 'object' && !Array.isArray(res)) {
    var flag = res.flag != null ? String(res.flag).trim() : '';
    var msg = res.msg != null ? String(res.msg).trim() : '';
    if (flag === '1') {
      return { status: 'ok', code: '1', msg: msg };
    }
    if (flag === '0' || flag === '2' || flag === '3' || flag === '4' || flag === '5' || flag === '-1') {
      return { status: 'failed', code: flag, msg: msg };
    }
  }
  return { status: 'uncertain', code: '', msg: describeUnknownDropResponse(res) };
}

async function dropCourse(deps, c, targetCourse, targetDetail) {
  if (!deps.state || deps.state.dryRun !== false || deps.state.stopped) {
    deps.log('[退选] 当前未武装实跑模式(dryRun=true或已停止)，禁止执行退选', 'warn');
    return { ok: false, blockedByStorage: false, uncertain: false };
  }
  var doJxb = c.do_jxb_id;
  if (!doJxb) {
    deps.log('[退选] 已选课缺少 do_jxb_id，无法退选: [' + c.kch + '] ' + c.kcmc, 'err');
    return { ok: false, blockedByStorage: false, uncertain: false };
  }
  if (typeof deps.recordPendingWrite === 'function') {
    try {
      deps.recordPendingWrite(
        targetCourse || c,
        targetDetail || null,
        '冲突退选原课([' + (c.kch || c.kch_id || '') + '] ' + (c.kcmc || '') + ')请求在途，等待确认'
      );
    } catch (storeErr) {
      deps.log('[存储保护] 退选前持久化未决操作失败，已阻止退课写操作: ' + storeErr.message, 'err');
      return { ok: false, blockedByStorage: true, uncertain: false };
    }
  }
  var tp = deps.tabParams || (deps.state && deps.state.tabParams);
  var p = params.dropCourseParams(deps.templates, c, tp);
  deps.log('[退选] 提交退选: [' + c.kch + '] ' + c.kcmc + ' @ ' + (c.sksj || ''), 'warn');
  var res;
  try {
    res = await deps.api.post('/xsxk/zzxkyzb_tuikBcZzxkYzb.html', p);
  } catch (e) {
    if (typeof deps.promoteManualHold === 'function') {
      deps.promoteManualHold(
        targetCourse || c,
        '退选原课([' + (c.kch || c.kch_id || '') + '] ' + (c.kcmc || '') + ')请求发出后未收到明确结果(' + e.message + ')，请人工核对课表',
        targetDetail || null
      );
    }
    throw e;
  }
  var classified = classifyDropResponse(res);
  if (classified.status === 'ok') {
    deps.log('[退选] 成功', 'ok');
    return { ok: true, blockedByStorage: false, uncertain: false };
  }
  if (classified.status === 'failed') {
    var failDetail = classified.msg || ('code=' + classified.code);
    deps.log('[退选] 失败(' + failDetail + ')', 'err');
    return { ok: false, blockedByStorage: false, uncertain: false, message: failDetail };
  }
  // 只有明确退课结果才可清理未决记录；空体、空对象、异常文本或未知结果码均保留待核对暂停
  var holdMsg = '退选原课([' + (c.kch || c.kch_id || '') + '] ' + (c.kcmc || '') +
    ')未收到明确业务结果（' + classified.msg + '），无法确认是否已退课，已暂停等待人工核对课表';
  if (typeof deps.promoteManualHold === 'function') {
    deps.promoteManualHold(targetCourse || c, holdMsg, targetDetail || null);
  }
  deps.log('[人工核对] ' + holdMsg, 'err');
  deps.notify('退课结果未确认', holdMsg);
  return { ok: false, blockedByStorage: false, uncertain: true, message: holdMsg };
}

async function resolveConflict(deps, course, detail, msg) {
  var state = deps.state;
  var kchKey = getCourseKey(course);
  var desc = '[' + kchKey + '] ' + course.kcmc;

  if (!state || state.autoDropOnConflict !== true || state.dryRun) {
    deps.log('[冲突] ' + desc + ' 发生时间冲突（自动退课未开启或处于干跑模式，只告警不退课）', 'warn');
    deps.notify('选课时间冲突', desc + ' 未开启自动退课，请手动处理');
    return { status: 'disabled', dropped: false };
  }

  deps.log('[冲突] ' + desc + ' 时间冲突，尝试定位唯一冲突源', 'warn');

  var tgtSched = schedule.parseSchedule((detail && detail.sksj) || (course && course.sksj) || '');
  if (!tgtSched) {
    deps.log('[冲突] 目标课时间片或周次无法完整解析，安全放弃（禁止自动退课）', 'warn');
    deps.notify('选课冲突', desc + ' 时间无法完整解析，禁止自动退课');
    deps.markCooldown(course, 60000);
    return { status: 'unparseable_target', dropped: false };
  }

  var choosed = await fetchChoosed(deps);
  if (!Array.isArray(choosed) || !choosed.length) {
    deps.log('[冲突] 无法获取有效已选课列表，无法确定冲突源，安全放弃（禁止自动退课）', 'warn');
    deps.notify('选课冲突', desc + ' 无法确定冲突源');
    deps.markCooldown(course, 60000);
    return { status: 'unknown_source', dropped: false };
  }

  var conflicts = [];
  for (var i = 0; i < choosed.length; i++) {
    var c = choosed[i];
    if (!c || isSameCourse(c, course)) continue;
    var s = schedule.parseSchedule(c.sksj || '');
    if (!s) {
      deps.log('[冲突] 已选课程 [' + (c.kch || c.kch_id || '') + '] ' + (c.kcmc || '') +
        ' 的时间片或周次无法完整解析，无法排除潜在冲突源，安全放弃（禁止自动退课）', 'warn');
      deps.notify('选课冲突', desc + ' 存在无法完整解析时间的已选课，禁止自动退课');
      deps.markCooldown(course, 60000);
      return { status: 'unparseable_choosed', dropped: false };
    }
    if (schedule.schedulesOverlap(tgtSched, s)) {
      conflicts.push(c);
    }
  }

  if (!conflicts.length) {
    deps.log('[冲突] 未定位到重叠课程，无法确定冲突源，安全放弃（禁止自动退课）', 'warn');
    deps.notify('选课冲突', desc + ' 无法确定冲突源');
    deps.markCooldown(course, 60000);
    return { status: 'unknown_source', dropped: false };
  }

  var conflictNames = conflicts.map(function (c) { return '[' + (c.kch || c.kch_id || '') + ']' + (c.kcmc || ''); }).join(' / ');
  deps.log('[冲突] 定位到重叠课程 (' + conflicts.length + ' 门): ' + conflictNames, 'warn');

  if (conflicts.length > 1) {
    deps.log('[冲突] 存在多个冲突源（含混合冲突或多门可退课冲突），安全放弃，只告警不退课: ' + conflictNames, 'warn');
    deps.notify('选课多源冲突', desc + ' 与多门已选课冲突，已禁止自动退课');
    deps.markCooldown(course, 120000);
    return { status: 'multiple_conflicts', dropped: false };
  }

  var victim = conflicts[0];
  if (!isDroppable(victim)) {
    deps.log('[冲突] 重叠课程为必修/不可退课程，安全放弃，只告警不退课: [' + (victim.kch || victim.kch_id || '') + '] ' + (victim.kcmc || ''), 'warn');
    deps.notify('选课冲突', desc + ' 与不可退课程冲突，无法自动退选');
    deps.markCooldown(course, 120000);
    return { status: 'non_droppable', dropped: false };
  }

  deps.log('[冲突] 自动退选唯一可退冲突源: [' + victim.kch + '] ' + victim.kcmc + '，随后重选 ' + desc, 'warn');
  deps.notify('自动退选冲突课', '[' + victim.kch + '] ' + victim.kcmc);
  var dropRes = await dropCourse(deps, victim, course, detail);
  if (dropRes.blockedByStorage) {
    deps.markCooldown(course, 60000);
    return { status: 'storage_blocked', dropped: false };
  }
  if (dropRes.uncertain) {
    state.manualHold = state.manualHold || {};
    state.manualHold[kchKey] = true;
    return {
      status: 'manual_hold',
      dropped: false,
      victim: victim,
      reason: 'drop_uncertain',
      message: dropRes.message || '退课请求未收到明确业务结果，已暂停等待人工核对课表'
    };
  }
  if (!dropRes.ok) {
    if (typeof deps.clearPendingWrite === 'function') deps.clearPendingWrite(course);
    deps.markCooldown(course, 60000);
    return { status: 'drop_failed', dropped: false };
  }

  // 原课已退：立即持久化待核对保护，防止重选期间崩溃丢失暂停状态
  if (typeof deps.promoteManualHold === 'function') {
    deps.promoteManualHold(
      course,
      '原课已退([' + (victim.kch || victim.kch_id || '') + '] ' + (victim.kcmc || '') + ')，正在重选目标课，未确认前持续暂停',
      detail,
      { silent: true }
    );
  }

  await deps.sleep(500);
  deps.log('[冲突] 重试提交目标课（禁止递归退课）: ' + desc, 'info');

  var res2 = null;
  var submitErr = null;
  try {
    res2 = await deps.api.submit(course, detail, { allowDuringConflictReselect: true });
  } catch (e) {
    submitErr = e;
  }

  if (!submitErr) {
    var isPlainRes2 = !!res2 && typeof res2 === 'object' && !Array.isArray(res2);
    var flag2 = isPlainRes2 && res2.flag != null ? String(res2.flag).trim() : '';
    if (flag2 === '1' || flag2 === '3' || flag2 === '6') {
      if (typeof deps.clearConflictHold === 'function') deps.clearConflictHold(course);
      return { status: 'reselect_ok', dropped: true, victim: victim, res: res2, flag: flag2 };
    }
  }

  // 原课已退但目标课未确认成功：严禁标记完成、严禁再次退课，暂停该目标等待人工核对
  state.manualHold = state.manualHold || {};
  state.manualHold[kchKey] = true;

  var reasonCode = 'unknown';
  var reasonText = '';
  if (submitErr) {
    if (submitErr.name === 'SessionError') {
      reasonCode = 'session_expired';
      reasonText = '会话失效: ' + submitErr.message;
    } else {
      reasonCode = 'exception';
      reasonText = '重选异常: ' + submitErr.message;
    }
  } else {
    var isPlainErrRes2 = !!res2 && typeof res2 === 'object' && !Array.isArray(res2);
    var f2 = isPlainErrRes2 && res2.flag != null ? String(res2.flag).trim() : '';
    var m2 = isPlainErrRes2 && res2.msg != null ? String(res2.msg).trim() : '';
    if (f2 === '-1') {
      reasonCode = 'full';
      reasonText = '重选满员(' + (m2 || 'flag=-1') + ')';
    } else if (f2 === '2' || (f2 === '0' && /冲突/.test(m2))) {
      reasonCode = 'conflict_again';
      reasonText = '重选再次冲突(' + (m2 || 'flag=' + f2) + ')';
    } else if (f2 === '0') {
      reasonCode = 'failed';
      reasonText = '重选失败(' + (m2 || 'flag=0') + ')';
    } else {
      reasonCode = 'uncertain';
      reasonText = '重选未收到明确业务结果(' + describeUnknownDropResponse(res2) + ')';
    }
  }

  var holdMsg = '[人工核对] 原课已退([' + (victim.kch || victim.kch_id || '') + '] ' + (victim.kcmc || '') +
    ')，目标课 ' + desc + ' 重选未确认（' + reasonText + '）；已暂停该目标等待人工核对，严禁自动重试或再次退课';
  if (typeof deps.promoteManualHold === 'function') {
    deps.promoteManualHold(course, holdMsg, detail, { silent: true });
  }
  deps.log(holdMsg, 'err');
  deps.notify('原课已退-目标未确认', holdMsg);

  if (submitErr && submitErr.name === 'SessionError') {
    throw submitErr;
  }

  return {
    status: 'manual_hold',
    dropped: true,
    victim: victim,
    reason: reasonCode,
    res: res2,
    error: submitErr ? submitErr.message : ''
  };
}

module.exports = { isDroppable: isDroppable, fetchChoosed: fetchChoosed, dropCourse: dropCourse, resolveConflict: resolveConflict };
