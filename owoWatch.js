// owoWatch.js — standalone watcher bot.
// DMs you once when OwO restarts in a server this bot shares with it. It reads OwO's own status page
// (https://owobot.com/status, and the list of shards behind it at /api/status) once a minute: every shard, and how long
// it has been up. A server lives on shard (server id >> 22) % the number of shards, the same sum the page's "Search by
// Server ID" does. When the time a server's shard came up moves later, OwO restarted there, and `owo dt` works in that
// server for the next 6 hours (Kevin, 2026-12-18: "It's an event that happens for 6h whenever a shard is restarted").
// Until then the watcher guessed restarts from OwO's presence (OwO going offline, its status text vanishing, its 5-minute
// status refresh moving). A reconnect or a late refresh looks the same, so on Dec 16-18 it sent about 200 DMs, and the
// schedule ones Kevin checked were all false.
// It also DMs you once when the watcher itself starts, so you know its DMs reach you. To test that at any time, mention it
// in one of its servers ("@Watcher test"): it DMs you and says in that channel whether Discord let the DM through.
// "@Watcher dt" lists the servers where OwO restarted in the past 6 hours, read from the status page right then.
// Each restart also goes to one more person (INVITE_USER_ID), with an invite to one of the servers it was in. They can ask
// for that list too, and get invites in it.
//
// Setup:
//   1. npm init -y && npm install discord.js
//   2. Developer Portal → your watcher app → Bot → turn on "Presence Intent" and "Server Members Intent" (they give it the
//      member lists, so it knows which servers OwO and the two people are in)
//   3. Set WATCH_TOKEN to the watcher bot's token, then: node owoWatch.js

const { ChannelType, Client, GatewayIntentBits, Partials, Events } = require('discord.js');

const OWO_ID = '408785106942164992';         // OwO's user ID — confirm via right-click → Copy User ID
const ALERT_USER_ID = '98905635747282944';   // who gets the DM: Kevin's main account (must share a server with this bot)
const INVITE_USER_ID = '229299825072537601';  // who also gets each restart, with an invite (must share a server with this bot too)
const INVITE_S = 6 * 60 * 60;                // how long that invite works: the 6 hours `owo dt` works for
const DEBOUNCE_MS = 15_000;                  // restarts found together = one DM
const STATUS_URL = 'https://owobot.com/api/status'; // OwO's status page's list of shards
const POLL_MS = 60_000;                      // the page is refreshed about once a minute
const DT_MS = 6 * 60 * 60_000;               // `owo dt` works for 6 hours after OwO restarts in a server
const MOVE_MS = 60_000;                      // two reads of one shard can differ a little; a restart moves it far more
const DOWN_POLLS = 30;                       // DM once when the page has been unreadable this many reads in a row

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildPresences,  // with it Discord sends each small server's member list at startup
    GatewayIntentBits.GuildMessages,   // for your messages to it only
    GatewayIntentBits.DirectMessages,
  ],
  partials: [Partials.Channel],        // without it, a DM from you would go unheard
});

let restarts = new Map();    // guildId -> { name, up }: OwO restarted there, waiting for the next DM
const shardUp = new Map();   // guildId -> when OwO's shard for that server came up (ms), as last read
let shardCount = null;       // how many shards OwO has; when that changes every server's shard moves, so it starts over
let failedReads = 0;
let timer = null;

const log = (text) => console.log(`[owoWatch] ${text}`);
const when = (ms) => new Date(ms).toISOString().slice(5, 19).replace('T', ' '); // MM-DD HH:MM:SS, UTC
const at = (ms, style = 'T') => `<t:${Math.floor(ms / 1000)}:${style}>`;

// Resolves to the error when Discord refuses the DM, or undefined when it went through.
async function sendDM(text) {
  try {
    const user = await client.users.fetch(ALERT_USER_ID);
    await user.send(text);
    log(`DM sent: ${text.replace('\n', ' / ')}`);
  } catch (err) {
    console.error('[owoWatch] Could not send alert:', err);
    return err;
  }
}

const serversWithOwO = () => client.guilds.cache.filter((g) => g.members.cache.has(OWO_ID)).size;
const dtNow = () => [...shardUp.values()].filter((up) => Date.now() - up < DT_MS).length;
const sendHello = () => sendDM(`OwO Watch is running. It sees OwO in ${serversWithOwO()} server(s).`
  + (shardCount === null ? " It can't read OwO's status page yet." : ` \`owo dt\` works now in ${dtNow()} of them.`));

const firstChannel = (guild) => guild?.channels.cache.filter((c) => c.type === ChannelType.GuildText).sort((a, b) => a.rawPosition - b.rawPosition).first();

// The server's name as a link that opens it, at its first text channel.
function serverLink([id, { name }]) {
  const channel = firstChannel(client.guilds.cache.get(id));
  return `[${name.replace(/[[\]]/g, '')}](https://discord.com/channels/${id}${channel ? `/${channel.id}` : ''})`;
}

