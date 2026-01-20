require("dotenv").config();

if (!process.env.DISCORD_TOKEN || process.env.DISCORD_TOKEN === "YOUR_DISCORD_BOT_TOKEN") {
  console.error("Missing DISCORD_TOKEN in `.env`");
  process.exit(1);
}

if (!process.env.FFMPEG_PATH) {
  try {
    // Prefer a user-provided ffmpeg; fall back to ffmpeg-static if installed.
    process.env.FFMPEG_PATH = require("ffmpeg-static");
  } catch {
    // No-op: discord-player will try PATH/FFMPEG_PATH.
  }
}

const { Client, GatewayIntentBits, Events, PermissionFlagsBits } = require("discord.js");
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require("discord.js");
const { Player } = require("discord-player");
const { DefaultExtractors } = require("@discord-player/extractor");

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

const player = new Player(client);

const controlPanels = new Map(); // guildId -> { channelId, messageId }
const CONTROL_ID_PREFIX = "musicctl";

const buildControlCustomId = (action, guildId) => `${CONTROL_ID_PREFIX}:${action}:${guildId}`;

const parseControlCustomId = (customId) => {
  const [prefix, action, guildId] = String(customId).split(":");
  if (prefix !== CONTROL_ID_PREFIX) return null;
  if (!action || !guildId) return null;
  return { action, guildId };
};

const buildControlPanelPayload = (queue, extra) => {
  const current = queue?.currentTrack ?? null;
  const isPaused = queue?.node?.isPaused?.() ?? false;
  const isPlaying = queue?.node?.isPlaying?.() ?? false;
  const voiceChannelId = queue?.channel?.id ?? null;
  const volume = queue?.node?.volume ?? null;

  const currentUrl = current?.url ?? null;
  const title = current
    ? isPaused
      ? "Paused"
      : "Now Playing"
    : extra?.stateTitle || "Music Player";

  const description = current
    ? currentUrl
      ? `[${current.cleanTitle}](${currentUrl})`
      : `**${current.cleanTitle}**`
    : extra?.stateDescription || "Use `/play` to start music.";

  const embed = new EmbedBuilder()
    .setTitle(title)
    .setDescription(description)
    .setColor(current ? (isPaused ? 0xf1c40f : 0x2ecc71) : 0x95a5a6);

  if (current?.thumbnail) embed.setThumbnail(current.thumbnail);

  const fields = [];
  if (voiceChannelId) fields.push({ name: "Voice", value: `<#${voiceChannelId}>`, inline: true });
  if (typeof volume === "number") fields.push({ name: "Volume", value: `${volume}%`, inline: true });
  if (queue) fields.push({ name: "Up Next", value: `${queue.tracks.size}`, inline: true });

  if (extra?.note) fields.push({ name: "Info", value: extra.note, inline: false });
  if (fields.length) embed.addFields(fields);

  const guildId = queue?.guild?.id ?? extra?.guildId;

  const hasTrack = !!current && (isPlaying || isPaused);
  const pauseBtn = new ButtonBuilder()
    .setCustomId(buildControlCustomId("pause", guildId))
    .setLabel("Pause")
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(!hasTrack || isPaused);

  const resumeBtn = new ButtonBuilder()
    .setCustomId(buildControlCustomId("resume", guildId))
    .setLabel("Resume")
    .setStyle(ButtonStyle.Success)
    .setDisabled(!hasTrack || !isPaused);

  const skipBtn = new ButtonBuilder()
    .setCustomId(buildControlCustomId("skip", guildId))
    .setLabel("Skip")
    .setStyle(ButtonStyle.Primary)
    .setDisabled(!hasTrack);

  const stopBtn = new ButtonBuilder()
    .setCustomId(buildControlCustomId("stop", guildId))
    .setLabel("Stop")
    .setStyle(ButtonStyle.Danger)
    .setDisabled(!hasTrack);

  const refreshBtn = new ButtonBuilder()
    .setCustomId(buildControlCustomId("refresh", guildId))
    .setLabel("Refresh")
    .setStyle(ButtonStyle.Secondary);

  const row = new ActionRowBuilder().addComponents(pauseBtn, resumeBtn, skipBtn, stopBtn, refreshBtn);
  return { embeds: [embed], components: [row] };
};

