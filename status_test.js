// status_test.js — runs owoWatch.js against a stand-in Discord and a stand-in OwO status page: no token, nothing is sent.
//   node status_test.js          (in the OwO Watch folder)
//   LIVE=1 node status_test.js   also reads the real status page once and checks which shard each of the 20 servers is on
'use strict';
const Module = require('module'), path = require('path');
let fails = 0, oks = 0;
const ok = (c, m) => { if (c) oks++; else fails++; console.log(c ? 'ok  ' : 'FAIL', m); };

// ── a clock that only moves when the test says so ────────────────────────────
const realFetch = global.fetch, realTimers = { setTimeout, setInterval, clearTimeout, clearInterval, now: Date.now };
let now = Date.parse('2026-12-18T18:00:00.000Z');
Date.now = () => now;
const timers = [];
global.setTimeout = (fn, ms) => { const t = { fn, at: now + ms, every: 0 }; timers.push(t); return t; };
global.setInterval = (fn, ms) => { const t = { fn, at: now + ms, every: ms }; timers.push(t); return t; };
global.clearTimeout = global.clearInterval = (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); };
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
async function advance(ms) {
  const end = now + ms;
  for (;;) {
    timers.sort((a, b) => a.at - b.at);
    const t = timers[0];
    if (!t || t.at > end) break;
    now = t.at;
    if (t.every) t.at += t.every; else timers.shift();
    await t.fn();
    await settle();
  }
  now = end;
}

// ── a stand-in Discord ────────────────────────────────────────────────────────
const OWO = '408785106942164992', KEVIN = '98905635747282944', CHEW = '229299825072537601';
class Coll extends Map {
  filter(fn) { return new Coll([...this].filter(([, v]) => fn(v))); }
  sort(fn) { return new Coll([...this].sort(([, a], [, b]) => fn(a, b))); }
  first() { return this.values().next().value; }
  some(fn) { return [...this.values()].some(fn); }
  find(fn) { return [...this.values()].find(fn); }
  map(fn) { return [...this.values()].map(fn); }
}
const dms = { [KEVIN]: [], [CHEW]: [] };
const guilds = new Coll();
function addGuild(id, name, members) {
  const channel = { id: `9${id.slice(1)}`, type: 0, rawPosition: 0, createInvite: async () => ({ url: `https://discord.gg/i${id.slice(-4)}` }) };
  guilds.set(id, { id, name, members: { cache: new Map(members.map((u) => [u, {}])) }, channels: { cache: new Coll([[channel.id, channel]]) } });
}
// three real servers (their real ids, so the shard sums are the real ones) and one OwO isn't in
addGuild('1581378260837859461', 'Joji and OwO 4', [OWO, KEVIN]);
addGuild('1581647444490584176', 'Joji and OwO 12', [OWO, KEVIN, CHEW]);
addGuild('1581648207530950778', 'Joji and OwO 15', [OWO, KEVIN]);
addGuild('1500000000000000000', 'No OwO here', [KEVIN]);
const SHARD = { s4: 851, s12: 35, s15: 198 }; // what OwO's own "Search by Server ID" says (checked for server 4 on 12-18)
let client;
const fakeDiscord = {
  ChannelType: { GuildText: 0 },
  GatewayIntentBits: { Guilds: 1, GuildMembers: 2, GuildPresences: 4, GuildMessages: 8, DirectMessages: 16 },
  Partials: { Channel: 1 },
  Events: { ClientReady: 'ready', MessageCreate: 'messageCreate' },
  Client: class {
    constructor() {
      client = this; this.handlers = {}; this.guilds = { cache: guilds }; this.user = { id: '1581383309060087982', tag: 'Watcher#0000' };
      this.users = { fetch: async (id) => ({ send: async (t) => { (dms[id] ??= []).push(t); } }) };
    }
    on(ev, fn) { (this.handlers[ev] ??= []).push(fn); }
    once(ev, fn) { this.on(ev, fn); }
    login() { return Promise.resolve('ok'); }
    emit(ev, ...args) { return Promise.all((this.handlers[ev] || []).map((fn) => fn(...args))); }
  },
};
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'discord.js' ? fakeDiscord : load.call(this, request, ...rest); };

// ── a stand-in status page: 5 sharders of 512 shards, like the real one ──────
const HOURS = 3600e3;
let ups = new Map();   // shard -> when it came up (ms); any other shard came up 10 hours before the test starts
let shardCount = 2560, pageDown = false, reads = 0;
const T0 = now;
function page() {
  const out = [{ type: 'redis', cpu: 1 }];
  for (let s = 0; s < shardCount / 512; s++) {
    const shards = [];
    for (let sh = s * 512; sh < (s + 1) * 512; sh++) {
      const up = ups.get(sh) ?? T0 - 10 * HOURS;
      shards.push({ shard: sh, status: 'ready', ping: 42, start: now - up, cluster: Math.floor((sh % 512) / 47), updatedOn: new Date(now).toISOString() });
    }
    out.push({ type: 'owo', sharder: s, min: s * 512, max: s * 512 + 511, shards });
  }
  return out;
}
global.fetch = async (url) => {
  reads++;
  if (url !== 'https://owobot.com/api/status') throw new Error(`unexpected fetch ${url}`);
  if (pageDown) throw new Error('fetch failed');
  const body = page();
  return { ok: true, status: 200, json: async () => body };
};

