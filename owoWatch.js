// owoWatch.js — standalone watcher bot.
// DMs you when OwO goes offline / comes back in any server this bot shares with it.
//
// Setup:
//   1. npm init -y && npm install discord.js
//   2. Developer Portal → your watcher app → Bot → turn on "Presence Intent" and "Server Members Intent"
//   3. Set WATCH_TOKEN to the watcher bot's token, then: node owoWatch.js

const { Client, GatewayIntentBits, Events } = require('discord.js');

const OWO_ID = '408785106942164992';         // OwO's user ID — confirm via right-click → Copy User ID
const ALERT_USER_ID = '285913220944756738';  // who gets the DM
const DEBOUNCE_MS = 15_000;                  // a restart that hits many servers = one DM

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildPresences,
  ],
});

const lastStatus = new Map(); // guildId -> 'online' | 'offline'
let pending = { down: new Set(), up: new Set() };
let timer = null;

function queue(kind, guild) {
  pending[kind].add(guild.name);
  if (timer) return;
  timer = setTimeout(async () => {
    const { down, up } = pending;
    pending = { down: new Set(), up: new Set() };
    timer = null;
    const lines = [];
    if (down.size) lines.push(`🔴 OwO went offline in ${down.size} server(s): ${[...down].slice(0, 10).join(', ')}`);
    if (up.size) lines.push(`🟢 OwO came back in ${up.size} server(s): ${[...up].slice(0, 10).join(', ')}`);
    try {
      const user = await client.users.fetch(ALERT_USER_ID);
      await user.send(`${lines.join('\n')}\n<t:${Math.floor(Date.now() / 1000)}:T>`);
    } catch (err) {
      console.error('[owoWatch] Could not send alert:', err);
    }
  }, DEBOUNCE_MS);
}

client.on(Events.PresenceUpdate, (oldP, newP) => {
  if (newP.userId !== OWO_ID || !newP.guild) return;
  const now = newP.status === 'offline' ? 'offline' : 'online';
  const before = lastStatus.get(newP.guild.id) ?? (oldP?.status === 'offline' ? 'offline' : 'online');
  lastStatus.set(newP.guild.id, now);
  if (before === now) return;
  queue(now === 'offline' ? 'down' : 'up', newP.guild);
});

client.once(Events.ClientReady, (c) => {
  const shared = c.guilds.cache.filter((g) => g.members.cache.has(OWO_ID)).size;
  console.log(`[owoWatch] ${c.user.tag} watching OwO in ${shared} shared server(s)`);
});

client.login(process.env.WATCH_TOKEN);
