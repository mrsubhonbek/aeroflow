// Run against an idle production build: node scripts/benchmark.mjs
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const url = `http://127.0.0.1:${process.env.AEROFLOW_PORT ?? 3000}/`;
const viewport = { width: 1440, height: 940 };
const round = value => Math.round(value * 100) / 100;
const log = record => console.log(JSON.stringify(record));

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const median = (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2;
  return { n, median: round(median), p95: round(sorted[Math.ceil(n * .95) - 1]), max: round(sorted.at(-1)) };
}

async function heap(send) {
  await send('HeapProfiler.collectGarbage');
  const { usedSize, backingStorageSize } = await send('Runtime.getHeapUsage');
  return { jsMiB: round(usedSize / 1048576), backingMiB: round(backingStorageSize / 1048576) };
}

// Workers have their own V8 isolate. Address the dedicated worker via its
// browser target rather than reporting the page's heap a second time.
async function memory(label, pageSession, browserSession, expectWorker) {
  const main = await heap(method => pageSession.send(method));
  const { targetInfos } = await browserSession.send('Target.getTargets');
  const workers = targetInfos.filter(t => t.type === 'worker' && t.url.includes('schedule.worker'));
  assert.equal(workers.length, expectWorker ? 1 : 0);
  if (!expectWorker) return log({ label, main });
  const { sessionId } = await browserSession.send('Target.attachToTarget', {
    targetId: workers[0].targetId, flatten: false,
  });
  let serial = 0;
  const send = method => new Promise((resolve, reject) => {
    const id = ++serial;
    function receive(event) {
      if (event.sessionId !== sessionId) return;
      const message = JSON.parse(event.message);
      if (message.id !== id) return;
      browserSession.off('Target.receivedMessageFromTarget', receive);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    }
    browserSession.on('Target.receivedMessageFromTarget', receive);
    browserSession.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method }) }).catch(reject);
  });
  try {
    log({ label, main, worker: await heap(send) });
  } finally {
    await browserSession.send('Target.detachFromTarget', { sessionId });
  }
}

async function scroll(start) {
  const pane = document.querySelector('.flight-scroll');
  const track = pane.firstElementChild;
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  pane.scrollTop = start;
  for (let i = 0; i < 5; i++) await frame();
  const begin = await frame();
  const times = [];
  let now = begin, maxRows = 0, gaps = 0;
  while (now - begin < 5000) {
    pane.scrollTop = start + (now - begin) * 2;
    const next = await frame();
    times.push(next - now);
    now = next;
    maxRows = Math.max(maxRows, track.childElementCount);
    const last = track.lastElementChild;
    if (track.firstElementChild.offsetTop > pane.scrollTop ||
      last.offsetTop + last.offsetHeight < pane.scrollTop + pane.clientHeight) gaps++;
  }
  return { start, pixels: pane.scrollTop - start, durationMs: now - begin, times, gaps, maxRows };
}

function observeInputs() {
  window.samples = [];
  function sample(event) {
    const filter = event.type === 'input' && event.target.matches('input[type=search]');
    const sort = event.type === 'click' && event.target.closest('.flight-tools button');
    if (!filter && !sort) return;
    const start = event.timeStamp;
    const item = { kind: filter ? 'filter' : 'sort', trusted: event.isTrusted };
    requestAnimationFrame(() => { item.nextFrame = performance.now() - start; });
    const region = document.querySelector('[aria-busy]');
    const observer = new MutationObserver(() => {
      if (region.getAttribute('aria-busy') !== 'false') return;
      observer.disconnect();
      item.commit = performance.now() - start;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        item.resultFrame = performance.now() - start;
        window.samples.push(item);
      }));
    });
    observer.observe(region, { attributes: true, attributeFilter: ['aria-busy'] });
  }
  document.addEventListener('input', sample, true);
  document.addEventListener('click', sample, true);
  window.tasks = [];
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', r => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`); });
  const main = await page.context().newCDPSession(page);
  const root = await browser.newBrowserCDPSession();
  await page.goto(url);
  await page.locator('.stand-strip').waitFor();
  await page.evaluate(() => document.fonts.ready);
  log({ url, node: process.version, browser: browser.version(), viewport, dpr: 1,
    cpus: await page.evaluate(() => navigator.hardwareConcurrency) });
  await memory('overview', main, root, false);
  const start = performance.now();
  await page.getByRole('link', { name: 'Schedule', exact: true }).click();
  await page.locator('[aria-rowindex="2"]').waitFor();
  log({ clickToFirstRowMs: round(performance.now() - start) });
  assert.equal(await page.getByRole('table').getAttribute('aria-rowcount'), '100001');
  await memory('ready', main, root, true);
  await page.evaluate(() => {
    window.tasks = [];
    const observer = new PerformanceObserver(list => window.tasks.push(...list.getEntries().map(e => e.duration)));
    observer.observe({ type: 'longtask' });
  });
  for (const offset of [0, 3400000, 6700000]) {
    const { times, ...run } = await page.evaluate(scroll, offset);
    log({ ...run, fps: round(times.length * 1000 / run.durationMs), frameMs: stats(times) });
  }
  log({ scrollLongTaskMs: await page.evaluate(() => window.tasks) });
  await memory('after scroll', main, root, true);
  await page.evaluate(observeInputs);
  let count = 0;
  const next = () => page.waitForFunction(n => window.samples.length === n, ++count);
  for (const text of ['LHR', 'BA284', 'FRA', 'LHR', 'DXB', 'G-AFBA', 'AMS', 'MAD', 'ZRH', '']) {
    await page.getByRole('searchbox').fill(text);
    await next();
  }
  await page.getByLabel('Sort by').selectOption('inbound');
  await page.locator('[aria-busy=false]').waitFor();
  for (let i = 0; i < 10; i++) {
    await page.locator('.flight-tools button').click();
    await next();
  }
  const data = await page.evaluate(() => ({ samples: window.samples, queryLongTaskMs: window.tasks }));
  log(data);
  assert.ok(data.samples.every(event => event.trusted));
  for (const kind of ['filter', 'sort']) {
    const events = data.samples.filter(event => event.kind === kind);
    assert.equal(events.length, 10);
    const metrics = ['nextFrame', 'commit', 'resultFrame'].map(key => [key, stats(events.map(e => e[key]))]);
    log({ kind, ...Object.fromEntries(metrics) });
  }
  await memory('after queries', main, root, true);
  await page.getByRole('link', { name: 'Overview' }).click();
  await page.locator('.stand-strip').waitFor();
  await memory('returned to overview', main, root, false);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
