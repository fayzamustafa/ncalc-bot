/* Cloudflare Worker host: Telegram webhook in, no server, no sleeping.
   The bot logic and all 81 calculators come from the same src/ files the Node host uses,
   so both hosts run identical arithmetic. This file only supplies transport and storage. */
'use strict';
var N = require('./engine.js');
var createBot = require('./src/bot.js');

/* KV-backed store with an in-memory fallback, so the worker still runs without a namespace
   bound (tests, or a first deploy before the KV is wired). */
function makeStore(env) {
  var kv = env && env.NCALC_KV;
  if (kv) {
    return {
      get: function (k) { return kv.get(k); },
      set: function (k, v, ttl) {
        var opts = ttl ? { expirationTtl: Math.max(60, Math.round(ttl / 1000)) } : {};
        return kv.put(k, v, opts);
      },
      del: function (k) { return kv.delete(k); }
    };
  }
  var mem = new Map();
  return {
    get: async function (k) { var e = mem.get(k); return e ? e.v : null; },
    set: async function (k, v) { mem.set(k, { v: v, t: Date.now() }); },
    del: async function (k) { mem.delete(k); }
  };
}

function makeBot(env) {
  var token = (env && env.BOT_TOKEN) || '';
  var api = 'https://api.telegram.org/bot' + token + '/';

  function call(method, payload) {
    return fetch(api + method, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {})
    }).then(function (r) { return r.json(); })
      .catch(function () { return { ok: false }; });
  }

  var bot = createBot({
    ownerId: (env && env.OWNER_ID) || '',
    store: makeStore(env),
    send: async function (chatId, text, keyboard) {
      await call('sendMessage', {
        chat_id: chatId,
        text: text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        reply_markup: keyboard ? { inline_keyboard: keyboard } : undefined
      });
    }
  });

  return { bot: bot, call: call };
}

var seen = new Set();

/* One bot per isolate, so conversation state survives between webhook calls the way it does
   in the Node host. With a KV namespace bound, the state lives in KV instead and survives eviction. */
var __state = null;
function getBot(env) {
  if (!__state) __state = makeBot(env);
  return __state;
}

async function handleUpdate(bot, call, update) {
  if (!update || typeof update !== 'object') return;
  if (update.update_id !== undefined) {
    if (seen.has(update.update_id)) return;
    seen.add(update.update_id);
    if (seen.size > 200) seen.clear();
  }
  if (update.callback_query) call('answerCallbackQuery', { callback_query_id: update.callback_query.id });
  await bot.handleUpdate(update);
}

function text(body, status) {
  return new Response(body, {
    status: status || 200,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }
  });
}

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  });
}

async function handle(request, env, ctx) {
  var url = new URL(request.url);
  var path = url.pathname;

  // Telegram webhook. Answer 200 first so Telegram never retries, then do the work.
  if (request.method === 'POST' && (path === '/tg' || path === '/')) {
    var raw = '';
    try { raw = await request.text(); } catch (e) { raw = ''; }
    var update = null;
    try { update = JSON.parse(raw); } catch (e) { update = null; }
    if (update) {
      var made = getBot(env);
      var work = handleUpdate(made.bot, made.call, update).catch(function () {});
      if (ctx && ctx.waitUntil) ctx.waitUntil(work);
      else await work;
    }
    return text('ok');
  }

  if (path === '/health') {
    return text('ncalc ok v' + N.VERSION + ' — ' + N.CALCS.length + ' calculators\n');
  }

  if (path === '/whoami') {
    var made2 = getBot(env);
    var me = await made2.call('getMe', {});
    return json({
      ok: me.ok,
      username: me.result && me.result.username,
      name: me.result && me.result.first_name,
      calculators: N.CALCS.length,
      version: N.VERSION
    });
  }

  if (path === '/setup') {
    var key = (env && env.SETUP_KEY) || '';
    if (!key || url.searchParams.get('key') !== key) return text('forbidden', 403);
    var origin = url.origin;
    var made3 = getBot(env);
    var r = await fetch('https://api.telegram.org/bot' + ((env && env.BOT_TOKEN) || '') +
      '/setWebhook?url=' + encodeURIComponent(origin + '/tg'));
    return new Response(await r.text(), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' }
    });
  }

  return text('ncalc ok v' + N.VERSION + ' — ' + N.CALCS.length + ' calculators\n');
}

var worker = {
  fetch: function (request, env, ctx) {
    return handle(request, env, ctx).catch(function (e) {
      return text('error: ' + (e && e.message), 500);
    });
  }
};

module.exports = worker;
module.exports.__engine = N;
