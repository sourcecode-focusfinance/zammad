# Zammad live chat in Microsoft Teams

Website visitors use Zammad's normal chat widget. Their chats show up in a
Teams channel, and your people answer them from Teams. They never open Zammad.

```
Website visitor ──(Zammad chat widget)──► Zammad ◄──websocket── bridge ◄──► Teams channel
```

## How it works for the team

1. A visitor opens the chat on the website. A card appears in the channel:
   **New chat waiting**, with the page they're on and where they are.
2. Someone presses **Pick up**. The visitor is greeted by name ("Hi, I'm Anna…"),
   and the card changes to **Chat in progress · Anna picked it up**.
3. The conversation happens in the card's thread. Visitor messages show up as
   **Visitor: …**, and the replies of whoever picked up the chat go to the visitor.
   Everyone else can talk in the thread too. Those messages stay in Teams.
4. `end` in the thread finishes the chat, and `take over` lets someone else
   continue it. When the visitor leaves, the card says so.
5. The card keeps the team's notes and a summary, which the visitor never sees.
   Anyone can add them in the thread, also after the chat ended:
   - `/notes wants a callback on Monday` adds a note.
   - `/summary sent the pricing PDF` sets the summary, replacing an earlier one.
   - `/end sent the pricing PDF` finishes the chat and sets the summary in one go.

   - `/ticket` turns the chat into a Zammad ticket with the transcript, summary
     and notes, and links it on the card. The customer is the first email address
     the visitor wrote, or the one given: `/ticket anna@example.com Invoice question`.
     Without a title, the summary's first line is used.

   Commands need the slash, or an @mention of the bot (`@Live Chat notes ...`).
   That way a message like "end of the month works" still goes to the visitor.

### Languages

The bot writes to visitors in the language of the page the chat starts on:
`example.com/fr/...` is French and `example.com/kr/...` is Korean. Other
addresses get `DEFAULT_LANGUAGE` (English). This covers the greeting, the "nobody
is available" message, and the request for and confirmation of contact details.
The texts are in `src/messages.js`. To add a language, add a block there.

The card shows the visitor's language. When someone picks up a chat, the bridge
looks up their Teams email in Zammad and reads their Zammad language. If it
differs from the visitor's, the card shows both ("French · Anna: English") and
the thread gets a heads-up. People who never chose a language in Zammad count
as speaking Zammad's system language.

Zammad's chat widget translates its own buttons by the page's `<html lang>`.
If your `/kr/` pages say `lang="kr"`, pass `lang: 'ko'` to `new ZammadChat(...)`,
because the widget needs the language code.

### When nobody is available

If nobody picks a chat up within 2 minutes, the bot answers it in the website
chat itself. It apologizes, asks for the message and a mobile number, WhatsApp
or email, and confirms the contact when it has one. Once the visitor has written
nothing for 2 minutes, or has closed the chat, the bot thanks them, closes the
chat and makes a Zammad ticket. The ticket has the transcript and the contact,
and is tagged `chat`, `offline` (and `whatsapp` when asked for). A customer
with only a phone number is found or created by that number.

In Teams the card shows **Taking a message**, then **Message left · Ticket #…**.
Anyone can still answer with `take over`: the visitor then gets the normal
greeting from that person. If the visitor leaves no contact details, the bot
asks once more. If there's still nothing, it closes the chat without a ticket.

With the Teams status check, the bot doesn't wait the 2 minutes when nobody in
the `NOTIFY_TAG_ID` tag is Available or Busy in Teams: it answers after 5
seconds. This needs two Microsoft Graph **application** permissions on the bot's
app registration, with admin consent: `TeamworkTag.Read.All` and
`Presence.Read.All`. Without them, only the time limit applies. The times are
`AWAY_AFTER_SECONDS` and `AWAY_IDLE_SECONDS` in `.env`.

Mention the bot in the channel for `status`, `online` (visitors can start chats)
or `offline` (the widget tells visitors nobody is available).

Things to know:
- **Chats are picked up oldest first.** Zammad always hands out the chat that has
  waited longest, so only that card has a **Pick up** button.
- **In Zammad, every chat is answered by one agent account, "Support".** Who
  answered is in the Teams thread and the greeting. Zammad keeps every transcript
  under **Customer Chat**, where it can be turned into a ticket.
- Only text goes through, not files or images.
- If the bridge stops, Zammad shows the chat as offline within 2 minutes.

## Setup

### 1. Zammad

Set `TEAMS_BRIDGE_EMAIL` and `TEAMS_BRIDGE_PASSWORD` in the repo's `.env`.
Migration `002` (run by `docker compose up`, see `migration/README.md`) turns live
chat on and creates that agent account; the bridge logs in with the same two.

### 2. A public HTTPS address for the bot

