require('dotenv').config();
const {
  Client,
  GatewayIntentBits,
  Events,
  ChannelType,
  PermissionFlagsBits,
  PermissionsBitField,
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  EmbedBuilder,
  MessageFlags,
} = require('discord.js');

// ====== 設定 ======
const LOG_CHANNEL_NAME = 'ticket-log';           // 紀錄頻道名稱
const TOPIC_PREFIX = 'ticket-owner:';            // 用頻道主題記錄開單者，免資料庫
const STAFF_ROLE_ID = process.env.STAFF_ROLE_ID || null;           // 選填：客服身分組
const TICKET_CATEGORY_ID = process.env.TICKET_CATEGORY_ID || null; // 選填：ticket 放在哪個分類

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

// ====== 工具函式 ======
function getLogChannel(guild) {
  return guild.channels.cache.find(
    (c) => c.type === ChannelType.GuildText && c.name === LOG_CHANNEL_NAME,
  );
}

async function sendLog(guild, embed) {
  const ch = getLogChannel(guild);
  if (!ch) return console.warn(`[${guild.name}] 找不到 #${LOG_CHANNEL_NAME}，請先執行 /setup-ticket`);
  await ch.send({ embeds: [embed] }).catch((e) => console.error('寫入紀錄失敗：', e));
}

function findOpenTicket(guild, userId) {
  return guild.channels.cache.find(
    (c) => c.type === ChannelType.GuildText && c.topic === `${TOPIC_PREFIX}${userId}`,
  );
}

function safeName(name) {
  const cleaned = name.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  return cleaned || null;
}

function isStaff(member) {
  return (
    member.permissions.has(PermissionFlagsBits.Administrator) ||
    member.permissions.has(PermissionFlagsBits.ManageChannels) ||
    (STAFF_ROLE_ID && member.roles.cache.has(STAFF_ROLE_ID))
  );
}

// ====== 註冊斜線指令（每個伺服器，立即生效） ======
const commands = [
  new SlashCommandBuilder()
    .setName('setup-ticket')
    .setDescription('在此頻道建立開單面板（僅管理員）')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false)
    .toJSON(),
];

async function registerCommands(guild) {
  try {
    await guild.commands.set(commands);
    console.log(`已註冊指令：${guild.name}`);
  } catch (e) {
    console.error(`註冊指令失敗（${guild.name}）：`, e.message);
  }
}

client.once(Events.ClientReady, async (c) => {
  console.log(`✅ PsyTicket 已上線：${c.user.tag}`);
  for (const guild of c.guilds.cache.values()) await registerCommands(guild);
});
client.on(Events.GuildCreate, registerCommands);

