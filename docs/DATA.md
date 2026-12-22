# Outside data and other systems

The **Data** workspace connects an exhibit to the world around it: it **reads** outside data
(web APIs, GraphQL APIs, databases, feeds, published spreadsheets, files, sensors, live feeds) into
variables and lists, and rules **notify** other systems (webhooks, MQTT, WebSocket messages,
e-mail) and **write** to databases. Other systems can also **call** the exhibit.

## Sources

**＋ Source** offers ready starts — *Weather now* and *Air quality now* (Open-Meteo, no key
needed), *News feed* (any RSS or Atom address), *Published spreadsheet* (a sheet published as
CSV), *Data file* (JSON, CSV or XML in the exhibit), *Sensor over MQTT*, *Alert from another
system*, museum collections — *Museum object* and *Collection search* (The Met's open-access
collection, no key), *Open-access search* (Smithsonian Open Access, a free api.data.gov key as the
secret `smithsonian-key`), *Heritage search* (Europeana, a free key as the secret `europeana-key`),
*Open knowledge query* (a Wikidata SPARQL query, no key) — *GraphQL API*, *Database* and *Live feed* —
or a blank source of one of these kinds:

| Kind | Reads |
|---|---|
| Web address | an API, feed or sheet, every so many seconds (GET or POST, headers) |
| GraphQL API | a query (and its variables, JSON) sent every so many seconds; what comes back under `data` |
| Database (SQL) | a query every so many seconds: its rows as `rows[0].name`, … (see Databases) |
| Data file in the exhibit | a JSON, CSV or XML file among the exhibit's media |
| MQTT topic | messages another system publishes |
| WebSocket (live feed) | each message another system sends on a `ws://` or `wss://` connection, with an optional message sent when it connects (to subscribe); it reconnects by itself |
| Webhook | data another system pushes to this computer |

Formats: JSON, CSV (first row: column names), XML, RSS or Atom, SPARQL results (JSON; each answer
a row of plain values: `rows[0].itemLabel`), plain text. **Read now** shows
what arrived as a tree: click a value to put it into a **variable**, or *use as list* on a list of
items (news headlines, spreadsheet rows) and choose which fields of each item to keep. Variables
then work everywhere: text layers, rules, charts, museum app layers.

Sources run while Try it runs and on the Runner. A source being edited runs live in Studio.

## Connections and secrets

**Connections** are kept on each computer, never in the exhibit file: the e-mail server (SMTP,
with STARTTLS or TLS), the MQTT broker, databases, OAuth 2 accounts, the webhook key and
**secrets** — API keys and tokens. Put a secret into a web address or header as `{secret:name}`
(*＋ Key from secrets* adds an `Authorization: Bearer {secret:api-key}` header). *Send a test
e-mail…* and *Publish a test message* check the settings. Passwords, secrets and tokens never come
back to Studio (they show as dots).

### OAuth 2 accounts

For APIs that need an OAuth 2 token. **＋ Account**, then:

- **Client credentials** (a program's own account): the token address, client ID and secret, and
  the scope if the API asks for one; **Get a token** checks it.
- **Sign-in (browser, PKCE)** (a person's account): also the sign-in address. Register the
  address shown (`http://127.0.0.1:<port>/oauth/callback`) with the provider as the redirect, then
  **Sign in…** opens the browser; after signing in there, the provider comes back to this computer
  and the account shows *Signed in*. Clients without a secret are fine (PKCE).

*Client sends its secret* chooses HTTP Basic (the standard) or the request body; *More parameters*
(`name=value&…`) go with the token request and the sign-in (an `audience`, a `prompt`). Put
`Authorization: Bearer {oauth:name}` in a source's or action's headers (*＋ OAuth 2 token*): the
token is fetched when needed and refreshed before it runs out (with the refresh token, or a new
client-credentials token). **Sign out** forgets the tokens.

### Databases

**＋ Database** adds a SQLite file on this computer, a PostgreSQL server or a MySQL / MariaDB
server (address, port, database, user, password, and *Encrypted (TLS)*); **Test** connects. A
SQLite file can also go with the exhibit (choose *A SQLite file of the exhibit* and add the file).
Values go into SQL as **parameters** — `?` (SQLite, MySQL), `?1` (SQLite) or `$1` (PostgreSQL),
listed in order under *Values* — never pasted into the SQL. A value that is just `{name}` keeps the
variable's kind (a number stays a number); anything else goes in as text. PostgreSQL turns values
into the column's type (numbers, true / false, JSON, dates and times); for other types write
`$1::text` and convert in the SQL (`$1::text::numeric`). A source's query only reads (SQLite opens
the file read-only); rows come back with every column as its own kind of value, at most 10,000.

## Rules

Triggers:

* **Outside data arrives** — a source has new data.
* **Another system calls the webhook** — with the name it called.

Actions:

* **Call a web address (webhook)** — GET or POST with headers and a body.
* **Publish an MQTT message** — topic and payload.
* **Write to a database (SQL)** — an INSERT, UPDATE or DELETE with values (see Databases), say a
  row for every visit or answer.
* **Send on a WebSocket** — a message on a WebSocket source's connection.
* **Send an e-mail** — to one or several addresses.

Texts in actions and in text layers can carry placeholders:

| Placeholder | Is |
|---|---|
| `{var}`, `{var.path}` | a variable, or a value inside it |
| `{value}`, `{value.path}` | the event's value (what arrived, what was sent) |
| `{list[0].x}` | the field `x` of the first item of a list |
| `{list[].x}` | the field `x` of every item of a list, one per line |
| `{event}` | what happened |
| `{screen}` | the screen it happened on |
| `{exhibit}` | the exhibit's name |
| `{time}`, `{date}` | now |
| `{secret:name}` | a secret from Connections |
| `{oauth:name}` | the current token of an OAuth 2 account |

JSON braces in a body are left alone, so `{"exhibit": "{exhibit}"}` works as expected.

## Other systems calling the exhibit

* **Webhooks**: `POST http://<computer>:<port>/hook/<name>` with the webhook key as `?key=…` or
  the header `X-Hook-Key`. A JSON body arrives as the value (a GET passes its query values). A
  webhook source with that name reads it into variables; without one, the rule trigger *Another
  system calls the webhook* still runs.
* **MQTT**: publish to a topic an MQTT source listens to.
* **OSC** on UDP 7000 and **MIDI** (Mixer, timecode and node addresses; see MIXER.md and
  NODES.md), and the exhibit's own devices in Hardware.
