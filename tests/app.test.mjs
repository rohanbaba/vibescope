// Opens VibeScope in a real browser and checks its maths against known answers.
// Run it:  npm install --no-save playwright && npx playwright install chromium webkit
//          node --test tests/app.test.mjs      (BROWSER=webkit for Safari's engine)
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as playwright from 'playwright';

const file = (path) => fileURLToPath(new URL('../' + path, import.meta.url));
const near = (got, want, pct, what) => assert.ok(Math.abs(got / want - 1) * 100 <= pct, `${what}: got ${got}, expected ${want} within ${pct} %`);
let browser, page;
const errors = [];

before(async () => {
  browser = await playwright[process.env.BROWSER || 'chromium'].launch();
  page = await browser.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('file://' + file('index.html'));
  await page.waitForSelector('#wl-example, #wl-example2');
});
after(() => browser.close());

test('random: the NASA GEVS qualification spectrum is 14.1 Grms', async () => {
  const r = await page.evaluate(() => {
    const bp = [[20, 0.026], [50, 0.16], [800, 0.16], [2000, 0.026]], x = [];
    for (let f = 20; f <= 2000; f += 0.5) x.push(f);
    return { exact: psdGrms(bp), measured: trapzGrms(x, x.map((f) => logInterp(bp, f))), flat: psdGrms([[20, 0.01], [2000, 0.01]]) };
  });
  near(r.exact, 14.1, 0.5, 'from the breakpoints');
  near(r.measured, 14.1, 0.5, 'from measured points');
  near(r.flat, Math.sqrt(0.01 * 1980), 0.001, 'flat spectrum');
});

test('shock: the SRS of a half sine and of a steady sine', async () => {
  const r = await page.evaluate(() => {
    const fs = 100000, t = Array.from({ length: 40000 }, (_, i) => i / fs), D = 0.001, A = 100;
    const pulse = t.map((x) => (x < D ? A * Math.sin(Math.PI * x / D) : 0)), sine = t.map((x) => Math.sin(2 * Math.PI * 500 * x));
    const pn = computeSRSpn(t, pulse, [900], 10);
    return { low: computeSRS(t, pulse, [20], 1e6)[0], high: computeSRS(t, pulse, [20000], 10)[0], res: computeSRS(t, sine, [500], 10)[0], both: Math.max(pn.pos[0], pn.neg[0]), max: computeSRS(t, pulse, [900], 10)[0] };
  });
  near(r.low, 4 * 20 * 100 * 0.001, 1, 'low frequencies follow the velocity change'); // 2 pi f x 2 A D / pi
  near(r.high, 100, 2, 'high frequencies follow the peak input');
  near(r.res, Math.sqrt(1 + 10 ** 2), 1, 'resonance amplifies by Q');
  near(r.both, r.max, 0.001, 'positive and negative agree with the maximum');
});

test('sine: displacement to acceleration', async () => {
  near(await page.evaluate(() => dispToG(10, 20)), 0.005 * (2 * Math.PI * 20) ** 2 / 9.80665, 0.001, '10 mm peak to peak at 20 Hz');
});

test('finds a resonance and its Q', async () => {
  const p = await page.evaluate(() => {
    const x = [], y = [], z = 1 / 40;
    for (let f = 50; f < 500; f += 0.25) { const r = f / 200; x.push(f); y.push(1 / Math.hypot(1 - r * r, 2 * z * r)); }
    return findPeaks(x, y);
  });
  assert.equal(p.length, 1);
  near(p[0].f, 200, 0.5, 'frequency');
  near(p[0].q, 20, 5, 'Q');
});

test('recognises every example file', async () => {
  const kinds = { random_PSD: 'psd', shock_pulse1: 'time', shock_pulse2: 'time', sweep_before_random: 'sine', sweep_after_random: 'sine', sweep_after_shock: 'sine' };
  for (const [name, kind] of Object.entries(kinds)) {
    const path = `box_X_${name}.csv`, rows = readFileSync(file('examples/' + path), 'utf8').trim().split(/\r?\n/).map((r) => r.split(','));
    const f = await page.evaluate(([r, n]) => {
      const q = parseTable(r, n), role = (x) => q.cols.filter((c) => c.role === x).length;
      return { kind: q.kind, points: q.x.length, control: role('control'), response: role('response'), axis: q.detected.axis };
    }, [rows, path]);
    assert.deepEqual(f, { kind, points: rows.length - 1, control: 1, response: 12, axis: 'X' }, path);
  }
});

test('example project: the loose bracket is caught, the healthy axis is not', async () => {
  const r = await page.evaluate(async () => {
    await loadExampleProject();
    const t = (axis, run) => P.tests.find((q) => q.axis === axis && q.run === run);
    const go = (axis, a, b) => sigAnalysis(t(axis, a), [t(axis, b)], {}).rows.map((q) => ({ label: q.label, status: q.per[0].status, shift: q.per[0].worst?.shift }));
    return { x: go('X', 1, 3), z: go('Z', 6, 8) };
  });
  const loose = r.x.filter((q) => q.status === 'shift');
  assert.ok(loose.some((q) => /Bracket/.test(q.label)), 'bracket flagged');
  for (const q of loose) near(q.shift, -6.5, 20, q.label); // it was made to drop by 6.5 %
  assert.deepEqual(r.z.filter((q) => q.status === 'shift'), []);
});

test('every tab opens', async () => {
  for (const tab of ['overview', 'compare', 'signatures', 'sensors', 'files', 'settings']) {
    await page.evaluate((t) => { UI.tab = t; render(); }, tab);
    assert.ok((await page.innerText('#view')).trim().length > 20, tab);
  }
  await page.evaluate(() => { UI.testId = P.tests[1].id; UI.tab = 'test'; render(); });
  await page.waitForSelector('#view .js-plotly-plot');
});

test('no errors on the page', () => assert.deepEqual(errors, []));
