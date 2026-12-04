// Discord bot - One Piece fruit selection (primary + secondary) with ticket approval
// discord.js v14, Node 18+
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const {
  Client, GatewayIntentBits, ChannelType, PermissionFlagsBits,
  EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder, ButtonBuilder, ButtonStyle,
  SlashCommandBuilder, AttachmentBuilder,
} = require('discord.js');

const { TOKEN, GUILD_ID, STAFF_ROLE_ID, TICKET_CATEGORY_ID } = process.env;
// On Railway set DB_PATH=/data/data.json (path on the attached Volume), otherwise data is wiped on every redeploy
let DB_FILE = process.env.DB_PATH || './data.json';
// if DB_PATH points to a folder (e.g. just "/data"), use data.json inside it
if (fs.existsSync(DB_FILE) && fs.statSync(DB_FILE).isDirectory()) DB_FILE = path.join(DB_FILE, 'data.json');
fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });

// ---------- storage (simple JSON file) ----------
const DEFAULT_FRUITS = [
  'Dark', 'Flame', 'Ice', 'Light', 'Magma', 'Rumble', 'Sand', 'Smoke',
  'Barrier', 'Bomb', 'Chop', 'Dough', 'Gravity', 'Love', 'Operation', 'Paw',
  'Quake', 'Revive', 'Rubber', 'Soul', 'String', 'Venom', 'Allosaurus', 'Bison',
  'Falcon', 'Giraffe', 'Leopard', 'Wolf', 'Buddha', 'Dragon', 'Mythical Wolf', 'Phoenix',
];
let db = { fruits: DEFAULT_FRUITS, claims: [], panel: null, nextId: 1 };
if (fs.existsSync(DB_FILE)) db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
const save = () => fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));

// claim = { id, userId, fruit, slot: 'primary'|'secondary', status: 'pending'|'approved', channelId }
const getClaim = (userId, slot) => db.claims.find(c => c.userId === userId && c.slot === slot);
const primaryOf = fruit => db.claims.find(c => c.slot === 'primary' && c.fruit === fruit);

// ---------- panel ----------
const COLOR_GOLD = 0xE8B923;   // treasure gold
const COLOR_RED = 0xC0392B;    // straw-hat red
const COLOR_GREEN = 0x2ECC71;
const { PANEL_IMAGE, PANEL_THUMB } = process.env; // optional image URLs (banner / small icon)

function buildPanel() {
  const total = db.fruits.length;
  const freeCount = db.fruits.filter(f => !primaryOf(f)).length;

  const fmt = f => {
    const p = primaryOf(f);
    if (!p) return `🍈 **${f}**`;
    return p.status === 'approved' ? `🏴‍☠️ **${f}** — <@${p.userId}>` : `⏳ **${f}** — *pending*`;
  };

  // split into up to 3 columns (inline fields)
  const perCol = Math.ceil(total / 3) || 1;
  const fields = [];
  for (let c = 0; c < 3; c++) {
    const part = db.fruits.slice(c * perCol, (c + 1) * perCol);
    if (part.length) fields.push({ name: '\u200b', value: part.map(fmt).join('\n'), inline: true });
  }

  const embed = new EmbedBuilder()
    .setColor(freeCount === 0 ? COLOR_RED : COLOR_GOLD)
    .setTitle('☠️  DEVIL FRUITS OF THE GRAND LINE  ☠️')
    .setDescription(
      '```fix\n⚓ WANTED: A POWER WORTHY OF YOUR CREW ⚓\n```' +
      '🍈 Every pirate may claim **one Primary** and **one Secondary** Devil Fruit.\n' +
      '🏴‍☠️ A **Primary** fruit belongs to **one pirate only** — once it\'s taken, it\'s gone.\n' +
      '📜 Every claim is reviewed by the **Captains** in a ticket.\n\u200b'
    )
    .addFields(fields)
    .addFields({ name: '\u200b', value: `🌊 **${freeCount}** of **${total}** Primary fruits still unclaimed` })
    .setFooter({ text: '🍈 Available   •   ⏳ Pending   •   🏴‍☠️ Claimed' });
  if (PANEL_IMAGE) embed.setImage(PANEL_IMAGE);
  if (PANEL_THUMB) embed.setThumbnail(PANEL_THUMB);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('open_primary').setLabel('Claim Primary').setEmoji('🍈').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId('open_secondary').setLabel('Claim Secondary').setEmoji('🌊').setStyle(ButtonStyle.Primary),
  );
  return { embeds: [embed], components: [row] };
}