const isIn = (guild) => guild.members.cache.has(INVITE_USER_ID);
// A new invite to a server, or undefined when it has no channel for one. Throws when Discord refuses.
const makeInvite = async (guild) => (await firstChannel(guild)?.createInvite({ maxAge: INVITE_S, unique: true, reason: 'OwO restarted here' }))?.url;

// One DM to INVITE_USER_ID with an invite to one of the servers OwO just restarted in. One they're in already comes first:
// there the link simply opens it. When it can't be done, the log says why, and you hear it once.
let toldInviteFailed = false;
async function sendInvite(servers) {
  const guilds = servers.map(([id]) => client.guilds.cache.get(id)).filter(Boolean);
  guilds.sort((a, b) => isIn(b) - isIn(a));
  let invite, problem;
  for (const guild of guilds) {
    try {
      const url = await makeInvite(guild);
      if (!url) continue;
      invite = { url, name: guild.name };
      break;
    } catch (err) {
      problem = `I can't make an invite in ${guild.name}: ${err.message}`;
      log(problem);
    }
  }
  if (invite) {
    try {
      await (await client.users.fetch(INVITE_USER_ID)).send(`🔄 \`owo dt\` was triggered in **${invite.name}**: ${invite.url}`);
      log(`invite to ${invite.name} sent to ${INVITE_USER_ID}`);
      toldInviteFailed = false;
      return;
    } catch (err) {
      problem = `Discord won't let me DM <@${INVITE_USER_ID}> (${err.message}). They have to be in one of these servers and allow direct messages there.`;
      log(problem);
    }
  }
  if (problem && !toldInviteFailed) { toldInviteFailed = true; await sendDM(`The invite didn't go out. ${problem}`); }
}

function sendRestarts() {
  const links = [];
  for (const r of restarts) { // as many as fit in one message
    if ([...links, serverLink(r)].join(', ').length > 1800) break;
    links.push(serverLink(r));
  }
  const batch = [...restarts.values()];
  sendInvite([...restarts]);
  restarts = new Map();
  timer = null;
  const more = batch.length > links.length ? ` and ${batch.length - links.length} more` : '';
  const up = Math.min(...batch.map((r) => r.up)); // the earliest, so "works until" is never too late
  sendDM(`🔄 OwO restarted in ${batch.length} server(s): ${links.join(', ')}${more}\nBack up since ${at(up)}, so \`owo dt\` works until ${at(up + DT_MS, 't')}`);
}

function restarted({ id, name }, up) {
  restarts.set(id, { name, up });
  timer ??= setTimeout(sendRestarts, DEBOUNCE_MS);
}

// ── OwO's status page ─────────────────────────────────────────────────────────
async function readStatus() {
  const res = await fetch(STATUS_URL, { signal: AbortSignal.timeout(20_000), headers: { 'user-agent': 'OwO Watch (a Discord bot that watches for OwO restarts)' } });
  if (!res.ok) throw new Error(`the page answered ${res.status}`);
  return res.json();
}
// The page's list → { count: how many shards OwO has, servers: guildId -> { shard, up } } for every server the watcher
// shares with OwO, `up` being when that server's shard came up (the page's time of reading less the shard's uptime).
function shardsOf(status) {
  const sharders = (Array.isArray(status) ? status : []).filter((s) => s?.type === 'owo' && Array.isArray(s.shards));
  if (!sharders.length) throw new Error('the page lists no shards');
  const count = Math.max(...sharders.map((s) => s.max + 1));
  const ups = new Map();
  for (const s of sharders) {
    for (const sh of s.shards) {
      const up = Date.parse(sh.updatedOn) - sh.start;
      if (Number.isFinite(up)) ups.set(sh.shard, up);
    }
  }
  const servers = new Map();
  for (const guild of client.guilds.cache.values()) {
    if (!guild.members.cache.has(OWO_ID)) continue;
    const shard = Number((BigInt(guild.id) >> 22n) % BigInt(count));
    if (ups.has(shard)) servers.set(guild.id, { shard, up: ups.get(shard) });
  }
  return { count, servers };
}

// Once a minute: a server whose shard came up later than last time had OwO restart there. The first read only notes
// where every shard stands (a restart from before the watcher started is in "@Watcher dt", not in a DM).
async function checkShards() {
  let seen;
  try { seen = shardsOf(await readStatus()); } catch (err) {
    failedReads++;
    log(`I couldn't read OwO's status page: ${err.message}`);
    if (failedReads === DOWN_POLLS) sendDM(`I haven't been able to read OwO's status page for ${DOWN_POLLS} minutes, so I can't see restarts right now (${err.message}).`);
    return;
  }
  if (failedReads >= DOWN_POLLS) sendDM("I can read OwO's status page again.");
  failedReads = 0;
  if (shardCount !== null && seen.count !== shardCount) {
    log(`OwO has ${seen.count} shards now (${shardCount} before), so every server's shard moved: starting over`);
    shardUp.clear();
  }
  shardCount = seen.count;
  for (const [id, { shard, up }] of seen.servers) {
    const before = shardUp.get(id);
    shardUp.set(id, up);
    if (before === undefined || up - before <= MOVE_MS) continue;
    const guild = client.guilds.cache.get(id);
    log(`${guild.name}: OwO restarted, shard ${shard} up since ${when(up)} UTC (before: ${when(before)})`);
    restarted(guild, up);
  }
}

