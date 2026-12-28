// lib/discovery.js — 自动发现选课页签、页面隐藏参数与脱敏运行快照
// grab.js 传入 DOM、HTML 或缓存，经 lib/params 解析，输出候选分项和可持久化模板。
//
// 职责：
// 1. 统一收集与合并来自 DOM、首页 HTML、已发生请求及可选缓存模板的页签与隐藏参数；
// 2. 严格脱敏，确保快照与持久化缓存中绝不包含 Cookie、Token、密码或提交凭据(do_jxb_id/jxb_ids)明文；
// 3. 支持 config.kklxdm 作为可选覆盖项，缺省返回全部发现的候选页签。
'use strict';

var params = require('./params');

var SENSITIVE_KEY_RE = /^(cookie|cookies|set-cookie|jsessionid|route|csrftoken|token|access_token|refresh_token|auth|authorization|do_jxb_id|jxb_ids|password|pwd|mm|hidmm)$/i;

function sanitizeStringValue(val) {
  if (typeof val !== 'string') return val;
  if (/(?:^|[;\s])(?:JSESSIONID|route)\s*=/i.test(val)) {
    return '[REDACTED]';
  }
  return val;
}

function sanitizeObject(input) {
  if (input == null) return input;
  if (typeof input === 'string') return sanitizeStringValue(input);
  if (typeof input !== 'object') return input;
  if (Array.isArray(input)) {
    return input.map(function (item) { return sanitizeObject(item); });
  }
  var out = {};
  var keys = Object.keys(input);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (SENSITIVE_KEY_RE.test(String(k).trim())) continue;
    out[k] = sanitizeObject(input[k]);
  }
  return out;
}

function splitKklxOverride(overrideVal) {
  if (overrideVal == null) return [];
  if (Array.isArray(overrideVal)) {
    return overrideVal.map(function (x) { return String(x == null ? '' : x).trim(); }).filter(Boolean);
  }
  return String(overrideVal).split(/[,，\s\r\n]+/).map(function (x) { return x.trim(); }).filter(Boolean);
}

function buildTabKey(kklxdm, xkkzId, njdmId, zyhId) {
  return String(kklxdm || '') + '|' + String(xkkzId || '') + '|' + String(njdmId || '') + '|' + String(zyhId || '');
}

function normalizeTab(rawTab, opts) {
  opts = opts || {};
  if (!rawTab || typeof rawTab !== 'object') return null;
  var kklxdm = String(rawTab.kklxdm || '').trim();
  var xkkzId = String(rawTab.xkkz_id || (rawTab.controlParams && rawTab.controlParams.xkkz_id) || '').trim();
  var source = String(opts.source || rawTab.source || 'template');
  if (!kklxdm) return null;
  if (!xkkzId && source !== 'template_fallback') return null;

  var njdmId = String(rawTab.njdm_id || (rawTab.controlParams && rawTab.controlParams.njdm_id) || '').trim();
  var zyhId = String(rawTab.zyh_id || (rawTab.controlParams && rawTab.controlParams.zyh_id) || '').trim();
  var xkkzXh = String(rawTab.xkkz_xh || (rawTab.controlParams && rawTab.controlParams.xkkz_xh) || '').trim();
  var name = String(rawTab.name || '').trim() || ('类别' + kklxdm);
  var key = String(rawTab.key || '').trim() || buildTabKey(kklxdm, xkkzId, njdmId, zyhId);
  var capturedAt = Number(opts.capturedAt != null ? opts.capturedAt : (rawTab.capturedAt || 0));
  var requiresSwitch = opts.requiresSwitch != null
    ? !!opts.requiresSwitch
    : (rawTab.requiresSwitch != null ? !!rawTab.requiresSwitch : source !== 'template_fallback');

  return {
    name: name,
    kklxdm: kklxdm,
    xkkz_id: xkkzId,
    njdm_id: njdmId,
    zyh_id: zyhId,
    xkkz_xh: xkkzXh,
    controlParams: {
      xkkz_id: xkkzId,
      njdm_id: njdmId,
      zyh_id: zyhId,
      xkkz_xh: xkkzXh
    },
    key: key,
    source: source,
    capturedAt: capturedAt,
    requiresSwitch: requiresSwitch
  };
}

