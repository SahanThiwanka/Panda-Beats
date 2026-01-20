# music-bot

A simple Discord music bot using `discord.js` + `discord-player`.

## Setup

1. Create a bot in the Discord Developer Portal.
2. Invite it to your server with scopes `bot` + `applications.commands`.
3. Give it voice permissions: **Connect** and **Speak**.
4. Copy `.env.example` to `.env` and fill in:
   - `DISCORD_TOKEN`
   - `CLIENT_ID`
   - `GUILD_ID` (your server id)

## Install

```bash
npm install
```

## Register slash commands (guild)

```bash
npm run deploy
```

Re-run this any time you add/remove slash commands.

If you get `Missing Access (50001)`, make sure:
- `GUILD_ID` is your **server id** (Developer Mode → Copy Server ID)
- The bot is in that server
- You invited the bot with scopes `bot` + `applications.commands`

You can also deploy global commands (slower to show up):

```bash
node deploy-commands.js --global
```

## Run

```bash
npm start
```

## Commands

- `/play song:<name-or-url>`
- `/ping`
- `/nowplaying`
- `/queue`
- `/pause`
- `/resume`
- `/volume percent:<0-100>`
- `/skip`
- `/stop`

When music is playing, the bot also posts a control panel message with buttons (Pause/Resume/Skip/Stop).

## YouTube

This bot uses `discord-player-youtube` to support YouTube links. This is unofficial and may break if YouTube changes things. You can set `YOUTUBE_COOKIE` in `.env` if you run into region/age restrictions.
