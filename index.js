// Discord bot - výběr ovocí z One Piece (primární + sekundární) se schvalováním přes ticket
// discord.js v14, Node 18+
require('dotenv').config();
const fs = require('fs');
const {
  Client, GatewayIntentBits, ChannelType, PermissionFlagsBits,
  EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder, ButtonBuilder, ButtonStyle,
  SlashCommandBuilder,
} = require('discord.js');

const { TOKEN, GUILD_ID, STAFF_ROLE_ID, TICKET_CATEGORY_ID } = process.env;
// Na Railway nastav DB_PATH=/data/data.json (cesta na připojený Volume), jinak se data po redeployi smažou
const path = require('path');
let DB_FILE = process.env.DB_PATH || './data.json';
// když DB_PATH ukazuje na složku (třeba jen "/data"), použij v ní data.json
if (fs.existsSync(DB_FILE) && fs.statSync(DB_FILE).isDirectory()) DB_FILE = path.join(DB_FILE, 'data.json');
fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });

// ---------- úložiště (jednoduchý JSON soubor) ----------
const DEFAULT_FRUITS = [
  'Gomu Gomu no Mi', 'Mera Mera no Mi', 'Hie Hie no Mi', 'Yami Yami no Mi',
  'Pika Pika no Mi', 'Magu Magu no Mi', 'Goro Goro no Mi', 'Suna Suna no Mi',
  'Hito Hito no Mi', 'Ope Ope no Mi',
];
let db = { fruits: DEFAULT_FRUITS, claims: [], panel: null, nextId: 1 };
if (fs.existsSync(DB_FILE)) db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
const save = () => fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));

// claim = { id, userId, fruit, slot: 'primary'|'secondary', status: 'pending'|'approved', channelId }
const getClaim = (userId, slot) => db.claims.find(c => c.userId === userId && c.slot === slot);
const primaryOf = fruit => db.claims.find(c => c.slot === 'primary' && c.fruit === fruit);

// ---------- panel ----------
function buildPanel() {
  const lines = db.fruits.map(f => {
    const p = primaryOf(f);
    if (!p) return `🟢 **${f}** – volné`;
    return p.status === 'approved'
      ? `🔴 **${f}** – obsazeno (<@${p.userId}>)`
      : `🟡 **${f}** – čeká na schválení`;
  });
  const embed = new EmbedBuilder()
    .setTitle('🍈 Výběr ovocí')
    .setDescription(
      'Každý má **1 primární** a **1 sekundární** ovoce.\n' +
      'Primární ovoce může mít jen jeden člověk. Výběr schvaluje vedení přes ticket.\n\n' +
      lines.join('\n')
    );

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('open_primary').setLabel('Vybrat primární').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('open_secondary').setLabel('Vybrat sekundární').setStyle(ButtonStyle.Secondary),
  );
  return { embeds: [embed], components: [row] };
}

// select menu unese max 25 položek, takže víc ovoce se rozdělí do více menu (až 125 ovoce)
function buildMenus(slot) {
  const list = slot === 'primary' ? db.fruits.filter(f => !primaryOf(f)) : db.fruits;
  const rows = [];
  for (let n = 0; n < list.length && rows.length < 5; n += 25) {
    const chunk = list.slice(n, n + 25);
    rows.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`pick_${slot}:${rows.length}`)
        .setPlaceholder(`Ovoce ${n + 1}–${n + chunk.length}`)
        .addOptions(chunk.map(f => ({ label: f, value: f })))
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
  } catch (e) { console.error('Panel se nepodařilo aktualizovat:', e.message); }
}

// ---------- klient ----------
const client = new Client({ intents: [GatewayIntentBits.Guilds] });