const upsertControlPanel = async (queue, options) => {
  const guildId = options?.guildId ?? queue?.guild?.id;
  const channel =
    options?.channel ??
    queue?.metadata?.channel ??
    (guildId && controlPanels.get(guildId)?.channelId
      ? await client.channels.fetch(controlPanels.get(guildId).channelId).catch(() => null)
      : null);

  if (!guildId || !channel?.isTextBased?.()) return;

  const existing = controlPanels.get(guildId);
  const payload = buildControlPanelPayload(queue, { guildId, ...options });

  try {
    if (existing?.messageId && existing?.channelId === channel.id) {
      const msg = await channel.messages.fetch(existing.messageId).catch(() => null);
      if (msg) {
        await msg.edit(payload);
        return;
      }
    }

    const msg = await channel.send(payload);
    controlPanels.set(guildId, { channelId: channel.id, messageId: msg.id });
  } catch (error) {
    console.error("Failed to upsert control panel:", error);
  }
};

const replySafe = async (interaction, payload) => {
  if (interaction.deferred || interaction.replied) {
    return interaction.editReply(payload);
  }
  return interaction.reply(payload);
};

const replyError = async (interaction, message) => {
  const payload = { content: message, ephemeral: true };
  try {
    await replySafe(interaction, payload);
  } catch {
    // ignore
  }
};

const getVoiceChannelForMember = async (interaction) => {
  let channel =
    interaction.member?.voice?.channel ??
    interaction.guild?.voiceStates.cache.get(interaction.user.id)?.channel;

  if (!channel && interaction.guild) {
    const member = await interaction.guild.members
      .fetch(interaction.user.id)
      .catch(() => null);
    channel = member?.voice?.channel ?? null;
  }

  return channel ?? null;
};

const ensureCanJoinAndSpeak = async (interaction, voiceChannel) => {
  const me =
    interaction.guild?.members.me ??
    (await interaction.guild?.members.fetchMe().catch(() => null));
  if (!me) return { ok: false, reason: "Couldn't resolve bot member." };

  const perms = voiceChannel.permissionsFor(me);
  if (!perms) return { ok: false, reason: "Couldn't read permissions in that channel." };

  if (!perms.has(PermissionFlagsBits.Connect))
    return { ok: false, reason: "I need **Connect** permission in that voice channel." };
  if (!perms.has(PermissionFlagsBits.Speak))
    return { ok: false, reason: "I need **Speak** permission in that voice channel." };

  const botVoiceState = interaction.guild?.voiceStates.cache.get(me.id);
  if (botVoiceState?.serverMute) {
    return { ok: false, reason: "I'm **server-muted**. Unmute me in the voice channel and try again." };
  }

  return { ok: true };
};

player.events.on("playerStart", (queue, track) => {
  void upsertControlPanel(queue);
});

player.events.on("playerPause", (queue) => {
  void upsertControlPanel(queue);
});

player.events.on("playerResume", (queue) => {
  void upsertControlPanel(queue);
});

player.events.on("playerSkip", (queue) => {
  void upsertControlPanel(queue);
});

player.events.on("playerFinish", (queue) => {
  void upsertControlPanel(queue);
});

player.events.on("playerError", (queue, error) => {
  console.error("playerError:", error);
  const textChannel = queue.metadata?.channel;
  if (textChannel?.send)
    textChannel.send(`Playback error: \`${error?.message ?? error}\``);
  void upsertControlPanel(queue, { note: `Playback error: ${error?.message ?? error}` });
});

player.events.on("error", (queue, error) => {
  console.error("queueError:", error);
  const textChannel = queue.metadata?.channel;
  if (textChannel?.send) textChannel.send(`Queue error: \`${error?.message ?? error}\``);
  void upsertControlPanel(queue, { note: `Queue error: ${error?.message ?? error}` });
});

player.events.on("emptyQueue", (queue) => {
  void upsertControlPanel(queue, {
    stateTitle: "Queue Finished",
    stateDescription: "Queue is empty. Use `/play` to add another song.",
  });
});