// ====== 互動處理 ======
client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (!interaction.guild) return;

    // --- /setup-ticket ---
    if (interaction.isChatInputCommand() && interaction.commandName === 'setup-ticket') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const guild = interaction.guild;

      // 建立 ticket-log（若不存在），只有管理員 / 客服身分組看得到
      let logCh = getLogChannel(guild);
      if (!logCh) {
        const overwrites = [
          { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
          {
            id: client.user.id,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.EmbedLinks,
            ],
          },
        ];
        if (STAFF_ROLE_ID) {
          overwrites.push({
            id: STAFF_ROLE_ID,
            allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
          });
        }
        logCh = await guild.channels.create({
          name: LOG_CHANNEL_NAME,
          type: ChannelType.GuildText,
          topic: 'PsyTicket 開單紀錄（僅管理員可見）',
          permissionOverwrites: overwrites, // 有 Administrator 權限者本來就看得到
        });
      }

      const panel = new EmbedBuilder()
        .setColor(0x5865f2)
        .setTitle('🎫 開啟客服單')
        .setDescription('需要協助嗎？點下方按鈕並填寫原因，系統會為你建立專屬頻道。');
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('ticket_open')
          .setLabel('開單')
          .setEmoji('📩')
          .setStyle(ButtonStyle.Primary),
      );
      await interaction.channel.send({ embeds: [panel], components: [row] });
      return interaction.editReply(`✅ 面板已建立，紀錄頻道：${logCh}`);
    }

    // --- 按「開單」按鈕 → 跳出表單 ---
    if (interaction.isButton() && interaction.customId === 'ticket_open') {
      const existing = findOpenTicket(interaction.guild, interaction.user.id);
      if (existing) {
        return interaction.reply({
          content: `你已經有一張未關閉的單：${existing}`,
          flags: MessageFlags.Ephemeral,
        });
      }
      const modal = new ModalBuilder().setCustomId('ticket_reason_modal').setTitle('開啟客服單');
      const input = new TextInputBuilder()
        .setCustomId('reason')
        .setLabel('請說明開單原因')
        .setStyle(TextInputStyle.Paragraph)
        .setPlaceholder('請盡量描述清楚你遇到的問題或需求')
        .setMinLength(5)
        .setMaxLength(1000)
        .setRequired(true);
      modal.addComponents(new ActionRowBuilder().addComponents(input));
      return interaction.showModal(modal);
    }

    // --- 表單送出 → 建立頻道 ---
    if (interaction.isModalSubmit() && interaction.customId === 'ticket_reason_modal') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const { guild, user } = interaction;
      const reason = interaction.fields.getTextInputValue('reason');

      const existing = findOpenTicket(guild, user.id);
      if (existing) return interaction.editReply(`你已經有一張未關閉的單：${existing}`);

      const overwrites = [
        { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
        {
          id: user.id,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.AttachFiles,
          ],
        },
        {
          id: client.user.id,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.EmbedLinks,
            PermissionFlagsBits.ManageChannels,
            PermissionFlagsBits.ReadMessageHistory,
          ],
        },
      ];
      if (STAFF_ROLE_ID) {
        overwrites.push({
          id: STAFF_ROLE_ID,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.AttachFiles,
          ],
        });
      }

      const channel = await guild.channels.create({
        name: `ticket-${safeName(user.username) || user.id}`,
        type: ChannelType.GuildText,
        parent: TICKET_CATEGORY_ID || undefined,
        topic: `${TOPIC_PREFIX}${user.id}`,
        permissionOverwrites: overwrites,
      });

      const embed = new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle('🎫 新的客服單')
        .addFields(
          { name: '開單者', value: `${user} (${user.tag})` },
          { name: '開單原因', value: reason },
        )
        .setTimestamp();
      const closeRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('ticket_close')
          .setLabel('關閉此單')
          .setEmoji('🔒')
          .setStyle(ButtonStyle.Danger),
      );
      await channel.send({
        content: `${user}${STAFF_ROLE_ID ? ` <@&${STAFF_ROLE_ID}>` : ''}`,
        embeds: [embed],
        components: [closeRow],
      });

      await sendLog(
        guild,
        new EmbedBuilder()
          .setColor(0x57f287)
          .setTitle('📩 開單')
          .addFields(
            { name: '開單者', value: `${user} (${user.tag})\nID：${user.id}` },
            { name: '頻道', value: `#${channel.name}` },
            { name: '原因', value: reason },
          )
          .setTimestamp(),
      );

      return interaction.editReply(`✅ 已建立：${channel}`);
    }

    // --- 關閉 ticket ---
    if (interaction.isButton() && interaction.customId === 'ticket_close') {
      const channel = interaction.channel;
      if (!channel.topic || !channel.topic.startsWith(TOPIC_PREFIX)) {
        return interaction.reply({ content: '這不是 ticket 頻道。', flags: MessageFlags.Ephemeral });
      }
      const ownerId = channel.topic.slice(TOPIC_PREFIX.length);
      const member = interaction.member;
      if (interaction.user.id !== ownerId && !isStaff(member)) {
        return interaction.reply({
          content: '只有開單者或管理員可以關閉。',
          flags: MessageFlags.Ephemeral,
        });
      }

      await interaction.reply('🔒 此單將在 5 秒後關閉…');

      const minutes = Math.max(1, Math.round((Date.now() - channel.createdTimestamp) / 60000));
      await sendLog(
        interaction.guild,
        new EmbedBuilder()
          .setColor(0xed4245)
          .setTitle('🔒 關單')
          .addFields(
            { name: '開單者', value: `<@${ownerId}> (ID：${ownerId})` },
            { name: '關閉者', value: `${interaction.user} (${interaction.user.tag})` },
            { name: '頻道', value: `#${channel.name}` },
            { name: '持續時間', value: `約 ${minutes} 分鐘` },
          )
          .setTimestamp(),
      );

      setTimeout(() => {
        channel.delete('Ticket closed').catch((e) => console.error('刪除頻道失敗：', e));
      }, 5000);
    }
  } catch (err) {
    console.error('互動處理錯誤：', err);
    const msg = '⚠️ 發生錯誤，請確認機器人權限（管理頻道、檢視頻道、發送訊息）。';
    if (interaction.deferred || interaction.replied) {
      interaction.editReply(msg).catch(() => {});
    } else if (interaction.isRepliable()) {
      interaction.reply({ content: msg, flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  }
});

client.login(process.env.DISCORD_TOKEN);