const said = (who) => dms[who].splice(0); // what one person was sent since the last look
const t = (ms, s) => `<t:${Math.floor(ms / 1000)}:${s}>`;
const link = (id, name) => `[${name}](https://discord.com/channels/${id}/9${id.slice(1)})`;

(async () => {
  require(path.join(__dirname, 'owoWatch.js'));
  const log = []; const realLog = console.log; console.log = (...a) => { log.push(a.join(' ')); };
  const done = () => { console.log = realLog; };

  // 1. it starts: one read notes where every shard stands, then the hello
  await client.emit('ready', client); await settle();
  done(); ok(reads === 1, 'the first read happens at startup'); console.log = (...a) => { log.push(a.join(' ')); };
  let k = said(KEVIN);
  done(); ok(k.length === 1 && k[0] === 'OwO Watch is running. It sees OwO in 3 server(s). `owo dt` works now in 0 of them.', `startup DM: ${k[0]}`); console.log = (...a) => { log.push(a.join(' ')); };
  await advance(5 * 60e3);
  k = said(KEVIN);
  done(); ok(k.length === 0 && dms[CHEW].length === 0 && reads === 6, 'five quiet minutes: a read each minute, no DM'); console.log = (...a) => { log.push(a.join(' ')); };

  // 2. server 4's shard restarts
  const r1 = now + 10e3; ups.set(SHARD.s4, r1);
  await advance(60e3 + 15e3);
  k = said(KEVIN); const c = said(CHEW);
  done();
  ok(k.length === 1 && k[0] === `🔄 OwO restarted in 1 server(s): ${link('1581378260837859461', 'Joji and OwO 4')}\nBack up since ${t(r1, 'T')}, so \`owo dt\` works until ${t(r1 + 6 * HOURS, 't')}`, `restart DM: ${k[0]}`);
  ok(c.length === 1 && c[0] === '🔄 `owo dt` was triggered in **Joji and OwO 4**: https://discord.gg/i9461', `invite DM: ${c[0]}`);
  console.log = (...a) => { log.push(a.join(' ')); };

  // 3. the same shard read again, and a reading 30 s later (rounding): no DM
  ups.set(SHARD.s4, r1 + 30e3);
  await advance(3 * 60e3);
  done(); ok(said(KEVIN).length === 0 && said(CHEW).length === 0, 'a shard read again, or 30 s off, is no restart'); console.log = (...a) => { log.push(a.join(' ')); };

  // 4. two shards restart in one minute: one DM for both, and the invite goes to the server chewslayer is in
  const r2 = now + 5e3, r3 = now + 20e3; ups.set(SHARD.s12, r2); ups.set(SHARD.s15, r3);
  await advance(60e3 + 15e3);
  k = said(KEVIN); const c2 = said(CHEW);
  done();
  ok(k.length === 1 && k[0].startsWith('🔄 OwO restarted in 2 server(s): ') && k[0].includes('Joji and OwO 12') && k[0].includes('Joji and OwO 15') && k[0].endsWith(`Back up since ${t(r2, 'T')}, so \`owo dt\` works until ${t(r2 + 6 * HOURS, 't')}`), `two in one DM, timed from the earlier: ${k[0]}`);
  ok(c2.length === 1 && c2[0] === '🔄 `owo dt` was triggered in **Joji and OwO 12**: https://discord.gg/i4176', `the invite is to the server they're in: ${c2[0]}`);
  console.log = (...a) => { log.push(a.join(' ')); };

  // 5. "@Watcher dt" from Kevin (a DM) and from chewslayer (in a server, mentioning it)
  const channelSays = [];
  const msg = (author, content, guildId = null) => ({ author: { id: author }, content, guildId, mentions: { users: new Map(guildId ? [[client.user.id, {}]] : []) }, channel: { send: async (x) => { channelSays.push(x); } } });
  await client.emit('messageCreate', msg(KEVIN, 'dt')); await settle();
  const dtK = channelSays.splice(0);
  await client.emit('messageCreate', msg(CHEW, '<@1581383309060087982> dt', '1581647444490584176')); await settle();
  const dtC = channelSays.splice(0);
  done();
  ok(dtK.length === 1 && dtK[0] === ['OwO restarted in the past 6 hours in:',
    `- ${link('1581648207530950778', 'Joji and OwO 15')}: ${t(r3, 'R')} (${t(r3, 't')})`,
    `- ${link('1581647444490584176', 'Joji and OwO 12')}: ${t(r2, 'R')} (${t(r2, 't')})`,
    `- ${link('1581378260837859461', 'Joji and OwO 4')}: ${t(r1 + 30e3, 'R')} (${t(r1 + 30e3, 't')})`].join('\n'), `dt for Kevin, newest first:\n${dtK[0]}`);
  ok(dtC.length === 1 && dtC[0].includes('<https://discord.gg/i0778>') && dtC[0].includes('<https://discord.gg/i9461>') && dtC[0].includes(link('1581647444490584176', 'Joji and OwO 12')), `dt for chewslayer has invites to the two he isn't in:\n${dtC[0]}`);
  console.log = (...a) => { log.push(a.join(' ')); };

  // 6. the page can't be read for half an hour: one DM; then it can again: one more, and no restart is made up
  pageDown = true;
  await advance(35 * 60e3);
  k = said(KEVIN);
  done(); ok(k.length === 1 && k[0].startsWith("I haven't been able to read OwO's status page for 30 minutes"), `page down: ${k[0]}`); console.log = (...a) => { log.push(a.join(' ')); };
  pageDown = false;
  await advance(2 * 60e3);
  k = said(KEVIN);
  done(); ok(k.length === 1 && k[0] === "I can read OwO's status page again." && dms[CHEW].length === 0, `page back: ${k.join(' | ')}`); console.log = (...a) => { log.push(a.join(' ')); };

  // 7. OwO changes its number of shards: every server's shard moves, so it starts over without a DM
  shardCount = 3072;
  await advance(3 * 60e3);
  done(); ok(said(KEVIN).length === 0 && said(CHEW).length === 0 && log.some((l) => /3072 shards now \(2560 before\)/.test(l)), 'a new number of shards starts over, no DM'); console.log = (...a) => { log.push(a.join(' ')); };
  shardCount = 2560;
  await advance(60e3);
  said(KEVIN);

  // 8. six hours on, dt has nothing; the "@Watcher test" still answers
  await advance(6 * HOURS);
  await client.emit('messageCreate', msg(KEVIN, 'dt')); await settle();
  const dtLate = channelSays.splice(0);
  await client.emit('messageCreate', msg(KEVIN, '<@1581383309060087982> test', '1581378260837859461')); await settle();
  const testSays = channelSays.splice(0); k = said(KEVIN);
  done();
  ok(dtLate[0] === "OwO hasn't restarted in any of my servers in the past 6 hours.", `dt after 6 hours: ${dtLate[0]}`);
  ok(testSays[0] === 'I sent you a DM.' && k.length === 1 && k[0].startsWith('OwO Watch is running. It sees OwO in 3 server(s).'), `the test: "${testSays[0]}" / ${k[0]}`);

  // 9. the real page, once: which shard each of the 20 servers is on
  if (process.env.LIVE === '1') {
    Object.assign(global, { setTimeout: realTimers.setTimeout, setInterval: realTimers.setInterval, clearTimeout: realTimers.clearTimeout, clearInterval: realTimers.clearInterval });
    Date.now = realTimers.now; // Node's own fetch needs the real timers
    const REAL = { 'Joji and OwO': '1581377150202679388', 'Joji and OwO 4': '1581378260837859461', 'Joji and OwO 12': '1581647444490584176', 'Joji and OwO 15': '1581648207530950778', 'Joji and OwO 10': '1581379916753145993' };
    const status = await (await realFetch('https://owobot.com/api/status', { headers: { 'user-agent': 'OwO Watch test' } })).json();
    const owo = status.filter((s) => s.type === 'owo');
    const count = Math.max(...owo.map((s) => s.max + 1));
    const shardOf = (id) => Number((BigInt(id) >> 22n) % BigInt(count));
    const got = Object.entries(REAL).map(([n, id]) => `${n} ${shardOf(id)}`).join(', ');
    ok(count === 2560 && shardOf(REAL['Joji and OwO 4']) === 851 && shardOf(REAL['Joji and OwO 12']) === 35 && shardOf(REAL['Joji and OwO 15']) === 198, `the real page: ${count} shards; ${got}`);
    const byShard = new Map(owo.flatMap((s) => s.shards.map((sh) => [sh.shard, sh])));
    for (const [n, id] of Object.entries(REAL)) {
      const sh = byShard.get(shardOf(id));
      console.log(`     ${n}: shard ${sh.shard}, up ${(sh.start / HOURS).toFixed(2)} h, so \`owo dt\` ${sh.start < 6 * HOURS ? 'works' : 'does not work'} now`);
    }
  }
  console.log(`${oks} ok, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.log = console.log; console.error('the test crashed:', e); process.exit(1); });
