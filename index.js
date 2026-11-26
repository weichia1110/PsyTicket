@ -1,7 +1,12 @@
require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const play = require('play-dl');
const { joinVoiceChannel, createAudioPlayer, createAudioResource, AudioPlayerStatus, NoSubscriberBehavior, VoiceConnectionStatus, entersState } = require('@discordjs/voice');
const {
  Client,
  GatewayIntentBits,
  Partials,
  Events,
  ChannelType,
  PermissionFlagsBits,
@ -22,8 +27,30 @@ const LOG_CHANNEL_NAME = 'ticket-log';           // 紀錄頻道名稱
const TOPIC_PREFIX = 'ticket-owner:';            // 用頻道主題記錄開單者，免資料庫
const STAFF_ROLE_ID = process.env.STAFF_ROLE_ID || null;           // 選填：客服身分組
const TICKET_CATEGORY_ID = process.env.TICKET_CATEGORY_ID || null; // 選填：ticket 放在哪個分類
const SETTINGS_PATH = path.join(__dirname, 'data', 'guild-settings.json');
const settings = loadSettings();
const musicPlayers = new Map();
if (process.env.SPOTIFY_CLIENT_ID && process.env.SPOTIFY_CLIENT_SECRET) {
  play.setToken({ spotify: { client_id: process.env.SPOTIFY_CLIENT_ID, client_secret: process.env.SPOTIFY_CLIENT_SECRET, market: 'TW' } });
}

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildVoiceStates], partials: [Partials.GuildMember] });

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
function loadSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') console.error('讀取伺服器設定失敗：', error); return {}; }
}

function saveSettings() {
  fs.mkdirSync(path.dirname(SETTINGS_PATH), { recursive: true });
  fs.writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 2));
}

function getGuildSettings(guildId) { return settings[guildId] || (settings[guildId] = {}); }

function renderWelcome(template, member) {
  return template.replaceAll('{user}', `<@${member.id}>`).replaceAll('{username}', member.user.username).replaceAll('{server}', member.guild.name).replaceAll('{count}', String(member.guild.memberCount));
}

// ====== 工具函式 ======
function getLogChannel(guild) {
@ -65,6 +92,17 @@ const commands = [
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false)
    .toJSON(),
  new SlashCommandBuilder()
    .setName('welcomeset').setDescription('設定加入歡迎介面（管理員）')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild).setDMPermission(false)
    .addChannelOption(o => o.setName('頻道').setDescription('傳送歡迎訊息的文字頻道').addChannelTypes(ChannelType.GuildText).setRequired(true))
    .addStringOption(o => o.setName('訊息').setDescription('可使用 {user}、{username}、{server}、{count}').setMaxLength(1800).setRequired(true))
    .addStringOption(o => o.setName('gif圖片網址').setDescription('選填：歡迎 GIF 或圖片網址').setMaxLength(500))
    .toJSON(),
  new SlashCommandBuilder().setName('music').setDescription('播放 YouTube 或 Spotify 音樂')
    .addStringOption(o => o.setName('網址').setDescription('YouTube 影片／播放清單或 Spotify 曲目／專輯／播放清單網址').setRequired(true))
    .toJSON(),
  new SlashCommandBuilder().setName('leave').setDescription('停止播放並讓機器人離開語音頻道').toJSON(),
];

async function registerCommands(guild) {
@ -77,16 +115,136 @@ async function registerCommands(guild) {
}

client.once(Events.ClientReady, async (c) => {
  console.log(`✅ PsyTicket 已上線：${c.user.tag}`);
  console.log(`✅ PsyBot 已上線：${c.user.tag}`);
  for (const guild of c.guilds.cache.values()) await registerCommands(guild);
});
client.on(Events.GuildCreate, registerCommands);

client.on(Events.GuildMemberAdd, async (member) => {
  const config = settings[member.guild.id]?.welcome;
  if (!config?.channelId) return;
  const channel = member.guild.channels.cache.get(config.channelId) || await member.guild.channels.fetch(config.channelId).catch(() => null);
  if (!channel?.isTextBased()) return;
  const embed = new EmbedBuilder().setColor(0x8b7bff).setAuthor({ name: 'NEW MEMBER' }).setTitle(`歡迎來到 ${member.guild.name}！`)
    .setDescription(renderWelcome(config.message || '歡迎 {user} 加入！', member)).setThumbnail(member.user.displayAvatarURL({ size: 256 }))
    .addFields({ name: '你是第幾位成員', value: `${member.guild.memberCount}`, inline: true })
    .setFooter({ text: '很高興你加入我們' }).setTimestamp();
  if (config.imageUrl) embed.setImage(config.imageUrl);
  await channel.send({ embeds: [embed], allowedMentions: { users: [member.id] } }).catch(err => console.error('傳送歡迎訊息失敗：', err));
});

function getMusicState(guildId) {
  let state = musicPlayers.get(guildId);
  if (!state) {
    const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } });
    state = { player, queue: [], connection: null, textChannel: null, busy: false };
    player.on(AudioPlayerStatus.Idle, () => { state.busy = false; void playNext(guildId); });
    player.on('error', error => { console.error('音樂播放錯誤：', error); state.textChannel?.send('⚠️ 這首音樂播放失敗，正在略過。').catch(() => {}); state.busy = false; void playNext(guildId); });
    musicPlayers.set(guildId, state);
  }
  return state;
}

