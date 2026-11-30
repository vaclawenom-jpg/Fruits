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
const client = new Client({ intents: [GatewayIntentBits.Guilds] });

const commands = [
  new SlashCommandBuilder().setName('fruit-panel').setDescription('Posts the fruit selection panel in this channel')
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

client.once('ready', async () => {
  const guild = await client.guilds.fetch(GUILD_ID);
  await guild.commands.set(commands);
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