function deriveCtxFromPageParams(pageParams, existingCtx) {
  var base = existingCtx && typeof existingCtx === 'object' ? sanitizeObject(existingCtx) : {};
  var page = pageParams && typeof pageParams === 'object' ? sanitizeObject(pageParams) : {};
  if (!Object.keys(page).length) {
    return Object.keys(base).length ? base : null;
  }
  var derived = Object.assign({}, base);
  if (!derived.jg_id) derived.jg_id = params.val(page.jg_id_1, page.jg_id, '');
  var fields = [
    'zyh_id', 'njdm_id', 'zyfx_id', 'bh_id', 'xz', 'ccdm', 'xqh_id',
    'xkxnm', 'xkxqm', 'xkly', 'njdm_id_1', 'zyh_id_1', 'xbm', 'xslbdm', 'mzm', 'xsbj'
  ];
  for (var i = 0; i < fields.length; i++) {
    var f = fields[i];
    if ((derived[f] == null || derived[f] === '') && page[f] != null && page[f] !== '') {
      derived[f] = page[f];
    }
  }
  if (!derived.xkxnm && !derived.jg_id && !derived.bh_id) {
    return Object.keys(base).length ? base : null;
  }
  return derived;
}

function createDiscovery(options) {
  options = options || {};
  var now = typeof options.now === 'function' ? options.now : function () { return Date.now(); };

  var store = {
    tabs: [],
    pageParams: null,
    ctx: null,
    query: null,
    submit: null,
    xkkz: null,
    tabParamsByKey: {}
  };

  function upsertTab(rawTab, opts) {
    var norm = normalizeTab(rawTab, Object.assign({ capturedAt: now() }, opts || {}));
    if (!norm) return null;
    for (var i = 0; i < store.tabs.length; i++) {
      var cur = store.tabs[i];
      if (cur.key === norm.key || (cur.kklxdm === norm.kklxdm && cur.xkkz_id === norm.xkkz_id)) {
        // DOM / HTML 来源优先保留更准确的名称与控制参数
        var keepName = (norm.name && norm.name !== ('类别' + norm.kklxdm)) ? norm.name : cur.name;
        store.tabs[i] = Object.assign({}, cur, norm, {
          name: keepName,
          capturedAt: norm.capturedAt || cur.capturedAt,
          requiresSwitch: cur.requiresSwitch || norm.requiresSwitch
        });
        return store.tabs[i];
      }
    }
    store.tabs.push(norm);
    return norm;
  }

  function ingestTemplates(rawTpl, source) {
    if (!rawTpl || typeof rawTpl !== 'object') return;
    var src = source || 'template';
    if (rawTpl.pageParams && typeof rawTpl.pageParams === 'object') {
      store.pageParams = sanitizeObject(rawTpl.pageParams);
    }
    if (rawTpl.ctx && typeof rawTpl.ctx === 'object') {
      store.ctx = sanitizeObject(rawTpl.ctx);
    }
    if (store.pageParams) {
      store.ctx = deriveCtxFromPageParams(store.pageParams, store.ctx);
    }
    if (rawTpl.query && typeof rawTpl.query === 'object') {
      store.query = sanitizeObject(rawTpl.query);
    }
    if (rawTpl.submit && typeof rawTpl.submit === 'object') {
      store.submit = sanitizeObject(rawTpl.submit);
    }
    if (rawTpl.xkkz) {
      store.xkkz = String(rawTpl.xkkz);
    }
    if (rawTpl.tabParamsByKey && typeof rawTpl.tabParamsByKey === 'object') {
      var tpKeys = Object.keys(rawTpl.tabParamsByKey);
      for (var ti = 0; ti < tpKeys.length; ti++) {
        store.tabParamsByKey[tpKeys[ti]] = sanitizeObject(rawTpl.tabParamsByKey[tpKeys[ti]]);
      }
    }
    if (Array.isArray(rawTpl.tabs) && rawTpl.tabs.length) {
      var ts = now();
      for (var i = 0; i < rawTpl.tabs.length; i++) {
        upsertTab(rawTpl.tabs[i], { source: rawTpl.tabs[i].source || src, capturedAt: rawTpl.tabs[i].capturedAt || ts, requiresSwitch: true });
      }
    }
  }

  function ingestDomMeta(meta, source) {
    if (!meta || typeof meta !== 'object') return { ok: false, tabCount: store.tabs.length };
    var src = source || 'dom';
    var ts = now();
    if (meta.hidden && typeof meta.hidden === 'object' && Object.keys(meta.hidden).length) {
      store.pageParams = sanitizeObject(meta.hidden);
      store.ctx = deriveCtxFromPageParams(store.pageParams, store.ctx);
    } else if (meta.pageParams && typeof meta.pageParams === 'object' && Object.keys(meta.pageParams).length) {
      store.pageParams = sanitizeObject(meta.pageParams);
      store.ctx = deriveCtxFromPageParams(store.pageParams, store.ctx);
    }
    var parsedTabs = [];
    if (Array.isArray(meta.rawTabs)) {
      for (var i = 0; i < meta.rawTabs.length; i++) {
        var t = params.parseTabOnclick(meta.rawTabs[i].onclick, meta.rawTabs[i].name);
        if (t) parsedTabs.push(t);
      }
    } else if (Array.isArray(meta.tabs)) {
      parsedTabs = meta.tabs;
    }
    if (parsedTabs.length) {
      for (var j = 0; j < parsedTabs.length; j++) {
        upsertTab(parsedTabs[j], { source: src, capturedAt: ts, requiresSwitch: true });
      }
      if (!store.xkkz && store.tabs.length) store.xkkz = store.tabs[0].xkkz_id;
    }
    var ok = !!(store.pageParams && (store.pageParams.xkxnm || store.pageParams.xkkz_id));
    return { ok: ok, tabCount: store.tabs.length };
  }

  // 手动刷新拿到明确的新列表时移除过期分项，未解析到列表时保留动态页面的模板回退。
  function ingestIndexHtml(html, replaceTabs) {
    var s = String(html || '');
    var hidden = params.parseHiddenInputs(s);
    var parsedTabs = params.parseTabsFromHtml(s);
    var isNotOpen = (hidden.iskxk === '0') ||
      (parsedTabs.length === 0 && /不属于选课|不可选课|未开放|不在选课/.test(s));
    if (replaceTabs && parsedTabs.length) {
      store.tabs = [];
      store.xkkz = null;
    }
    var res = ingestDomMeta({ hidden: hidden, tabs: parsedTabs }, 'html');
    res.isNotOpen = isNotOpen;
    res.parsedTabCount = parsedTabs.length;
    return res;
  }

  function observeRequest(kind, payload) {
    if (!payload || typeof payload !== 'object') return;
    var clean = sanitizeObject(payload);
    if (clean.bh_id && (!store.ctx || !store.ctx.jg_id)) {
      store.ctx = deriveCtxFromPageParams(store.pageParams, clean);
    }
    if (kind === 'part') {
      store.query = clean;
      if (!store.ctx && clean.bh_id) store.ctx = deriveCtxFromPageParams(store.pageParams, clean);
    }
    if (kind === 'submit') {
      store.submit = clean;
    }
    var xk = params.pickXkkzFromObj(clean);
    if (xk && !store.xkkz) store.xkkz = xk;
    if (clean.kklxdm && (clean.xkkz_id || xk)) {
      upsertTab({
        kklxdm: clean.kklxdm,
        xkkz_id: clean.xkkz_id || xk,
        njdm_id: clean.njdm_id || (store.pageParams && store.pageParams.njdm_id) || '',
        zyh_id: clean.zyh_id || (store.pageParams && store.pageParams.zyh_id) || '',
        xkkz_xh: clean.xkkz_xh || '',
        name: clean.kklxmc || ''
      }, { source: 'request', capturedAt: now(), requiresSwitch: true });
    }
  }

  function setTabParams(tabOrKey, hiddenObj) {
    var key = typeof tabOrKey === 'string'
      ? tabOrKey
      : (tabOrKey && (tabOrKey.key || tabOrKey.kklxdm) ? String(tabOrKey.key || tabOrKey.kklxdm) : '');
    if (!key) return;
    store.tabParamsByKey[key] = sanitizeObject(hiddenObj || {});
  }

  function getTabParams(tabOrKey) {
    var key = typeof tabOrKey === 'string'
      ? tabOrKey
      : (tabOrKey && (tabOrKey.key || tabOrKey.kklxdm) ? String(tabOrKey.key || tabOrKey.kklxdm) : '');
    if (!key || !store.tabParamsByKey[key]) return {};
    return params.deepCopy(store.tabParamsByKey[key]);
  }

  function getCandidateTabs(kklxdmOverride) {
    var overrides = splitKklxOverride(kklxdmOverride);
    var list = store.tabs.slice();

    // 仅当未发现任何真实页签数组、但已有 query/pageParams 模板（如旧单测或单接口兜底）时构造不触发切页的兜底虚拟页签
    if (!list.length && (store.query || (store.pageParams && (store.pageParams.kklxdm || store.pageParams.xkkz_id)))) {
      var fallbackKklx = (overrides.length ? overrides[0] : '') ||
        String((store.query && store.query.kklxdm) || (store.pageParams && store.pageParams.kklxdm) || '10');
      var fallbackXkkz = String((store.query && store.query.xkkz_id) || (store.pageParams && store.pageParams.xkkz_id) || store.xkkz || '');
      var fb = normalizeTab({
        name: '类别' + fallbackKklx,
        kklxdm: fallbackKklx,
        xkkz_id: fallbackXkkz,
        njdm_id: String((store.pageParams && store.pageParams.njdm_id) || (store.ctx && store.ctx.njdm_id) || ''),
        zyh_id: String((store.pageParams && store.pageParams.zyh_id) || (store.ctx && store.ctx.zyh_id) || '')
      }, { source: 'template_fallback', capturedAt: now(), requiresSwitch: false });
      if (fb) list.push(fb);
    }

    if (!overrides.length) return list.map(function (t) { return params.deepCopy(t); });

    var filtered = list.filter(function (t) {
      return overrides.indexOf(String(t.kklxdm)) > -1;
    });
    return filtered.map(function (t) { return params.deepCopy(t); });
  }

  function hasUsableCache() {
    var hasPage = !!(store.pageParams && (store.pageParams.xkxnm || store.pageParams.xkkz_id));
    var hasSource = store.tabs.length > 0 || !!store.query || !!store.ctx;
    return hasPage && hasSource;
  }

  function invalidateCache() {
    store.tabs = [];
    store.query = null;
    store.submit = null;
    store.xkkz = null;
    store.tabParamsByKey = {};
  }

  function syncToTemplates(targetTemplates) {
    if (!targetTemplates || typeof targetTemplates !== 'object') return;
    targetTemplates.ctx = store.ctx ? params.deepCopy(store.ctx) : null;
    targetTemplates.query = store.query ? params.deepCopy(store.query) : null;
    targetTemplates.submit = store.submit ? params.deepCopy(store.submit) : null;
    targetTemplates.xkkz = store.xkkz || null;
    targetTemplates.pageParams = store.pageParams ? params.deepCopy(store.pageParams) : null;
    targetTemplates.tabs = store.tabs.map(function (t) { return params.deepCopy(t); });
    targetTemplates.tabParamsByKey = params.deepCopy(store.tabParamsByKey);
  }

  function getSnapshot() {
    return sanitizeObject({
      tabs: store.tabs.map(function (t) { return params.deepCopy(t); }),
      pageParams: store.pageParams ? params.deepCopy(store.pageParams) : {},
      ctx: store.ctx ? params.deepCopy(store.ctx) : {},
      query: store.query ? params.deepCopy(store.query) : {},
      submit: store.submit ? params.deepCopy(store.submit) : {},
      tabParamsByKey: params.deepCopy(store.tabParamsByKey)
    });
  }

  if (options.initialTemplates) {
    ingestTemplates(options.initialTemplates, 'template');
  }

  return {
    ingestTemplates: ingestTemplates,
    ingestDomMeta: ingestDomMeta,
    ingestIndexHtml: ingestIndexHtml,
    observeRequest: observeRequest,
    setTabParams: setTabParams,
    getTabParams: getTabParams,
    getCandidateTabs: getCandidateTabs,
    hasUsableCache: hasUsableCache,
    invalidateCache: invalidateCache,
    syncToTemplates: syncToTemplates,
    getSnapshot: getSnapshot
  };
}

module.exports = {
  sanitizeObject: sanitizeObject,
  splitKklxOverride: splitKklxOverride,
  normalizeTab: normalizeTab,
  deriveCtxFromPageParams: deriveCtxFromPageParams,
  createDiscovery: createDiscovery
};