async function resolveTracks(input) {
  const kind = play.validate(input);
  if (kind === 'sp_track' || kind === 'sp_album' || kind === 'sp_playlist') {
    const result = await play.spotify(input);
    const tracks = result.type === 'track' ? [result] : (typeof result.all_tracks === 'function' ? await result.all_tracks() : (result.f_tracks || result.all_tracks || result.tracks || []));
    return tracks.map(track => ({ title: track.name, query: `${track.name} ${track.artists?.map(a => a.name).join(' ') || ''}`.trim() }));
  }
  if (kind === 'yt_video') {
    const info = await play.video_info(input);
    return [{ title: info.video_details.title, url: input }];
  }
  if (kind === 'yt_playlist') {
    const playlist = await play.playlist_info(input, { incomplete: true });
    const videos = await playlist.all_videos();
    return videos.map(video => ({ title: video.title, url: video.url }));
  }
  throw new Error('網址格式不支援。請使用 YouTube 影片／播放清單或 Spotify 曲目／專輯／播放清單網址。');
}

async function playNext(guildId) {
  const state = musicPlayers.get(guildId);
  if (!state || state.busy || !state.queue.length) return;
  state.busy = true;
  const track = state.queue.shift();
  try {
    let url = track.url;
    if (!url) {
      const found = await play.search(track.query, { limit: 1, source: { youtube: 'video' } });
      if (!found.length) throw new Error(`找不到 ${track.title} 的可播放來源`);
      url = found[0].url;
    }
    const stream = await play.stream(url);
    state.player.play(createAudioResource(stream.stream, { inputType: stream.type }));
    state.textChannel?.send(`🎶 正在播放：**${track.title}**`).catch(() => {});
  } catch (error) {
    state.busy = false;
    state.textChannel?.send(`⚠️ 無法播放「${track.title}」：${error.message}`).catch(() => {});
    void playNext(guildId);
  }
}

// ====== 互動處理 ======
client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (!interaction.guild) return;

    if (interaction.isChatInputCommand() && interaction.commandName === 'welcomeset') {
      const channel = interaction.options.getChannel('頻道', true);
      const message = interaction.options.getString('訊息', true);
      const imageUrl = interaction.options.getString('gif圖片網址');
      if (imageUrl && (!/^https?:\/\//i.test(imageUrl) || !/\.(gif|png|jpe?g|webp)(\?.*)?$/i.test(imageUrl))) {
        return interaction.reply({ content: '圖片網址需為 http(s) 開頭，且指向 GIF、PNG、JPG 或 WebP 檔案。', flags: MessageFlags.Ephemeral });
      }
      settings[interaction.guildId] = { ...getGuildSettings(interaction.guildId), welcome: { channelId: channel.id, message, imageUrl: imageUrl || null } };
      saveSettings();
      const preview = new EmbedBuilder().setColor(0x8b7bff).setAuthor({ name: 'WELCOME PREVIEW' }).setTitle(`歡迎來到 ${interaction.guild.name}！`)
        .setDescription(renderWelcome(message, { id: interaction.user.id, user: interaction.user, guild: interaction.guild }))
        .setThumbnail(interaction.user.displayAvatarURL({ size: 256 })).setFooter({ text: '很高興你加入我們' });
      if (imageUrl) preview.setImage(imageUrl);
      return interaction.reply({ content: `✅ 歡迎介面已設定，加入訊息將發送至 ${channel}。`, embeds: [preview], flags: MessageFlags.Ephemeral });
    }

    if (interaction.isChatInputCommand() && interaction.commandName === 'music') {
      await interaction.deferReply();
      const voiceChannel = interaction.member.voice?.channel;
      if (!voiceChannel) return interaction.editReply('請先加入一個語音頻道，再使用 `/music`。');
      const url = interaction.options.getString('網址', true).trim();
      let tracks;
      try { tracks = await resolveTracks(url); }
      catch (error) { return interaction.editReply(`無法讀取音樂網址：${error.message}`); }
      if (!tracks.length) return interaction.editReply('這個網址沒有可加入佇列的曲目。');
      const state = getMusicState(interaction.guildId);
      if (state.connection && state.connection.joinConfig.channelId !== voiceChannel.id) {
        return interaction.editReply('機器人已在另一個語音頻道播放，請先使用 `/leave`。');
      }
      if (!state.connection) {
        state.connection = joinVoiceChannel({ channelId: voiceChannel.id, guildId: interaction.guildId, adapterCreator: interaction.guild.voiceAdapterCreator, selfDeaf: true });
        state.connection.subscribe(state.player);
        state.connection.on(VoiceConnectionStatus.Disconnected, async () => {
          try { await Promise.race([entersState(state.connection, VoiceConnectionStatus.Signalling, 5_000), entersState(state.connection, VoiceConnectionStatus.Connecting, 5_000)]); }
          catch { state.connection?.destroy(); state.connection = null; state.queue = []; state.busy = false; }
        });
      }
      state.textChannel = interaction.channel;
      state.queue.push(...tracks);
      void playNext(interaction.guildId);
      return interaction.editReply(`✅ 已將 **${tracks.length}** 首加入播放佇列。${tracks.length <= 5 ? `\n${tracks.map((track, i) => `${i + 1}. ${track.title}`).join('\n')}` : ''}`);
    }

    if (interaction.isChatInputCommand() && interaction.commandName === 'leave') {
      const state = musicPlayers.get(interaction.guildId);
      if (!state?.connection) return interaction.reply({ content: '我目前沒有加入語音頻道。', flags: MessageFlags.Ephemeral });
      state.queue = [];
      state.busy = false;
      state.player.stop(true);
      state.connection.destroy();
      state.connection = null;
      return interaction.reply('👋 已停止播放並離開語音頻道。');
    }

    // --- /setup-ticket ---
    if (interaction.isChatInputCommand() && interaction.commandName === 'setup-ticket') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
