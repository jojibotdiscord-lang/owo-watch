// owoWatch.js — standalone watcher bot.
// DMs you once when OwO has restarted in a server this bot shares with it. A restart shows in one of three ways:
//   slow: OwO goes offline and comes back (going offline on its own sends nothing)
//   fast: OwO is never shown offline, it only loses its status text for a moment
//   hidden: nothing at all shows, but OwO's 5-minute status schedule moves
// It also DMs you once when the watcher itself starts, so you know its DMs reach you. To test that at any time, mention it
// in one of its servers ("@Watcher test"): it DMs you and says in that channel whether Discord let the DM through.
//
// Setup:
//   1. npm init -y && npm install discord.js
//   2. Developer Portal → your watcher app → Bot → turn on "Presence Intent" and "Server Members Intent"
//   3. Set WATCH_TOKEN to the watcher bot's token, then: node owoWatch.js

const { ChannelType, Client, GatewayIntentBits, Partials, Events } = require('discord.js');

const OWO_ID = '408785106942164992';         // OwO's user ID — confirm via right-click → Copy User ID
const ALERT_USER_ID = '98905635747282944';   // who gets the DM: Kevin's main account (must share a server with this bot)
const DEBOUNCE_MS = 15_000;                  // a restart that hits many servers = one DM
const BEAT_MS = 5 * 60_000;                  // OwO sets its status text when it starts, then every 5 minutes
const SLACK_MS = 10_000;                     // how far off that schedule it may be without a restart (the most seen is 1.5 s)

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildPresences,
    GatewayIntentBits.GuildMessages,   // for the test message only
    GatewayIntentBits.DirectMessages,
  ],
  partials: [Partials.Channel],        // without it, a DM from you would go unheard
});

const downSince = new Map(); // guildId -> when OwO went offline there (ms)
let restarts = new Map();    // guildId -> { name, down, up, hidden }: OwO is back, waiting for the next DM (`down` only when it was shown offline)
const beats = new Map();     // guildId -> { at, odd }: when OwO last set its status text on schedule, and the first time it was off it
let timer = null;

const log = (text) => console.log(`[owoWatch] ${text}`);

