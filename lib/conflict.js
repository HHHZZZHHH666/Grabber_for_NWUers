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

async function dropCourse(deps, c) {
  if (!deps.state || deps.state.dryRun !== false || deps.state.stopped) {
    deps.log('[退选] 当前未武装实跑模式(dryRun=true或已停止)，禁止执行退选', 'warn');
    return false;
  }
  var doJxb = c.do_jxb_id;
  if (!doJxb) {
    deps.log('[退选] 已选课缺少 do_jxb_id，无法退选: [' + c.kch + '] ' + c.kcmc, 'err');
    return false;
  }
  var tp = deps.tabParams || (deps.state && deps.state.tabParams);
  var p = params.dropCourseParams(deps.templates, c, tp);
  deps.log('[退选] 提交退选: [' + c.kch + '] ' + c.kcmc + ' @ ' + (c.sksj || ''), 'warn');
  var res = await deps.api.post('/xsxk/zzxkyzb_tuikBcZzxkYzb.html', p);
  var ok = String(res) === '1' || res === 1;
  deps.log('[退选] ' + (ok ? '成功' : '失败(' + String(res) + ')'), ok ? 'ok' : 'err');
  return ok;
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
  var ok = await dropCourse(deps, victim);
  if (!ok) {
    deps.markCooldown(course, 60000);
    return { status: 'drop_failed', dropped: false };
  }

  await deps.sleep(500);
  deps.log('[冲突] 重试提交目标课（禁止递归退课）: ' + desc, 'info');

  var res2 = null;
  var submitErr = null;
  try {
    res2 = await deps.api.submit(course, detail);
  } catch (e) {
    submitErr = e;
  }

  if (!submitErr) {
    var flag2 = res2 && (res2.flag != null ? String(res2.flag) : '');
    if (flag2 === '1' || flag2 === '3' || flag2 === '6') {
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
    var f2 = res2 && (res2.flag != null ? String(res2.flag) : '');
    var m2 = res2 && res2.msg ? String(res2.msg) : '';
    if (f2 === '-1') {
      reasonCode = 'full';
      reasonText = '重选满员(' + (m2 || 'flag=-1') + ')';
    } else if (f2 === '2' || /冲突/.test(m2)) {
      reasonCode = 'conflict_again';
      reasonText = '重选再次冲突(' + (m2 || 'flag=' + f2) + ')';
    } else {
      reasonCode = 'failed';
      reasonText = '重选失败(' + (m2 || ('flag=' + f2)) + ')';
    }
  }

  var holdMsg = '[人工核对] 原课已退([' + (victim.kch || victim.kch_id || '') + '] ' + (victim.kcmc || '') +
    ')，目标课 ' + desc + ' 重选未确认（' + reasonText + '）；已暂停该目标等待人工核对，严禁自动重试或再次退课';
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
