// lib/self_test.js — 由 npm test 运行，验证 match、schedule、params 和 grab.js 的离线行为。
// 使用模拟请求和时钟驱动 createGrabber，输出断言结果和测试退出码。
'use strict';
var match = require('./match');
var schedule = require('./schedule');
var params = require('./params');

var passed = 0, failed = 0;
function ok(cond, name) {
  if (cond) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log('  ✗ ' + name); }
}
function eq(a, b, name) { ok(a === b, name + '  [' + a + '] === [' + b + ']'); }

console.log('--- match ---');
(function () {
  eq(match.isKch('207786'), true, 'isKch 纯数字');
  eq(match.isKch('20x786'), false, 'isKch 非数字');
  eq(match.isJxb('5706B5A0B5F80E52E0630B02FD0A792D'), true, 'isJxb 32位hex');
  eq(match.isJxb('5706'), false, 'isJxb 长度不足');
  var b1 = match.buildTargets({ kch: '207786', jxb: '5706b5a0b5f80e52e0630b02fd0a792d', kw: '摄影', njdm_id: '2025' });
  eq(b1.list.length, 3, 'buildTargets 三字段');
  eq(b1.njdm.join(','), '2025', 'njdm_id 解析');
  eq(b1.list[0].type, 'kch', '字段1=kch');
  eq(b1.list[1].type, 'jxb', '字段2=jxb');
  eq(b1.list[1].value, '5706B5A0B5F80E52E0630B02FD0A792D', 'jxb 转大写');
  eq(b1.list[2].type, 'kw', '字段3=关键词');
  eq(match.buildTargets({ kw: '摄影' }).list.length, 1, '只填关键词也生效');
  eq(match.buildTargets({ kw: '摄影' }).njdm.length, 0, '不填 njdm_id 则不过滤');
  eq(match.buildTargets({ kch: '207786,207787' }).list.length, 2, 'kch 逗号多值');
  eq(match.buildTargets({ kch: '207786\n207787' }).list.length, 2, 'kch 换行多值');
  eq(match.buildTargets({ jxb: ['A'.repeat(32), 'B'.repeat(32)] }).list.length, 2, 'jxb 数组多值');
  eq(match.buildTargets({}).list.length, 0, '全空=0');
  eq(match.splitList('  a ，b, c ').length, 3, 'splitList 中英逗号+空格');
  ok(match.matchTarget([{ type: 'kch', value: '207786' }], { kch: '207786', kcmc: '风光摄影' }), 'kch 命中');
  ok(!match.matchTarget([{ type: 'kch', value: '207786' }], { kch: '207787', kcmc: '风光摄影' }), 'kch 未命中');
  ok(match.matchTarget([{ type: 'jxb', value: 'A'.repeat(32) }], { jxb_id: 'a'.repeat(32), kcmc: 'x' }), 'jxb 命中(忽略大小写)');
  ok(match.matchTarget([{ type: 'kw', value: '摄影' }], { jxbmc: '摄影一班' }), '关键词命中 jxbmc');
  ok(match.matchTarget([{ type: 'kw', value: '摄影' }], { kcmc: '风光摄影' }), '关键词命中 kcmc');
  ok(!match.matchTarget([{ type: 'kw', value: '摄影' }], { kcmc: '数据结构' }), '关键词未命中');
  // 年级过滤（宽松：课程无年级字段时不挡）
  var tg = [{ type: 'kch', value: '207786' }];
  ok(match.matchTarget(tg, { kch: '207786', njdm_id: '2025' }, ['2025']), '年级命中');
  ok(!match.matchTarget(tg, { kch: '207786', njdm_id: '2024' }, ['2025']), '年级不匹配');
  ok(match.matchTarget(tg, { kch: '207786' }, ['2025']), '课程无年级字段则不过滤');
  ok(match.matchTarget(tg, { kch: '207786', njdm_id: '2024' }, []), '未配置年级过滤则不过滤');

  // 多教师 / 班号 / 上课时间详情层精筛单测
  eq(match.parseTeachers('00123/张三/教授;00456/李四/讲师').join(','), '张三,李四', 'parseTeachers 正方jsxx多教师');
  eq(match.parseTeachers('00789/--/讲师').join(','), '', 'parseTeachers 忽略占位符--');
  eq(match.extractClassSeq('(2026-2027-2)-12003190-02'), '2', 'extractClassSeq 末尾-02去前导零');
  eq(match.extractClassSeq('大学英语03班'), '3', 'extractClassSeq 中文班后缀');

  var rules = match.buildRules([
    { kch: '12003190', kw: '大学物理', teacher: '李四,张三', sksj: '星期二' },
    { kch: '', kw: '', teacher: '' }
  ]);
  eq(rules.length, 1, 'buildRules 过滤空规则');
  ok(match.matchCourse(rules[0], { kch: '12003190', kcmc: '大学物理A' }), 'matchCourse AND命中');
  ok(!match.matchCourse(rules[0], { kch: '12003190', kcmc: '高等数学' }), 'matchCourse AND不满足kw时拒掉');

  var mockDetails = [
    { jxb_id: 'J1', jxbmc: '(2026-2027-2)-12003190-01', jsxx: '001/张三/教授', sksj: '星期二第3-4节{1-16周}' },
    { jxb_id: 'J2', jxbmc: '(2026-2027-2)-12003190-02', jsxx: '002/王五/讲师', sksj: '星期二第3-4节{1-16周}' },
    { jxb_id: 'J3', jxbmc: '(2026-2027-2)-12003190-03', jsxx: '003/李四/副教授', sksj: '星期二第5-6节{1-16周}' },
    { jxb_id: 'J4', jxbmc: '(2026-2027-2)-12003190-04', jsxx: '003/李四/副教授', sksj: '星期四第1-2节{1-16周}' }
  ];
  var picked = match.filterDetails(rules[0], mockDetails);
  eq(picked.length, 2, 'filterDetails 命中李四(周二)与张三(周二)，排除王五与周四');
  eq(picked[0].jxb_id, 'J3', 'filterDetails 按 teacher 顺序李四优先于张三');
  eq(picked[1].jxb_id, 'J1', 'filterDetails 次选张三');

  var clsRule = match.buildRules([{ kw: '大学物理', cls: '02' }])[0];
  var pickedCls = match.filterDetails(clsRule, mockDetails);
  eq(pickedCls.length, 1, 'filterDetails 按 cls=02 精确定位单班');
  eq(pickedCls[0].jxb_id, 'J2', 'filterDetails cls=02 命中 J2');

  var legacyRule = match.buildRules({ kch: '12003190', kw: '完全无关', teacher: '王五' });
  eq(legacyRule.length, 1, 'buildRules 兼容旧版单对象');
  ok(match.matchCourse(legacyRule[0], { kch: '12003190', kcmc: '大学物理' }), '旧版单对象保持 kch/kw OR 语义');
  eq(match.filterDetails(legacyRule[0], mockDetails)[0].jxb_id, 'J2', '旧版单对象也支持 teacher 过滤');
})();

console.log('--- schedule ---');
(function () {
  var w = schedule.parseWeeks('1-16');
  eq(w.has(1) && w.has(16) && w.has(8), true, 'parseWeeks 1-16');
  eq(w.has(17), false, '1-16 不含17');
  var odd = schedule.parseWeeks('1-15(单)');
  eq(odd.has(1) && odd.has(3) && odd.has(15), true, '单周');
  eq(odd.has(2), false, '单周不含2');
  var even = schedule.parseWeeks('2-16(双)');
  eq(even.has(2) && even.has(16), true, '双周');
  var every = schedule.parseWeeks('1-16(1-16)');
  eq(every.has(7), true, '每周');
  var s = schedule.parseSchedule('星期一第3-4节{1-8}<br/>星期三第5-6节{1-16}');
  ok(s && s.length === 2, 'parseSchedule 两段');
  eq(s[0].day, 1, '周一');
  eq(s[0].start, 3, 'start=3');
  eq(s[0].end, 4, 'end=4');
  var a = schedule.parseSchedule('星期一第3-4节{1-8}');
  var b = schedule.parseSchedule('星期一第1-4节{1-8}');
  var c = schedule.parseSchedule('星期一第7-8节{1-8}');
  var d = schedule.parseSchedule('星期二第3-4节{1-8}');
  ok(schedule.schedulesOverlap(a, b), '重叠(区间相交)');
  ok(!schedule.schedulesOverlap(a, c), '不重叠(区间分离)');
  ok(!schedule.schedulesOverlap(a, d), '不重叠(不同天)');
  var oddA = schedule.parseSchedule('星期一第3-4节{1-15(单)}');
  var evenB = schedule.parseSchedule('星期一第3-4节{2-16(双)}');
  ok(!schedule.schedulesOverlap(oddA, evenB), '不重叠(单双周交错)');
})();

console.log('--- params ---');
(function () {
  var q = params.qsParse('njdm_id_list[0]=2023&njdm_id_list[1]=2022&bh_id=01&kklxdm=10');
  eq(q.bh_id, '01', 'qsParse 普通键');
  ok(Array.isArray(q.njdm_id_list) && q.njdm_id_list[0] === '2023' && q.njdm_id_list[1] === '2022', 'qsParse 数组键');
  var flat = params.flatten({ a: '1', arr: ['x', 'y'], nested: { b: '2' } });
  eq(flat['a'], '1', 'flatten 普通');
  eq(flat['arr[0]'], 'x', 'flatten 数组[0]');
  eq(flat['arr[1]'], 'y', 'flatten 数组[1]');
  eq(flat['nested[b]'], '2', 'flatten 嵌套对象');
  var f2 = params.flatten({ njdm_id_list: ['2023', '2022'] });
  eq(f2['njdm_id_list[0]'], '2023', 'flatten 学生列表[0]');

  var tpl = {
    ctx: { jg_id: '1', zyh_id: '2', bh_id: '01', njdm_id: '2023', xkxnm: '2023', xkxqm: '12', njdm_id_list: ['2023'], jg_id_list: ['1'] },
    query: { kklxdm: '10', rwlx: '2', xkly: '0', kspage: '1', jspage: '20' },
    submit: null,
    xkkz: 'XKZ123'
  };
  var qp = params.buildQueryParams(tpl, '10');
  eq(qp.bh_id, '01', 'buildQueryParams 用 query 模板');
  eq(qp.jspage, '50', 'buildQueryParams 覆盖分页 jspage=50');
  eq(qp.kklxdm, '10', 'buildQueryParams 覆盖类别');

  var course = { kch: '207786', kch_id: '207786', kcmc: '风光摄影', xf: '2.0', jxb_id: 'A'.repeat(32) };
  var detail = { do_jxb_id: '0b0771813105bb91168840266facf99a'.padEnd(128, '0'), sksj: '星期一第3-4节{1-8}', xf: '2' };
  var jp = params.fetchJxbParams(tpl, course, '10');
  eq(jp.xkkz_id, 'XKZ123', 'fetchJxbParams 带 xkkz_id');
  eq(jp.kch_id, '207786', 'fetchJxbParams kch_id');
  var sp = params.buildSubmitParams(tpl, course, detail, '10');
  eq(sp.jxb_ids, detail.do_jxb_id, 'buildSubmitParams jxb_ids=加密串');
  eq(sp.kcmc, '(207786)风光摄影 - 2 学分', 'buildSubmitParams kcmc 格式');
  eq(sp.xkkz_id, 'XKZ123', 'buildSubmitParams xkkz_id');
  eq(sp.xkxnm, '2023', 'buildSubmitParams ctx 补齐 xkxnm');
  ok(sp.rwlx === '2' && sp.sxbj === '0' && sp.xklc === '1', 'buildSubmitParams 兜底字段');

  // NWU 正方 9.0 适配新增单测
  eq(params.getOrigin('https://jwgl.example.edu.cn/jwglxt'), 'https://jwgl.example.edu.cn', 'getOrigin 去除路径');
  eq(params.withGnmkdm('/xsxk/zzxkyzb_cxZzxkYzbPartDisplay.html', 'N253512'),
     '/xsxk/zzxkyzb_cxZzxkYzbPartDisplay.html?gnmkdm=N253512', 'withGnmkdm 拼接参数');
  eq(params.withGnmkdm('/xsxk/a.html?gnmkdm=N253512', 'N253512'),
     '/xsxk/a.html?gnmkdm=N253512', 'withGnmkdm 不重复拼接');

  var tabParsed = params.parseTabOnclick("queryCourse(this,'10','XKZ_TS','2024','1204','2')", '通识选修');
  ok(tabParsed && tabParsed.kklxdm === '10' && tabParsed.xkkz_id === 'XKZ_TS' && tabParsed.xkkz_xh === '2', 'parseTabOnclick 6参数解析');

  var htmlFrag = '<input type="hidden" id="rwlx" value="2"/><input type="hidden" name="rlzlkz" value="1"><input type="hidden" id="cdrlkz" value="0"/><input type="hidden" id="txbsfrl" value="1"/>';
  var hidden = params.parseHiddenInputs(htmlFrag);
  eq(hidden.rwlx, '2', 'parseHiddenInputs rwlx');
  eq(hidden.rlzlkz, '1', 'parseHiddenInputs rlzlkz');
  eq(hidden.txbsfrl, '1', 'parseHiddenInputs txbsfrl');

  var nwuTpl = {
    ctx: { jg_id: '01', zyh_id: '1204', bh_id: 'B1', njdm_id: '2024', xkxnm: '2026', xkxqm: '3' },
    query: { kklxdm: '01', xkkz_id: 'XKZ_01', rwlx: '1', xklc: '1' },
    pageParams: { jg_id_1: '01', rlkz: '0', rlzlkz: '0', cdrlkz: '0', xkxskcgskg: '1', cxcykclxxskg: '0', jxbzcxskg: '0', txbsfrl: '0', adzxk: '0', xszxzt: '1' },
    tabs: [
      { kklxdm: '01', xkkz_id: 'XKZ_01', njdm_id: '2024', zyh_id: '1204', xkkz_xh: '1', name: '主修', key: '01|XKZ_01|2024|1204' },
      tabParsed
    ]
  };
  var resolved = params.resolveTab(nwuTpl, '10');
  eq(resolved && resolved.xkkz_id, 'XKZ_TS', 'resolveTab 按 kklxdm 命中通识页签');
  var dp = params.buildDisplayParams(nwuTpl, resolved);
  eq(dp.xkkz_id, 'XKZ_TS', 'buildDisplayParams xkkz_id');
  eq(dp.kklxdm, '10', 'buildDisplayParams kklxdm');
  var jpNwu = params.fetchJxbParams(nwuTpl, course, '10', hidden);
  eq(jpNwu.xkkz_id, 'XKZ_TS', 'fetchJxbParams 使用通识页签 xkkz_id');
  eq(jpNwu.rlzlkz, '1', 'fetchJxbParams 带 rlzlkz');
  eq(jpNwu.cdrlkz, '0', 'fetchJxbParams 带 cdrlkz');
  eq(jpNwu.txbsfrl, '1', 'fetchJxbParams 带 txbsfrl');
  eq(jpNwu.cxcykclxxskg, '0', 'fetchJxbParams 带 cxcykclxxskg');
  eq(jpNwu.dzm, '', 'fetchJxbParams 带 dzm');
  var spNwu = params.buildSubmitParams(nwuTpl, course, detail, '10', hidden);
  eq(spNwu.sxbj, '1', 'buildSubmitParams rlzlkz=1 自动算 sxbj=1');
  eq(spNwu.xkkz_id, 'XKZ_TS', 'buildSubmitParams 带通识页签 xkkz_id');
  eq(spNwu.jcxx_id, '', 'buildSubmitParams 带 jcxx_id');

  eq(params.pickXkkzFromObj({ xkkz_id: 'X1' }), 'X1', 'pickXkkz 直取');
  eq(params.pickXkkzFromObj({ xkgz: '1~0~0~1~X2~0~0' }), 'X2', 'pickXkkz 从 xkgz');
  eq(params.pickXkkzFromObj({}), null, 'pickXkkz 无');
})();

console.log('--- conflict.isDroppable ---');
(function () {
  var c = require('./conflict');
  ok(c.isDroppable({ kklxdm: '10', rwlx: '2' }), '可退：通识选修');
  ok(!c.isDroppable({ kklxdm: '10', rwlx: '1' }), '不可退：rwlx=1');
  ok(!c.isDroppable({ kklxdm: '3', rwlx: '2' }), '不可退：kklxdm=3');
})();

function makeFakeClock(startMs) {
  var current = startMs || 1700000000000;
  var sleeps = [];
  return {
    now: function () { return current; },
    sleep: function (ms) {
      sleeps.push(ms);
      current += ms;
      return Promise.resolve();
    },
    advance: function (ms) { current += ms; },
    sleeps: sleeps
  };
}

function makeMockRc(handler) {
  var calls = [];
  var disposeCount = 0;
  return {
    calls: calls,
    getDisposeCount: function () { return disposeCount; },
    post: async function (url, opts) {
      calls.push({ url: url, form: (opts && opts.form) || {} });
      var out = await handler(url, (opts && opts.form) || {}, calls.length);
      var status = (out && typeof out.status === 'number') ? out.status : 200;
      var body = (out && out.text != null) ? String(out.text) : JSON.stringify(out == null ? {} : out);
      return {
        status: function () { return status; },
        text: async function () { return body; }
      };
    },
    dispose: async function () {
      disposeCount++;
    }
  };
}

function makeMockTemplates() {
  return {
    ctx: { jg_id: '01', zyh_id: '1001', bh_id: 'B01', njdm_id: '2025', xkxnm: '2026', xkxqm: '3' },
    query: { kklxdm: '10', xkkz_id: 'XKZ_MOCK_10', rwlx: '2', xklc: '1' },
    pageParams: { jg_id_1: '01', rlkz: '0', rlzlkz: '0', cdrlkz: '0', xkxskcgskg: '1', cxcykclxxskg: '0', jxbzcxskg: '0', txbsfrl: '0', adzxk: '0', xszxzt: '1' },
    tabs: []
  };
}

function throwsSync(fn) {
  try { fn(); return false; } catch (e) { return true; }
}