// For the log only, once an hour: when each server's shard came up.
function logShards() {
  const ups = [...shardUp].map(([id, up]) => `${client.guilds.cache.get(id)?.name} ${when(up)}`);
  log(`OwO's shards for my servers came up at (UTC): ${ups.join(', ') || 'none read yet'}`);
}

// "@Watcher dt": the servers where OwO restarted in the past 6 hours, newest first, read from the status page right then.
async function withInvites(lines) {
  const LINK = /https:\/\/discord\.com\/channels\/(\d+)(?:\/\d+)?/g;
  const invites = new Map(); // server id -> its invite
  for (const [, id] of lines.join('\n').matchAll(LINK)) {
    const guild = client.guilds.cache.get(id);
    if (!guild || isIn(guild) || invites.has(id)) continue;
    try { invites.set(id, await makeInvite(guild)); } catch (err) {
      invites.set(id, undefined);
      log(`I can't make an invite in ${guild.name}: ${err.message}`);
    }
  }
  // For INVITE_USER_ID: an invite in place of the link to each server they aren't in, since that link only opens for
  // members. The < > keep Discord from adding a big card for every invite.
  return lines.map((line) => line.replace(LINK, (link, id) => (invites.get(id) ? `<${invites.get(id)}>` : link)));
}
async function sendRecent(channel, userId) {
  let servers;
  try { servers = shardsOf(await readStatus()).servers; } catch (err) {
    await channel.send(`I can't read OwO's status page right now (${err.message}).`);
    log(`dt: the status page couldn't be read for ${userId}: ${err.message}`);
    return;
  }
  const now = Date.now();
  let lines = [...servers].filter(([, s]) => now - s.up < DT_MS).sort((a, b) => b[1].up - a[1].up)
    .map(([id, s]) => `- ${serverLink([id, client.guilds.cache.get(id)])}: ${at(s.up, 'R')} (${at(s.up, 't')})`);
  if (userId === INVITE_USER_ID) lines = await withInvites(lines);
  let text = lines.length ? 'OwO restarted in the past 6 hours in:' : "OwO hasn't restarted in any of my servers in the past 6 hours.";
  for (const line of lines) {
    if (text.length + line.length < 2000) text += `\n${line}`; // Discord's limit for one message
    else { await channel.send(text); text = line; }
  }
  await channel.send(text);
  log(`dt: listed ${lines.length} for ${userId}`);
}

// You mention the watcher in a server, or DM it: "dt" lists the recent restarts, anything else is the test. INVITE_USER_ID can
// ask for "dt" the same way. Nobody else is answered.
client.on(Events.MessageCreate, async (message) => {
  const userId = message.author.id;
  if (userId !== ALERT_USER_ID && userId !== INVITE_USER_ID) return;
  if (message.guildId && !message.mentions.users.has(client.user.id)) return;
  if (/\bdt\b/i.test(message.content)) {
    try { await sendRecent(message.channel, userId); } catch (err) {
      console.error('[owoWatch] Could not list the restarts:', err);
      await message.channel.send(`I couldn't list the restarts: ${err.message}`).catch(() => {});
    }
    return;
  }
  if (userId !== ALERT_USER_ID) return; // the test is only yours
  const err = await sendHello();
  if (!message.guildId) return; // you DMed it, so its DM is the answer
  const blocked = err?.code === 50278 || err?.code === 50007; // your settings refuse DMs from every server it shares with you
  const answer = !err ? 'I sent you a DM.'
    : blocked ? "Discord won't let me DM you. Turn on **Direct messages** for one of these servers: Settings → Content & Social → Social permissions → pick the server."
      : `My DM to you failed: ${err.message}`;
  await message.channel.send(answer).catch((e) => console.error('[owoWatch] Could not answer in the server:', e));
});

client.once(Events.ClientReady, async (c) => {
  log(`${c.user.tag} watching OwO in ${serversWithOwO()} shared server(s)`);
  if (!c.guilds.cache.some((g) => g.members.cache.has(ALERT_USER_ID))) {
    console.warn(`[owoWatch] WARNING: ${ALERT_USER_ID} is in none of these servers, so Discord will refuse the DMs`);
  }
  if (!c.guilds.cache.some((g) => g.members.cache.has(INVITE_USER_ID))) {
    console.warn(`[owoWatch] WARNING: ${INVITE_USER_ID} is in none of these servers, so Discord will refuse the invites`);
  }
  await checkShards(); // where every shard stands now, before anything can be called a restart
  sendHello();
  logShards();
  setInterval(logShards, 60 * 60_000);
  setInterval(checkShards, POLL_MS);
});

client.login(process.env.WATCH_TOKEN);