const commands = [
  new SlashCommandBuilder().setName('fruit-panel').setDescription('Pošle panel pro výběr ovoce do tohoto kanálu')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName('fruit-add').setDescription('Přidá ovoce do seznamu (víc najednou oddělené čárkou)')
    .addStringOption(o => o.setName('nazev').setDescription('Název ovoce').setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName('fruit-remove').setDescription('Odebere ovoce ze seznamu (a uvolní ho)')
    .addStringOption(o => o.setName('nazev').setDescription('Název ovoce').setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName('fruit-release').setDescription('Uvolní ovoce hráči')
    .addUserOption(o => o.setName('hrac').setDescription('Hráč').setRequired(true))
    .addStringOption(o => o.setName('slot').setDescription('Který slot').setRequired(true)
      .addChoices({ name: 'primární', value: 'primary' }, { name: 'sekundární', value: 'secondary' }))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
].map(c => c.toJSON());

client.once('ready', async () => {
  const guild = await client.guilds.fetch(GUILD_ID);
  await guild.commands.set(commands);
  console.log(`Přihlášen jako ${client.user.tag}`);
});

const isStaff = member => member.roles.cache.has(STAFF_ROLE_ID);
const slotName = s => (s === 'primary' ? 'primární' : 'sekundární');

client.on('interactionCreate', async i => {
  try {
    // ----- slash příkazy -----
    if (i.isChatInputCommand()) {
      if (!isStaff(i.member)) return i.reply({ content: 'Na tohle nemáš oprávnění.', ephemeral: true });

      if (i.commandName === 'fruit-panel') {
        const msg = await i.channel.send(buildPanel());
        db.panel = { channelId: i.channel.id, messageId: msg.id };
        save();
        return i.reply({ content: 'Panel odeslán.', ephemeral: true });
      }
      if (i.commandName === 'fruit-add') {
        // jde zadat víc ovoce najednou oddělených čárkou
        const names = i.options.getString('nazev').split(',').map(x => x.trim()).filter(Boolean);
        let added = 0;
        for (const n of names) {
          if (db.fruits.includes(n) || db.fruits.length >= 125) continue;
          db.fruits.push(n); added++;
        }
        save(); await refreshPanel(i.guild);
        return i.reply({ content: `Přidáno ovoce: ${added} (duplicity se přeskočily).`, ephemeral: true });
      }
      if (i.commandName === 'fruit-remove') {
        const n = i.options.getString('nazev');
        db.fruits = db.fruits.filter(f => f !== n);
        db.claims = db.claims.filter(c => c.fruit !== n);
        save(); await refreshPanel(i.guild);
        return i.reply({ content: `Odebráno: ${n}`, ephemeral: true });
      }
      if (i.commandName === 'fruit-release') {
        const u = i.options.getUser('hrac'); const slot = i.options.getString('slot');
        const c = getClaim(u.id, slot);
        if (!c) return i.reply({ content: 'Tenhle hráč tam nic nemá.', ephemeral: true });
        db.claims = db.claims.filter(x => x !== c);
        save(); await refreshPanel(i.guild);
        return i.reply({ content: `Uvolněno: ${c.fruit} (${slotName(slot)}) od ${u}.`, ephemeral: true });
      }
    }

    // ----- tlačítko na panelu -> otevře výběr jen pro daného člověka -----
    if (i.isButton() && (i.customId === 'open_primary' || i.customId === 'open_secondary')) {
      const slot = i.customId === 'open_primary' ? 'primary' : 'secondary';
      if (getClaim(i.user.id, slot))
        return i.reply({ content: `Už máš ${slotName(slot)} ovoce. Pokud ho chceš změnit, napiš vedení.`, ephemeral: true });
      const rows = buildMenus(slot);
      if (!rows.length) return i.reply({ content: 'Žádné volné ovoce už není.', ephemeral: true });
      return i.reply({ content: `Vyber ${slotName(slot)} ovoce:`, components: rows, ephemeral: true });
    }

    // ----- výběr ovoce -----
    if (i.isStringSelectMenu() && /^pick_(primary|secondary):\d+$/.test(i.customId)) {
      const slot = i.customId.startsWith('pick_primary') ? 'primary' : 'secondary';
      const fruit = i.values[0];
      const userId = i.user.id;

      // všechny kontroly + zápis proběhnou synchronně, aby si ovoce nezabrali dva lidi zároveň
      if (!db.fruits.includes(fruit)) return i.reply({ content: 'Tohle ovoce už neexistuje.', ephemeral: true });
      if (getClaim(userId, slot))
        return i.reply({ content: `Už máš ${slotName(slot)} ovoce. Pokud ho chceš změnit, napiš vedení.`, ephemeral: true });
      if (slot === 'primary' && primaryOf(fruit))
        return i.reply({ content: 'Tohle primární ovoce je už zabrané.', ephemeral: true });
      if (slot === 'secondary' && getClaim(userId, 'primary')?.fruit === fruit)
        return i.reply({ content: 'Sekundární nemůže být stejné jako tvoje primární.', ephemeral: true });

      const claim = { id: db.nextId++, userId, fruit, slot, status: 'pending', channelId: null };
      db.claims.push(claim); save();
      await i.deferReply({ ephemeral: true });

      try {
        const channel = await i.guild.channels.create({
          name: `ovoce-${i.user.username}`.slice(0, 90),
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
          new ButtonBuilder().setCustomId(`approve:${claim.id}`).setLabel('Schválit').setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId(`reject:${claim.id}`).setLabel('Zamítnout').setStyle(ButtonStyle.Danger),
        );
        await channel.send({
          content: `<@${userId}> <@&${STAFF_ROLE_ID}>`,
          embeds: [new EmbedBuilder().setTitle('Žádost o ovoce')
            .setDescription(`Hráč: <@${userId}>\nOvoce: **${fruit}**\nSlot: **${slotName(slot)}**`)],
          components: [row],
        });
        await refreshPanel(i.guild);
        return i.editReply(`Žádost odeslána, ticket: ${channel}`);
      } catch (e) {
        db.claims = db.claims.filter(c => c !== claim); save();
        console.error(e);
        return i.editReply('Nepodařilo se vytvořit ticket, zkus to znovu.');
      }
    }

    // ----- schválit / zamítnout -----
    if (i.isButton() && /^(approve|reject):\d+$/.test(i.customId)) {
      if (!isStaff(i.member)) return i.reply({ content: 'Rozhodovat může jen vedení.', ephemeral: true });
      const [action, idStr] = i.customId.split(':');
      const claim = db.claims.find(c => c.id === Number(idStr));
      if (!claim || claim.status !== 'pending')
        return i.reply({ content: 'Tahle žádost už je vyřízená.', ephemeral: true });

      if (action === 'approve') {
        claim.status = 'approved'; save();
        await i.update({ components: [], content: `✅ Schváleno (${i.user}): **${claim.fruit}** pro <@${claim.userId}>` });
      } else {
        db.claims = db.claims.filter(c => c !== claim); save();
        await i.update({ components: [], content: `❌ Zamítnuto (${i.user}): **${claim.fruit}** je znovu volné.` });
      }
      await refreshPanel(i.guild);
      setTimeout(() => i.channel.delete().catch(() => {}), 15000); // ticket se po 15 s smaže
    }
  } catch (e) {
    console.error(e);
    if (i.isRepliable() && !i.replied && !i.deferred) i.reply({ content: 'Něco se pokazilo.', ephemeral: true }).catch(() => {});
  }
});

client.login(TOKEN);