function duration(ms) {
  const s = Math.max(1, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  if (h) return `${h}h ${m % 60}m`;
  return m ? `${m}m ${s % 60}s` : `${s}s`;
}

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
const sendHello = () => sendDM(`OwO Watch is running. It sees OwO in ${serversWithOwO()} server(s).`);

// The server's name as a link that opens it, at its first text channel.
function serverLink([id, { name }]) {
  const guild = client.guilds.cache.get(id);
  const channel = guild?.channels.cache.filter((c) => c.type === ChannelType.GuildText).sort((a, b) => a.rawPosition - b.rawPosition).first();
  return `[${name.replace(/[[\]]/g, '')}](https://discord.com/channels/${id}${channel ? `/${channel.id}` : ''})`;
}

function sendRestarts() {
  const links = [...restarts].slice(0, 10).map(serverLink).join(', ');
  const batch = [...restarts.values()];
  restarts = new Map();
  timer = null;
  const more = batch.length > 10 ? ` and ${batch.length - 10} more` : '';
  const at = (ms) => `<t:${Math.floor(ms / 1000)}:T>`;
  // From the first server to drop to the last one back, for the ones that were shown offline.
  const slow = batch.filter((r) => r.down !== undefined);
  const down = Math.min(...slow.map((r) => r.down));
  const up = Math.max(...(slow.length ? slow : batch).map((r) => r.up));
  const when = slow.length ? `Went down ${at(down)}, back up after ~${duration(up - down)}`
    : `Back up since ${at(up)}${batch.every((r) => r.hidden) ? ' (spotted from its schedule)' : ''}`;
  sendDM(`🔄 OwO restarted in ${batch.length} server(s): ${links}${more}\n${when}`);
}

function restarted({ id, name }, { down, up = Date.now(), hidden = false } = {}) {
  restarts.set(id, { name, down: restarts.get(id)?.down ?? down, up, hidden });
  beats.delete(id); // its new copy starts a new schedule
  timer ??= setTimeout(sendRestarts, DEBOUNCE_MS);
}

client.on(Events.PresenceUpdate, (oldP, newP) => {
  if (newP.userId !== OWO_ID || !newP.guild) return;
  const { id, name } = newP.guild;
  const wasOffline = oldP?.status === 'offline';

  if (newP.status === 'offline') {
    if (!wasOffline || !downSince.has(id)) downSince.set(id, Date.now()); // a repeat keeps the first time
    log(`${name}: OwO went offline`);
    return;
  }

  const down = downSince.get(id);
  downSince.delete(id);

  // A fast restart. Discord keeps showing a bot online for a while after its program dies, so when OwO's new copy connects
  // in that time it is never offline. But a new copy has no status text ("with N servers") until it has finished loading.
  if (oldP && !wasOffline) {
    const had = oldP.activities.length > 0, has = newP.activities.length > 0;
    if (had && !has) {
      log(`${name}: OwO restarted without going offline (its status text is gone)`);
      restarted(newP.guild);
    } else if (!had && has) {
      log(`${name}: OwO's status text is back`);
    }
    return; // with a `down`, it came back while the watcher was reconnecting, so the time would be wrong
  }

  if (down === undefined) return; // OwO was already down when the watcher started
  log(`${name}: OwO is back online after ~${duration(Date.now() - down)}`);
  restarted(newP.guild, { down });
});

// The test: you mention the watcher in a server, or DM it. Nobody else is answered.
client.on(Events.MessageCreate, async (message) => {
  if (message.author.id !== ALERT_USER_ID) return;
  if (message.guildId && !message.mentions.users.has(client.user.id)) return;
  const err = await sendHello();
  if (!message.guildId) return; // you DMed it, so its DM is the answer
  const blocked = err?.code === 50278 || err?.code === 50007; // your settings refuse DMs from every server it shares with you
  const answer = !err ? 'I sent you a DM.'
    : blocked ? "Discord won't let me DM you. Turn on **Direct messages** for one of these servers: Settings → Content & Social → Social permissions → pick the server."
      : `My DM to you failed: ${err.message}`;
  await message.channel.send(answer).catch((e) => console.error('[owoWatch] Could not answer in the server:', e));
});

// A hidden restart. OwO's 5-minute schedule counts from the moment it starts (so says its public code, and it keeps to it
// within a second or two), so a restart moves it. One refresh off the schedule can be a hiccup or a reconnect. When the next
// one keeps to the new schedule instead of the old, OwO restarted at the first.
const statusSetAt = (guild) => guild.presences.cache.get(OWO_ID)?.activities[0]?.createdTimestamp;
const clock = (ms) => new Date(ms).toISOString().slice(11, 21);
const onSchedule = (a, b) => {
  const rest = Math.abs(b - a) % BEAT_MS;
  return Math.min(rest, BEAT_MS - rest) <= SLACK_MS;
};

function checkSchedules() {
  for (const guild of client.guilds.cache.values()) {
    const at = statusSetAt(guild);
    if (!at) continue; // offline, or without its text: the other two signs see that
    const beat = beats.get(guild.id);
    if (!beat) {
      beats.set(guild.id, { at });
    } else if (at === (beat.odd ?? beat.at)) {
      continue; // nothing new since the last look
    } else if (onSchedule(beat.at, at)) {
      if (beat.odd) log(`${guild.name}: OwO is back on its old schedule, so no restart`);
      beats.set(guild.id, { at });
    } else if (beat.odd && onSchedule(beat.odd, at)) {
      log(`${guild.name}: OwO restarted at ${clock(beat.odd)} UTC (its 5-minute schedule moved)`);
      restarted(guild, { up: beat.odd, hidden: true });
      beats.set(guild.id, { at });
    } else {
      log(`${guild.name}: OwO set its status off schedule (${clock(beat.at)}, then ${clock(at)} UTC). The next one tells if it restarted`);
      beats.set(guild.id, { at: beat.at, odd: at });
    }
  }
}

// For the log only, once an hour: where each server is on that schedule.
function logTimes() {
  const times = client.guilds.cache.map((g) => `${g.name} ${statusSetAt(g) ? clock(statusSetAt(g)) : 'none'}`);
  log(`OwO last set its status at (UTC): ${times.join(', ')}`);
}

client.once(Events.ClientReady, (c) => {
  log(`${c.user.tag} watching OwO in ${serversWithOwO()} shared server(s)`);
  if (!c.guilds.cache.some((g) => g.members.cache.has(ALERT_USER_ID))) {
    console.warn(`[owoWatch] WARNING: ${ALERT_USER_ID} is in none of these servers, so Discord will refuse the DMs`);
  }
  sendHello();
  logTimes();
  setInterval(logTimes, 60 * 60_000);
  checkSchedules();
  setInterval(checkSchedules, 30_000);
});

client.login(process.env.WATCH_TOKEN);