(async function runAsyncSuites() {
  var grab = require('../grab');

  console.log('--- batch1: config / already-chosen / state-lock / session ---');
  // 1) 问题04：布尔默认值与严格类型校验
  (function () {
    var appDefault = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', targets: [{ kch: '100101' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    eq(appDefault.state.dryRun, true, 'B1-04 缺省 dryRun 默认开启(true)');
    eq(appDefault.state.autoDropOnConflict, false, 'B1-04 缺省 autoDropOnConflict 默认关闭(false)');
    eq(appDefault.state.checkSeat, true, 'B1-04 缺省 checkSeat 默认开启(true)');

    var badValues = ['false', 'true', '', 0, 1, null];
    ['dryRun', 'autoDropOnConflict', 'checkSeat'].forEach(function (field) {
      badValues.forEach(function (val) {
        var cfgObj = { base: 'https://jwgl.example.edu.cn/jwglxt', targets: [{ kch: '100101' }] };
        cfgObj[field] = val;
        ok(throwsSync(function () { grab.validateConfig(cfgObj); }),
          'B1-04 ' + field + '=' + JSON.stringify(val) + ' 启动前报错');
      });
    });
  })();

  // 2) 问题04：干跑模式选课和退课调用数均为0（即使 autoDropOnConflict=true）
  await (async function () {
    var submitCount = 0;
    var dropCount = 0;
    var rc = makeMockRc(function (url) {
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '100101', kch_id: 'ID_100101', kcmc: '示例物理', jxb_id: 'JXB1', jxbmc: '示例物理-01', xf: '2' }] };
      }
      if (/JxbWithKch/.test(url)) {
        return [{ jxb_id: 'JXB1', do_jxb_id: 'MOCK_CRED_001', jsxx: '01/张某/教授', jxbrl: '50', yxzrs: '10', sksj: '星期一第1-2节{1-16周}' }];
      }
      if (/xkBcZyZzxkYzb/.test(url)) { submitCount++; return { flag: '1' }; }
      if (/tuikBc/.test(url)) { dropCount++; return '1'; }
      return [];
    });
    var app = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: true, autoDropOnConflict: true, targets: [{ kch: '100101' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    await app.scanOnce(rc);
    eq(submitCount, 0, 'B1-04 干跑模式选课调用数为0');
    eq(dropCount, 0, 'B1-04 干跑模式退课调用数为0');
  })();

  // 3) 问题01：已选判断只比较双方均非空的同名标识
  (function () {
    ok(!grab.isSameCourse({ kch: '100101', kcmc: '甲课' }, { kch: '100202', kcmc: '乙课' }), 'B1-01 不同课程同时缺 kch_id 不得判为已选');
    ok(grab.isSameCourse({ kch: '100101' }, { kch: '100101' }), 'B1-01 同缺 kch_id 但非空 kch 相等判已选');
    ok(!grab.isSameCourse({ kch_id: 'ID_A', kch: '100101' }, { kch_id: 'ID_B', kch: '100101' }), 'B1-01 双方都有 kch_id 时优先比较 ID');
    ok(grab.isSameCourse({ kch_id: 'ID_A', kch: '100101' }, { kch_id: 'ID_A', kch: '999999' }), 'B1-01 双方同 kch_id 判已选');
    ok(!grab.isSameCourse({ kch_id: 'ID_A' }, { kch_id: 'ID_B' }), 'B1-01 不同课程同时缺 kch 不得判为已选');
    ok(!grab.isSameCourse({ kch_id: '100101' }, { kch: '100101' }), 'B1-01 跨字段(kch_id 与 kch)不得判为已选');
    ok(!grab.isSameCourse({}, {}), 'B1-01 双空对象不得判为已选');
  })();

  // 4) 问题02（状态部分）：分离处理中锁与完成标志、异常解锁、并发重入
  await (async function () {
    var observedDuringSubmit = null;
    var rc = makeMockRc(function (url) {
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '100301', kch_id: 'ID_301', kcmc: '状态测试课', jxb_id: 'J1', jxbmc: '状态测试课-01' }] };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        return [{ jxb_id: 'J1', do_jxb_id: 'CRED_301', jsxx: '01/王某/教授', jxbrl: '50', yxzrs: '10', sksj: '星期二第1-2节{1-16周}' }];
      }
      if (/xkBcZyZzxkYzb/.test(url)) {
        observedDuringSubmit = {
          selecting: !!app.state.selecting['100301'],
          claim: !!app.state.claim['100301']
        };
        throw new Error('模拟提交网络异常');
      }
      return [];
    });
    var app = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ kch: '100301' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    await app.scanOnce(rc);
    ok(observedDuringSubmit && observedDuringSubmit.selecting === true, 'B1-02 提交中处理中锁 selecting 应为 true');
    ok(observedDuringSubmit && observedDuringSubmit.claim === false, 'B1-02 提交未确认前完成标志 claim 必须为 false');
    eq(!!app.state.selecting['100301'], false, 'B1-02 异常后 finally 必须释放 selecting 锁');
    eq(!!app.state.claim['100301'], false, 'B1-02 异常后 claim 仍为 false');
    eq(app.state.querying, false, 'B1-02 整轮结束释放 querying 锁');
  })();

  // 5) 并发重入：整轮互斥 querying
  await (async function () {
    var releaseFirst;
    var firstStarted = new Promise(function (resolve) { releaseFirst = resolve; });
    var unblockQuery;
    var queryGate = new Promise(function (resolve) { unblockQuery = resolve; });
    var queryCalls = 0;
    var rc = makeMockRc(async function (url) {
      if (/PartDisplay/.test(url)) {
        queryCalls++;
        if (queryCalls === 1) {
          releaseFirst();
          await queryGate;
        }
        return { tmpList: [] };
      }
      return [];
    });
    var app = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: true, targets: [{ kch: '100401' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    var p1 = app.scanOnce(rc);
    await firstStarted;
    var p2Res = await app.scanOnce(rc);
    eq(queryCalls, 1, 'B1 整轮互斥阻止并发重入查询');
    eq(Array.isArray(p2Res) && p2Res.length, 0, 'B1 并发重入直接返回空数组');
    unblockQuery();
    await p1;
    eq(app.state.querying, false, 'B1 整轮完成后释放 querying');
    await app.scanOnce(rc);
    eq(queryCalls, 2, 'B1 释放 querying 后下一轮正常执行');
  })();

  // 6) 会话失效：常规循环不发下一轮、释放 rc、退出码 2；空目标自检正常及失效均释放 rc；重复清理幂等
  await (async function () {
    var queryCalls = 0;
    var rcLoop = makeMockRc(function (url) {
      if (/PartDisplay/.test(url)) {
        queryCalls++;
        return { status: 200, text: '<html><body><input id="yhm">用户登录</body></html>' };
      }
      return [];
    });
    var appLoop = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ kch: '100501' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates(),
      maxRounds: 5
    });
    await appLoop.runLoop(rcLoop);
    eq(queryCalls, 1, 'B1 会话失效后不得发起下一轮');
    eq(appLoop.state.exitCode, 2, 'B1 常规循环会话失效退出码为2');
    eq(rcLoop.getDisposeCount(), 1, 'B1 常规循环会话失效释放请求上下文');
    await appLoop.disposeRc(rcLoop);
    eq(rcLoop.getDisposeCount(), 1, 'B1 重复清理仅调用一次 dispose');

    // 空目标自检：会话失效时释放 rc 且退出码为 2
    var rcEmptySess = makeMockRc(function () {
      return { status: 200, text: '<html><body><input id="yhm">用户登录</body></html>' };
    });
    var appEmptySess = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: true, targets: [] },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    await appEmptySess.runLoop(rcEmptySess);
    eq(appEmptySess.state.exitCode, 2, 'B1 空目标自检会话失效退出码为2');
    eq(rcEmptySess.getDisposeCount(), 1, 'B1 空目标自检会话失效释放请求上下文');

    // 空目标自检：正常完成也释放 rc
    var rcEmptyOk = makeMockRc(function () {
      return { tmpList: [{ kch: '100502', kcmc: '自检课', jxbmc: '自检课-01' }] };
    });
    var appEmptyOk = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: true, targets: [] },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    await appEmptyOk.runLoop(rcEmptyOk);
    eq(appEmptyOk.state.exitCode, 0, 'B1 空目标自检正常退出码为0');
    eq(rcEmptyOk.getDisposeCount(), 1, 'B1 空目标自检正常释放请求上下文');

    // 选课流程内触发 SessionError：释放 selecting 与 querying 锁，退出码 2，不标记 claim
    var submitSessCalls = 0;
    var rcInnerSess = makeMockRc(function (url) {
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '100503', kch_id: 'ID_503', kcmc: '会话过期测试课', jxb_id: 'J503', jxbmc: '会话过期测试课-01' }] };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        return [{ jxb_id: 'J503', do_jxb_id: 'CRED_503', jsxx: '01/赵某/教授', jxbrl: '50', yxzrs: '10', sksj: '星期三第1-2节{1-16周}' }];
      }
      if (/xkBcZyZzxkYzb/.test(url)) {
        submitSessCalls++;
        return { status: 200, text: '<html><body><input id="yhm">用户登录</body></html>' };
      }
      return [];
    });
    var appInnerSess = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ kch: '100503' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates(),
      maxRounds: 3
    });
    await appInnerSess.runLoop(rcInnerSess);
    eq(submitSessCalls, 1, 'B1 提交阶段会话失效后不再重入下一轮');
    eq(appInnerSess.state.exitCode, 2, 'B1 提交阶段会话失效退出码为2');
    eq(!!appInnerSess.state.selecting['100503'], false, 'B1 会话失效后 finally 释放 selecting 锁');
    eq(!!appInnerSess.state.claim['100503'], false, 'B1 会话失效后不得标记 claim 完成');
    eq(appInnerSess.state.querying, false, 'B1 会话失效后释放 querying 锁');
    eq(rcInnerSess.getDisposeCount(), 1, 'B1 提交阶段会话失效释放请求上下文');

    // 集成验证 B1-01：已选课与目标课均缺 kch_id 但 kch 不同，不得误判已选
    var submitNoIdCount = 0;
    var rcNoId = makeMockRc(function (url) {
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '100601', kcmc: '目标无ID课', jxb_id: 'J601', jxbmc: '目标无ID课-01' }] };
      }
      if (/ChoosedDisplay/.test(url)) {
        return [{ kch: '999999', kcmc: '已选其他无ID课' }];
      }
      if (/JxbWithKch/.test(url)) {
        return [{ jxb_id: 'J601', do_jxb_id: 'CRED_601', jsxx: '01/孙某/教授', jxbrl: '50', yxzrs: '10', sksj: '星期四第1-2节{1-16周}' }];
      }
      if (/xkBcZyZzxkYzb/.test(url)) {
        submitNoIdCount++;
        return { flag: '1' };
      }
      return [];
    });
    var appNoId = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ kch: '100601' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    await appNoId.scanOnce(rcNoId);
    eq(submitNoIdCount, 1, 'B1-01 集成：不同课程同缺 kch_id 不误判已选并正常提交');
    eq(!!appNoId.state.claim['100601'], true, 'B1-02 明确成功(flag=1)后才写入 claim 完成');
  })();

  console.log('--- batch2: schedule parity / strict conflict / reselect manual-hold ---');
  // 1) 问题05：单双周按奇偶周数筛选 + 无法完整解析返回 null
  (function () {
    var evenFromOdd = schedule.parseWeeks('1-6(双)');
    eq(Array.from(evenFromOdd).sort(function (a, b) { return a - b; }).join(','), '2,4,6', 'B2-05 1-6(双) 得 2,4,6');
    var oddFromEven = schedule.parseWeeks('2-6(单)');
    eq(Array.from(oddFromEven).sort(function (a, b) { return a - b; }).join(','), '3,5', 'B2-05 2-6(单) 得 3,5');
    var normOdd = schedule.parseWeeks('1-15(单)');
    ok(normOdd.has(1) && normOdd.has(15) && !normOdd.has(2), 'B2-05 保留正常单周用例');
    var normEven = schedule.parseWeeks('2-16(双)');
    ok(normEven.has(2) && normEven.has(16) && !normEven.has(3), 'B2-05 保留正常双周用例');
    eq(schedule.parseSchedule('星期一第3-4节{1-8}<br/>星期三待定'), null, 'B2-05 部分时间片无法解析返回 null');
    eq(schedule.parseSchedule('星期一第3-4节{1-8,待定}'), null, 'B2-05 部分周次无法解析返回 null');
    eq(schedule.parseSchedule('星期一第3-4节{}'), null, 'B2-05 空周次返回 null');
    eq(schedule.parseSchedule('星期一第3-4节{1-1(双)}'), null, 'B2-05 空集单双周返回 null');
  })();

  // 2) 问题03 & 05：混合冲突、两门可退课冲突、无法完整解析时间、无法确定冲突源、关闭自动退课 → 退课次数均为 0
  await (async function () {
    async function runConflictScenario(scenarioOpts) {
      var dropCount = 0;
      var submitCount = 0;
      var rc = makeMockRc(function (url) {
        if (/PartDisplay/.test(url)) {
          return { tmpList: [{ kch: '200101', kch_id: 'ID_200101', kcmc: '目标冲突课', jxb_id: 'J201', jxbmc: '目标冲突课-01' }] };
        }
        if (/ChoosedDisplay/.test(url)) {
          return scenarioOpts.choosed;
        }
        if (/JxbWithKch/.test(url)) {
          return [{
            jxb_id: 'J201',
            do_jxb_id: 'CRED_201',
            jsxx: '01/周某/教授',
            jxbrl: '50',
            yxzrs: '10',
            sksj: scenarioOpts.targetSksj || '星期一第3-4节{1-16周}'
          }];
        }
        if (/xkBcZyZzxkYzb/.test(url)) {
          submitCount++;
          return { flag: '2', msg: '上课时间冲突' };
        }
        if (/tuikBc/.test(url)) {
          dropCount++;
          return '1';
        }
        return [];
      });
      var app = grab.createGrabber({
        cfg: {
          base: 'https://jwgl.example.edu.cn/jwglxt',
          dryRun: false,
          autoDropOnConflict: scenarioOpts.autoDrop !== undefined ? scenarioOpts.autoDrop : true,
          targets: [{ kch: '200101' }]
        },
        clock: makeFakeClock(),
        templates: makeMockTemplates()
      });
      await app.scanOnce(rc);
      return { dropCount: dropCount, submitCount: submitCount, app: app };
    }

    // 混合冲突：1门必修 + 1门可退选修同时重叠
    var rMixed = await runConflictScenario({
      choosed: [
        { kch: '300001', kch_id: 'ID_300001', kcmc: '必修课甲', kklxdm: '01', rwlx: '1', do_jxb_id: 'D1', sksj: '星期一第3-4节{1-16周}' },
        { kch: '300002', kch_id: 'ID_300002', kcmc: '选修课乙', kklxdm: '10', rwlx: '2', do_jxb_id: 'D2', sksj: '星期一第3-4节{1-16周}' }
      ]
    });
    eq(rMixed.dropCount, 0, 'B2-03 混合冲突(必修+可退选修)退课次数必须为0');

    // 两门可退选修课同时冲突
    var rTwoDrop = await runConflictScenario({
      choosed: [
        { kch: '300003', kch_id: 'ID_300003', kcmc: '选修课丙', kklxdm: '10', rwlx: '2', do_jxb_id: 'D3', sksj: '星期一第3-4节{1-8周}' },
        { kch: '300004', kch_id: 'ID_300004', kcmc: '选修课丁', kklxdm: '10', rwlx: '2', do_jxb_id: 'D4', sksj: '星期一第3-4节{9-16周}' }
      ]
    });
    eq(rTwoDrop.dropCount, 0, 'B2-03 两门可退课冲突退课次数必须为0');

    // 目标课时间无法完整解析
    var rBadTgt = await runConflictScenario({
      targetSksj: '星期一第3-4节{1-8周}<br/>星期三实验待定',
      choosed: [
        { kch: '300005', kch_id: 'ID_300005', kcmc: '选修课戊', kklxdm: '10', rwlx: '2', do_jxb_id: 'D5', sksj: '星期一第3-4节{1-16周}' }
      ]
    });
    eq(rBadTgt.dropCount, 0, 'B2-05 目标课时间片无法完整解析时禁止自动退课');

    // 已选课存在无法完整解析的时间
    var rBadChoosed = await runConflictScenario({
      choosed: [
        { kch: '300006', kch_id: 'ID_300006', kcmc: '选修课己', kklxdm: '10', rwlx: '2', do_jxb_id: 'D6', sksj: '星期一第3-4节{1-16周}' },
        { kch: '300007', kch_id: 'ID_300007', kcmc: '未知时间课', kklxdm: '01', rwlx: '1', do_jxb_id: 'D7', sksj: '星期一第3-4节{1-8,待定}' }
      ]
    });
    eq(rBadChoosed.dropCount, 0, 'B2-05 已选课周次无法完整解析时禁止自动退课');

    // 无法确定冲突源（无重叠已选课）
    var rNoOverlap = await runConflictScenario({
      choosed: [
        { kch: '300008', kch_id: 'ID_300008', kcmc: '选修课庚', kklxdm: '10', rwlx: '2', do_jxb_id: 'D8', sksj: '星期五第7-8节{1-16周}' }
      ]
    });
    eq(rNoOverlap.dropCount, 0, 'B2-03 无法确定冲突源时退课次数为0');

    // 自动退课关闭
    var rDisabled = await runConflictScenario({
      autoDrop: false,
      choosed: [
        { kch: '300009', kch_id: 'ID_300009', kcmc: '选修课辛', kklxdm: '10', rwlx: '2', do_jxb_id: 'D9', sksj: '星期一第3-4节{1-16周}' }
      ]
    });
    eq(rDisabled.dropCount, 0, 'B2-03 autoDropOnConflict=false 时退课次数为0');
  })();

  // 3) 问题02：退课成功后重选满员、再次冲突、异常、会话失效 → 严禁标记完成、严禁再次退课、暂停人工核对
  await (async function () {
    async function runReselectCase(mode) {
      var dropCount = 0;
      var submitCount = 0;
      var clock = makeFakeClock();
      var rc = makeMockRc(function (url) {
        if (/PartDisplay/.test(url)) {
          return { tmpList: [{ kch: '200201', kch_id: 'ID_200201', kcmc: '目标重选课', jxb_id: 'J202', jxbmc: '目标重选课-01' }] };
        }
        if (/ChoosedDisplay/.test(url)) {
          return [{ kch: '300010', kch_id: 'ID_300010', kcmc: '原可退选修', kklxdm: '10', rwlx: '2', do_jxb_id: 'DROP_CRED_10', sksj: '星期二第3-4节{1-16周}' }];
        }
        if (/JxbWithKch/.test(url)) {
          return [{ jxb_id: 'J202', do_jxb_id: 'CRED_202', jsxx: '01/吴某/教授', jxbrl: '50', yxzrs: '10', sksj: '星期二第3-4节{1-16周}' }];
        }
        if (/tuikBc/.test(url)) {
          dropCount++;
          return '1';
        }
        if (/xkBcZyZzxkYzb/.test(url)) {
          submitCount++;
          if (submitCount === 1) return { flag: '2', msg: '上课时间冲突' };
          if (mode === 'full') return { flag: '-1', msg: '教学班容量已满' };
          if (mode === 'conflict_again') return { flag: '2', msg: '再次发生时间冲突' };
          if (mode === 'error') throw new Error('重选网络超时');
          if (mode === 'session') return { status: 200, text: '<html><body><input id="yhm">用户登录</body></html>' };
          if (mode === 'ok') return { flag: '1' };
        }
        return [];
      });
      var app = grab.createGrabber({
        cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, autoDropOnConflict: true, targets: [{ kch: '200201' }] },
        clock: clock,
        templates: makeMockTemplates(),
        maxRounds: mode === 'session' ? 3 : 2
      });
      if (mode === 'session') {
        await app.runLoop(rc);
      } else {
        await app.scanOnce(rc);
        // 推进足够久再扫描一次，确认暂停中的目标不会再次触发提交或退课
        clock.advance(300000);
        await app.scanOnce(rc);
      }
      var allLogs = app.logger.lines.map(function (l) { return l.msg; }).join('\n');
      return { dropCount: dropCount, submitCount: submitCount, app: app, rc: rc, allLogs: allLogs };
    }

    var rFull = await runReselectCase('full');
    eq(rFull.dropCount, 1, 'B2-02 退后重选满员：仅退课1次');
    eq(rFull.submitCount, 2, 'B2-02 退后重选满员：暂停目标后续轮次不再重试');
    eq(!!rFull.app.state.claim['200201'], false, 'B2-02 退后重选满员：不得标记完成');
    eq(!!rFull.app.state.manualHold['200201'], true, 'B2-02 退后重选满员：进入人工核对暂停状态');
    ok(rFull.allLogs.indexOf('原课已退') > -1 && rFull.allLogs.indexOf('人工核对') > -1, 'B2-02 退后重选满员：提示原课已退与人工核对');

    var rAgain = await runReselectCase('conflict_again');
    eq(rAgain.dropCount, 1, 'B2-02 退后再次冲突：禁止递归退课(退课次数=1)');
    eq(rAgain.submitCount, 2, 'B2-02 退后再次冲突：暂停目标后续轮次不再重试');
    eq(!!rAgain.app.state.claim['200201'], false, 'B2-02 退后再次冲突：不得标记完成');
    eq(!!rAgain.app.state.manualHold['200201'], true, 'B2-02 退后再次冲突：进入人工核对暂停状态');
    ok(rAgain.allLogs.indexOf('原课已退') > -1 && rAgain.allLogs.indexOf('未确认') > -1, 'B2-02 退后再次冲突：提示原课已退、目标未确认');

    var rErr = await runReselectCase('error');
    eq(rErr.dropCount, 1, 'B2-02 退后重选异常：仅退课1次');
    eq(!!rErr.app.state.claim['200201'], false, 'B2-02 退后重选异常：不得标记完成');
    eq(!!rErr.app.state.manualHold['200201'], true, 'B2-02 退后重选异常：进入人工核对暂停状态');
    eq(!!rErr.app.state.selecting['200201'], false, 'B2-02 退后重选异常：释放处理中锁');
    ok(rErr.allLogs.indexOf('原课已退') > -1 && rErr.allLogs.indexOf('人工核对') > -1, 'B2-02 退后重选异常：提示原课已退与人工核对');

    var rSess = await runReselectCase('session');
    eq(rSess.dropCount, 1, 'B2-02 退后重选会话失效：仅退课1次');
    eq(!!rSess.app.state.claim['200201'], false, 'B2-02 退后重选会话失效：不得标记完成');
    eq(!!rSess.app.state.manualHold['200201'], true, 'B2-02 退后重选会话失效：标记人工核对暂停');
    eq(rSess.app.state.exitCode, 2, 'B2-02 退后重选会话失效：按 Batch 1 以退出码 2 退出');
    eq(rSess.rc.getDisposeCount(), 1, 'B2-02 退后重选会话失效：释放请求上下文');
    ok(rSess.allLogs.indexOf('原课已退') > -1 && rSess.allLogs.indexOf('未确认') > -1, 'B2-02 退后重选会话失效：提示原课已退、目标未确认');

    var rOk = await runReselectCase('ok');
    eq(rOk.dropCount, 1, 'B2-02 唯一可退课退后重选成功：退课1次');
    eq(!!rOk.app.state.claim['200201'], true, 'B2-02 退后重选成功：明确标记完成');
    eq(!!rOk.app.state.manualHold['200201'], false, 'B2-02 退后重选成功：不进入人工核对');
  })();

  console.log('--- batch3: dryRun set-mark / seat edge-cases / credential-diagnostics ---');
  // 1) 问题07：干跑使用原详情对象集合标记命中（无 jxb_id 场景 + 优先级重排场景）
  await (async function () {
    var rcNoJxb = makeMockRc(function (url) {
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '300101', kch_id: 'ID_300101', kcmc: '干跑星标课', jxb_id: '', jxbmc: '干跑星标课-01' }] };
      }
      if (/JxbWithKch/.test(url)) {
        return [
          { jxb_id: '', jxbmc: '干跑星标课-01', jsxx: '01/张某/教授', jxbrl: '50', yxzrs: '10', sksj: '星期一第1-2节{1-16周}', do_jxb_id: 'MOCK_SECRET_CRED_XYZ987' },
          { jxb_id: '', jxbmc: '干跑星标课-02', jsxx: '02/李某/教授', jxbrl: '50', yxzrs: '10', sksj: '星期一第1-2节{1-16周}', do_jxb_id: 'MOCK_SECRET_CRED_ABC123' }
        ];
      }
      return [];
    });
    var appNoJxb = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: true, targets: [{ kch: '300101', teacher: '李某' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    await appNoJxb.scanOnce(rcNoJxb);
    var detailLines = appNoJxb.logger.lines.map(function (l) { return l.msg; }).filter(function (m) {
      return m.indexOf('   ') === 0 && (m.indexOf('张某') > -1 || m.indexOf('李某') > -1);
    });
    eq(detailLines.length, 2, 'B3-07 干跑输出两条教学班详情行');
    ok(detailLines[0].indexOf('跳过') > -1 && detailLines[0].indexOf('张某') > -1 && detailLines[0].indexOf('★') === -1,
      'B3-07 无班级ID时第一位不符教师必须标为跳过');
    ok(detailLines[1].indexOf('★') > -1 && detailLines[1].indexOf('李某') > -1,
      'B3-07 无班级ID时只有第二位符合，星标必须落在第二行');
    var fullDryLog = appNoJxb.logger.lines.map(function (l) { return l.msg; }).join('\n');
    ok(fullDryLog.indexOf('MOCK_SECRET_CRED_XYZ987') === -1 && fullDryLog.indexOf('MOCK_SECRET_CRED_ABC123') === -1,
      'B3-10 干跑日志绝不输出凭据值');

    // 优先级重排后（无 jxb_id：行0王某、行1张某、行2李某，规则 teacher='李某,张某'）
    var rcPrio = makeMockRc(function (url) {
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '300102', kch_id: 'ID_300102', kcmc: '优先级星标课', jxb_id: '', jxbmc: '优先级星标课-01' }] };
      }
      if (/JxbWithKch/.test(url)) {
        return [
          { jxb_id: '', jxbmc: '优先级星标课-01', jsxx: '01/王某/讲师', jxbrl: '50', yxzrs: '10', do_jxb_id: 'TOK_P1' },
          { jxb_id: '', jxbmc: '优先级星标课-02', jsxx: '02/张某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'TOK_P2' },
          { jxb_id: '', jxbmc: '优先级星标课-03', jsxx: '03/李某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'TOK_P3' }
        ];
      }
      return [];
    });
    var appPrio = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: true, targets: [{ kch: '300102', teacher: '李某,张某' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    await appPrio.scanOnce(rcPrio);
    var prioLines = appPrio.logger.lines.map(function (l) { return l.msg; }).filter(function (m) {
      return m.indexOf('   ') === 0 && (m.indexOf('王某') > -1 || m.indexOf('张某') > -1 || m.indexOf('李某') > -1);
    });
    eq(prioLines.length, 3, 'B3-07 优先级排序后输出三条教学班行');
    ok(prioLines[0].indexOf('跳过') > -1 && prioLines[0].indexOf('王某') > -1 && prioLines[0].indexOf('★') === -1,
      'B3-07 优先级排序后未命中的首行王某标为跳过');
    ok(prioLines[1].indexOf('★') > -1 && prioLines[1].indexOf('张某') > -1,
      'B3-07 优先级排序后第二行张某准确带星标');
    ok(prioLines[2].indexOf('★') > -1 && prioLines[2].indexOf('李某') > -1,
      'B3-07 优先级排序后第三行李某准确带星标');
  })();

  // 2) 问题10：缺提交凭据 / 余量未知 / 余量不足分别统计，全缺凭据禁止显示满员，混合按原因汇总，不输出凭据值
  await (async function () {
    // 全部缺少提交凭据（且有充足余量）
    var rcNoCred = makeMockRc(function (url) {
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '300201', kch_id: 'ID_300201', kcmc: '缺凭据课', jxb_id: 'J301', jxbmc: '缺凭据课-01' }] };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        return [
          { jxb_id: 'J301', jxbmc: '缺凭据课-01', jsxx: '01/陈某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: '' },
          { jxb_id: 'J302', jxbmc: '缺凭据课-02', jsxx: '02/陈某/教授', jxbrl: '50', yxzrs: '20' }
        ];
      }
      return [];
    });
    var appNoCred = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ kch: '300201' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    await appNoCred.scanOnce(rcNoCred);
    var noCredLogs = appNoCred.logger.lines.map(function (l) { return l.msg; }).join('\n');
    ok(noCredLogs.indexOf('缺少提交凭据') > -1, 'B3-10 全缺凭据时明确提示缺少提交凭据');
    ok(noCredLogs.indexOf('余量不足') === -1 && noCredLogs.indexOf('满员') === -1, 'B3-10 全缺凭据时禁止显示为满员或余量不足');

    // 混合情况统计（缺凭据 + 余量未知 + 余量不足）与汇总文案
    ok(typeof grab.classifyCandidates === 'function' && typeof grab.formatSkipSummary === 'function',
      'B3-10 导出候选班诊断统计函数');
    if (typeof grab.classifyCandidates === 'function' && typeof grab.formatSkipSummary === 'function') {
      var stats = grab.classifyCandidates([
        { jxb_id: 'M1', do_jxb_id: '', jxbrl: '50', yxzrs: '10' },
        { jxb_id: 'M2', do_jxb_id: 'SECRET_MIX_TOKEN_888', jxbrl: '', yxzrs: '' },
        { jxb_id: 'M3', do_jxb_id: 'SECRET_MIX_TOKEN_999', jxbrl: '50', yxzrs: '50' }
      ], true, 1);
      eq(stats.noCred, 1, 'B3-10 混合统计：缺少提交凭据=1');
      eq(stats.unknownSeat, 1, 'B3-10 混合统计：余量未知=1');
      eq(stats.lowSeat, 1, 'B3-10 混合统计：余量不足=1');
      var sum = grab.formatSkipSummary(stats);
      ok(sum.text.indexOf('缺少提交凭据 1') > -1 && sum.text.indexOf('余量未知 1') > -1 && sum.text.indexOf('余量不足 1') > -1,
        'B3-10 混合情况按三类原因分别汇总');
      ok(sum.text.indexOf('SECRET_MIX_TOKEN') === -1, 'B3-10 汇总文本不输出凭据值');
    }

    // 实跑混合（缺凭据 + 余量不足）日志按原因汇总且不输出凭据值
    var rcMix = makeMockRc(function (url) {
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '300202', kch_id: 'ID_300202', kcmc: '混合诊断课', jxb_id: 'JM1', jxbmc: '混合诊断课-01' }] };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        return [
          { jxb_id: 'JM1', jxbmc: '混合诊断课-01', jsxx: '01/林某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: '' },
          { jxb_id: 'JM2', jxbmc: '混合诊断课-02', jsxx: '02/林某/教授', jxbrl: '50', yxzrs: '50', do_jxb_id: 'SECRET_TOKEN_NEVER_LOG_777' }
        ];
      }
      return [];
    });
    var appMix = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ kch: '300202' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    await appMix.scanOnce(rcMix);
    var mixLogs = appMix.logger.lines.map(function (l) { return l.msg; }).join('\n');
    ok(mixLogs.indexOf('缺少提交凭据 1') > -1 && mixLogs.indexOf('余量不足 1') > -1, 'B3-10 实跑混合情况按原因分别汇总');
    ok(mixLogs.indexOf('SECRET_TOKEN_NEVER_LOG_777') === -1, 'B3-10 实跑日志绝不输出凭据值');
  })();

  // 3) 边界覆盖：新数组多条件、单字段旧对象、容量缺失、人数非法、余量恰好达到阈值
  await (async function () {
    var arrRule = match.buildRules([{ kch: '300301', kw: '示例物理', teacher: '李某', cls: '02', sksj: '星期二' }])[0];
    ok(match.matchCourse(arrRule, { kch: '300301', kcmc: '示例物理A' }), 'B3 新数组多条件列表 AND 命中');
    ok(!match.matchCourse(arrRule, { kch: '300301', kcmc: '高等数学' }), 'B3 新数组多条件不满足 kw 拒绝');
    var arrMatched = match.filterDetails(arrRule, [
      { jxb_id: 'A1', jxbmc: '示例物理-01', jsxx: '01/李某/教授', sksj: '星期二第1-2节{1-16周}' },
      { jxb_id: 'A2', jxbmc: '示例物理-02', jsxx: '01/李某/教授', sksj: '星期二第1-2节{1-16周}' },
      { jxb_id: 'A3', jxbmc: '示例物理-02', jsxx: '02/张某/教授', sksj: '星期二第1-2节{1-16周}' }
    ]);
    eq(arrMatched.length, 1, 'B3 新数组多条件详情 AND 精确命中唯一班');
    eq(arrMatched[0].jxb_id, 'A2', 'B3 新数组多条件命中班号02+李某+星期二');

    var singleLegacy = match.buildRules({ kch: '300301' })[0];
    ok(match.matchCourse(singleLegacy, { kch: '300301', kcmc: '任意课名' }), 'B3 单字段旧对象继续兼容');

    // 容量缺失与人数非法
    eq(grab.computeSeat({ jxbrl: '', yxzrs: '10' }).known, false, 'B3 容量缺失 known=false');
    eq(grab.computeSeat({ jxbrl: '50', yxzrs: '-1' }).known, false, 'B3 负数已选人数非法 known=false');
    eq(grab.computeSeat({ jxbrl: '-10', yxzrs: '0' }).known, false, 'B3 负数容量非法 known=false');
    eq(grab.computeSeat({ jxbrl: '50', yxzrs: 'abc' }).known, false, 'B3 非数字人数非法 known=false');
    eq(grab.computeSeat({ jxbrl: '50.5', yxzrs: '10' }).known, false, 'B3 小数容量非法 known=false');

    // 余量恰好达到阈值（seat === minSeat === 2）允许提交
    var exactSeat = grab.computeSeat({ jxbrl: '50', yxzrs: '48' });
    eq(exactSeat.known, true, 'B3 余量恰好达阈值 known=true');
    eq(exactSeat.seat, 2, 'B3 余量恰好达阈值 seat=2');
    var exactSubmits = 0;
    var rcExact = makeMockRc(function (url) {
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '300302', kch_id: 'ID_300302', kcmc: '阈值课', jxb_id: 'JE1', jxbmc: '阈值课-01' }] };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        return [{ jxb_id: 'JE1', jxbmc: '阈值课-01', jsxx: '01/黄某/教授', jxbrl: '50', yxzrs: '48', do_jxb_id: 'TOK_EXACT_1' }];
      }
      if (/xkBcZyZzxkYzb/.test(url)) { exactSubmits++; return { flag: '1' }; }
      return [];
    });
    var appExact = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, checkSeat: true, minSeat: 2, targets: [{ kch: '300302' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    await appExact.scanOnce(rcExact);
    eq(exactSubmits, 1, 'B3 余量恰好达到 minSeat 阈值时允许提交');
  })();

  console.log('--- batch4: rule-level cooldown / multi-rule dedup / manualHold guard / lifecycle ---');
  // 1) 问题06：首条规则筛空时仅冷却该规则，次条规则同轮立即评估并共享一次详情
  await (async function () {
    var detailCalls = 0;
    var submittedJxbIds = [];
    var clock = makeFakeClock();
    var rc = makeMockRc(function (url, form) {
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '400101', kch_id: 'ID_400101', kcmc: '多规则共享课', jxb_id: 'J401', jxbmc: '多规则共享课-01' }] };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        detailCalls++;
        return [
          { jxb_id: 'J401', jxbmc: '多规则共享课-01', jsxx: '01/张某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'TOK_401_ZHANG' },
          { jxb_id: 'J402', jxbmc: '多规则共享课-02', jsxx: '02/李某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'TOK_401_LI' }
        ];
      }
      if (/xkBcZyZzxkYzb/.test(url)) {
        submittedJxbIds.push(form.jxb_ids);
        return { flag: '1' };
      }
      return [];
    });
    var app = grab.createGrabber({
      cfg: {
        base: 'https://jwgl.example.edu.cn/jwglxt',
        dryRun: false,
        targets: [
          { kch: '400101', teacher: '不存在教师' },
          { kch: '400101', teacher: '李某' }
        ]
      },
      clock: clock,
      templates: makeMockTemplates()
    });
    await app.scanOnce(rc);
    eq(detailCalls, 1, 'B4-06 同课两条规则(首条未命中、次条命中)同轮只读一次详情');
    eq(submittedJxbIds.length, 1, 'B4-06 首条规则筛空不得阻塞次条规则同轮提交');
    eq(submittedJxbIds[0], 'TOK_401_LI', 'B4-06 次条规则准确提交命中教学班');
    eq(!!app.state.claim['400101'], true, 'B4-06 次条规则成功后标记课程完成');
  })();

  // 2) 问题06：假时钟验证规则未命中 30s 冷却独立于课程级冷却（30s 内规则1跳过、规则2继续；超30s规则1恢复）
  await (async function () {
    var seatOpen = false;
    var detailCalls = 0;
    var submitCount = 0;
    var clock = makeFakeClock();
    var rc = makeMockRc(function (url) {
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '400102', kch_id: 'ID_400102', kcmc: '冷却独立课', jxb_id: 'J402A', jxbmc: '冷却独立课-01' }] };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        detailCalls++;
        return [
          { jxb_id: 'J402A', jxbmc: '冷却独立课-01', jsxx: '01/李某/教授', jxbrl: '50', yxzrs: seatOpen ? '40' : '50', do_jxb_id: 'TOK_402_LI' }
        ];
      }
      if (/xkBcZyZzxkYzb/.test(url)) { submitCount++; return { flag: '1' }; }
      return [];
    });
    var app = grab.createGrabber({
      cfg: {
        base: 'https://jwgl.example.edu.cn/jwglxt',
        dryRun: false,
        targets: [
          { kch: '400102', teacher: '未开设教师' },
          { kch: '400102', teacher: '李某' }
        ]
      },
      clock: clock,
      templates: makeMockTemplates()
    });
    await app.scanOnce(rc);
    eq(detailCalls, 1, 'B4-06 第1轮共享1次详情');
    var missLogsRound1 = app.logger.lines.filter(function (l) { return l.msg.indexOf('[过滤未命中]') > -1; }).length;
    eq(missLogsRound1, 1, 'B4-06 第1轮规则1记录过滤未命中');
    // 2.5s 后第2轮：规则1在30s冷却内不重复过滤未命中，规则2继续检测并提交
    clock.advance(2500);
    seatOpen = true;
    await app.scanOnce(rc);
    var missLogsRound2 = app.logger.lines.filter(function (l) { return l.msg.indexOf('[过滤未命中]') > -1; }).length;
    eq(missLogsRound2, 1, 'B4-06 30s内规则1保持规则级冷却不重复刷未命中');
    eq(submitCount, 1, 'B4-06 30s内规则2不受规则1冷却影响，放量即提交成功');
  })();

  // 3) 问题06：同课两条规则均命中 → 最多产生一次成功记录；人工核对中的课程不被其他规则重新触发
  await (async function () {
    var submitCount = 0;
    var rcBoth = makeMockRc(function (url) {
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '400103', kch_id: 'ID_400103', kcmc: '双命中去重课', jxb_id: 'J403A', jxbmc: '双命中去重课-01' }] };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        return [
          { jxb_id: 'J403A', jxbmc: '双命中去重课-01', jsxx: '01/张某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'TOK_403_1' },
          { jxb_id: 'J403B', jxbmc: '双命中去重课-02', jsxx: '02/李某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'TOK_403_2' }
        ];
      }
      if (/xkBcZyZzxkYzb/.test(url)) { submitCount++; return { flag: '1' }; }
      return [];
    });
    var appBoth = grab.createGrabber({
      cfg: {
        base: 'https://jwgl.example.edu.cn/jwglxt',
        dryRun: false,
        targets: [
          { kch: '400103', teacher: '张某' },
          { kch: '400103', teacher: '李某' }
        ]
      },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    await appBoth.scanOnce(rcBoth);
    eq(submitCount, 1, 'B4-06 同课两条规则都命中时最多提交一次');
    var okNotifies = appBoth.logger.notifications.filter(function (n) { return n.title === '抢课成功'; }).length;
    eq(okNotifies, 1, 'B4-06 同课两条规则都命中时最多产生一次成功记录');

    // 人工核对中的课程不得被同课第二条规则重新触发
    var holdSubmits = 0;
    var holdDrops = 0;
    var clockHold = makeFakeClock();
    var rcHold = makeMockRc(function (url) {
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '400104', kch_id: 'ID_400104', kcmc: '人工核对保护课', jxb_id: 'J404A', jxbmc: '人工核对保护课-01' }] };
      }
      if (/ChoosedDisplay/.test(url)) {
        return [{ kch: '499999', kch_id: 'ID_499999', kcmc: '原通识课', kklxdm: '10', rwlx: '2', do_jxb_id: 'DROP_499', sksj: '星期一第1-2节{1-16周}' }];
      }
      if (/JxbWithKch/.test(url)) {
        return [
          { jxb_id: 'J404A', jxbmc: '人工核对保护课-01', jsxx: '01/张某/教授', jxbrl: '50', yxzrs: '10', sksj: '星期一第1-2节{1-16周}', do_jxb_id: 'TOK_404_1' },
          { jxb_id: 'J404B', jxbmc: '人工核对保护课-02', jsxx: '02/李某/教授', jxbrl: '50', yxzrs: '10', sksj: '星期三第1-2节{1-16周}', do_jxb_id: 'TOK_404_2' }
        ];
      }
      if (/tuikBc/.test(url)) { holdDrops++; return '1'; }
      if (/xkBcZyZzxkYzb/.test(url)) {
        holdSubmits++;
        if (holdSubmits === 1) return { flag: '2', msg: '上课时间冲突' };
        return { flag: '-1', msg: '容量已满' };
      }
      return [];
    });
    var appHold = grab.createGrabber({
      cfg: {
        base: 'https://jwgl.example.edu.cn/jwglxt',
        dryRun: false,
        autoDropOnConflict: true,
        targets: [
          { kch: '400104', teacher: '张某' },
          { kch: '400104', teacher: '李某' }
        ]
      },
      clock: clockHold,
      templates: makeMockTemplates()
    });
    await appHold.scanOnce(rcHold);
    clockHold.advance(120000);
    await appHold.scanOnce(rcHold);
    eq(holdDrops, 1, 'B4-06 人工核对课不再次退课');
    eq(holdSubmits, 2, 'B4-06 人工核对中的课程不得被第二条规则重新触发');
    eq(!!appHold.state.manualHold['400104'], true, 'B4-06 课程保持人工核对暂停状态');
  })();

  // 4) 问题06：干跑与实跑模拟的候选结果须一致
  await (async function () {
    var mockList = [{ kch: '400105', kch_id: 'ID_400105', kcmc: '一致性课', jxb_id: 'J405A', jxbmc: '一致性课-01' }];
    var mockDetails = [
      { jxb_id: 'J405A', jxbmc: '一致性课-01', jsxx: '01/张某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'TOK_405_ZHANG' },
      { jxb_id: 'J405B', jxbmc: '一致性课-02', jsxx: '02/李某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'TOK_405_LI' }
    ];
    var rulesCfg = [
      { kch: '400105', teacher: '不存在教师' },
      { kch: '400105', teacher: '李某' }
    ];
    var rcDry = makeMockRc(function (url) {
      if (/PartDisplay/.test(url)) return { tmpList: mockList };
      if (/JxbWithKch/.test(url)) return mockDetails.map(function (x) { return Object.assign({}, x); });
      return [];
    });
    var appDry = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: true, targets: rulesCfg },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    await appDry.scanOnce(rcDry);
    var dryStarLines = appDry.logger.lines.map(function (l) { return l.msg; }).filter(function (m) {
      return m.indexOf('★ 命中') > -1;
    });

    var liveSubmitted = [];
    var rcLive = makeMockRc(function (url, form) {
      if (/PartDisplay/.test(url)) return { tmpList: mockList };
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) return mockDetails.map(function (x) { return Object.assign({}, x); });
      if (/xkBcZyZzxkYzb/.test(url)) { liveSubmitted.push(form.jxb_ids); return { flag: '1' }; }
      return [];
    });
    var appLive = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: rulesCfg },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    await appLive.scanOnce(rcLive);
    eq(dryStarLines.length, 1, 'B4-06 干跑命中唯一目标教学班');
    ok(dryStarLines[0].indexOf('李某') > -1, 'B4-06 干跑星标落在李某班');
    eq(liveSubmitted.length, 1, 'B4-06 实跑命中唯一目标教学班');
    eq(liveSubmitted[0], 'TOK_405_LI', 'B4-06 干跑与实跑模拟选中的候选班完全一致');
  })();

  // 5) 部分完成 / 干跑 / 空目标自检循环退出无重复释放（11 全部完成停机分支暂停等待确认）
  await (async function () {
    var detailCounts = { ID_400201: 0, ID_400202: 0 };
    var submitCounts = { '400201': 0, '400202': 0 };
    var rcPart = makeMockRc(function (url, form) {
      if (/PartDisplay/.test(url)) {
        return {
          tmpList: [
            { kch: '400201', kch_id: 'ID_400201', kcmc: '课甲', jxb_id: 'JP1', jxbmc: '课甲-01' },
            { kch: '400202', kch_id: 'ID_400202', kcmc: '课乙', jxb_id: 'JP2', jxbmc: '课乙-01' }
          ]
        };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        detailCounts[form.kch_id] = (detailCounts[form.kch_id] || 0) + 1;
        if (form.kch_id === 'ID_400201') {
          return [{ jxb_id: 'JP1', jxbmc: '课甲-01', jsxx: '01/甲师/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'TOK_P1' }];
        }
        return [{ jxb_id: 'JP2', jxbmc: '课乙-01', jsxx: '02/乙师/教授', jxbrl: '50', yxzrs: '50', do_jxb_id: 'TOK_P2' }];
      }
      if (/xkBcZyZzxkYzb/.test(url)) {
        submitCounts['400201']++;
        return { flag: '1' };
      }
      return [];
    });
    var appPart = grab.createGrabber({
      cfg: {
        base: 'https://jwgl.example.edu.cn/jwglxt',
        dryRun: false,
        targets: [{ kch: '400201' }, { kch: '400202' }]
      },
      clock: makeFakeClock(),
      templates: makeMockTemplates(),
      maxRounds: 2
    });
    await appPart.runLoop(rcPart);
    eq(detailCounts.ID_400201, 1, 'B4-11 部分完成：已完成课甲第2轮不再重复查详情');
    eq(submitCounts['400201'], 1, 'B4-11 部分完成：已完成课甲只提交一次');
    eq(detailCounts.ID_400202, 2, 'B4-11 部分完成：未完成课乙继续监控');
    var partNotifies = appPart.logger.notifications.filter(function (n) { return n.title === '抢课成功'; }).length;
    eq(partNotifies, 1, 'B4-11 部分完成：已完成课程提醒只发一次');
    eq(rcPart.getDisposeCount(), 1, 'B4-11 循环退出释放一次请求上下文');
    await appPart.disposeRc(rcPart);
    eq(rcPart.getDisposeCount(), 1, 'B4-11 退出后重复清理不重复释放资源');
  })();

  console.log('--- batch3-confirm: 08B & 09B ---');
  // 1) 问题08-B：旧版单对象混填多个定位字段拒绝启动并提示拆分为独立数组规则；单字段旧对象与新数组多条件继续可用
  (function () {
    var mixedLegacyCases = [
      { kch: '100101', kw: '示例物理' },
      { kch: '100101', jxb: '00000000000000000000000000000001' },
      { kw: '示例物理', jxb: '00000000000000000000000000000001' },
      { kch: '100101', jxbmc: '示例物理-01' }
    ];
    mixedLegacyCases.forEach(function (tObj, idx) {
      var errMsg = '';
      try {
        grab.validateConfig({ base: 'https://jwgl.example.edu.cn/jwglxt', targets: tObj });
      } catch (e) {
        errMsg = e && e.message ? e.message : String(e);
      }
      ok(errMsg.length > 0, 'B3-08B 混填旧对象用例#' + (idx + 1) + ' 启动前报错拒绝');
      ok(errMsg.indexOf('数组规则') > -1 && errMsg.indexOf('拆分') > -1,
        'B3-08B 混填旧对象用例#' + (idx + 1) + ' 提示拆分为独立数组规则');
    });

    // 单字段旧对象继续兼容（可附带 teacher/cls/njdm_id 等过滤字段）
    var appLegacySingle = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', targets: { kw: '示例物理', teacher: '李某', njdm_id: '2025' } },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    eq(appLegacySingle.state.rules.length, 1, 'B3-08B 单字段旧对象继续兼容启动');

    // 新数组多条件 AND 正常启动
    var appArrayMulti = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', targets: [{ kch: '100101', kw: '示例物理', teacher: '李某', cls: '02' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    eq(appArrayMulti.state.rules.length, 1, 'B3-08B 新数组多条件正常启动');
  })();

  // 2) 问题09-B：开启余量检查时，余量未知保留继续尝试并明确提示无法确认最低余量；已知不足仍拦截
  await (async function () {
    var submittedCreds = [];
    var rc09 = makeMockRc(function (url, form) {
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '300901', kch_id: 'ID_300901', kcmc: '余量未知测试课', jxb_id: 'J901', jxbmc: '余量未知测试课-01' }] };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        return [
          { jxb_id: 'J901', jxbmc: '余量未知测试课-01', jsxx: '01/张某/教授', jxbrl: '50', yxzrs: '49', do_jxb_id: 'TOK_LOW_SEAT_09' },
          { jxb_id: 'J902', jxbmc: '余量未知测试课-02', jsxx: '02/李某/教授', jxbrl: '', yxzrs: '', do_jxb_id: 'TOK_UNKNOWN_SEAT_09' }
        ];
      }
      if (/xkBcZyZzxkYzb/.test(url)) {
        submittedCreds.push(form.jxb_ids);
        return { flag: '1' };
      }
      return [];
    });
    var app09 = grab.createGrabber({
      cfg: {
        base: 'https://jwgl.example.edu.cn/jwglxt',
        dryRun: false,
        checkSeat: true,
        minSeat: 2,
        targets: [{ kch: '300901', teacher: '张某,李某' }]
      },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    await app09.scanOnce(rc09);
    eq(submittedCreds.length, 1, 'B3-09B 已知余量不足跳过、余量未知继续尝试提交');
    eq(submittedCreds[0], 'TOK_UNKNOWN_SEAT_09', 'B3-09B 跳过已知不足的第1班，仅提交余量未知的第2班');
    var logs09 = app09.logger.lines.map(function (l) { return l.msg; }).join('\n');
    ok(logs09.indexOf('无法确认最低余量') > -1, 'B3-09B 余量未知继续尝试前明确提示无法确认最低余量');
    ok(logs09.indexOf('TOK_UNKNOWN_SEAT_09') === -1 && logs09.indexOf('TOK_LOW_SEAT_09') === -1,
      'B3-09B 告警日志绝不输出凭据值');
  })();

  console.log('--- batch4-confirm: 11B continuous & clean manual stop ---');
  // 1) 11-B：全部完成后保留持续监控，已完成课程不重复处理，完成提醒只发一次
  await (async function () {
    var queryRounds = 0;
    var detailCalls = 0;
    var submitCalls = 0;
    var choosedCalls = 0;
    var rcAllDone = makeMockRc(function (url, form) {
      if (/PartDisplay/.test(url)) {
        queryRounds++;
        return {
          tmpList: [
            { kch: '401101', kch_id: 'ID_401101', kcmc: '目标一', jxb_id: 'J11A', jxbmc: '目标一-01' },
            { kch: '401102', kch_id: 'ID_401102', kcmc: '目标二', jxb_id: 'J11B', jxbmc: '目标二-01' }
          ]
        };
      }
      if (/ChoosedDisplay/.test(url)) { choosedCalls++; return []; }
      if (/JxbWithKch/.test(url)) {
        detailCalls++;
        return [{ jxb_id: form.kch_id === 'ID_401101' ? 'J11A' : 'J11B', jxbmc: '测试-01', jsxx: '01/周某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'TOK_' + form.kch_id }];
      }
      if (/xkBcZyZzxkYzb/.test(url)) { submitCalls++; return { flag: '1' }; }
      return [];
    });
    var appAllDone = grab.createGrabber({
      cfg: {
        base: 'https://jwgl.example.edu.cn/jwglxt',
        dryRun: false,
        targets: [{ kch: '401101' }, { kch: '401102' }]
      },
      clock: makeFakeClock(),
      templates: makeMockTemplates(),
      maxRounds: 3
    });
    await appAllDone.runLoop(rcAllDone);
    eq(queryRounds, 3, 'B4-11B 全部完成后不自动退出，继续执行后续轮询');
    eq(detailCalls, 2, 'B4-11B 后续轮次对已完成课程不再查详情');
    eq(submitCalls, 2, 'B4-11B 后续轮次对已完成课程不再提交');
    eq(choosedCalls, 1, 'B4-11B 后续轮次不再重复查已选表');
    var hitLogCount = appAllDone.logger.lines.filter(function (l) { return l.msg.indexOf('[命中课程]') > -1; }).length;
    eq(hitLogCount, 2, 'B4-11B 已完成课程后续轮次不再重复触发命中日志');
    var okNotifiesAll = appAllDone.logger.notifications.filter(function (n) { return n.title === '抢课成功'; }).length;
    eq(okNotifiesAll, 2, 'B4-11B 每门已完成课程的成功提醒仅发一次');
    var doneRemindLogs = appAllDone.logger.lines.filter(function (l) { return l.msg.indexOf('[完成提醒]') > -1; }).length;
    eq(doneRemindLogs, 1, 'B4-11B 全部完成持续监控提醒仅输出一次');
    eq(rcAllDone.getDisposeCount(), 1, 'B4-11B 退出时仅释放一次请求上下文');
  })();

  // 2) 11-B：真实计时器下手动 stop() 覆盖全部完成、部分完成、干跑及空目标自检，无残留计时器、无重复释放
  await (async function () {
    async function testManualStop(caseName, opts) {
      var roundsSeen = 0;
      var app;
      var rc = makeMockRc(function (url, form) {
        if (/PartDisplay/.test(url)) {
          roundsSeen++;
          if (opts.stopAfterRound && roundsSeen >= opts.stopAfterRound) {
            setTimeout(function () { if (typeof app.stop === 'function') app.stop(); }, 5);
          }
          return { tmpList: opts.list };
        }
        if (/ChoosedDisplay/.test(url)) return [];
        if (/JxbWithKch/.test(url)) {
          var isFull = opts.fullKchId && form.kch_id === opts.fullKchId;
          return [{ jxb_id: 'JM', jxbmc: '班-01', jsxx: '01/孙某/教授', jxbrl: '50', yxzrs: isFull ? '50' : '10', do_jxb_id: 'TOK_M' }];
        }
        if (/xkBcZyZzxkYzb/.test(url)) return { flag: '1' };
        return [];
      });
      app = grab.createGrabber({
        cfg: {
          base: 'https://jwgl.example.edu.cn/jwglxt',
          dryRun: opts.dryRun,
          intervalSec: 60,
          targets: opts.targets
        },
        templates: makeMockTemplates()
      });
      ok(typeof app.stop === 'function' && typeof app.getActiveTimerCount === 'function',
        'B4-11B ' + caseName + ' 暴露 stop 与 getActiveTimerCount');
      if (typeof app.stop !== 'function') return;
      await app.runLoop(rc);
      eq(app.getActiveTimerCount(), 0, 'B4-11B ' + caseName + ' 退出后无残留计时器');
      eq(rc.getDisposeCount(), 1, 'B4-11B ' + caseName + ' 退出时释放一次请求上下文');
      app.stop();
      await app.disposeRc(rc);
      eq(rc.getDisposeCount(), 1, 'B4-11B ' + caseName + ' 重复停机/清理不重复释放资源');
    }

    await testManualStop('全部完成手动停止', {
      dryRun: false,
      targets: [{ kch: '401201' }],
      list: [{ kch: '401201', kch_id: 'ID_401201', kcmc: '全完课', jxb_id: 'JM', jxbmc: '全完课-01' }],
      stopAfterRound: 1
    });
    await testManualStop('部分完成手动停止', {
      dryRun: false,
      targets: [{ kch: '401202' }, { kch: '401203' }],
      list: [
        { kch: '401202', kch_id: 'ID_401202', kcmc: '已完课', jxb_id: 'JM', jxbmc: '已完课-01' },
        { kch: '401203', kch_id: 'ID_401203', kcmc: '待抢课', jxb_id: 'JM2', jxbmc: '待抢课-01' }
      ],
      fullKchId: 'ID_401203',
      stopAfterRound: 1
    });
    await testManualStop('干跑模式手动停止', {
      dryRun: true,
      targets: [{ kch: '401204' }],
      list: [{ kch: '401204', kch_id: 'ID_401204', kcmc: '干跑课', jxb_id: 'JM', jxbmc: '干跑课-01' }],
      stopAfterRound: 1
    });
    await testManualStop('空目标自检自动退出', {
      dryRun: true,
      targets: [],
      list: [{ kch: '401205', kch_id: 'ID_401205', kcmc: '自检课', jxb_id: 'JM', jxbmc: '自检课-01' }],
      stopAfterRound: 0
    });
  })();

  console.log('--- v2-batch1: armed-gate / fresh-cred / session-relogin ---');
  // 1) 问题15 + 决策1-A：只读提交武装状态 & dryRun=true 零选退课
  await (async function () {
    var appDef = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', targets: [{ kch: '510101' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    eq(typeof appDef.isSubmitArmed, 'function', 'V2-B1-15 暴露 isSubmitArmed 只读判断函数');
    eq(appDef.isSubmitArmed(), false, 'V2-B1-15 缺省 dryRun=true 时未武装提交');
    eq(appDef.state.submitArmed, false, 'V2-B1-15 state.submitArmed 缺省为 false');
    var writeBlocked = false;
    try { appDef.state.submitArmed = true; } catch (e) { writeBlocked = true; }
    ok(writeBlocked || appDef.state.submitArmed === false, 'V2-B1-15 state.submitArmed 为只读属性不可篡改');
    eq(appDef.isSubmitArmed(), false, 'V2-B1-15 篡改尝试后 isSubmitArmed 仍为 false');

    var appArmed = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ kch: '510101' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    eq(appArmed.isSubmitArmed(), true, 'V2-B1-15 明确 dryRun=false 且未停止时已武装');
    eq(appArmed.state.submitArmed, true, 'V2-B1-15 state.submitArmed 反映武装状态');
    appArmed.stop();
    eq(appArmed.isSubmitArmed(), false, 'V2-B1-15 stop() 后武装状态立即变为 false');

    // dryRun=true（即便 autoDropOnConflict=true）选课与退课调用次数恒为0
    var drySubmitCalls = 0;
    var dryDropCalls = 0;
    var rcDry = makeMockRc(function (url) {
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '510102', kch_id: 'ID_510102', kcmc: '武装干跑课', jxb_id: 'J5102', jxbmc: '武装干跑课-01' }] };
      }
      if (/JxbWithKch/.test(url)) {
        return [{ jxb_id: 'J5102', do_jxb_id: 'CRED_5102', jsxx: '01/张某/教授', jxbrl: '50', yxzrs: '10', sksj: '星期一第1-2节{1-16周}' }];
      }
      if (/xkBcZyZzxkYzb/.test(url)) { drySubmitCalls++; return { flag: '1' }; }
      if (/tuikBc/.test(url)) { dryDropCalls++; return '1'; }
      return [];
    });
    var appDryGuard = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: true, autoDropOnConflict: true, targets: [{ kch: '510102' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    await appDryGuard.scanOnce(rcDry);
    var directSubmitBlocked = false;
    try {
      await appDryGuard.submitSelect(rcDry, { kch: '510102', kcmc: '武装干跑课' }, { do_jxb_id: 'CRED_5102' });
    } catch (e) {
      directSubmitBlocked = true;
    }
    ok(directSubmitBlocked, 'V2-B1-15 dryRun=true 直接调用 submitSelect 被拦截');
    eq(drySubmitCalls, 0, 'V2-B1-15 dryRun=true 选课调用次数为0');
    eq(dryDropCalls, 0, 'V2-B1-15 dryRun=true 退课调用次数为0');
  })();

  // 2) 问题17：模板脱敏剥离旧凭据 + 拒绝跨轮旧凭据 + 提交前状态二次重验
  await (async function () {
    var staleTpl = makeMockTemplates();
    staleTpl.submit = { jxb_ids: 'STALE_TPL_CRED_1', do_jxb_id: 'STALE_TPL_CRED_2', rwlx: '2', xklc: '1' };
    var staleSubmitCalls = 0;
    var rcNoCred = makeMockRc(function (url) {
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '510201', kch_id: 'ID_510201', kcmc: '防盲交课', jxb_id: 'J5201', jxbmc: '防盲交课-01' }] };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        return [{ jxb_id: 'J5201', do_jxb_id: '', jsxx: '01/李某/教授', jxbrl: '50', yxzrs: '10' }];
      }
      if (/xkBcZyZzxkYzb/.test(url)) { staleSubmitCalls++; return { flag: '1' }; }
      return [];
    });
    var appStale = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ kch: '510201' }] },
      clock: makeFakeClock(),
      templates: staleTpl
    });
    ok(!appStale.templates.submit || (!appStale.templates.submit.jxb_ids && !appStale.templates.submit.do_jxb_id),
      'V2-B1-17 初始化时自动剥离模板中的 jxb_ids / do_jxb_id');
    await appStale.scanOnce(rcNoCred);
    eq(staleSubmitCalls, 0, 'V2-B1-17 详情缺凭据时严禁使用旧模板凭据盲目提交');

    // 跨轮旧详情对象拒绝提交 + 提交前状态二次重验(claim/manualHold/cooldown)
    var crossRoundSubmitCalls = 0;
    var capturedOldDetail = { jxb_id: 'J5202', do_jxb_id: 'OLD_ROUND_CRED', jsxx: '01/王某/教授', jxbrl: '50', yxzrs: '10' };
    var rcCross = makeMockRc(function (url) {
      if (/xkBcZyZzxkYzb/.test(url)) { crossRoundSubmitCalls++; return { flag: '1' }; }
      return [];
    });
    var appCross = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ kch: '510202' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    var rejectedStale = false;
    try {
      await appCross.submitSelect(rcCross, { kch: '510202', kch_id: 'ID_510202', kcmc: '跨轮测试课' }, capturedOldDetail);
    } catch (e) {
      rejectedStale = /当前轮次/.test(e.message);
    }
    ok(rejectedStale, 'V2-B1-17 拒绝非当轮详情响应获取的跨轮旧凭据');
    eq(crossRoundSubmitCalls, 0, 'V2-B1-17 跨轮凭据被拒后不发送提交请求');

    // 提交前重验 claim / manualHold / cooldown
    var preCheckSubmits = 0;
    var clockPre = makeFakeClock();
    var rcPre = makeMockRc(function (url) {
      if (/xkBcZyZzxkYzb/.test(url)) { preCheckSubmits++; return { flag: '1' }; }
      return [];
    });
    var appPre = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ kch: '510203' }] },
      clock: clockPre,
      templates: makeMockTemplates()
    });
    var dummyCourse = { kch: '510203', kch_id: 'ID_510203', kcmc: '重验课' };
    var dummyDetail = { jxb_id: 'J5203', do_jxb_id: 'CRED_5203' };
    appPre.state.claim['510203'] = true;
    var blockedClaim = false;
    try { await appPre.submitSelect(rcPre, dummyCourse, dummyDetail); } catch (e) { blockedClaim = true; }
    ok(blockedClaim, 'V2-B1-17 已完成(claim)目标提交前二次重验拦截');

    appPre.state.claim['510203'] = false;
    appPre.state.manualHold['510203'] = true;
    var blockedHold = false;
    try { await appPre.submitSelect(rcPre, dummyCourse, dummyDetail); } catch (e) { blockedHold = true; }
    ok(blockedHold, 'V2-B1-17 人工核对(manualHold)目标提交前二次重验拦截');

    appPre.state.manualHold['510203'] = false;
    appPre.state.cooldown['510203'] = clockPre.now() + 30000;
    var blockedCd = false;
    try { await appPre.submitSelect(rcPre, dummyCourse, dummyDetail); } catch (e) { blockedCd = true; }
    ok(blockedCd, 'V2-B1-17 课程冷却中(cooldown)目标提交前二次重验拦截');
    eq(preCheckSubmits, 0, 'V2-B1-17 状态重验拦截时总提交次数为0');
  })();

  // 3) 问题16 + 决策5-A：app.main() 会话失效自动重登恢复（保留 claim 与 manualHold）及重登失败退出码 2
  await (async function () {
    var reloginCalls = [];
    var submitByCourse = { '510301': 0, '510302': 0, '510303': 0 };
    var dropCount = 0;

    var rc1 = makeMockRc(function (url, form) {
      if (/PartDisplay/.test(url)) {
        return {
          tmpList: [
            { kch: '510301', kch_id: 'ID_510301', kcmc: '已成功课甲', jxb_id: 'JA', jxbmc: '甲-01' },
            { kch: '510302', kch_id: 'ID_510302', kcmc: '核对暂停课乙', jxb_id: 'JB', jxbmc: '乙-01' },
            { kch: '510303', kch_id: 'ID_510303', kcmc: '重登后选课丙', jxb_id: 'JC', jxbmc: '丙-01' }
          ]
        };
      }
      if (/ChoosedDisplay/.test(url)) {
        return [{ kch: '599901', kch_id: 'ID_599901', kcmc: '原通识选修', kklxdm: '10', rwlx: '2', do_jxb_id: 'DROP_599', sksj: '星期二第3-4节{1-16周}' }];
      }
      if (/JxbWithKch/.test(url)) {
        if (form.kch_id === 'ID_510301') return [{ jxb_id: 'JA', jxbmc: '甲-01', jsxx: '01/张某/教授', jxbrl: '50', yxzrs: '10', sksj: '星期一第1-2节{1-16周}', do_jxb_id: 'CRED_A_RC1' }];
        if (form.kch_id === 'ID_510302') return [{ jxb_id: 'JB', jxbmc: '乙-01', jsxx: '02/李某/教授', jxbrl: '50', yxzrs: '10', sksj: '星期二第3-4节{1-16周}', do_jxb_id: 'CRED_B_RC1' }];
        if (form.kch_id === 'ID_510303') {
          return { status: 200, text: '<html><body><input id="yhm">用户登录</body></html>' };
        }
      }
      if (/tuikBc/.test(url)) { dropCount++; return '1'; }
      if (/xkBcZyZzxkYzb/.test(url)) {
        if (form.kch_id === 'ID_510301') { submitByCourse['510301']++; return { flag: '1' }; }
        if (form.kch_id === 'ID_510302') {
          submitByCourse['510302']++;
          if (submitByCourse['510302'] === 1) return { flag: '2', msg: '上课时间冲突' };
          return { flag: '-1', msg: '教学班已满' };
        }
      }
      return [];
    });

    var rc2 = makeMockRc(function (url, form) {
      if (/PartDisplay/.test(url)) {
        return {
          tmpList: [
            { kch: '510301', kch_id: 'ID_510301', kcmc: '已成功课甲', jxb_id: 'JA', jxbmc: '甲-01' },
            { kch: '510302', kch_id: 'ID_510302', kcmc: '核对暂停课乙', jxb_id: 'JB', jxbmc: '乙-01' },
            { kch: '510303', kch_id: 'ID_510303', kcmc: '重登后选课丙', jxb_id: 'JC', jxbmc: '丙-01' }
          ]
        };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        if (form.kch_id === 'ID_510303') return [{ jxb_id: 'JC', jxbmc: '丙-01', jsxx: '03/王某/教授', jxbrl: '50', yxzrs: '10', sksj: '星期四第1-2节{1-16周}', do_jxb_id: 'CRED_C_RC2' }];
        return [];
      }
      if (/xkBcZyZzxkYzb/.test(url)) {
        if (form.kch_id === 'ID_510303') { submitByCourse['510303']++; return { flag: '1' }; }
        if (form.kch_id === 'ID_510301') { submitByCourse['510301']++; return { flag: '1' }; }
        if (form.kch_id === 'ID_510302') { submitByCourse['510302']++; return { flag: '1' }; }
      }
      return [];
    });

    var appRecover = grab.createGrabber({
      cfg: {
        base: 'https://jwgl.example.edu.cn/jwglxt',
        dryRun: false,
        autoDropOnConflict: true,
        targets: [{ kch: '510301' }, { kch: '510302' }, { kch: '510303' }]
      },
      clock: makeFakeClock(),
      templates: makeMockTemplates(),
      maxRounds: 2,
      ensureLogin: async function (opts) {
        reloginCalls.push(opts || {});
        if (opts && opts.forceLogin) return rc2;
        return rc1;
      }
    });
    await appRecover.main();
    eq(reloginCalls.length, 2, 'V2-B1-16 会话失效触发一次自动重登(初始+重登共2次)');
    eq(!!reloginCalls[1].forceLogin, true, 'V2-B1-16 自动重登传入 forceLogin=true');
    eq(rc1.getDisposeCount(), 1, 'V2-B1-16 失效会话 rc1 在重登前已释放');
    eq(rc2.getDisposeCount(), 1, 'V2-B1-16 新会话 rc2 在结束时已释放');
    eq(submitByCourse['510301'], 1, 'V2-B1-16 重登后保留已成功课甲 claim 不再重复提交');
    eq(dropCount, 1, 'V2-B1-16 重登后保留课乙 manualHold 绝不再退课');
    eq(submitByCourse['510302'], 2, 'V2-B1-16 重登后保留课乙 manualHold 绝不再重试提交');
    eq(submitByCourse['510303'], 1, 'V2-B1-16 重登后课丙以当轮新凭据提交成功');
    eq(!!appRecover.state.claim['510301'], true, 'V2-B1-16 课甲保持完成状态');
    eq(!!appRecover.state.manualHold['510302'], true, 'V2-B1-16 课乙保持人工核对暂停状态');
    eq(!!appRecover.state.claim['510303'], true, 'V2-B1-16 课丙重登后完成');
    eq(appRecover.state.querying, false, 'V2-B1-16 结束后 querying 锁已释放');
    eq(appRecover.state.exitCode, 0, 'V2-B1-16 重登恢复成功后退出码为0');

    // 重登失败兜底退出码 2
    var rcFail1 = makeMockRc(function () {
      return { status: 200, text: '<html><body><input id="yhm">用户登录</body></html>' };
    });
    var appReloginFail = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ kch: '510304' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates(),
      maxRounds: 2,
      ensureLogin: async function (opts) {
        if (opts && opts.forceLogin) throw new Error('模拟人工登录超时');
        return rcFail1;
      }
    });
    await appReloginFail.main();
    eq(rcFail1.getDisposeCount(), 1, 'V2-B1-16 重登失败时原失效上下文已释放');
    eq(appReloginFail.state.exitCode, 2, 'V2-B1-16 重登失败后退出码为2');
  })();

  console.log('--- v2-batch2: discovery / multi-tab / tab-cooldown / cache-fallback ---');
  // 1) 问题18：自动发现层统一结构、严格脱敏及 DOM/HTML/请求解析候选页签
  (function () {
    var discoveryMod = require('./discovery');
    var clockD = makeFakeClock(1700000100000);
    var disc = discoveryMod.createDiscovery({ now: clockD.now });

    var sampleIndexHtml =
      '<html><body>' +
      '<input type="hidden" id="iskxk" value="1" />' +
      '<input type="hidden" id="xkxnm" value="2026" />' +
      '<input type="hidden" id="xkxqm" value="3" />' +
      '<input type="hidden" id="jg_id_1" value="01" />' +
      '<input type="hidden" id="zyh_id" value="1204" />' +
      '<input type="hidden" id="njdm_id" value="2025" />' +
      '<input type="hidden" id="bh_id" value="B202501" />' +
      '<input type="hidden" id="csrftoken" value="SECRET_CSRF_TOKEN_999" />' +
      '<ul id="nav_tab">' +
      '  <li><a onclick="queryCourse(this,\'01\',\'XKZ_MAIN_01\',\'2025\',\'1204\',\'1\')">主修课程</a></li>' +
      '  <li><a onclick="queryCourse(this,\'10\',\'XKZ_GEN_10\',\'2025\',\'1204\',\'2\')">通识选修</a></li>' +
      '</ul>' +
      '</body></html>';

    var parsedHtmlTabs = params.parseTabsFromHtml(sampleIndexHtml);
    eq(parsedHtmlTabs.length, 2, 'V2-B2-18 parseTabsFromHtml 解析出2个候选页签');
    eq(parsedHtmlTabs[0].kklxdm, '01', 'V2-B2-18 页签1类别=01');
    eq(parsedHtmlTabs[1].kklxdm, '10', 'V2-B2-18 页签2类别=10');

    var htmlRes = disc.ingestIndexHtml(sampleIndexHtml);
    eq(htmlRes.ok, true, 'V2-B2-18 ingestIndexHtml 识别有效选课页参数');
    eq(htmlRes.tabCount, 2, 'V2-B2-18 ingestIndexHtml 采集2个页签');

    // 注入含敏感字段的请求与页签隐藏参数
    disc.observeRequest('part', {
      kklxdm: '05',
      xkkz_id: 'XKZ_PE_05',
      njdm_id: '2025',
      zyh_id: '1204',
      cookie: 'JSESSIONID=SECRET_SESS_1; route=SECRET_ROUTE_1',
      token: 'SECRET_BEARER_TOKEN',
      do_jxb_id: 'SECRET_DO_JXB_1',
      jxb_ids: 'SECRET_JXB_IDS_1',
      rwlx: '2'
    });
    disc.observeRequest('submit', {
      kklxdm: '01',
      rwlx: '1',
      do_jxb_id: 'SECRET_SUBMIT_DO',
      jxb_ids: 'SECRET_SUBMIT_JXB',
      password: 'SECRET_PWD_123'
    });
    disc.setTabParams(parsedHtmlTabs[0], { rwlx: '1', xklc: '1', rlzlkz: '1', csrftoken: 'SECRET_TAB_CSRF' });

    var snap = disc.getSnapshot();
    ok(Array.isArray(snap.tabs) && snap.tabs.length === 3, 'V2-B2-18 自动发现合并DOM/HTML与请求共3个页签');
    ok(snap.pageParams && snap.pageParams.xkxnm === '2026', 'V2-B2-18 快照包含 pageParams');
    ok(snap.ctx && snap.ctx.xkxnm === '2026' && snap.ctx.jg_id === '01', 'V2-B2-18 快照从 pageParams 自动派生 ctx');
    ok(snap.query && snap.submit && snap.tabParamsByKey, 'V2-B2-18 快照统一返回 tabs/pageParams/ctx/query/submit/tabParamsByKey');
    ok(snap.tabs[0].name === '主修课程' && snap.tabs[0].kklxdm === '01' &&
       snap.tabs[0].controlParams && snap.tabs[0].controlParams.xkkz_id === 'XKZ_MAIN_01' &&
       snap.tabs[0].capturedAt === 1700000100000,
       'V2-B2-18 每个页签保存名称、类别标识、选课控制参数和来源时间');

    var snapJson = JSON.stringify(snap);
    ok(snapJson.indexOf('SECRET_CSRF_TOKEN_999') === -1 &&
       snapJson.indexOf('SECRET_SESS_1') === -1 &&
       snapJson.indexOf('SECRET_ROUTE_1') === -1 &&
       snapJson.indexOf('SECRET_BEARER_TOKEN') === -1 &&
       snapJson.indexOf('SECRET_DO_JXB_1') === -1 &&
       snapJson.indexOf('SECRET_JXB_IDS_1') === -1 &&
       snapJson.indexOf('SECRET_SUBMIT_DO') === -1 &&
       snapJson.indexOf('SECRET_SUBMIT_JXB') === -1 &&
       snapJson.indexOf('SECRET_PWD_123') === -1 &&
       snapJson.indexOf('SECRET_TAB_CSRF') === -1,
       'V2-B2-18 自动发现快照严格脱敏，不含 Cookie/Token/密码/提交凭据明文');
  })();

  // 2) 问题19 + 决策2-A：验证缺省遍历、默认切页间隔和 kklxdm 覆盖。
  await (async function () {
    var switchedTabs = [];
    var queriedKklx = [];
    var clockMulti = makeFakeClock(1700000200000);
    var rcMulti = makeMockRc(function (url, form) {
      if (/ZzxkYzbDisplay\.html/.test(url)) {
        switchedTabs.push({ kklxdm: form.kklxdm, xkkz_id: form.xkkz_id, at: clockMulti.now() });
        var rwlx = form.kklxdm === '01' ? '1' : '2';
        return { status: 200, text: '<input type="hidden" id="rwlx" value="' + rwlx + '"/><input type="hidden" id="xklc" value="1"/>' };
      }
      if (/PartDisplay/.test(url)) {
        queriedKklx.push(form.kklxdm);
        return { tmpList: [] };
      }
      return [];
    });
    var multiTpl = {
      pageParams: { xkxnm: '2026', xkxqm: '3', jg_id_1: '01', zyh_id: '1204', njdm_id: '2025', bh_id: 'B01', xszxzt: '1' },
      tabs: [
        { name: '主修', kklxdm: '01', xkkz_id: 'XKZ_01', njdm_id: '2025', zyh_id: '1204', xkkz_xh: '1', key: '01|XKZ_01|2025|1204' },
        { name: '通识', kklxdm: '10', xkkz_id: 'XKZ_10', njdm_id: '2025', zyh_id: '1204', xkkz_xh: '2', key: '10|XKZ_10|2025|1204' }
      ]
    };
    var appAllTabs = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: true, targets: [{ kch: '520101' }] },
      clock: clockMulti,
      templates: multiTpl
    });
    await appAllTabs.scanOnce(rcMulti);
    eq(queriedKklx.join(','), '01,10', 'V2-B2-19 缺省 kklxdm 自动遍历全部候选页签(01,10)');
    eq(switchedTabs.length, 2, 'V2-B2-19 两个页签均完成服务端切换');
    eq(switchedTabs[1].at - switchedTabs[0].at, 700, 'V2-B2-19 默认切页间隔为 700 毫秒');

    // 显式 kklxdm 可选覆盖仅扫描指定页签
    var overrideQueried = [];
    var rcOverride = makeMockRc(function (url, form) {
      if (/ZzxkYzbDisplay\.html/.test(url)) {
        return { status: 200, text: '<input type="hidden" id="rwlx" value="2"/><input type="hidden" id="xklc" value="1"/>' };
      }
      if (/PartDisplay/.test(url)) {
        overrideQueried.push(form.kklxdm);
        return { tmpList: [] };
      }
      return [];
    });
    var appOverride = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: true, kklxdm: '10', targets: [{ kch: '520101' }] },
      clock: makeFakeClock(),
      templates: multiTpl
    });
    await appOverride.scanOnce(rcOverride);
    eq(overrideQueried.join(','), '10', 'V2-B2-19 显式配置 kklxdm 时作为可选覆盖项仅扫描指定页签');
  })();

  // 3) 问题19：单页签切换/查询失败只冷却该页签，不阻塞其他页签
  await (async function () {
    var tab01Fail = true;
    var queriedSeq = [];
    var clockIso = makeFakeClock(1700000300000);
    var rcIso = makeMockRc(function (url, form) {
      if (/ZzxkYzbDisplay\.html/.test(url)) {
        if (form.kklxdm === '01' && tab01Fail) {
          return { status: 500, text: 'tab 01 temporary error' };
        }
        return { status: 200, text: '<input type="hidden" id="rwlx" value="2"/><input type="hidden" id="xklc" value="1"/>' };
      }
      if (/PartDisplay/.test(url)) {
        queriedSeq.push(form.kklxdm);
        return { tmpList: [] };
      }
      return [];
    });
    var isoTpl = {
      pageParams: { xkxnm: '2026', xkxqm: '3', jg_id_1: '01', zyh_id: '1204', njdm_id: '2025', bh_id: 'B01', xszxzt: '1' },
      tabs: [
        { name: '主修', kklxdm: '01', xkkz_id: 'XKZ_ISO_01', njdm_id: '2025', zyh_id: '1204', xkkz_xh: '1', key: '01|XKZ_ISO_01|2025|1204' },
        { name: '通识', kklxdm: '10', xkkz_id: 'XKZ_ISO_10', njdm_id: '2025', zyh_id: '1204', xkkz_xh: '2', key: '10|XKZ_ISO_10|2025|1204' }
      ]
    };
    var appIso = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: true, targets: [{ kch: '520201' }] },
      clock: clockIso,
      templates: isoTpl
    });
    await appIso.scanOnce(rcIso);
    eq(queriedSeq.join(','), '10', 'V2-B2-19 页签01切换失败不阻塞同轮查询页签10');
    ok(appIso.state.tabCooldown['01|XKZ_ISO_01|2025|1204'] > clockIso.now(), 'V2-B2-19 失败页签01进入独立页签冷却');

    // 冷却期内第2轮：跳过页签01，继续查页签10
    clockIso.advance(3000);
    tab01Fail = false;
    await appIso.scanOnce(rcIso);
    eq(queriedSeq.join(','), '10,10', 'V2-B2-19 冷却期内跳过故障页签01并继续查页签10');

    // 冷却到期后第3轮：页签01自动恢复查询
    clockIso.advance(20000);
    await appIso.scanOnce(rcIso);
    eq(queriedSeq.join(','), '10,10,01,10', 'V2-B2-19 冷却到期后页签01自动恢复扫描');
  })();

  // 4) 问题20：模板缓存过期探测失败自动回退重新发现 + 无页签时周期刷新发现后立即查询
  await (async function () {
    var queriedWithXkkz = [];
    var indexGetCount = 0;
    var rcExpire = makeMockRc(function (url, form) {
      if (/ZzxkYzbDisplay\.html/.test(url)) {
        if (form.xkkz_id === 'EXPIRED_XKZ') {
          return { status: 500, text: 'expired tab' };
        }
        return { status: 200, text: '<input type="hidden" id="rwlx" value="1"/><input type="hidden" id="xklc" value="1"/>' };
      }
      if (/PartDisplay/.test(url)) {
        if (form.xkkz_id === 'EXPIRED_XKZ') return { flag: '0', msg: '参数过期' };
        queriedWithXkkz.push(form.xkkz_id);
        return { tmpList: [{ kch: '520301', kch_id: 'ID_520301', kcmc: '自动重采课', jxb_id: 'J5301', jxbmc: '自动重采课-01' }] };
      }
      if (/JxbWithKch/.test(url)) {
        return [{ jxb_id: 'J5301', jxbmc: '自动重采课-01', jsxx: '01/周某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'FRESH_TOK_5301' }];
      }
      return [];
    });
    rcExpire.get = async function () {
      indexGetCount++;
      var freshHtml =
        '<html><body>' +
        '<input type="hidden" id="iskxk" value="1" />' +
        '<input type="hidden" id="xkxnm" value="2026" />' +
        '<input type="hidden" id="xkxqm" value="3" />' +
        '<input type="hidden" id="jg_id_1" value="01" />' +
        '<input type="hidden" id="zyh_id" value="1204" />' +
        '<input type="hidden" id="njdm_id" value="2025" />' +
        '<input type="hidden" id="bh_id" value="B01" />' +
        '<ul id="nav_tab"><li><a onclick="queryCourse(this,\'01\',\'FRESH_XKZ_01\',\'2025\',\'1204\',\'1\')">主修</a></li></ul>' +
        '</body></html>';
      return { status: function () { return 200; }, text: async function () { return freshHtml; } };
    };
    var expiredTpl = {
      pageParams: { xkxnm: '2025', xkxqm: '3', jg_id_1: '01', zyh_id: '1204', njdm_id: '2025', bh_id: 'B01' },
      tabs: [{ name: '旧页签', kklxdm: '01', xkkz_id: 'EXPIRED_XKZ', njdm_id: '2025', zyh_id: '1204', xkkz_xh: '1', key: '01|EXPIRED_XKZ|2025|1204' }]
    };
    var appExpire = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: true, targets: [{ kch: '520301' }] },
      clock: makeFakeClock(),
      templates: expiredTpl
    });
    var hitsExpire = await appExpire.scanOnce(rcExpire);
    ok(indexGetCount >= 1, 'V2-B2-20 模板缓存失效时自动回退页面重新采集');
    eq(queriedWithXkkz.join(','), 'FRESH_XKZ_01', 'V2-B2-20 重采后立即使用最新 xkkz_id 完成查询');
    eq(hitsExpire.length, 1, 'V2-B2-20 无需删文件或改参数即命中目标课程');

    // 无页签时周期刷新，发现后立即进入查询
    var openPollCount = 0;
    var postOpenQueries = 0;
    var rcWaitOpen = makeMockRc(function (url) {
      if (/ZzxkYzbDisplay\.html/.test(url)) {
        return { status: 200, text: '<input type="hidden" id="rwlx" value="2"/><input type="hidden" id="xklc" value="1"/>' };
      }
      if (/PartDisplay/.test(url)) {
        postOpenQueries++;
        return { tmpList: [] };
      }
      return [];
    });
    rcWaitOpen.get = async function () {
      openPollCount++;
      if (openPollCount === 1) {
        return {
          status: function () { return 200; },
          text: async function () { return '<html><body><input type="hidden" id="iskxk" value="0"/><div class="nodata">当前不属于选课阶段</div></body></html>'; }
        };
      }
      return {
        status: function () { return 200; },
        text: async function () {
          return '<html><body><input type="hidden" id="iskxk" value="1"/><input type="hidden" id="xkxnm" value="2026"/><input type="hidden" id="xkxqm" value="3"/><input type="hidden" id="jg_id_1" value="01"/><ul id="nav_tab"><li><a onclick="queryCourse(this,\'10\',\'OPEN_XKZ_10\',\'2025\',\'1204\',\'1\')">通识</a></li></ul></body></html>';
        }
      };
    };
    var appWaitOpen = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: true, targets: [{ kch: '520302' }] },
      clock: makeFakeClock(),
      templates: {},
      maxRounds: 2
    });
    await appWaitOpen.runLoop(rcWaitOpen);
    eq(openPollCount, 2, 'V2-B2-20 发现不到页签时按刷新周期继续检查');
    eq(postOpenQueries, 1, 'V2-B2-20 一旦发现页签立即进入查询，不等待用户重启');
  })();

  console.log('--- v2-batch3: intent-only-rules / cross-tab-locate / priority-tie-pause / fuzzy-guard ---');
  // 1) 问题21：纯课程意图规则自动跨页签定位、绑定命中页签类别与共享单次详情
  await (async function () {
    var rCheck = match.buildRules([{ kch: '530101', teacher: '赵某', cls: '02', do_jxb_id: 'SHOULD_IGNORE_CRED' }])[0];
    ok(!rCheck.do_jxb_id && !rCheck.jxb_ids, 'V2-B3-21 目标规则仅描述课程意图，忽略外部凭据字段');

    var detailReqCount = 0;
    var submittedForms = [];
    var clockB3 = makeFakeClock(1700000400000);
    var rcB3 = makeMockRc(function (url, form) {
      if (/ZzxkYzbDisplay\.html/.test(url)) {
        var rw = form.kklxdm === '01' ? '1' : '2';
        return { status: 200, text: '<input type="hidden" id="rwlx" value="' + rw + '"/><input type="hidden" id="xklc" value="1"/>' };
      }
      if (/PartDisplay/.test(url)) {
        if (form.kklxdm === '10') {
          return { tmpList: [{ kch: '530199', kch_id: 'ID_530199', kcmc: '其他通识课', jxb_id: 'J99', jxbmc: '其他通识课-01' }] };
        }
        return { tmpList: [{ kch: '530101', kch_id: 'ID_530101', kcmc: '自动定位物理', jxb_id: 'J531A', jxbmc: '自动定位物理-01' }] };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        detailReqCount++;
        return [
          { jxb_id: 'J531A', jxbmc: '自动定位物理-01', jsxx: '01/钱某/讲师', jxbrl: '50', yxzrs: '10', sksj: '星期一第1-2节{1-16周}', jxdd: '长安校区', do_jxb_id: 'SECRET_B3_CRED_01' },
          { jxb_id: 'J531B', jxbmc: '自动定位物理-02', jsxx: '02/赵某/教授', jxbrl: '50', yxzrs: '10', sksj: '星期二第3-4节{1-16周}', jxdd: '长安校区', do_jxb_id: 'SECRET_B3_CRED_02' }
        ];
      }
      if (/xkBcZyZzxkYzb/.test(url)) {
        submittedForms.push(form);
        return { flag: '1' };
      }
      return [];
    });
    var twoTabsTpl = {
      pageParams: { xkxnm: '2026', xkxqm: '3', jg_id_1: '01', zyh_id: '1204', njdm_id: '2025', bh_id: 'B01', xszxzt: '1' },
      tabs: [
        { name: '通识选修', kklxdm: '10', xkkz_id: 'XKZ_B3_10', njdm_id: '2025', zyh_id: '1204', xkkz_xh: '1', key: '10|XKZ_B3_10|2025|1204' },
        { name: '主修课程', kklxdm: '01', xkkz_id: 'XKZ_B3_01', njdm_id: '2025', zyh_id: '1204', xkkz_xh: '2', key: '01|XKZ_B3_01|2025|1204' }
      ]
    };
    var appB3 = grab.createGrabber({
      cfg: {
        base: 'https://jwgl.example.edu.cn/jwglxt',
        dryRun: false,
        targets: [
          { kch: '530101', teacher: '不存在教师' },
          { kch: '530101', teacher: '赵某', cls: '02' }
        ]
      },
      clock: clockB3,
      templates: twoTabsTpl
    });
    await appB3.scanOnce(rcB3);
    eq(detailReqCount, 1, 'V2-B3-21 同页签同门课两条规则同轮共享单次详情请求');
    eq(submittedForms.length, 1, 'V2-B3-21 自动在第2个页签命中并提交1次');
    eq(submittedForms[0].kklxdm, '01', 'V2-B3-21 自动绑定产生精确命中的页签类别 kklxdm=01');
    eq(submittedForms[0].xkkz_id, 'XKZ_B3_01', 'V2-B3-21 自动绑定命中页签的 xkkz_id');
    eq(submittedForms[0].jxb_ids, 'SECRET_B3_CRED_02', 'V2-B3-21 精准命中02班赵某凭据');
    var logsB3 = appB3.logger.lines.map(function (l) { return l.msg; }).join('\n');
    ok(logsB3.indexOf('530101') > -1 && logsB3.indexOf('自动定位物理') > -1 && logsB3.indexOf('赵某') > -1 && logsB3.indexOf('02班') > -1 && logsB3.indexOf('01') > -1,
      'V2-B3-23 运行日志包含脱敏后的课程号、课程名、教师、班号与类别');
    ok(logsB3.indexOf('SECRET_B3_CRED_01') === -1 && logsB3.indexOf('SECRET_B3_CRED_02') === -1,
      'V2-B3-23 运行日志绝不输出提交凭据明文');
  })();

  // 2) 问题22 + 决策3-A：跨页签同目标按优先级稳定排序（唯一最高提交、成功即停；同优先级并列暂停不提交）
  await (async function () {
    var crossSubmitted = [];
    var clockCross = makeFakeClock(1700000500000);
    var rcCrossTab = makeMockRc(function (url, form) {
      if (/ZzxkYzbDisplay\.html/.test(url)) {
        return { status: 200, text: '<input type="hidden" id="rwlx" value="' + (form.kklxdm === '01' ? '1' : '2') + '"/><input type="hidden" id="xklc" value="1"/>' };
      }
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '530201', kch_id: 'ID_530201', kcmc: '跨页签共享课', jxb_id: 'JX_' + form.kklxdm, jxbmc: '跨页签共享课-01' }] };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        if (form.kklxdm === '01') {
          return [{ jxb_id: 'JX_01', jxbmc: '跨页签共享课-01', jsxx: '01/张某/教授', jxbrl: '50', yxzrs: '10', sksj: '星期一第1-2节{1-16周}', jxdd: '北校区', do_jxb_id: 'CRED_TAB01_ZHANG' }];
        }
        return [{ jxb_id: 'JX_10', jxbmc: '跨页签共享课-02', jsxx: '02/李某/教授', jxbrl: '50', yxzrs: '10', sksj: '星期二第3-4节{1-16周}', jxdd: '南校区', do_jxb_id: 'CRED_TAB10_LI' }];
      }
      if (/xkBcZyZzxkYzb/.test(url)) {
        crossSubmitted.push(form);
        return { flag: '1' };
      }
      return [];
    });
    var crossTpl = {
      pageParams: { xkxnm: '2026', xkxqm: '3', jg_id_1: '01', zyh_id: '1204', njdm_id: '2025', bh_id: 'B01', xszxzt: '1' },
      tabs: [
        { name: '主修', kklxdm: '01', xkkz_id: 'XKZ_C_01', njdm_id: '2025', zyh_id: '1204', xkkz_xh: '1', key: '01|XKZ_C_01|2025|1204' },
        { name: '通识', kklxdm: '10', xkkz_id: 'XKZ_C_10', njdm_id: '2025', zyh_id: '1204', xkkz_xh: '2', key: '10|XKZ_C_10|2025|1204' }
      ]
    };
    var appCrossPrio = grab.createGrabber({
      cfg: {
        base: 'https://jwgl.example.edu.cn/jwglxt',
        dryRun: false,
        targets: [{ kch: '530201', teacher: '李某,张某' }]
      },
      clock: clockCross,
      templates: crossTpl
    });
    await appCrossPrio.scanOnce(rcCrossTab);
    eq(crossSubmitted.length, 1, 'V2-B3-22 跨页签同目标成功后立即停止同课重复提交');
    eq(crossSubmitted[0].jxb_ids, 'CRED_TAB10_LI', 'V2-B3-22 跨页签按教师优先级优先选中李某(页签10)而非先扫描的张某(页签01)');
    eq(crossSubmitted[0].kklxdm, '10', 'V2-B3-22 跨页签优先命中正确绑定页签10');

    // 决策3-A：同一规则命中两个同优先级可用教学班无法区分 → 暂停并输出脱敏摘要，0 次提交
    var tieSubmitted = 0;
    var rcTie = makeMockRc(function (url) {
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '530202', kch_id: 'ID_530202', kcmc: '多候选并列课', jxb_id: 'JT1', jxbmc: '多候选并列课-01' }] };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        return [
          { jxb_id: 'JT1', jxbmc: '多候选并列课-01', jsxx: '01/李某/教授', jxbrl: '50', yxzrs: '10', sksj: '星期一第1-2节{1-16周}', do_jxb_id: 'SECRET_TIE_1' },
          { jxb_id: 'JT2', jxbmc: '多候选并列课-02', jsxx: '01/李某/教授', jxbrl: '50', yxzrs: '10', sksj: '星期三第3-4节{1-16周}', do_jxb_id: 'SECRET_TIE_2' }
        ];
      }
      if (/xkBcZyZzxkYzb/.test(url)) { tieSubmitted++; return { flag: '1' }; }
      return [];
    });
    var appTie = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ kch: '530202', teacher: '李某' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    await appTie.scanOnce(rcTie);
    eq(tieSubmitted, 0, 'V2-B3-22 决策3-A：同优先级多候选无法区分时禁止提交');
    var tieLogs = appTie.logger.lines.map(function (l) { return l.msg; }).join('\n');
    ok(tieLogs.indexOf('[多候选暂停]') > -1 && tieLogs.indexOf('01班') > -1 && tieLogs.indexOf('02班') > -1,
      'V2-B3-22 决策3-A：输出多候选暂停提示与候选摘要');
    ok(tieLogs.indexOf('SECRET_TIE_1') === -1 && tieLogs.indexOf('SECRET_TIE_2') === -1,
      'V2-B3-22 多候选暂停摘要不泄露提交凭据');
  })();

  // 3) 问题23 + 决策4-A：模糊关键词命中多门课或多教学班无法唯一定位 → 输出候选摘要+冷却，0 随机提交；唯一定位时允许提交
  await (async function () {
    // 场景 A：仅 kw 命中两门不同课程
    var fuzzyMultiCourseSubmits = 0;
    var rcFuzzyCourses = makeMockRc(function (url) {
      if (/PartDisplay/.test(url)) {
        return {
          tmpList: [
            { kch: '530301', kch_id: 'ID_530301', kcmc: '人工智能导论', jxb_id: 'JF1', jxbmc: '人工智能导论-01' },
            { kch: '530302', kch_id: 'ID_530302', kcmc: '数据科学导论', jxb_id: 'JF2', jxbmc: '数据科学导论-01' }
          ]
        };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        return [{ jxb_id: 'JF1', jxbmc: '导论-01', jsxx: '01/钱某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'SECRET_FUZZY_C' }];
      }
      if (/xkBcZyZzxkYzb/.test(url)) { fuzzyMultiCourseSubmits++; return { flag: '1' }; }
      return [];
    });
    var appFuzzyCourses = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ kw: '导论' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    await appFuzzyCourses.scanOnce(rcFuzzyCourses);
    eq(fuzzyMultiCourseSubmits, 0, 'V2-B3-23 决策4-A：模糊关键词命中多门课程禁止随机提交');
    var fuzzyCourseLogs = appFuzzyCourses.logger.lines.map(function (l) { return l.msg; }).join('\n');
    ok(fuzzyCourseLogs.indexOf('[模糊命中暂停]') > -1 && fuzzyCourseLogs.indexOf('人工智能导论') > -1 && fuzzyCourseLogs.indexOf('数据科学导论') > -1,
      'V2-B3-23 决策4-A：输出模糊命中多门课程候选摘要');

    // 场景 B：仅 kw 命中1门课但详情有2个教学班无法唯一定位
    var fuzzyMultiClassSubmits = 0;
    var rcFuzzyClasses = makeMockRc(function (url) {
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '530303', kch_id: 'ID_530303', kcmc: '人工智能导论', jxb_id: 'JFC1', jxbmc: '人工智能导论-01' }] };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        return [
          { jxb_id: 'JFC1', jxbmc: '人工智能导论-01', jsxx: '01/钱某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'SECRET_FUZZY_D1' },
          { jxb_id: 'JFC2', jxbmc: '人工智能导论-02', jsxx: '02/孙某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'SECRET_FUZZY_D2' }
        ];
      }
      if (/xkBcZyZzxkYzb/.test(url)) { fuzzyMultiClassSubmits++; return { flag: '1' }; }
      return [];
    });
    var appFuzzyClasses = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ kw: '人工智能导论' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    await appFuzzyClasses.scanOnce(rcFuzzyClasses);
    eq(fuzzyMultiClassSubmits, 0, 'V2-B3-23 决策4-A：模糊关键词详情无法唯一定位时禁止随机提交');
    var fuzzyClassLogs = appFuzzyClasses.logger.lines.map(function (l) { return l.msg; }).join('\n');
    ok(fuzzyClassLogs.indexOf('[模糊命中暂停]') > -1 && fuzzyClassLogs.indexOf('钱某') > -1 && fuzzyClassLogs.indexOf('孙某') > -1,
      'V2-B3-23 决策4-A：输出模糊命中候选教学班摘要');
    ok(fuzzyClassLogs.indexOf('SECRET_FUZZY_D1') === -1 && fuzzyClassLogs.indexOf('SECRET_FUZZY_D2') === -1,
      'V2-B3-23 模糊命中候选摘要不泄露提交凭据');

    // 场景 C：kw 配合 teacher + cls 在详情唯一定位1个教学班 → 允许正常提交
    var fuzzyUniqueSubmits = 0;
    var rcFuzzyOk = makeMockRc(function (url) {
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '530304', kch_id: 'ID_530304', kcmc: '人工智能导论', jxb_id: 'JFU1', jxbmc: '人工智能导论-01' }] };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        return [
          { jxb_id: 'JFU1', jxbmc: '人工智能导论-01', jsxx: '01/钱某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'TOK_FUZZY_OK_1' },
          { jxb_id: 'JFU2', jxbmc: '人工智能导论-02', jsxx: '02/孙某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'TOK_FUZZY_OK_2' }
        ];
      }
      if (/xkBcZyZzxkYzb/.test(url)) { fuzzyUniqueSubmits++; return { flag: '1' }; }
      return [];
    });
    var appFuzzyOk = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ kw: '人工智能导论', teacher: '钱某', cls: '01' }] },
      clock: makeFakeClock(),
      templates: makeMockTemplates()
    });
    await appFuzzyOk.scanOnce(rcFuzzyOk);
    eq(fuzzyUniqueSubmits, 1, 'V2-B3-23 关键词加详情条件唯一定位时正常提交成功');
    eq(!!appFuzzyOk.state.claim['530304'], true, 'V2-B3-23 唯一定位提交成功后标记完成');
  })();

  console.log('--- v2-batch4: auto-submit / serial-tab-reverify / result-codes / auto-drop-compat ---');
  // 1) 问题24：无手工模板，纯 HTML 自动发现参数直接构造并提交
  await (async function () {
    var submittedPayload = null;
    var rcAutoSub = makeMockRc(function (url, form) {
      if (/ZzxkYzbDisplay\.html/.test(url)) {
        return {
          status: 200,
          text: '<input type="hidden" id="rwlx" value="1"/><input type="hidden" id="xklc" value="2"/><input type="hidden" id="rlzlkz" value="1"/><input type="hidden" id="rlkz" value="0"/><input type="hidden" id="cdrlkz" value="0"/>'
        };
      }
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '540101', kch_id: 'ID_540101', kcmc: '自动提交课', xf: '3.0', jxb_id: 'J541', jxbmc: '自动提交课-01' }] };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        return [{ jxb_id: 'J541', jxbmc: '自动提交课-01', jsxx: '01/周某/教授', jxbrl: '60', yxzrs: '20', sksj: '星期二第1-2节{1-16周}', do_jxb_id: 'AUTO_FRESH_CRED_540101' }];
      }
      if (/xkBcZyZzxkYzb/.test(url)) {
        submittedPayload = form;
        return { flag: '1' };
      }
      return [];
    });
    rcAutoSub.get = async function () {
      var html =
        '<html><body>' +
        '<input type="hidden" id="iskxk" value="1"/>' +
        '<input type="hidden" id="xkxnm" value="2026"/>' +
        '<input type="hidden" id="xkxqm" value="3"/>' +
        '<input type="hidden" id="jg_id_1" value="01"/>' +
        '<input type="hidden" id="zyh_id" value="1204"/>' +
        '<input type="hidden" id="njdm_id" value="2025"/>' +
        '<input type="hidden" id="bh_id" value="B01"/>' +
        '<ul id="nav_tab"><li><a onclick="queryCourse(this,\'01\',\'AUTO_XKZ_01\',\'2025\',\'1204\',\'1\')">主修</a></li></ul>' +
        '</body></html>';
      return { status: function () { return 200; }, text: async function () { return html; } };
    };
    var appAutoSub = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ kch: '540101', teacher: '周某' }] },
      clock: makeFakeClock(),
      templates: {}
    });
    await appAutoSub.scanOnce(rcAutoSub);
    ok(!!submittedPayload, 'V2-B4-24 仅凭自动发现参数在 dryRun=false 下直接发送提交请求');
    eq(submittedPayload.kklxdm, '01', 'V2-B4-24 提交携带自动绑定页签 kklxdm');
    eq(submittedPayload.xkkz_id, 'AUTO_XKZ_01', 'V2-B4-24 提交携带自动发现页签 xkkz_id');
    eq(submittedPayload.rwlx, '1', 'V2-B4-24 提交携带页签隐藏域 rwlx');
    eq(submittedPayload.rlzlkz, '1', 'V2-B4-24 提交携带页签隐藏域 rlzlkz');
    eq(submittedPayload.sxbj, '1', 'V2-B4-24 根据 rlzlkz=1 自动计算 sxbj=1');
    eq(submittedPayload.jxb_ids, 'AUTO_FRESH_CRED_540101', 'V2-B4-24 提交使用当轮详情新凭据');
    eq(!!appAutoSub.state.claim['540101'], true, 'V2-B4-24 提交成功后立即写入完成状态');
  })();

  // 2) 问题26：多页签连续提交串行执行 + 提交前重验当前服务端页签与会话有效性
  await (async function () {
    var serverActiveTab = '';
    var events = [];
    var inFlightSubmits = 0;
    var maxConcurrentSubmits = 0;
    var clockSerial = makeFakeClock(1700000600000);
    var rcSerial = makeMockRc(async function (url, form) {
      if (/ZzxkYzbDisplay\.html/.test(url)) {
        serverActiveTab = form.kklxdm;
        events.push({ type: 'switch', kklxdm: form.kklxdm, at: clockSerial.now() });
        var rw = form.kklxdm === '01' ? '1' : '2';
        return { status: 200, text: '<input type="hidden" id="rwlx" value="' + rw + '"/><input type="hidden" id="xklc" value="1"/>' };
      }
      if (/PartDisplay/.test(url)) {
        if (form.kklxdm === '01') {
          return { tmpList: [{ kch: '540201', kch_id: 'ID_540201', kcmc: '主修目标课', jxb_id: 'JS01', jxbmc: '主修目标课-01' }] };
        }
        return { tmpList: [{ kch: '540202', kch_id: 'ID_540202', kcmc: '通识目标课', jxb_id: 'JS10', jxbmc: '通识目标课-01' }] };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        if (form.kch_id === 'ID_540201') {
          return [{ jxb_id: 'JS01', jxbmc: '主修目标课-01', jsxx: '01/张某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'CRED_S01' }];
        }
        return [{ jxb_id: 'JS10', jxbmc: '通识目标课-01', jsxx: '02/李某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'CRED_S10' }];
      }
      if (/xkBcZyZzxkYzb/.test(url)) {
        inFlightSubmits++;
        if (inFlightSubmits > maxConcurrentSubmits) maxConcurrentSubmits = inFlightSubmits;
        events.push({
          type: 'submit',
          kch_id: form.kch_id,
          kklxdm: form.kklxdm,
          xkkz_id: form.xkkz_id,
          serverActiveTab: serverActiveTab,
          at: clockSerial.now()
        });
        inFlightSubmits--;
        return { flag: form.kch_id === 'ID_540201' ? '3' : '6' };
      }
      return [];
    });
    var serialTpl = {
      pageParams: { xkxnm: '2026', xkxqm: '3', jg_id_1: '01', zyh_id: '1204', njdm_id: '2025', bh_id: 'B01', xszxzt: '1' },
      tabs: [
        { name: '主修', kklxdm: '01', xkkz_id: 'XKZ_S_01', njdm_id: '2025', zyh_id: '1204', xkkz_xh: '1', key: '01|XKZ_S_01|2025|1204' },
        { name: '通识', kklxdm: '10', xkkz_id: 'XKZ_S_10', njdm_id: '2025', zyh_id: '1204', xkkz_xh: '2', key: '10|XKZ_S_10|2025|1204' }
      ]
    };
    var appSerial = grab.createGrabber({
      cfg: {
        base: 'https://jwgl.example.edu.cn/jwglxt',
        dryRun: false,
        targets: [{ kch: '540201' }, { kch: '540202' }]
      },
      clock: clockSerial,
      templates: serialTpl
    });
    await appSerial.scanOnce(rcSerial);
    var submitEvs = events.filter(function (e) { return e.type === 'submit'; });
    eq(maxConcurrentSubmits, 1, 'V2-B4-26 多页签连续提交严格串行执行');
    eq(submitEvs.length, 2, 'V2-B4-26 两个跨页签目标均提交成功');
    ok(submitEvs.every(function (e) { return e.kklxdm === e.serverActiveTab; }),
      'V2-B4-26 每次提交前服务端活跃页签均已重验并对齐目标页签');
    eq(!!appSerial.state.claim['540201'], true, 'V2-B4-25 结果码 flag=3 标记完成');
    eq(!!appSerial.state.claim['540202'], true, 'V2-B4-25 结果码 flag=6 标记完成');

    // 提交前重验切页时若会话失效(返回登录页HTML)立即阻断提交
    var switchCount = 0;
    var blockedSubmits = 0;
    var rcPreSubSess = makeMockRc(function (url, form) {
      if (/ZzxkYzbDisplay\.html/.test(url)) {
        switchCount++;
        if (switchCount >= 3) {
          return { status: 200, text: '<html><body><input id="yhm">用户登录</body></html>' };
        }
        return { status: 200, text: '<input type="hidden" id="rwlx" value="1"/><input type="hidden" id="xklc" value="1"/>' };
      }
      if (/PartDisplay/.test(url)) {
        if (form.kklxdm === '01') return { tmpList: [{ kch: '540203', kch_id: 'ID_540203', kcmc: '切页过期课', jxb_id: 'JSE1', jxbmc: '切页过期课-01' }] };
        return { tmpList: [] };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        return [{ jxb_id: 'JSE1', jxbmc: '切页过期课-01', jsxx: '01/吴某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'CRED_SE1' }];
      }
      if (/xkBcZyZzxkYzb/.test(url)) { blockedSubmits++; return { flag: '1' }; }
      return [];
    });
    var appPreSubSess = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ kch: '540203' }] },
      clock: makeFakeClock(),
      templates: serialTpl,
      maxRounds: 2
    });
    await appPreSubSess.runLoop(rcPreSubSess);
    eq(blockedSubmits, 0, 'V2-B4-26 提交前页签重验发现会话失效时绝不发出提交请求');
    eq(appPreSubSess.state.exitCode, 2, 'V2-B4-26 提交前页签重验会话失效保持退出码 2');
  })();

  // 3) 问题26：仅自动发现 pageParams（无手工 ctx）时的冲突退选与人工核对保护
  await (async function () {
    var dropCalls = 0;
    var submitCalls = 0;
    var rcDropPageOnly = makeMockRc(function (url) {
      if (/ZzxkYzbDisplay\.html/.test(url)) {
        return { status: 200, text: '<input type="hidden" id="rwlx" value="2"/><input type="hidden" id="xklc" value="1"/>' };
      }
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '540301', kch_id: 'ID_540301', kcmc: '自动发现冲突课', jxb_id: 'JD1', jxbmc: '自动发现冲突课-01' }] };
      }
      if (/ChoosedDisplay/.test(url)) {
        return [{ kch: '549999', kch_id: 'ID_549999', kcmc: '可退通识原课', kklxdm: '10', rwlx: '2', do_jxb_id: 'DROP_CRED_549', sksj: '星期三第5-6节{1-16周}' }];
      }
      if (/JxbWithKch/.test(url)) {
        return [{ jxb_id: 'JD1', jxbmc: '自动发现冲突课-01', jsxx: '01/郑某/教授', jxbrl: '50', yxzrs: '10', sksj: '星期三第5-6节{1-16周}', do_jxb_id: 'CRED_540301' }];
      }
      if (/tuikBc/.test(url)) { dropCalls++; return '1'; }
      if (/xkBcZyZzxkYzb/.test(url)) {
        submitCalls++;
        if (submitCalls === 1) return { flag: '2', msg: '上课时间冲突' };
        return { flag: '-1', msg: '容量已满' };
      }
      return [];
    });
    var pageOnlyTpl = {
      pageParams: { xkxnm: '2026', xkxqm: '3', jg_id_1: '01', zyh_id: '1204', njdm_id: '2025', bh_id: 'B01', xszxzt: '1' },
      tabs: [{ name: '通识', kklxdm: '10', xkkz_id: 'XKZ_D_10', njdm_id: '2025', zyh_id: '1204', xkkz_xh: '1', key: '10|XKZ_D_10|2025|1204' }]
    };
    var appDropOnly = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, autoDropOnConflict: true, targets: [{ kch: '540301' }] },
      clock: makeFakeClock(),
      templates: pageOnlyTpl
    });
    await appDropOnly.scanOnce(rcDropPageOnly);
    eq(dropCalls, 1, 'V2-B4-26 仅自动发现 pageParams 时唯一可退冲突课正常执行退选');
    eq(!!appDropOnly.state.manualHold['540301'], true, 'V2-B4-26 退后重选未确认继续置入 manualHold 暂停');
    eq(!!appDropOnly.state.claim['540301'], false, 'V2-B4-26 退后重选未确认严禁标记完成');
  })();

  console.log('--- v2-batch5: e2e-dryrun-live-gate & single-shot-reminders ---');
  // 1) 问题27：端到端干跑与实跑闸门（过期模板回退 + 3页签跨页签 + 余量不足/未知/缺凭据 + flag 1/3/6 + 会话失效重登）
  await (async function () {
    var freshIndexHtml =
      '<html><body>' +
      '<input type="hidden" id="iskxk" value="1"/>' +
      '<input type="hidden" id="xkxnm" value="2026"/>' +
      '<input type="hidden" id="xkxqm" value="3"/>' +
      '<input type="hidden" id="jg_id_1" value="01"/>' +
      '<input type="hidden" id="zyh_id" value="1204"/>' +
      '<input type="hidden" id="njdm_id" value="2025"/>' +
      '<input type="hidden" id="bh_id" value="B01"/>' +
      '<ul id="nav_tab">' +
      '  <li><a onclick="queryCourse(this,\'01\',\'E2E_XKZ_01\',\'2025\',\'1204\',\'1\')">主修</a></li>' +
      '  <li><a onclick="queryCourse(this,\'10\',\'E2E_XKZ_10\',\'2025\',\'1204\',\'2\')">通识</a></li>' +
      '  <li><a onclick="queryCourse(this,\'05\',\'E2E_XKZ_05\',\'2025\',\'1204\',\'3\')">体育</a></li>' +
      '</ul>' +
      '</body></html>';

    var expiredCache = {
      pageParams: { xkxnm: '2025', xkxqm: '3', jg_id_1: '01', zyh_id: '1204', njdm_id: '2025', bh_id: 'B01' },
      tabs: [{ name: '过期页签', kklxdm: '01', xkkz_id: 'E2E_EXPIRED', njdm_id: '2025', zyh_id: '1204', xkkz_xh: '1', key: '01|E2E_EXPIRED|2025|1204' }]
    };

    var e2eTargets = [
      { kch: '550101', teacher: '甲师,乙师' },
      { kch: '550102', teacher: '丙师' },
      { kch: '550103', teacher: '丁师' },
      { kch: '550104', teacher: '戊师' }
    ];

    function buildE2eRc(opts) {
      var submits = opts.submits;
      var drops = opts.drops;
      var rc = makeMockRc(function (url, form) {
        if (/ZzxkYzbDisplay\.html/.test(url)) {
          if (form.xkkz_id === 'E2E_EXPIRED') return { status: 500, text: 'expired' };
          return { status: 200, text: '<input type="hidden" id="rwlx" value="' + (form.kklxdm === '01' ? '1' : '2') + '"/><input type="hidden" id="xklc" value="1"/>' };
        }
        if (/PartDisplay/.test(url)) {
          if (form.xkkz_id === 'E2E_EXPIRED') return { flag: '0', msg: 'expired' };
          if (form.kklxdm === '01') return { tmpList: [{ kch: '550101', kch_id: 'ID_550101', kcmc: '主修核心', jxb_id: 'JE1', jxbmc: '主修核心-01' }] };
          if (form.kklxdm === '10') {
            return {
              tmpList: [
                { kch: '550102', kch_id: 'ID_550102', kcmc: '通识人文', jxb_id: 'JE2', jxbmc: '通识人文-01' },
                { kch: '550104', kch_id: 'ID_550104', kcmc: '无凭据通识', jxb_id: 'JE4', jxbmc: '无凭据通识-01' }
              ]
            };
          }
          if (form.kklxdm === '05') return { tmpList: [{ kch: '550103', kch_id: 'ID_550103', kcmc: '体育选项', jxb_id: 'JE3', jxbmc: '体育选项-01' }] };
          return { tmpList: [] };
        }
        if (/ChoosedDisplay/.test(url)) return [];
        if (/JxbWithKch/.test(url)) {
          if (form.kch_id === 'ID_550101') {
            return [
              { jxb_id: 'JE1A', jxbmc: '主修核心-01', jsxx: '01/甲师/教授', jxbrl: '50', yxzrs: '50', do_jxb_id: 'E2E_SECRET_LOW' },
              { jxb_id: 'JE1B', jxbmc: '主修核心-02', jsxx: '02/乙师/教授', jxbrl: '', yxzrs: '', do_jxb_id: 'E2E_SECRET_UNK' }
            ];
          }
          if (form.kch_id === 'ID_550102') {
            return [{ jxb_id: 'JE2', jxbmc: '通识人文-01', jsxx: '03/丙师/教授', jxbrl: '40', yxzrs: '10', do_jxb_id: 'E2E_SECRET_02' }];
          }
          if (form.kch_id === 'ID_550103') {
            if (opts.expireOn550103) {
              return { status: 200, text: '<html><body><input id="yhm">用户登录</body></html>' };
            }
            return [{ jxb_id: 'JE3', jxbmc: '体育选项-01', jsxx: '04/丁师/讲师', jxbrl: '30', yxzrs: '5', do_jxb_id: 'E2E_SECRET_03' }];
          }
          if (form.kch_id === 'ID_550104') {
            return [{ jxb_id: 'JE4', jxbmc: '无凭据通识-01', jsxx: '05/戊师/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: '' }];
          }
          return [];
        }
        if (/tuikBc/.test(url)) { drops.push(form); return '1'; }
        if (/xkBcZyZzxkYzb/.test(url)) {
          submits.push(form);
          if (form.kch_id === 'ID_550101') return { flag: '1' };
          if (form.kch_id === 'ID_550102') return { flag: '3' };
          if (form.kch_id === 'ID_550103') return { flag: '6' };
          return { flag: '1' };
        }
        return [];
      });
      rc.get = async function () {
        return { status: function () { return 200; }, text: async function () { return freshIndexHtml; } };
      };
      return rc;
    }

    // Step A：先 dryRun=true 验证自动发现 + 详情星标 + 零提交零退课
    var drySubmits = [];
    var dryDrops = [];
    var rcE2eDry = buildE2eRc({ submits: drySubmits, drops: dryDrops, expireOn550103: false });
    var appE2eDry = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: true, checkSeat: true, targets: e2eTargets },
      clock: makeFakeClock(),
      templates: expiredCache,
      maxRounds: 2,
      ensureLogin: async function () { return rcE2eDry; }
    });
    await appE2eDry.main();
    eq(drySubmits.length, 0, 'V2-B5-27 端到端 dryRun=true 选课提交调用为0');
    eq(dryDrops.length, 0, 'V2-B5-27 端到端 dryRun=true 退课调用为0');
    var dryE2eLog = appE2eDry.logger.lines.map(function (l) { return l.msg; }).join('\n');
    ok(dryE2eLog.indexOf('E2E_SECRET_') === -1, 'V2-B5-27 端到端干跑日志绝不泄露凭据');
    var dryDiscCount = appE2eDry.logger.lines.filter(function (l) { return l.msg.indexOf('[自动发现完成]') > -1; }).length;
    eq(dryDiscCount, 1, 'V2-B5-28 干跑多轮轮询“[自动发现完成]”单次提醒只输出1次');

    // Step B：仅修改 dryRun=false 运行实跑（过期模板回退 + 余量不足跳过/未知继续 + 缺凭据诊断 + 会话失效重登 + flag 1/3/6）
    var liveSubmits = [];
    var liveDrops = [];
    var rcE2eLive1 = buildE2eRc({ submits: liveSubmits, drops: liveDrops, expireOn550103: true });
    var rcE2eLive2 = buildE2eRc({ submits: liveSubmits, drops: liveDrops, expireOn550103: false });
    var appE2eLive = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, checkSeat: true, targets: e2eTargets },
      clock: makeFakeClock(),
      templates: expiredCache,
      maxRounds: 3,
      ensureLogin: async function (opts) {
        return (opts && opts.forceLogin) ? rcE2eLive2 : rcE2eLive1;
      }
    });
    await appE2eLive.main();
    eq(liveSubmits.length, 3, 'V2-B5-27 端到端实跑跨3页签提交3门有效目标(flag 1/3/6)且不重复提交');
    eq(!!appE2eLive.state.claim['550101'], true, 'V2-B5-27 端到端实跑：余量不足跳过、余量未知继续并 flag=1 成功');
    eq(!!appE2eLive.state.claim['550102'], true, 'V2-B5-27 端到端实跑：通识页签 flag=3 成功');
    eq(!!appE2eLive.state.claim['550103'], true, 'V2-B5-27 端到端实跑：体育页签会话失效重登后 flag=6 成功');
    eq(!!appE2eLive.state.claim['550104'], false, 'V2-B5-27 端到端实跑：缺凭据课程不提交也不标完成');
    var liveE2eLog = appE2eLive.logger.lines.map(function (l) { return l.msg; }).join('\n');
    ok(liveE2eLog.indexOf('无法确认最低余量') > -1, 'V2-B5-27 端到端实跑：余量未知明确输出告警');
    ok(liveE2eLog.indexOf('缺少提交凭据') > -1, 'V2-B5-27 端到端实跑：凭据缺失准确诊断不误报满员');
    ok(liveE2eLog.indexOf('E2E_SECRET_') === -1, 'V2-B5-27 端到端实跑日志绝不泄露凭据明文');
  })();

  // 2) 问题28：“自动发现完成”与“自动提交完成”两类单次提醒在多轮监控中均只输出 1 次
  await (async function () {
    var rcRemind = makeMockRc(function (url) {
      if (/ZzxkYzbDisplay\.html/.test(url)) {
        return { status: 200, text: '<input type="hidden" id="rwlx" value="2"/><input type="hidden" id="xklc" value="1"/>' };
      }
      if (/PartDisplay/.test(url)) {
        return { tmpList: [{ kch: '550201', kch_id: 'ID_550201', kcmc: '提醒去重课', jxb_id: 'JR1', jxbmc: '提醒去重课-01' }] };
      }
      if (/ChoosedDisplay/.test(url)) return [];
      if (/JxbWithKch/.test(url)) {
        return [{ jxb_id: 'JR1', jxbmc: '提醒去重课-01', jsxx: '01/陈某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'TOK_REMIND_1' }];
      }
      if (/xkBcZyZzxkYzb/.test(url)) return { flag: '1' };
      return [];
    });
    var remindTpl = {
      pageParams: { xkxnm: '2026', xkxqm: '3', jg_id_1: '01', zyh_id: '1204', njdm_id: '2025', bh_id: 'B01' },
      tabs: [{ name: '通识', kklxdm: '10', xkkz_id: 'XKZ_REM_10', njdm_id: '2025', zyh_id: '1204', xkkz_xh: '1', key: '10|XKZ_REM_10|2025|1204' }]
    };
    var appRemind = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ kch: '550201' }] },
      clock: makeFakeClock(),
      templates: remindTpl,
      maxRounds: 4
    });
    await appRemind.runLoop(rcRemind);
    var discReminds = appRemind.logger.lines.filter(function (l) { return l.msg.indexOf('[自动发现完成]') > -1; }).length;
    var subDoneReminds = appRemind.logger.lines.filter(function (l) {
      return l.msg.indexOf('[完成提醒]') > -1 && l.msg.indexOf('自动提交完成') > -1;
    }).length;
    eq(discReminds, 1, 'V2-B5-28 多轮监控“[自动发现完成]”单次提醒只输出1次');
    eq(subDoneReminds, 1, 'V2-B5-28 多轮监控“[完成提醒] 自动提交完成”单次提醒只输出1次');
  })();

  console.log('--- desktop-batch2: dataDir / isolation / events / stop-cancel / read-only ---');
  await (async function () {
    var fs = require('fs');
    var os = require('os');
    var path = require('path');
    var notifyMod = require('./notify');
    var tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'grabber-b2-'));
    try {
      // 1) 日志脱敏 + dataDir 写入
      var redacted = notifyMod.sanitizeLogText('Cookie: JSESSIONID=ABC123; route=R9 do_jxb_id=SECRET999 password="mypwd"');
      ok(redacted.indexOf('ABC123') === -1 && redacted.indexOf('SECRET999') === -1 && redacted.indexOf('mypwd') === -1,
        'D03-01 日志脱敏清除 Cookie/凭据/密码');
      var loggerB2 = notifyMod.makeLogger({ logFile: 'desktop.log' }, { dataDir: tmpRoot, silentConsole: true });
      loggerB2.log('测试日志 JSESSIONID=RAW_COOKIE_123 do_jxb_id=RAW_CRED_456', 'info');
      await loggerB2.close();
      var logDisk = fs.readFileSync(path.join(tmpRoot, 'desktop.log'), 'utf8');
      ok(logDisk.indexOf('RAW_COOKIE_123') === -1 && logDisk.indexOf('RAW_CRED_456') === -1,
        'D03-02 日志写盘到 dataDir 且落盘前已脱敏');

      // 2) dataDir 站点与账号隔离 + 原子写入
      var gSiteA = grab.createGrabber({
        cfg: { base: 'https://site-a.example.edu.cn/jwglxt', dryRun: true, targets: [{ kch: '1001' }] },
        dataDir: tmpRoot,
        accountScope: 'userA'
      });
      var gSiteB = grab.createGrabber({
        cfg: { base: 'https://site-b.example.edu.cn/jwglxt', dryRun: true, targets: [{ kch: '1001' }] },
        dataDir: tmpRoot,
        accountScope: 'userA'
      });
      var gAcctB = grab.createGrabber({
        cfg: { base: 'https://site-a.example.edu.cn/jwglxt', dryRun: true, targets: [{ kch: '1001' }] },
        dataDir: tmpRoot,
        accountScope: 'userB'
      });
      ok(gSiteA.getDataPaths().storageDir !== gSiteB.getDataPaths().storageDir, 'D03-03 不同站点数据目录隔离');
      ok(gSiteA.getDataPaths().storageDir !== gAcctB.getDataPaths().storageDir, 'D03-04 同站不同账号数据目录隔离');
      ok(gSiteA.getDataPaths().stateFile.indexOf(tmpRoot) === 0, 'D03-05 桌面 dataDir 不污染仓库根目录');
      var atomicFile = path.join(tmpRoot, 'atomic.json');
      grab.saveJsonAtomic(atomicFile, { hello: 'nwu', count: 2 });
      eq(JSON.parse(fs.readFileSync(atomicFile, 'utf8')).hello, 'nwu', 'D03-06 原子写入可读回');

      // 3) 登录等待期间取消：只关闭本次浏览器，不启动循环
      var loginBrowserClosed = 0;
      var eventsCancelLogin = [];
      var appCancelLogin = grab.createGrabber({
        cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: true, targets: [{ kch: '1001' }], loginTimeoutMin: 5 },
        dataDir: tmpRoot,
        noPersist: true,
        onEvent: function (e) { eventsCancelLogin.push(e); },
        launchBrowser: async function () {
          return {
            newContext: async function () {
              return {
                newPage: async function () {
                  return {
                    on: function () {},
                    goto: async function () {},
                    url: function () { return 'https://jwgl.example.edu.cn/jwglxt/xtgl/login_slogin.html'; },
                    evaluate: async function () { return null; }
                  };
                },
                storageState: async function () {}
              };
            },
            close: async function () { loginBrowserClosed++; }
          };
        }
      });
      var pLogin = appCancelLogin.connect({ forceLogin: true });
      await new Promise(function (r) { setTimeout(r, 40); });
      await appCancelLogin.stop('取消登录');
      await appCancelLogin.stop('重复停止幂等');
      var resCancelLogin = await pLogin;
      eq(resCancelLogin.cancelled, true, 'D04-01 登录等待中停止返回 cancelled=true');
      eq(loginBrowserClosed, 1, 'D04-02 取消登录仅关闭本次浏览器 1 次（连续两次停止幂等）');
      eq(appCancelLogin.getActiveTimerCount(), 0, 'D04-03 取消登录后无残留定时器');
      ok(eventsCancelLogin.some(function (e) { return e.type === 'login' && e.status === 'cancelled'; }),
        'D04-04 发出 login=cancelled 结构化事件');

      // 4) 等待开放期间停止：立即唤醒退出并关闭浏览器
      var openBrowserClosed = 0;
      var eventsWaitOpen = [];
      var appWaitOpen = grab.createGrabber({
        cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: true, targets: [{ kch: '1001' }], waitOpenMin: 10 },
        dataDir: tmpRoot,
        noPersist: true,
        onEvent: function (e) { eventsWaitOpen.push(e); },
        launchBrowser: async function () {
          return {
            newContext: async function () {
              return {
                newPage: async function () {
                  return {
                    on: function () {},
                    goto: async function () {},
                    url: function () { return 'https://jwgl.example.edu.cn/jwglxt/xsxk/zzxkyzb_cxZzxkYzbIndex.html'; },
                    evaluate: async function () {
                      return {
                        hidden: { iskxk: '0', isinxksj: '0' },
                        rawTabs: [],
                        url: 'https://jwgl.example.edu.cn/jwglxt/xsxk/zzxkyzb_cxZzxkYzbIndex.html',
                        pageStatus: { iskxk: '0', isinxksj: '0', nodata: '当前不在选课开放时段', isXsxkDom: true }
                      };
                    }
                  };
                },
                storageState: async function () {}
              };
            },
            close: async function () { openBrowserClosed++; }
          };
        }
      });
      var pWaitOpen = appWaitOpen.connect({ forceLogin: true });
      await new Promise(function (r) { setTimeout(r, 60); });
      await appWaitOpen.stop('等待开放时停止');
      var resWaitOpen = await pWaitOpen;
      eq(resWaitOpen.cancelled, true, 'D04-05 等待开放中停止返回 cancelled=true');
      eq(openBrowserClosed, 1, 'D04-06 等待开放停止后关闭浏览器');
      ok(eventsWaitOpen.some(function (e) { return e.type === 'login' && e.status === 'waiting_open'; }),
        'D04-07 等待开放发出 login=waiting_open 结构化事件');

      // 5) 在途提交时停止 -> 标记待核对(manualHold)，不自动重发
      var inFlightResolve = null;
      var submitDispatched = 0;
      var eventsInFlight = [];
      var rcInFlight = makeMockRc(function (url) {
        if (/ZzxkYzbDisplay\.html/.test(url)) return { status: 200, text: '<input type="hidden" id="rwlx" value="2"/>' };
        if (/PartDisplay/.test(url)) return { tmpList: [{ kch: '880001', kch_id: 'ID_880001', kcmc: '在途停止测试课', jxb_id: 'JI1', jxbmc: '在途停止测试课-01' }] };
        if (/ChoosedDisplay/.test(url)) return [];
        if (/JxbWithKch/.test(url)) return [{ jxb_id: 'JI1', jxbmc: '在途停止测试课-01', jsxx: '01/周某/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'INFLIGHT_SECRET_TOK' }];
        if (/xkBcZyZzxkYzb/.test(url)) {
          submitDispatched++;
          return new Promise(function (resolve, reject) {
            inFlightResolve = { resolve: resolve, reject: reject };
          });
        }
        return [];
      });
      var appInFlight = grab.createGrabber({
        cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ kch: '880001' }] },
        templates: {
          pageParams: { xkxnm: '2026', xkxqm: '3', jg_id_1: '01', zyh_id: '1204', njdm_id: '2025', bh_id: 'B01' },
          tabs: [{ name: '通识', kklxdm: '10', xkkz_id: 'XKZ_IF', njdm_id: '2025', zyh_id: '1204', xkkz_xh: '1', key: '10|XKZ_IF|2025|1204' }]
        },
        onEvent: function (e) { eventsInFlight.push(e); },
        ensureLogin: async function () { return rcInFlight; },
        maxRounds: 2
      });
      var pInFlight = appInFlight.main();
      await new Promise(function (r) { setTimeout(r, 40); });
      var pStopIf = appInFlight.stop('在途停止');
      if (inFlightResolve) inFlightResolve.reject(new Error('network aborted'));
      await pStopIf;
      await pInFlight;
      eq(submitDispatched, 1, 'D04-08 在途提交停止后绝不自动重发');
      eq(!!appInFlight.state.manualHold['880001'], true, 'D04-09 在途提交结果未知标记 manualHold 待核对');
      ok(eventsInFlight.some(function (e) { return e.type === 'target_status' && e.status === 'manual_hold'; }),
        'D04-10 在途提交停止发出 target_status=manual_hold 事件');
      ok(JSON.stringify(eventsInFlight).indexOf('INFLIGHT_SECRET_TOK') === -1,
        'D05-01 结构化事件载荷绝不泄露提交凭据');

      // 6) 只读 refreshTabs 与模拟零写入
      var roSubmits = 0;
      var roEvents = [];
      var roRc = makeMockRc(function (url) {
        if (/ZzxkYzbDisplay\.html/.test(url)) return { status: 200, text: '<input type="hidden" id="rwlx" value="2"/>' };
        if (/PartDisplay/.test(url)) return { tmpList: [{ kch: '9901', kch_id: 'ID_9901', kcmc: '示例分项课', jxb_id: 'JRO1', jxbmc: '示例分项课-01' }] };
        if (/xkBcZyZzxkYzb|tuikBc/.test(url)) { roSubmits++; return { flag: '1' }; }
        return [];
      });
      roRc.get = async function () {
        return {
          status: function () { return 200; },
          text: async function () {
            return '<input type="hidden" id="xkxnm" value="2026"/><input type="hidden" id="xkxqm" value="3"/>' +
              '<input type="hidden" id="csrftoken" value="NORMAL_PAGE_TOKEN"/>' +
              '<a onclick="queryCourse(this,\'01\',\'XKZ_RO_01\',\'2025\',\'1204\',\'1\')">主修课程</a>' +
              '<a onclick="queryCourse(this,\'05\',\'XKZ_RO_05\',\'2025\',\'1204\',\'2\')">体育分项</a>';
          }
        };
      };
      var appRo = grab.createGrabber({
        cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: true, targets: [] },
        clock: makeFakeClock(),
        noPersist: true,
        onEvent: function (e) { roEvents.push(e); },
        ensureLogin: async function () { return roRc; }
      });
      var refRes = await appRo.refreshTabs({ queryCounts: true });
      eq(refRes.ok, true, 'D05-02 只读 refreshTabs 发现全部真实分项');
      eq(refRes.tabs.length, 2, 'D05-03 refreshTabs 返回全部 2 个分项（不走空目标自检）');
      eq(roSubmits, 0, 'D05-04 refreshTabs 只读零选退课提交');
      eq(roRc.getDisposeCount(), 1, 'D05-05 refreshTabs 完成后自动释放请求上下文');
      ok(roEvents.some(function (e) { return e.type === 'tab_query' && e.kklxdm === '01' && e.count === 1; }),
        'D05-06 refreshTabs 发出结构化 tab_query 事件');

      // 7) 复验回归：未知响应保留暂停 + 损坏待核对文件拒写 + flag=6 不误报 selected
      var ambigDir = path.join(tmpRoot, 'ambig_review');
      var ambigSubmits = 0;
      var ambigRc = makeMockRc(function (url) {
        if (/ZzxkYzbDisplay\.html/.test(url)) return { status: 200, text: '<input type="hidden" id="rwlx" value="2"/>' };
        if (/PartDisplay/.test(url)) return { tmpList: [{ kch: '9911', kch_id: 'ID_9911', kcmc: '未知响应回归课', jxb_id: 'JA1', jxbmc: 'A-01' }] };
        if (/ChoosedDisplay/.test(url)) return [];
        if (/JxbWithKch/.test(url)) return [{ jxb_id: 'JA1', jxbmc: 'A-01', jsxx: '01/甲教师/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'CRED_A1' }];
        if (/xkBcZyZzxkYzb/.test(url)) { ambigSubmits++; return { status: 200, text: '{}' }; }
        return [];
      });
      var ambigTpl = {
        pageParams: { xkxnm: '2026', xkxqm: '3', jg_id_1: '01', zyh_id: '1204', njdm_id: '2025', bh_id: 'B01' },
        tabs: [{ name: '通识', kklxdm: '10', xkkz_id: 'XKZ_A', njdm_id: '2025', zyh_id: '1204', xkkz_xh: '1', key: '10|XKZ_A|2025|1204' }]
      };
      var appAmbig = grab.createGrabber({
        cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, intervalSec: 31, targets: [{ id: 'ra', kch: '9911' }] },
        clock: makeFakeClock(),
        storageDir: ambigDir,
        dataDir: tmpRoot,
        accountScope: 'ambig_acct',
        templates: ambigTpl,
        ensureLogin: async function () { return ambigRc; },
        maxRounds: 2
      });
      await appAmbig.main();
      eq(ambigSubmits, 1, 'R02-V2-01 空对象响应保留 manualHold，两轮扫描累计提交 1 次');
      eq(!!appAmbig.state.manualHold['9911'], true, 'R02-V2-02 空对象响应保持 manualHold 状态');

      var corruptDir = path.join(tmpRoot, 'corrupt_review');
      fs.mkdirSync(corruptDir, { recursive: true });
      var corruptHoldPath = path.join(corruptDir, 'manual-holds.json');
      var corruptText = '{"version":1,"holds":[{"kch":"9912"';
      fs.writeFileSync(corruptHoldPath, corruptText, 'utf8');
      var corruptWrites = 0;
      var corruptRc = makeMockRc(function (url) {
        if (/xkBcZyZzxkYzb/.test(url)) { corruptWrites++; return { flag: '1' }; }
        return [];
      });
      var appCorrupt = grab.createGrabber({
        cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ id: 'rc', kch: '9912' }] },
        clock: makeFakeClock(),
        storageDir: corruptDir,
        dataDir: tmpRoot,
        accountScope: 'corrupt_acct',
        templates: ambigTpl,
        ensureLogin: async function () { return corruptRc; },
        maxRounds: 1
      });
      await appCorrupt.main();
      eq(corruptWrites, 0, 'R02-V2-03 待核对文件损坏时核心拒绝写入');
      eq(fs.readFileSync(corruptHoldPath, 'utf8'), corruptText, 'R02-V2-04 待核对文件损坏时原文件保持不变');

      var f6Statuses = [];
      var f6Rc = makeMockRc(function (url) {
        if (/ZzxkYzbDisplay\.html/.test(url)) return { status: 200, text: '<input type="hidden" id="rwlx" value="2"/>' };
        if (/PartDisplay/.test(url)) return { tmpList: [{ kch: '9913', kch_id: 'ID_9913', kcmc: 'flag6验证课', jxb_id: 'JF6', jxbmc: 'F6-01' }] };
        if (/ChoosedDisplay/.test(url)) return [];
        if (/JxbWithKch/.test(url)) return [{ jxb_id: 'JF6', jxbmc: 'F6-01', jsxx: '01/甲教师/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'CRED_F6' }];
        if (/xkBcZyZzxkYzb/.test(url)) return { flag: '6' };
        return [];
      });
      var appF6 = grab.createGrabber({
        cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ id: 'rf6', kch: '9913' }] },
        clock: makeFakeClock(),
        noPersist: true,
        templates: ambigTpl,
        onEvent: function (e) { if (e.type === 'target_status') f6Statuses.push(e.status); },
        ensureLogin: async function () { return f6Rc; },
        maxRounds: 1
      });
      await appF6.main();
      eq(!!appF6.state.claim['9913'], true, 'R02-V2-05 flag=6 保留同课不重复提交 claim');
      ok(f6Statuses.indexOf('submitted') !== -1 && f6Statuses.indexOf('selected') === -1,
        'R02-V2-06 flag=6 未经已选课表核实时标 submitted 而非 selected');
    } finally {
      try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (e) {}
    }
  })();

  console.log('');
  console.log('通过 ' + passed + '，失败 ' + failed);
  process.exit(failed ? 1 : 0);
})().catch(function (e) {
  console.error('测试运行异常:', e);
  process.exit(1);
});
