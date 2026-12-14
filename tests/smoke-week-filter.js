#!/usr/bin/env node
/**
 * 互斥周次显示回归（需要 Playwright）
 * 同一时段两门课周次不同（1-8 周 / 9-16 周）时，周视图和日视图都只显示当前周对应的那门，
 * 不能上下切半或一彩一灰同时列出；周次有交集的真撞课保留两门；部分重叠的课不能被误吞。
 * 运行：node tests/smoke-week-filter.js
 */
'use strict';

const path = require('path');
const { chromium } = require('playwright');
const { listen } = require('./serve');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8124);

(async () => {
  let server, usedPort = PORT;
  try {
    server = await listen(PORT);
  } catch (e) {
    if (e.code !== 'EADDRINUSE') throw e;
    usedPort = 0;
    server = await listen(0);
    usedPort = server.address().port;
  }
  const base = `http://127.0.0.1:${usedPort}/`;
  const exe = process.env.CHROMIUM_PATH;
  let browser;
  try {
    browser = await chromium.launch(exe ? { executablePath: exe } : {});
  } catch (e) {
    console.error('浏览器启动失败：' + e.message.split('\n')[0]);
    server.close();
    process.exit(2);
  }
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    // 合成课程，课程名与教室均为虚构，不含任何真实信息
    localStorage.setItem('super-schedule-v1', JSON.stringify({
      courses: [
        { id: 'a', name: '甲课1to8', day: 0, start: 1, end: 2, weeks: '1-8', room: '教学楼 A101', color: 'blue' },
        { id: 'b', name: '乙课9to16', day: 0, start: 1, end: 2, weeks: '9-16', room: '教学楼 B202', color: 'green' },
        { id: 'c', name: '丙课1to16', day: 1, start: 3, end: 4, weeks: '1-16', room: '教学楼 C303', color: 'orange' },
        { id: 'd', name: '丁课5to12', day: 1, start: 3, end: 4, weeks: '5-12', room: '教学楼 D404', color: 'pink' }
      ],
      term: '2026-2027 第1学期', startDate: '2026-09-07', totalWeeks: 20,
      periodCount: 12, showInactive: true, setupDone: true, colorScheme: 2
    }));
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__APP_READY__ === true, { timeout: 20000 });

  const results = [];
  const ok = (n, c, x = '') => results.push([c ? 'PASS' : 'FAIL', n, x]);
  const setWeek = async (w, showInactive) => {
    await page.evaluate(({ week, si }) => {
      state.viewWeek = week;
      if (typeof si === 'boolean') state.showInactive = si;
      renderWeek();
    }, { week: w, si: showInactive });
    await page.waitForTimeout(60);
  };
  const ids = () => page.evaluate(() => [...document.querySelectorAll('#grid .course-card')].map((e) => e.dataset.id));
  const stackIds = () => page.evaluate(() => [...document.querySelectorAll('#grid .card-stack')]
    .map((s) => [...s.querySelectorAll('.course-card')].map((c) => c.dataset.id)));
  const dayIds = () => page.evaluate(() => [...document.querySelectorAll('#dayScroll .day-card')].map((e) => e.dataset.id));

  await setWeek(3);
  let r = await ids();
  ok('01 第3周互斥组只显示甲课', r.includes('a') && !r.includes('b'), JSON.stringify(r));
  ok('02 甲课不被切进 card-stack', !(await stackIds()).some((s) => s.includes('a')));

  await setWeek(12);
  r = await ids();
  ok('03 第12周互斥组只显示乙课', r.includes('b') && !r.includes('a'), JSON.stringify(r));

  await setWeek(18);
  r = await ids();
  const inactiveN = await page.evaluate(() => document.querySelectorAll('#grid .course-card.inactive').length);
  const stacks18 = await stackIds();
  ok('04 第18周每组仅一张占位灰卡，不切半',
    inactiveN === 2 && r.includes('a') && r.includes('c') && !r.includes('b') && !r.includes('d')
      && !stacks18.some((s) => s.includes('a') || s.includes('c')),
    `inactive=${inactiveN} ids=${JSON.stringify(r)}`);

  await setWeek(6);
  const stacks = await stackIds();
  ok('05 真撞课（周次有交集）仍上下两行', stacks.some((s) => s.includes('c') && s.includes('d')), JSON.stringify(stacks));

  await setWeek(18, false);
  r = await ids();
  ok('06 关闭显示非本周后第18周不显示甲/乙', !r.includes('a') && !r.includes('b'), JSON.stringify(r));

  await page.evaluate(() => {
    state.showInactive = true;
    state.viewWeek = 3; state.selectedDay = 0; renderDay();
  });
  r = await dayIds();
  ok('07 日视图第3周只列甲课', r.includes('a') && !r.includes('b'), JSON.stringify(r));
  await page.evaluate(() => { state.viewWeek = 12; renderDay(); });
  r = await dayIds();
  ok('08 日视图第12周只列乙课', r.includes('b') && !r.includes('a'), JSON.stringify(r));
  await page.evaluate(() => { state.viewWeek = 6; state.selectedDay = 1; renderDay(); });
  r = await dayIds();
  ok('09 日视图真撞课仍列两门', r.includes('c') && r.includes('d'), JSON.stringify(r));

  await page.evaluate(() => {
    state.courses.push({ id: 'e', name: '部分重叠课', day: 1, start: 4, end: 5,
      weeks: '1-16', room: '教学楼 E505', color: 'teal' });
    state.viewWeek = 3; state.selectedDay = 1; renderDay();
  });
  r = await dayIds();
  ok('10 部分重叠课不被误吞', r.includes('c') && r.includes('e') && !r.includes('d'), JSON.stringify(r));

  ok('11 无 JS 报错', errors.length === 0, errors.slice(0, 3).join(' | '));

  await browser.close();
  server.close();
  let pass = 0;
  for (const [s, n, x] of results) { if (s === 'PASS') pass++; console.log(`${s}  ${n}${x ? '  (' + x + ')' : ''}`); }
  console.log(`\n合计 ${pass}/${results.length}`);
  process.exit(pass === results.length ? 0 : 1);
})();
