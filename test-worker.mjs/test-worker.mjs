/* Worker host tests: same fixtures as the Node host, run against dist/worker.mjs,
   plus a simulated Telegram conversation through the Worker's fetch handler. */
import runFixtures from './fixtures.js';

const OWNER = '332574027';
const sent = [];

globalThis.fetch = async function (url, opts) {
  const u = String(url);
  let body = {};
  try { body = JSON.parse(opts && opts.body ? opts.body : '{}'); } catch (e) {}
  if (/\/sendMessage$/.test(u)) sent.push(body);
  if (/\/getMe$/.test(u)) return { json: async () => ({ ok: true, result: { username: 'Medicalculbot', first_name: 'Medical Calculator' } }) };
  return { json: async () => ({ ok: true, result: true }) };
};

const mod = await import('./dist/worker.mjs');
const worker = mod.default;
const N = mod.__engine;

let passes = 0, fails = 0;
function chk(name, cond, detail) {
  if (cond) passes++;
  else { fails++; console.log('FAIL: ' + name + (detail ? ' — ' + detail : '')); }
}

// 1. Same fixtures as the Node host.
runFixtures(N, chk, function () { fails++; });

// 2. The Worker answers its health route.
const env = { BOT_TOKEN: 'test-token', OWNER_ID: OWNER, SETUP_KEY: 'k' };
const ctx = { waitUntil: (p) => p };

let r = await worker.fetch(new Request('https://ncalc.example.workers.dev/health'), env, ctx);
let t = await r.text();
chk('health 200', r.status === 200, String(r.status));
chk('health count', t.indexOf(N.CALCS.length + ' calculators') >= 0, t);

// 3. Root path answers too.
r = await worker.fetch(new Request('https://ncalc.example.workers.dev/'), env, ctx);
chk('root 200', r.status === 200);

// 4. A webhook POST is accepted and processed.
async function sendUpdate(update) {
  const res = await worker.fetch(new Request('https://ncalc.example.workers.dev/tg', {
    method: 'POST',
    body: JSON.stringify(update)
  }), env, ctx);
  return res;
}

const chat = { id: 555, type: 'private' };
const from = { id: Number(OWNER), is_bot: false, first_name: 'M' };

sent.length = 0;
r = await sendUpdate({ update_id: 1, message: { message_id: 1, chat: chat, from: from, text: '/start' } });
chk('webhook 200', r.status === 200);
chk('start sends menu', sent.length === 1 && /حاسبات التمريض/.test(sent[0].text), JSON.stringify(sent[0] || {}).slice(0, 120));
chk('menu has keyboard', !!(sent[0] && sent[0].reply_markup && sent[0].reply_markup.inline_keyboard));

// 5. Open a calculator, answer its field, get a result with formula, source and disclaimer.
sent.length = 0;
await sendUpdate({ update_id: 2, callback_query: { id: 'cb1', from: from, message: { message_id: 2, chat: chat }, data: 'c:maint' } });
chk('calc prompt', sent.length >= 1 && /الوزن|وزن/.test(sent[0].text), JSON.stringify(sent[0] || {}).slice(0, 120));

sent.length = 0;
await sendUpdate({ update_id: 3, message: { message_id: 3, chat: chat, from: from, text: '12' } });
const result = sent.map(function (m) { return m.text; }).join('\n');
chk('result 1100', result.indexOf('1100') >= 0, result.slice(0, 200));
chk('result shows source', /المصادر/.test(result), result.slice(0, 300));
chk('result shows disclaimer', /حاسبة مساعدة|calculation aid|راجع/.test(result), result.slice(-300));

// 6. A stranger is refused.
sent.length = 0;
await sendUpdate({ update_id: 4, message: { message_id: 4, chat: { id: 999, type: 'private' }, from: { id: 999, is_bot: false, first_name: 'X' }, text: '/start' } });
chk('stranger refused', sent.length === 1 && /خاص بصاحبه/.test(sent[0].text), JSON.stringify(sent[0] || {}).slice(0, 120));

// 7. A malformed body does not throw.
r = await worker.fetch(new Request('https://ncalc.example.workers.dev/tg', { method: 'POST', body: 'not json' }), env, ctx);
chk('bad body tolerated', r.status === 200);

console.log('\nworker: ' + N.CALCS.length + ' calculators, ' + passes + ' passed, ' + fails + ' failed');
if (fails) process.exit(1);
