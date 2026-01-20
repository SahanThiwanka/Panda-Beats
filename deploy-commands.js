require("dotenv").config();
const { REST, Routes, SlashCommandBuilder } = require("discord.js");

if (!process.env.DISCORD_TOKEN) {
  console.error("Missing DISCORD_TOKEN in `.env`");
  process.exit(1);
}
if (!process.env.CLIENT_ID) {
  console.error("Missing CLIENT_ID in `.env`");
  process.exit(1);
}

const args = process.argv.slice(2);
const wantsGlobal = args.includes("--global");
const guildArgIndex = args.findIndex((a) => a === "--guild");
const guildFromArgs =
  guildArgIndex !== -1 ? args[guildArgIndex + 1] : undefined;

const guildId = guildFromArgs || process.env.GUILD_ID;
if (!wantsGlobal && (!guildId || guildId === "YOUR_SERVER_ID")) {
  console.error(
    "Missing GUILD_ID in `.env` (set it to your server id) or pass `--global`.",
  );
  process.exit(1);
}

const decodeTokenBotId = (token) => {
  const first = token.split(".")[0];
  if (!first) return null;
  try {
    const decoded = Buffer.from(first, "base64").toString("utf8");
    return /^\d+$/.test(decoded) ? decoded : null;
  } catch {
    return null;
  }
};

const tokenBotId = decodeTokenBotId(process.env.DISCORD_TOKEN);
if (tokenBotId && tokenBotId !== process.env.CLIENT_ID) {
  console.warn(
    `Warning: DISCORD_TOKEN looks like it belongs to bot id ${tokenBotId}, but CLIENT_ID is ${process.env.CLIENT_ID}.`,
  );
}

const commands = [
  new SlashCommandBuilder()
    .setName("ping")
    .setDescription("Check if the bot is online"),
  new SlashCommandBuilder()
    .setName("play")
    .setDescription("Play a song in your voice channel")
    .addStringOption((o) =>
      o.setName("song").setDescription("Song name or URL").setRequired(true),
    ),
  new SlashCommandBuilder().setName("nowplaying").setDescription("Show current song"),
  new SlashCommandBuilder()
    .setName("queue")
    .setDescription("Show the current queue"),
  new SlashCommandBuilder()
    .setName("pause")
    .setDescription("Pause playback"),
  new SlashCommandBuilder()
    .setName("resume")
    .setDescription("Resume playback"),
  new SlashCommandBuilder()
    .setName("volume")
    .setDescription("Set volume (0-100)")
    .addIntegerOption((o) =>
      o
        .setName("percent")
        .setDescription("Volume percent (0-100)")
        .setRequired(true)
        .setMinValue(0)
        .setMaxValue(100),
    ),
  new SlashCommandBuilder().setName("skip").setDescription("Skip current song"),
  new SlashCommandBuilder().setName("stop").setDescription("Stop and clear queue"),
].map((c) => c.toJSON());

const rest = new REST({ version: "10" }).setToken(process.env.DISCORD_TOKEN);

(async () => {
  try {
    const route = wantsGlobal
      ? Routes.applicationCommands(process.env.CLIENT_ID)
      : Routes.applicationGuildCommands(process.env.CLIENT_ID, guildId);

    await rest.put(
      route,
      { body: commands },
    );
    console.log(`Commands registered (${wantsGlobal ? "global" : "guild"}).`);
  } catch (error) {
    console.error("Failed to register commands:", error);

    if (error?.code === 50001) {
      console.error(
        "\nDiscord error 50001 (Missing Access). Common causes:\n" +
          "- The bot/app is not in that server (wrong GUILD_ID, or not invited)\n" +
          "- You invited without the `applications.commands` scope\n" +
          "- DISCORD_TOKEN does not match CLIENT_ID\n\n" +
          "Fix: invite the bot using OAuth2 scopes `bot` + `applications.commands`,\n" +
          "then re-run this script.\n",
      );
    }

    process.exit(1);
  }
})();
console.log("CLIENT_ID:", process.env.CLIENT_ID);
console.log("GUILD_ID:", process.env.GUILD_ID);
console.log("TOKEN starts with:", process.env.DISCORD_TOKEN?.slice(0, 10));
