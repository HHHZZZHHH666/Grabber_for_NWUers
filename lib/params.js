// lib/params.js — 参数解析/序列化/模板拼装（适配正方教务 9.0 / NWU）
//
// 正方系统数组参数用 key[0]=x 格式（不是 key[]=x）。本文件提供 flatten() 把对象
// 拍平成 {'njdm_id_list[0]': '..', ...} 交给 Playwright 的 form 选项编码提交。
'use strict';

function deepCopy(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

// 从 base URL 提取合法的 HTTP Origin（去掉 /jwglxt 等路径）
function getOrigin(baseUrl) {
  try { return new URL(String(baseUrl || '')).origin; }
  catch (e) { return String(baseUrl || '').replace(/\/+$/, ''); }
}

// 为正方接口路径补全 gnmkdm 查询参数（与页面 jquery.zftal.contact-min.js 行为一致）
function withGnmkdm(pathname, gnmkdm) {
  var p = String(pathname || '');
  var g = String(gnmkdm || '').trim();
  if (!g || /[?&]gnmkdm=/.test(p)) return p;
  return p + (p.indexOf('?') > -1 ? '&' : '?') + 'gnmkdm=' + encodeURIComponent(g);
}

// 解析 application/x-www-form-urlencoded 字符串为对象（支持 key[0] 数组键）
function qsParse(str) {
  var obj = {};
  if (!str) return obj;
  var pairs = String(str).split('&');
  for (var i = 0; i < pairs.length; i++) {
    if (!pairs[i]) continue;
    var eq = pairs[i].indexOf('=');
    var k = eq < 0 ? pairs[i] : pairs[i].slice(0, eq);
    var v = eq < 0 ? '' : pairs[i].slice(eq + 1);
    try { k = decodeURIComponent(k); v = decodeURIComponent(v); } catch (e) {}
    var m = k.match(/^([^\[]+)\[(\d+)\]$/);
    if (m) {
      var arr = obj[m[1]] || (obj[m[1]] = []);
      arr[Number(m[2])] = v;
    } else {
      obj[k] = v;
    }
  }
  return obj;
}

// 把对象拍平成 {'key[0]': val, 'key[1]': val, 'obj[sub]': val} 的扁平 form
function flatten(o) {
  var out = {};
  function walk(v, prefix) {
    if (v == null) return;
    if (Array.isArray(v)) {
      v.forEach(function (x, i) { walk(x, prefix + '[' + i + ']'); });
    } else if (typeof v === 'object') {
      Object.keys(v).forEach(function (k) {
        var key = prefix ? prefix + '[' + k + ']' : k;
        walk(v[k], key);
      });
    } else {
      out[prefix] = v;
    }
  }
  walk(o, '');
  return out;
}

function val() {
  for (var i = 0; i < arguments.length - 1; i++) {
    if (arguments[i] != null && arguments[i] !== '') return arguments[i];
  }
  return arguments[arguments.length - 1];
}

function fmtXf(xf) { return String(xf == null ? '' : xf).replace(/\.0+$/, ''); }

// 从 zzxkyzb_cxZzxkYzbDisplay.html 返回的 HTML 片段中提取隐藏 input（id/name -> value）
function parseHiddenInputs(html) {
  var out = {};
  if (!html) return out;
  var str = String(html);
  var tagRe = /<input\b[^>]*>/gi;
  var attrRe = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  var m;
  while ((m = tagRe.exec(str)) !== null) {
    var tag = m[0];
    var attrs = {};
    var am;
    attrRe.lastIndex = 0;
    while ((am = attrRe.exec(tag)) !== null) {
      var ak = am[1].toLowerCase();
      var av = am[2] != null ? am[2] : (am[3] != null ? am[3] : (am[4] != null ? am[4] : ''));
      attrs[ak] = av;
    }
    var type = (attrs.type || '').toLowerCase();
    if (type && type !== 'hidden') continue;
    var key = attrs.id || attrs.name;
    if (key && attrs.value != null) out[key] = attrs.value;
  }
  return out;
}

// 解析页面页签 onclick="queryCourse(this,'01','<xkkz_id>','2024','1204','<xkkz_xh>')"
function parseTabOnclick(onclick, name) {
  if (!onclick) return null;
  var s = String(onclick);
  if (s.indexOf('queryCourse') === -1) return null;
  var lp = s.indexOf('('), rp = s.lastIndexOf(')');
  if (lp < 0 || rp <= lp) return null;
  var parts = s.slice(lp + 1, rp).split(',');
  var args = [];
  for (var i = 1; i < parts.length; i++) {
    var tok = parts[i].trim();
    if (tok.length >= 2) {
      var f = tok.charAt(0), l = tok.charAt(tok.length - 1);
      if ((f === "'" && l === "'") || (f === '"' && l === '"')) tok = tok.slice(1, -1);
    }
    args.push(tok);
  }
  if (args.length < 2 || !args[0] || !args[1]) return null;
  return {
    kklxdm: args[0],
    xkkz_id: args[1],
    njdm_id: args[2] || '',
    zyh_id: args[3] || '',
    xkkz_xh: args[4] || '',
    name: String(name || '').trim(),
    key: args[0] + '|' + args[1] + '|' + (args[2] || '') + '|' + (args[3] || '')
  };
}

// 从选课首页 HTML 片段中提取全部候选页签（<a ... onclick="queryCourse(...)">名称</a>）
function parseTabsFromHtml(html) {
  var out = [];
  if (!html) return out;
  var str = String(html);
  var aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  var attrRe = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  var seen = {};
  var m;
  while ((m = aRe.exec(str)) !== null) {
    var attrStr = m[1] || '';
    var inner = String(m[2] || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    var onclick = '';
    var am;
    attrRe.lastIndex = 0;
    while ((am = attrRe.exec(attrStr)) !== null) {
      if (am[1].toLowerCase() === 'onclick') {
        onclick = am[2] != null ? am[2] : (am[3] != null ? am[3] : (am[4] != null ? am[4] : ''));
        break;
      }
    }
    if (!onclick || onclick.indexOf('queryCourse') === -1) continue;
    var tab = parseTabOnclick(onclick, inner);
    if (tab && !seen[tab.key]) {
      seen[tab.key] = true;
      out.push(tab);
    }
  }
  return out;
}

// 根据 kklxdm、tab.key 或 tab 对象在已采集页签中查找对应页签
function resolveTab(templates, tabOrKklxdm) {
  var tabs = templates && Array.isArray(templates.tabs) ? templates.tabs : [];
  if (tabOrKklxdm && typeof tabOrKklxdm === 'object') {
    var wantKey = String(tabOrKklxdm.key || '').trim();
    var wantXkkz = String(tabOrKklxdm.xkkz_id || '').trim();
    var wantKklx = String(tabOrKklxdm.kklxdm || '').trim();
    for (var j = 0; j < tabs.length; j++) {
      if (wantKey && tabs[j].key === wantKey) return tabs[j];
      if (wantXkkz && String(tabs[j].xkkz_id || '') === wantXkkz && (!wantKklx || String(tabs[j].kklxdm) === wantKklx)) {
        return tabs[j];
      }
    }
    return wantKklx && wantXkkz ? tabOrKklxdm : null;
  }
  var target = String(tabOrKklxdm || '').trim();
  if (!tabs.length) return null;
  if (target) {
    if (target.indexOf('|') > -1) {
      for (var k = 0; k < tabs.length; k++) {
        if (String(tabs[k].key || '') === target) return tabs[k];
      }
    }
    for (var i = 0; i < tabs.length; i++) {
      if (String(tabs[i].kklxdm) === target) return tabs[i];
    }
  }
  return null;
}

// 从列表/详情对象里取 xkkz_id（直取，或从 xkgz 规则串第5段取）
function pickXkkzFromObj(obj) {
  if (!obj) return null;
  if (obj.xkkz_id) return String(obj.xkkz_id);
  if (typeof obj.xkgz === 'string' && obj.xkgz.indexOf('~') > -1) {
    var parts = obj.xkgz.split('~');
    if (parts.length >= 5) return parts[4];
  }
  return null;
}

// 组装切页签 Display 接口参数（与 NWU zzxkYzb.js:462 一致）
function buildDisplayParams(templates, tab) {
  var store = templates || {};
  var page = store.pageParams || {};
  var ctx = store.ctx || {};
  return {
    xkkz_id: tab.xkkz_id,
    xszxzt: val(page.xszxzt, '1'),
    kklxdm: tab.kklxdm,
    njdm_id: val(tab.njdm_id, page.njdm_id, ctx.njdm_id, ''),
    zyh_id: val(tab.zyh_id, page.zyh_id, ctx.zyh_id, ''),
    kspage: '0',
    jspage: '0'
  };
}

// 合并页面隐藏域 + 采集到的 query/ctx + 当前页签动态隐藏域
function mergeStudentContext(templates, tabOrKklxdm, tabParams) {
  var store = templates || {};
  var base = store.query ? deepCopy(store.query) : (store.ctx ? deepCopy(store.ctx) : {});
  var ctx = store.ctx || {};
  var page = store.pageParams || {};
  var tp = tabParams || {};
  var tab = resolveTab(store, tabOrKklxdm);
  var kklxdm = (tabOrKklxdm && typeof tabOrKklxdm === 'object') ? tabOrKklxdm.kklxdm : tabOrKklxdm;

  // 用页面隐藏域补齐所有正方 9.0 公共字段
  var pageKeys = [
    'rwlx', 'xklc', 'xkly', 'bklx_id', 'sfkkjyxdxnxq', 'kzkcgs', 'xqh_id',
    'njdm_id_1', 'zyh_id_1', 'gnjkxdnj', 'zyh_id', 'zyfx_id', 'njdm_id', 'bh_id',
    'bjgkczxbbjwcx', 'xbm', 'xslbdm', 'mzm', 'xz', 'ccdm', 'xsbj',
    'sfkknj', 'sfkkzy', 'kzybkxy', 'sfznkx', 'zdkxms', 'sfkxq', 'bhbcyxkjxb',
    'sfkcfx', 'kkbk', 'kkbkdj', 'bklbkcj', 'adzxk', 'kxqxsbj', 'sfkgbcx',
    'sfrxtgkcxd', 'xkkz_xh', 'tykczgxdcs', 'txbsfrl', 'xkxnm', 'xkxqm',
    'bbhzxjxb', 'zxgbxkkg', 'xkkz_id', 'rlkz', 'rlzlkz', 'cdrlkz', 'xkzgbj',
    'xkxskcgskg', 'cxcykclxxskg', 'jxbzcxskg'
  ];
  for (var i = 0; i < pageKeys.length; i++) {
    var k = pageKeys[i];
    if (tp[k] != null && tp[k] !== '') base[k] = tp[k];
    else if ((base[k] == null || base[k] === '') && page[k] != null && page[k] !== '') base[k] = page[k];
    else if ((base[k] == null || base[k] === '') && ctx[k] != null && ctx[k] !== '') base[k] = ctx[k];
  }
  // NWU zzxkYzb.js 中 jg_id 取 #jg_id_1（兜底 #jg_id）
  if (!base.jg_id) {
    base.jg_id = val(tp.jg_id_1, tp.jg_id, page.jg_id_1, page.jg_id, ctx.jg_id, '');
  }
  if (base.njdm_id_list == null && ctx.njdm_id_list) base.njdm_id_list = ctx.njdm_id_list;
  if (base.jg_id_list == null && ctx.jg_id_list) base.jg_id_list = ctx.jg_id_list;

  if (tab) {
    base.kklxdm = tab.kklxdm;
    base.xkkz_id = tab.xkkz_id;
    if (tab.njdm_id) base.njdm_id = tab.njdm_id;
    if (tab.zyh_id) base.zyh_id = tab.zyh_id;
    if (tab.xkkz_xh) base.xkkz_xh = tab.xkkz_xh;
  } else if (kklxdm) {
    base.kklxdm = String(kklxdm);
    if (!base.xkkz_id && store.xkkz) base.xkkz_id = store.xkkz;
  }
  return base;
}

// PartDisplay 查询参数：支持分页与多页签动态参数
function buildQueryParams(templates, tabOrKklxdm, kspage, jspage, tabParams) {
  var base = mergeStudentContext(templates, tabOrKklxdm, tabParams);
  if (base.rwlx == null || base.rwlx === '') base.rwlx = '2';
  if (base.xkly == null || base.xkly === '') base.xkly = '0';
  base.kspage = String(kspage != null ? kspage : '1');
  base.jspage = String(jspage != null ? jspage : '50');
  if (base.jxbzb == null) base.jxbzb = val(templates && templates.pageParams && templates.pageParams.jxbzb, '');
  return base;
}

// 展开教学班详情（拿 do_jxb_id + 余量）的参数
// 对照 NWU zzxkYzb.js:740-751，补齐 rlzlkz/cdrlkz/txbsfrl/cxcykclxxskg/dzm 等全部校验字段
function fetchJxbParams(templates, course, tabOrKklxdm, tabParams) {
  var store = templates || {};
  var tabArg = (tabOrKklxdm && typeof tabOrKklxdm === 'object') ? tabOrKklxdm : null;
  var effKklxdm = (tabArg && tabArg.kklxdm) || (course && course.kklxdm) || (typeof tabOrKklxdm === 'string' ? tabOrKklxdm : '');
  var resolveArg = tabArg || effKklxdm;
  var base = mergeStudentContext(store, resolveArg, tabParams);
  ['kspage', 'jspage', 'jxbzb', 'bhjzckb'].forEach(function (k) { delete base[k]; });
  var page = store.pageParams || {};
  var tp = tabParams || {};
  var tab = resolveTab(store, resolveArg);

  base.kklxdm = String(val(effKklxdm, base.kklxdm, '10'));
  base.kch_id = String(val(course && course.kch_id, course && course.kch, ''));
  base.xkkz_id = String(val(tab && tab.xkkz_id, tp.xkkz_id, base.xkkz_id, store.xkkz, ''));
  base.xkxskcgskg = String(val(tp.xkxskcgskg, page.xkxskcgskg, base.xkxskcgskg, '0'));
  base.cxcykclxxskg = String(val(tp.cxcykclxxskg, page.cxcykclxxskg, base.cxcykclxxskg, '0'));
  base.jxbzcxskg = String(val(tp.jxbzcxskg, page.jxbzcxskg, base.jxbzcxskg, '0'));
  base.rlkz = String(val(tp.rlkz, page.rlkz, base.rlkz, '0'));
  base.cdrlkz = String(val(tp.cdrlkz, page.cdrlkz, base.cdrlkz, '0'));
  base.rlzlkz = String(val(tp.rlzlkz, page.rlzlkz, base.rlzlkz, '0'));
  base.txbsfrl = String(val(tp.txbsfrl, page.txbsfrl, base.txbsfrl, '0'));
  base.adzxk = String(val(tp.adzxk, page.adzxk, base.adzxk, '0'));
  base.cxbj = String(val(course && course.cxbj, '0'));
  base.fxbj = String(val(course && course.fxbj, '0'));
  base.dzm = String(val(course && course.dzm, ''));
  return base;
}

// 提交选课参数：对照 NWU zzxkYzbChoosedZy.js:1420-1433
function buildSubmitParams(templates, course, detail, tabOrKklxdm, tabParams) {
  var store = templates || {};
  var p = store.submit ? deepCopy(store.submit) : {};
  var page = store.pageParams || {};
  var tp = tabParams || {};
  var ctx = store.ctx || {};
  var query = store.query || {};
  var tabArg = (tabOrKklxdm && typeof tabOrKklxdm === 'object') ? tabOrKklxdm : null;
  var effKklxdm = (tabArg && tabArg.kklxdm) || (course && course.kklxdm) || (typeof tabOrKklxdm === 'string' ? tabOrKklxdm : '') || p.kklxdm || '10';
  var tab = resolveTab(store, tabArg || effKklxdm);

  var rlkz = String(val(tp.rlkz, page.rlkz, query.rlkz, course && course.rlkz, detail && detail.rlkz, p.rlkz, '0'));
  var cdrlkz = String(val(tp.cdrlkz, page.cdrlkz, query.cdrlkz, course && course.cdrlkz, detail && detail.cdrlkz, p.cdrlkz, '0'));
  var rlzlkz = String(val(tp.rlzlkz, page.rlzlkz, query.rlzlkz, course && course.rlzlkz, detail && detail.rlzlkz, p.rlzlkz, '0'));
  var defaultSxbj = (rlkz === '1' || cdrlkz === '1' || rlzlkz === '1') ? '1' : '0';

  p.jxb_ids = detail.do_jxb_id;
  p.kch_id = String(val(detail.kch_id, course.kch_id, course.kch, ''));
  var xf = fmtXf(course.xf != null ? course.xf : detail.xf);
  p.kcmc = '(' + (course.kch || course.kch_id) + ')' + course.kcmc + ' - ' + xf + ' 学分';
  p.rwlx = String(val(tp.rwlx, page.rwlx, query.rwlx, course.rwlx, detail.rwlx, p.rwlx, '1'));
  p.rlkz = rlkz;
  p.cdrlkz = cdrlkz;
  p.rlzlkz = rlzlkz;
  p.sxbj = String(val(detail.sxbj, course.sxbj, p.sxbj, defaultSxbj));
  p.xxkbj = String(val(detail.xxkbj, course.xxkbj, p.xxkbj, '0'));
  p.qz = String(val(course.qz, detail.qz, p.qz, '0'));
  p.cxbj = String(val(detail.cxbj, course.cxbj, p.cxbj, '0'));
  p.xkkz_id = String(val(tab && tab.xkkz_id, tp.xkkz_id, page.xkkz_id, store.xkkz, p.xkkz_id, ''));
  p.njdm_id = String(val(tab && tab.njdm_id, tp.njdm_id, page.njdm_id, ctx.njdm_id, p.njdm_id, ''));
  p.zyh_id = String(val(tab && tab.zyh_id, tp.zyh_id, page.zyh_id, ctx.zyh_id, p.zyh_id, ''));
  p.kklxdm = String(effKklxdm);
  p.xklc = String(val(tp.xklc, page.xklc, query.xklc, p.xklc, '1'));
  p.xkxnm = String(val(tp.xkxnm, page.xkxnm, ctx.xkxnm, query.xkxnm, p.xkxnm, ''));
  p.xkxqm = String(val(tp.xkxqm, page.xkxqm, ctx.xkxqm, query.xkxqm, p.xkxqm, ''));
  p.jcxx_id = p.jcxx_id != null ? String(p.jcxx_id) : '';
  return p;
}

function fetchChoosedParams(templates) {
  var store = templates || {};
  var ctx = store.ctx || {};
  var page = store.pageParams || {};
  if (store.ctx && store.ctx.xkxnm) return deepCopy(store.ctx);
  return {
    jg_id: val(page.jg_id_1, page.jg_id, ctx.jg_id, ''),
    zyh_id: val(page.zyh_id, ctx.zyh_id, ''),
    njdm_id: val(page.njdm_id, ctx.njdm_id, ''),
    zyfx_id: val(page.zyfx_id, ctx.zyfx_id, ''),
    bh_id: val(page.bh_id, ctx.bh_id, ''),
    xz: val(page.xz, ctx.xz, ''),
    ccdm: val(page.ccdm, ctx.ccdm, ''),
    xqh_id: val(page.xqh_id, ctx.xqh_id, ''),
    xkxnm: val(page.xkxnm, ctx.xkxnm, ''),
    xkxqm: val(page.xkxqm, ctx.xkxqm, ''),
    xkly: val(page.xkly, ctx.xkly, '0')
  };
}

function dropCourseParams(templates, c, tabParams) {
  var store = templates || {};
  var page = store.pageParams || {};
  var tp = tabParams || {};
  var ctx = store.ctx || {};
  return {
    kch_id: c.kch_id || c.kch,
    jxb_ids: c.do_jxb_id,
    xkxnm: val(tp.xkxnm, page.xkxnm, ctx.xkxnm, ''),
    xkxqm: val(tp.xkxqm, page.xkxqm, ctx.xkxqm, ''),
    txbsfrl: String(val(tp.txbsfrl, page.txbsfrl, '0'))
  };
}

module.exports = {
  deepCopy: deepCopy,
  sleep: sleep,
  getOrigin: getOrigin,
  withGnmkdm: withGnmkdm,
  qsParse: qsParse,
  flatten: flatten,
  val: val,
  fmtXf: fmtXf,
  parseHiddenInputs: parseHiddenInputs,
  parseTabOnclick: parseTabOnclick,
  parseTabsFromHtml: parseTabsFromHtml,
  resolveTab: resolveTab,
  pickXkkzFromObj: pickXkkzFromObj,
  buildDisplayParams: buildDisplayParams,
  buildQueryParams: buildQueryParams,
  fetchJxbParams: fetchJxbParams,
  buildSubmitParams: buildSubmitParams,
  fetchChoosedParams: fetchChoosedParams,
  dropCourseParams: dropCourseParams
};