client.once(Events.ClientReady, (readyClient) => {
  console.log(`Logged in as ${readyClient.user.tag}`);
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isButton()) {
      const parsed = parseControlCustomId(interaction.customId);
      if (!parsed) return;

      if (!interaction.inGuild()) {
        await interaction.reply({ content: "This control only works in a server.", ephemeral: true });
        return;
      }

      if (parsed.guildId !== interaction.guildId) {
        await interaction.reply({ content: "These controls belong to a different server.", ephemeral: true });
        return;
      }

      const queue = player.nodes.get(interaction.guildId);
      if (!queue) {
        await interaction.reply({ content: "Nothing is playing.", ephemeral: true });
        await upsertControlPanel(null, {
          guildId: interaction.guildId,
          channel: interaction.channel,
          stateTitle: "Music Player",
          stateDescription: "Use `/play` to start music.",
        });
        return;
      }

      const userVc = await getVoiceChannelForMember(interaction);
      if (!userVc) {
        await interaction.reply({ content: "Join my voice channel to use these controls.", ephemeral: true });
        return;
      }
      if (queue.channel?.id && queue.channel.id !== userVc.id) {
        await interaction.reply({
          content: `Join <#${queue.channel.id}> to control playback.`,
          ephemeral: true,
        });
        return;
      }

      if (parsed.action === "pause") {
        const ok = queue.node.pause();
        await interaction.reply({ content: ok ? "Paused." : "Could not pause.", ephemeral: true });
        await upsertControlPanel(queue);
        return;
      }

      if (parsed.action === "resume") {
        const ok = queue.node.resume();
        await interaction.reply({ content: ok ? "Resumed." : "Could not resume.", ephemeral: true });
        await upsertControlPanel(queue);
        return;
      }

      if (parsed.action === "skip") {
        const current = queue.currentTrack;
        const ok = queue.node.skip();
        await interaction.reply({
          content: ok ? `Skipped **${current?.cleanTitle ?? "track"}**` : "Could not skip.",
          ephemeral: true,
        });
        await upsertControlPanel(queue);
        return;
      }

      if (parsed.action === "stop") {
        queue.delete();
        await interaction.reply({ content: "Stopped and cleared the queue.", ephemeral: true });
        await upsertControlPanel(null, {
          guildId: interaction.guildId,
          channel: interaction.channel,
          stateTitle: "Stopped",
          stateDescription: "Use `/play` to start again.",
        });
        return;
      }

      if (parsed.action === "refresh") {
        await interaction.reply({ content: "Updated.", ephemeral: true });
        await upsertControlPanel(queue);
      }

      return;
    }

    if (!interaction.isChatInputCommand()) return;

    if (!interaction.inGuild()) {
      await interaction.reply({
        content: "Music commands only work in a server.",
        ephemeral: true,
      });
      return;
    }

    if (interaction.commandName === "ping") {
      await interaction.reply({
        content: `Pong! WS: ${client.ws.ping}ms`,
        ephemeral: true,
      });
      return;
    }

    if (interaction.commandName === "play") {
      const query = interaction.options.getString("song", true);
      await interaction.deferReply();

      const voiceChannel = await getVoiceChannelForMember(interaction);

      if (!voiceChannel) {
        await interaction.editReply("Join a voice channel first.");
        return;
      }

      const existingQueue = player.nodes.get(interaction.guildId);
      const existingChannel = existingQueue?.channel;
      if (existingChannel && existingChannel.id !== voiceChannel.id) {
        await interaction.editReply(
          `I'm already playing in <#${existingChannel.id}>. Join that channel or use \`/stop\` first.`,
        );
        return;
      }

      const permissionCheck = await ensureCanJoinAndSpeak(interaction, voiceChannel);
      if (!permissionCheck.ok) {
        await interaction.editReply(permissionCheck.reason);
        return;
      }

      const { track } = await player.play(voiceChannel, query, {
        requestedBy: interaction.user,
        connectionOptions: { deaf: false },
        nodeOptions: {
          metadata: { channel: interaction.channel },
          selfDeaf: false,
          volume: 80,
          leaveOnEmpty: true,
          leaveOnEmptyCooldown: 60_000,
          leaveOnEnd: true,
          leaveOnEndCooldown: 60_000,
          leaveOnStop: true,
          leaveOnStopCooldown: 60_000,
        },
      });

      await interaction.editReply(`Enqueued **${track.cleanTitle}**`);
      void upsertControlPanel(player.nodes.get(interaction.guildId));
      return;
    }

    const queue = player.nodes.get(interaction.guildId);

    if (interaction.commandName === "nowplaying") {
      if (!queue || !queue.currentTrack) {
        await replyError(interaction, "Nothing is playing.");
        return;
      }
      const t = queue.currentTrack;
      await interaction.reply({
        content: `Now playing: **${t.cleanTitle}**\n${t.url ?? ""}`.trim(),
        ephemeral: true,
      });
      return;
    }

    if (interaction.commandName === "queue") {
      if (!queue || (!queue.currentTrack && queue.tracks.size === 0)) {
        await replyError(interaction, "Queue is empty.");
        return;
      }

      const lines = [];
      if (queue.currentTrack) {
        lines.push(`Now: **${queue.currentTrack.cleanTitle}**`);
      }

      const upcoming = queue.tracks.toArray().slice(0, 10);
      if (upcoming.length) {
        lines.push(
          "",
          "Up next:",
          ...upcoming.map((t, i) => `${i + 1}. ${t.cleanTitle}`),
        );
      }

      await interaction.reply({ content: lines.join("\n"), ephemeral: true });
      return;
    }

    if (interaction.commandName === "pause") {
      if (!queue || !queue.isPlaying()) {
        await replyError(interaction, "Nothing is playing.");
        return;
      }
      const ok = queue.node.pause();
      await interaction.reply({ content: ok ? "Paused." : "Could not pause.", ephemeral: true });
      void upsertControlPanel(queue);
      return;
    }

    if (interaction.commandName === "resume") {
      if (!queue) {
        await replyError(interaction, "Nothing to resume.");
        return;
      }
      const ok = queue.node.resume();
      await interaction.reply({ content: ok ? "Resumed." : "Could not resume.", ephemeral: true });
      void upsertControlPanel(queue);
      return;
    }

    if (interaction.commandName === "volume") {
      if (!queue) {
        await replyError(interaction, "Nothing is playing.");
        return;
      }
      const percent = interaction.options.getInteger("percent", true);
      const ok = queue.node.setVolume(percent);
      await interaction.reply({
        content: ok ? `Volume set to ${percent}%.` : "Could not change volume.",
        ephemeral: true,
      });
      void upsertControlPanel(queue);
      return;
    }

    if (interaction.commandName === "skip") {
      if (!queue || !queue.isPlaying()) {
        await interaction.reply({
          content: "Nothing is playing.",
          ephemeral: true,
        });
        return;
      }

      const current = queue.currentTrack;
      const ok = queue.node.skip();
      await interaction.reply(
        ok
          ? `Skipped **${current?.cleanTitle ?? "track"}**`
          : "Could not skip.",
      );
      return;
    }

    if (interaction.commandName === "stop") {
      if (!queue) {
        await interaction.reply({ content: "Nothing to stop.", ephemeral: true });
        return;
      }

      queue.delete();
      await interaction.reply("Stopped and cleared the queue.");
      void upsertControlPanel(null, {
        guildId: interaction.guildId,
        channel: interaction.channel,
        stateTitle: "Stopped",
        stateDescription: "Use `/play` to start again.",
      });
    }
  } catch (error) {
    console.error("Interaction error:", error);
    const content = `Something went wrong: \`${error?.message ?? error}\``;
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(content).catch(() => {});
      return;
    }
    await interaction.reply({ content, ephemeral: true }).catch(() => {});
  }
});

process.on("unhandledRejection", (reason) =>
  console.error("unhandledRejection:", reason),
);
process.on("uncaughtException", (error) =>
  console.error("uncaughtException:", error),
);

(async () => {
  try {
    await player.extractors.loadMulti(DefaultExtractors);
    try {
      const { YoutubeExtractor } = await import("discord-player-youtube");
      if (!player.extractors.isRegistered(YoutubeExtractor.identifier)) {
        const youtubeOptions = { priority: 10 };
        if (process.env.YOUTUBE_COOKIE) youtubeOptions.cookie = process.env.YOUTUBE_COOKIE;
        await player.extractors.register(YoutubeExtractor, youtubeOptions);
      }
    } catch (error) {
      console.warn("YouTube extractor not available:", error);
    }
  } catch (error) {
    console.error("Failed to load extractors:", error);
    process.exit(1);
  }

  try {
    await client.login(process.env.DISCORD_TOKEN);
  } catch (error) {
    console.error("Failed to login:", error);
    process.exit(1);
  }
})();