// a select menu holds max 25 options, so more fruits are split into several menus (up to 125 fruits)
function buildMenus(slot) {
  const list = slot === 'primary' ? db.fruits.filter(f => !primaryOf(f)) : db.fruits;
  const rows = [];
  for (let n = 0; n < list.length && rows.length < 5; n += 25) {
    const chunk = list.slice(n, n + 25);
    rows.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`pick_${slot}:${rows.length}`)
        .setPlaceholder(`🍈 Fruits ${n + 1}–${n + chunk.length}`)
        .addOptions(chunk.map(f => ({ label: f, value: f, emoji: '🍈' })))
    ));
  }
  return rows;
}

async function refreshPanel(guild) {
  if (!db.panel) return;
  try {
    const ch = await guild.channels.fetch(db.panel.channelId);
    const msg = await ch.messages.fetch(db.panel.messageId);
    await msg.edit(buildPanel());
  } catch (e) { console.error('Could not update the panel:', e.message); }
}

// ---------- client ----------
// GuildMembers is a privileged intent - enable "Server Members Intent" in the Developer Portal (Bot tab)
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers] });

const commands = [
  new SlashCommandBuilder().setName('fruit-panel').setDescription('Posts the fruit selection panel in this channel')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName('logy').setDescription('Posts the auto-updating member log panel in this channel')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName('logs').setDescription('Same as /logy - member log panel')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName('fruit-add').setDescription('Adds fruits to the list (several at once, separated by commas)')
    .addStringOption(o => o.setName('name').setDescription('Fruit name(s)').setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName('fruit-remove').setDescription('Removes a fruit from the list (and frees it)')
    .addStringOption(o => o.setName('name').setDescription('Fruit name').setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName('fruit-release').setDescription("Frees a player's fruit")
    .addUserOption(o => o.setName('player').setDescription('Player').setRequired(true))
    .addStringOption(o => o.setName('slot').setDescription('Which slot').setRequired(true)
      .addChoices({ name: 'primary', value: 'primary' }, { name: 'secondary', value: 'secondary' }))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
].map(c => c.toJSON());

// ---------- member log panel (/logy) ----------
const LOGS_PER_PAGE = 8; // 8 members = 4 rows of kick/ban buttons (2 members per row) + 1 navigation row
const esc = t => t.replace(/([*_~`|>\\])/g, '\\$1');
const ts = ms => Math.floor(ms / 1000);

function buildLogs(guild) {
  const members = [...guild.members.cache.values()]
    .sort((a, b) => (b.joinedTimestamp || 0) - (a.joinedTimestamp || 0)); // newest first
  const pages = Math.max(1, Math.ceil(members.length / LOGS_PER_PAGE));
  const page = Math.min(Math.max(db.logPanel?.page || 0, 0), pages - 1);
  if (db.logPanel) db.logPanel.page = page;
  const slice = members.slice(page * LOGS_PER_PAGE, (page + 1) * LOGS_PER_PAGE);

  const blocks = slice.map((m, idx) => {
    const joined = m.joinedTimestamp ? `<t:${ts(m.joinedTimestamp)}:f> (<t:${ts(m.joinedTimestamp)}:R>)` : 'unknown';
    const created = `<t:${ts(m.user.createdTimestamp)}:D> (<t:${ts(m.user.createdTimestamp)}:R>)`;
    const roles = m.roles.cache.filter(r => r.id !== guild.id).sort((a, b) => b.position - a.position).map(r => `<@&${r.id}>`);
    const rolesText = roles.length
      ? roles.slice(0, 6).join(' ') + (roles.length > 6 ? ` +${roles.length - 6} more` : '')
      : '*no roles*';
    return `**${idx + 1}.** ${m.user.bot ? '🤖 ' : ''}**${esc(m.displayName)}** (<@${m.id}>)\n` +
      `📥 Joined: ${joined}\n🎂 Account created: ${created}\n🎭 Roles: ${rolesText}`;
  });

  const embed = new EmbedBuilder()
    .setColor(COLOR_GOLD)
    .setTitle('📜 CREW REGISTRY')
    .setDescription((blocks.join('\n\n') || '*No members.*').slice(0, 4000))
    .setFooter({ text: `Page ${page + 1}/${pages} • ${members.length} members • updates automatically` });

  const rows = [];
  for (let n = 0; n < slice.length; n += 2) {
    const row = new ActionRowBuilder();
    for (let k = n; k < Math.min(n + 2, slice.length); k++) {
      const m = slice[k];
      row.addComponents(
        new ButtonBuilder().setCustomId(`mod:kick:${m.id}`).setLabel(`Kick ${k + 1}`).setEmoji('👢')
          .setStyle(ButtonStyle.Secondary).setDisabled(!m.kickable),
        new ButtonBuilder().setCustomId(`mod:ban:${m.id}`).setLabel(`Ban ${k + 1}`).setEmoji('🔨')
          .setStyle(ButtonStyle.Danger).setDisabled(!m.bannable),
      );
    }
    rows.push(row);
  }
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('logs_prev').setEmoji('◀️').setStyle(ButtonStyle.Primary).setDisabled(page === 0),
    new ButtonBuilder().setCustomId('logs_refresh').setLabel('Refresh').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('logs_next').setEmoji('▶️').setStyle(ButtonStyle.Primary).setDisabled(page >= pages - 1),
  ));
  return { embeds: [embed], components: rows };
}

async function refreshLogs(guild) {
  if (!db.logPanel?.messageId) return;
  try {
    const ch = await guild.channels.fetch(db.logPanel.channelId);
    const msg = await ch.messages.fetch(db.logPanel.messageId);
    await msg.edit(buildLogs(guild));
    save();
  } catch (e) { console.error('Could not update the member log panel:', e.message); }
}

// several joins in a row are merged into one edit (max once per 3 s)
let logTimer = null;
function scheduleLogRefresh(guild) {
  if (!db.logPanel?.messageId || logTimer) return;
  logTimer = setTimeout(async () => { logTimer = null; await refreshLogs(guild); }, 3000);
}
client.on('guildMemberAdd', m => scheduleLogRefresh(m.guild));
client.on('guildMemberRemove', m => scheduleLogRefresh(m.guild));
client.on('guildMemberUpdate', (o, n) => scheduleLogRefresh(n.guild)); // role / nickname changes

// checks before a kick / ban from the panel; returns an error text or null
async function checkModAction(i, action, targetId) {
  const perm = action === 'kick' ? PermissionFlagsBits.KickMembers : PermissionFlagsBits.BanMembers;
  if (!i.member.permissions.has(perm))
    return `You need the "${action === 'kick' ? 'Kick' : 'Ban'} Members" permission for that.`;
  if (targetId === i.user.id) return "You can't do that to yourself.";
  if (targetId === client.user.id) return "I won't do that to myself.";
  if (targetId === i.guild.ownerId) return "You can't do that to the server owner.";
  const target = await i.guild.members.fetch(targetId).catch(() => null);
  if (!target) return 'This member is no longer on the server.';
  if (i.user.id !== i.guild.ownerId && i.member.roles.highest.comparePositionTo(target.roles.highest) <= 0)
    return 'That member has the same or a higher role than you.';
  if (action === 'kick' ? !target.kickable : !target.bannable)
    return "I can't do that – my role must be above that member's highest role.";
  return null;
}

client.once('ready', async () => {
  const guild = await client.guilds.fetch(GUILD_ID);
  await guild.commands.set(commands);
  await guild.members.fetch().catch(e => console.error('Could not fetch members (is Server Members Intent enabled?):', e.message));
  await refreshLogs(guild);
  console.log(`Logged in as ${client.user.tag}`);
});

// staff = has the staff role OR is a server admin / has Manage Server
const isStaff = member =>
  member.roles.cache.has(STAFF_ROLE_ID) || member.permissions.has(PermissionFlagsBits.ManageGuild);
const slotName = s => (s === 'primary' ? 'primary' : 'secondary');

client.on('interactionCreate', async i => {
  try {
    // ----- slash commands -----
    if (i.isChatInputCommand()) {
      if (!isStaff(i.member)) return i.reply({ content: "You don't have permission to do that.", ephemeral: true });

      if (i.commandName === 'fruit-panel') {
        // banner is attached to the SAME message as the panel (file banner.png lies next to index.js)
        // Discord shows an attached image above the embed; later panel edits keep the attachment
        const bannerPath = path.join(__dirname, 'banner.png');
        const payload = buildPanel();
        if (fs.existsSync(bannerPath)) payload.files = [new AttachmentBuilder(bannerPath, { name: 'banner.png' })];
        const msg = await i.channel.send(payload);
        db.panel = { channelId: i.channel.id, messageId: msg.id };
        save();
        return i.reply({ content: 'Panel sent.', ephemeral: true });
      }
      if (i.commandName === 'logy' || i.commandName === 'logs') {
        await i.deferReply({ ephemeral: true });
        await i.guild.members.fetch();
        db.logPanel = { channelId: i.channel.id, messageId: null, page: 0 };
        const msg = await i.channel.send(buildLogs(i.guild));
        db.logPanel.messageId = msg.id;
        save();
        return i.editReply('Member log panel sent. It updates automatically when someone joins, leaves or changes roles.');
      }
      if (i.commandName === 'fruit-add') {
        // several fruits can be added at once, separated by commas
        const names = i.options.getString('name').split(',').map(x => x.trim()).filter(Boolean);
        let added = 0;
        for (const n of names) {
          if (db.fruits.includes(n) || db.fruits.length >= 125) continue;
          db.fruits.push(n); added++;
        }
        save(); await refreshPanel(i.guild);
        return i.reply({ content: `Fruits added: ${added} (duplicates were skipped).`, ephemeral: true });
      }
      if (i.commandName === 'fruit-remove') {
        const n = i.options.getString('name');
        db.fruits = db.fruits.filter(f => f !== n);
        db.claims = db.claims.filter(c => c.fruit !== n);
        save(); await refreshPanel(i.guild);
        return i.reply({ content: `Removed: ${n}`, ephemeral: true });
      }
      if (i.commandName === 'fruit-release') {
        const u = i.options.getUser('player'); const slot = i.options.getString('slot');
        const c = getClaim(u.id, slot);
        if (!c) return i.reply({ content: "This player doesn't have anything in that slot.", ephemeral: true });
        db.claims = db.claims.filter(x => x !== c);
        save(); await refreshPanel(i.guild);
        return i.reply({ content: `Freed: ${c.fruit} (${slotName(slot)}) from ${u}.`, ephemeral: true });
      }
    }

    // ----- panel button -> opens the selection just for that person -----
    if (i.isButton() && (i.customId === 'open_primary' || i.customId === 'open_secondary')) {
      const slot = i.customId === 'open_primary' ? 'primary' : 'secondary';
      if (getClaim(i.user.id, slot))
        return i.reply({ content: `You already have a ${slotName(slot)} fruit. If you want to change it, contact the staff.`, ephemeral: true });
      const rows = buildMenus(slot);
      if (!rows.length) return i.reply({ content: 'There are no available fruits left.', ephemeral: true });
      return i.reply({ content: `Choose your ${slotName(slot)} fruit:`, components: rows, ephemeral: true });
    }

    // ----- fruit selection -----
    if (i.isStringSelectMenu() && /^pick_(primary|secondary):\d+$/.test(i.customId)) {
      const slot = i.customId.startsWith('pick_primary') ? 'primary' : 'secondary';
      const fruit = i.values[0];
      const userId = i.user.id;

      // all checks + the write happen synchronously so two people can't grab the same fruit at once
      if (!db.fruits.includes(fruit)) return i.reply({ content: "This fruit doesn't exist anymore.", ephemeral: true });
      if (getClaim(userId, slot))
        return i.reply({ content: `You already have a ${slotName(slot)} fruit. If you want to change it, contact the staff.`, ephemeral: true });
      if (slot === 'primary' && primaryOf(fruit))
        return i.reply({ content: 'This primary fruit is already taken.', ephemeral: true });
      if (slot === 'secondary' && getClaim(userId, 'primary')?.fruit === fruit)
        return i.reply({ content: "Your secondary fruit can't be the same as your primary.", ephemeral: true });

      const claim = { id: db.nextId++, userId, fruit, slot, status: 'pending', channelId: null };
      db.claims.push(claim); save();
      await i.deferReply({ ephemeral: true });

      try {
        const channel = await i.guild.channels.create({
          name: `fruit-${i.user.username}`.slice(0, 90),
          type: ChannelType.GuildText,
          parent: TICKET_CATEGORY_ID || null,
          permissionOverwrites: [
            { id: i.guild.id, deny: [PermissionFlagsBits.ViewChannel] },
            { id: userId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages] },
            { id: STAFF_ROLE_ID, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages] },
            { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageChannels] },
          ],
        });
        claim.channelId = channel.id; save();

        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`approve:${claim.id}`).setLabel('Approve').setEmoji('⚓').setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId(`reject:${claim.id}`).setLabel('Reject').setEmoji('☠️').setStyle(ButtonStyle.Danger),
        );
        await channel.send({
          content: `<@${userId}> <@&${STAFF_ROLE_ID}>`,
          embeds: [new EmbedBuilder().setColor(COLOR_GOLD)
            .setTitle('📜 WANTED — Devil Fruit Claim')
            .setDescription(`🏴‍☠️ **Pirate:** <@${userId}>\n🍈 **Fruit:** ${fruit}\n⚓ **Slot:** ${slotName(slot)}\n\nCaptains, will this pirate get the fruit?`)],
          components: [row],
        });
        await refreshPanel(i.guild);
        return i.editReply(`Request sent, ticket: ${channel}`);
      } catch (e) {
        db.claims = db.claims.filter(c => c !== claim); save();
        console.error(e);
        return i.editReply('Could not create the ticket, please try again.');
      }
    }

    // ----- member log panel: pages / refresh -----
    if (i.isButton() && /^logs_(prev|next|refresh)$/.test(i.customId)) {
      if (!isStaff(i.member)) return i.reply({ content: 'Only staff can use this panel.', ephemeral: true });
      await i.deferUpdate();
      if (!db.logPanel) db.logPanel = { channelId: i.channel.id, messageId: i.message.id, page: 0 };
      if (i.customId === 'logs_prev') db.logPanel.page = Math.max(0, (db.logPanel.page || 0) - 1);
      if (i.customId === 'logs_next') db.logPanel.page = (db.logPanel.page || 0) + 1;
      if (i.customId === 'logs_refresh') await i.guild.members.fetch();
      save();
      return i.editReply(buildLogs(i.guild));
    }

    // ----- kick / ban buttons: first a confirmation only the clicker sees -----
    if (i.isButton() && /^mod:(kick|ban):\d+$/.test(i.customId)) {
      const [, action, targetId] = i.customId.split(':');
      const err = await checkModAction(i, action, targetId);
      if (err) return i.reply({ content: err, ephemeral: true });
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`modok:${action}:${targetId}`).setLabel(`Confirm ${action}`).setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('modno').setLabel('Cancel').setStyle(ButtonStyle.Secondary),
      );
      return i.reply({ content: `Are you sure you want to **${action}** <@${targetId}>?`, components: [row], ephemeral: true });
    }
    if (i.isButton() && i.customId === 'modno') return i.update({ content: 'Cancelled.', components: [] });
    if (i.isButton() && /^modok:(kick|ban):\d+$/.test(i.customId)) {
      const [, action, targetId] = i.customId.split(':');
      const err = await checkModAction(i, action, targetId); // re-check, things may have changed
      if (err) return i.update({ content: err, components: [] });
      const target = await i.guild.members.fetch(targetId);
      const reason = `${action} via member panel by ${i.user.username}`;
      if (action === 'kick') await target.kick(reason); else await target.ban({ reason });
      return i.update({ content: `✅ ${action === 'kick' ? 'Kicked' : 'Banned'} **${esc(target.displayName)}**.`, components: [] });
    }

    // ----- approve / reject -----
    if (i.isButton() && /^(approve|reject):\d+$/.test(i.customId)) {
      if (!isStaff(i.member)) return i.reply({ content: 'Only staff can decide on requests.', ephemeral: true });
      const [action, idStr] = i.customId.split(':');
      const claim = db.claims.find(c => c.id === Number(idStr));
      if (!claim || claim.status !== 'pending')
        return i.reply({ content: 'This request has already been handled.', ephemeral: true });

      if (action === 'approve') {
        claim.status = 'approved'; save();
        await i.update({ components: [], content: `⚓ **Claim approved** by ${i.user} — <@${claim.userId}> now holds the **${claim.fruit}** fruit. Welcome aboard! 🏴‍☠️` });
      } else {
        db.claims = db.claims.filter(c => c !== claim); save();
        await i.update({ components: [], content: `☠️ **Claim rejected** by ${i.user} — the **${claim.fruit}** fruit drifts back into the sea and is available again.` });
      }
      await refreshPanel(i.guild);
      setTimeout(() => i.channel.delete().catch(() => {}), 15000); // the ticket is deleted after 15 s
    }
  } catch (e) {
    console.error(e);
    if (i.isRepliable() && !i.replied && !i.deferred) i.reply({ content: 'Something went wrong.', ephemeral: true }).catch(() => {});
  }
});

client.login(TOKEN);
