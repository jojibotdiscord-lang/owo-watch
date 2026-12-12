// owoWatch.js — standalone watcher bot.
// DMs you once when OwO has restarted: it went offline and came back in a server this bot shares with it.
// Going offline on its own sends nothing.
//
// Setup:
//   1. npm init -y && npm install discord.js
//   2. Developer Portal → your watcher app → Bot → turn on "Presence Intent" and "Server Members Intent"
//   3. Set WATCH_TOKEN to the watcher bot's token, then: node owoWatch.js

const { Client, GatewayIntentBits, Events } = require('discord.js');

const OWO_ID = '408785106942164992';         // OwO's user ID — confirm via right-click → Copy User ID
const ALERT_USER_ID = '98905635747282944';   // who gets the DM: Kevin's main account (must share a server with this bot)
const DEBOUNCE_MS = 15_000;                  // a restart that hits many servers = one DM

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildPresences,
  ],
});

const downSince = new Map(); // guildId -> when OwO went offline there (ms)
let restarts = new Map();    // guildId -> { name, down, up }: OwO is back, waiting for the next DM
let timer = null;

function duration(ms) {
  const s = Math.max(1, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  if (h) return `${h}h ${m % 60}m`;
  return m ? `${m}m ${s % 60}s` : `${s}s`;
}

async function sendRestarts() {
  const batch = [...restarts.values()];
  restarts = new Map();
  timer = null;
  // From the first server to drop to the last one back.
  const down = Math.min(...batch.map((r) => r.down));
  const up = Math.max(...batch.map((r) => r.up));
  const names = batch.slice(0, 10).map((r) => r.name).join(', ');
  const more = batch.length > 10 ? ` and ${batch.length - 10} more` : '';
  try {
    const user = await client.users.fetch(ALERT_USER_ID);
    await user.send(
      `🔄 OwO restarted in ${batch.length} server(s): ${names}${more}\n` +
      `Went down <t:${Math.floor(down / 1000)}:T>, back up after ~${duration(up - down)}`,
    );
  } catch (err) {
    console.error('[owoWatch] Could not send alert:', err);
  }
}

client.on(Events.PresenceUpdate, (oldP, newP) => {
  if (newP.userId !== OWO_ID || !newP.guild) return;
  const { id, name } = newP.guild;
  const wasOffline = oldP?.status === 'offline';

  if (newP.status === 'offline') {
    if (!wasOffline || !downSince.has(id)) downSince.set(id, Date.now()); // a repeat keeps the first time
    return;
  }

  const down = downSince.get(id);
  downSince.delete(id);
  if (down === undefined) return;   // an ordinary status change, or OwO was already down when the watcher started
  if (oldP && !wasOffline) return;  // it came back while the watcher was reconnecting, so the time would be wrong

  restarts.set(id, { name, down: Math.min(down, restarts.get(id)?.down ?? down), up: Date.now() });
  timer ??= setTimeout(sendRestarts, DEBOUNCE_MS);
});

client.once(Events.ClientReady, (c) => {
  const shared = c.guilds.cache.filter((g) => g.members.cache.has(OWO_ID)).size;
  console.log(`[owoWatch] ${c.user.tag} watching OwO in ${shared} shared server(s)`);
  if (!c.guilds.cache.some((g) => g.members.cache.has(ALERT_USER_ID))) {
    console.warn(`[owoWatch] WARNING: ${ALERT_USER_ID} is in none of these servers, so Discord will refuse the DMs`);
  }
});

client.login(process.env.WATCH_TOKEN);