Teams sends messages to `https://<host>/api/messages`, so the bridge (port 3978)
must be reachable from the internet:
- **Server:** have the host's reverse proxy send `/api/messages` to
  `127.0.0.1:3978`, e.g. nginx `location = /api/messages { proxy_pass http://127.0.0.1:3978; }`
  (an exact match, so Zammad's own `/api/` keeps working),
  or through the Cloudflare tunnel in `scenarios/add-cloudflare-tunnel.yml`.
- **Trying it locally:** use `devtunnel host -p 3978 --allow-anonymous`, or
  `cloudflared tunnel --url http://localhost:3978`.

### 3. The bot in Azure

These steps use the Azure portal and need permission to create resources.

1. Create an **Azure Bot** resource. Choose type **Single Tenant**, create a new
   app registration, and use the free **F0** pricing tier.
2. Under **Configuration**:
   - Set the messaging endpoint to `https://<host>/api/messages`.
   - Copy the **Microsoft App ID** to `TEAMS_BOT_CLIENT_ID` and the **App Tenant ID**
     to `TEAMS_BOT_TENANT_ID` (repo `.env`).
3. Open **Manage Password**, which leads to the app registration's
   **Certificates & secrets**. Create a client secret and put it in `TEAMS_BOT_CLIENT_SECRET`.
4. Under **Channels**, add **Microsoft Teams**.

### 4. The Teams app

```sh
npm install
npm run package      # builds appPackage/build/live-chat.zip from CLIENT_ID in teams-bridge/.env
```

1. In Teams, go to **Apps → Manage your apps → Upload an app**. If uploading
   custom apps is turned off, a Teams admin must upload it in the Teams admin center.
2. Add the app to the team that will answer chats. It asks for permission to read
   that team's channel messages, so it can see replies in chat threads without
   being @mentioned.
3. In the channel you want to use, post **@Live Chat setup**.

### 5. Run the bridge

With the Zammad stack, by adding it to `COMPOSE_FILE` in the repo's `.env`:

```sh
COMPOSE_FILE=docker-compose.yml:migration/compose.yml:teams-bridge/compose.yml
```

then `docker compose up -d`. It takes its settings from the repo's `.env`
(`TEAMS_*`, mapped to the names in `.env.example` by `compose.yml`) and listens
on `127.0.0.1:3978` only, for the host's reverse proxy.

Or directly with Node 22+, for development: copy `.env.example` to
`teams-bridge/.env` (the same values under their plain names), then `npm start`.

### 6. The website

Add Zammad's widget to your site. Use `wss://` and your Zammad host in production:

```html
<script src="https://support.example.com/assets/chat/chat-no-jquery.min.js"></script>
<script>
  new ZammadChat({ chatId: 1, host: 'wss://support.example.com/ws', show: true });
</script>
```

To try it locally, open `demo/index.html` through a local web server, for
example `npx serve demo`. Zammad refuses the chat from a `file://` page.

## When Teams messages don't arrive

```sh
npm run doctor -- --url https://<host>/api/messages --zip <the app.zip uploaded to Teams>
# or in the stack:
docker compose exec teams-bridge node src/doctor.js --url https://<host>/api/messages
```

It checks every link in order: the settings, the Microsoft sign-in with
`CLIENT_ID`/`CLIENT_SECRET`/`TENANT_ID`, the Microsoft addresses the bot needs,
the bot on this machine, the public address (and what answers there instead of
the bot), and whether the app package's `botId` is `CLIENT_ID`. `--send "hi"`
also posts a test message to the set-up channel. For another bot, set its
`CLIENT_ID`, `CLIENT_SECRET` and `TENANT_ID` on the command line.

If the server's access log stays empty, Teams never calls it: use the Azure
Bot's **Test in Web Chat**. Nothing arriving means the messaging endpoint (or
its DNS) is wrong; arriving there but not from Teams means the Teams channel is
missing or the installed app has another `botId`. Behind a Cloudflare tunnel the
requests skip the host's nginx: watch `docker compose logs -f zammad-nginx teams-bridge`.

## Development

```sh
npm test         # unit tests
npm run e2e      # full chat flow against the running Zammad, with a fake Teams
```

The e2e run plays a website visitor against the real Zammad. It checks pick-up,
greeting, messages in both directions, HTML escaping, `take over`, `end`, missed
chats, oldest-first order and going offline.

| File | What it does |
| --- | --- |
| `src/zammad.js` | Zammad agent: sign-in, websocket, chat events |
| `src/bridge.js` | Keeps the queue, the cards and the threads in step |
| `src/teams.js`  | Teams handlers: card clicks, thread replies, commands |
| `src/cards.js`  | The Adaptive Cards |
| `src/store.js`  | `state/state.json`: the channel, and which thread belongs to which chat |
