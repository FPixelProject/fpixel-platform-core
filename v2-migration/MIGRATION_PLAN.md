# FPixel v2 → FPixel v3 Migratie- & Claim-Flow Blauwdruk (Echte Fpixel2-omgeving)

Dit document beschrijft de geïsoleerde migratiearchitectuur voor het veilig en **100% verliesvrij** overzetten van bestaande **FPixel v2**-spelers (`Fpixel2` op deze Mac) naar een nieuw, zelfstandig **FPixel v3**-account (`fpixel_uuid`), inclusief **Optie B** (`/register` voor nieuw FPixel Account + `/claim` om het oude profiel te koppelen) én een **offline batch-migrator**.

---

## 1. Alleen-lezen inventarisatie van `Fpixel2`

Onderstaande inventarisatie is volledig gebaseerd op een alleen-lezen inspectie van `/Users/jayv/Projects/Fpixel2`.

### 1.1 Server-software, runtime & geïnstalleerde plugins

| Component | Geobserveerde waarde in `Fpixel2` |
| --- | --- |
| **Server-software** | Standalone **Paper 26.3** (`server/paper.jar`, versie `26.3-227-7f9c797 (MC: 26.3)`, `DataVersion: 5023`; `versions/` bevat ook `1.21.4`) |
| **Proxy (Velocity/Bungee)** | **Geen** (spelers verbinden direct naar Paper TCP `25565` / Geyser UDP `19132`) |
| **Containerisatie** | Docker Compose (`docker-compose.yml`): `fpixel-minecraft` (`./server:/data`) + `fpixel-web` (Node.js `web/server.js` op poort `3080`, leest `/data/plugins/FPixelCore`) |
| **Auth-modus (`server.properties`)** | **`online-mode=false`**, `enforce-secure-profile=false`, `level-name=world`, `white-list=false` |
| **Databases (SQL/SQLite/H2)** | **Geen enkele SQL-, SQLite- of H2-database** in `Fpixel2`; alle persistente data staat in **flat-files** (YAML, JSON en gzipped NBT `.dat`) |
| **Plugins (`server/plugins/`)** | `FPixelCore.jar` (custom kernplugin), `Geyser-Spigot.jar` (`auth-type: online`), `floodgate-spigot.jar` (`username-prefix: "."`, `enable-own-linking: false`, `enable-global-linking: true`), `SkinsRestorer.jar` (flat-file), `spark`, `bStats` |
| **Ontbrekende 3rd-party sync-plugins** | Geen LuckPerms, geen Vault, geen EssentialsX, geen MySQLPlayerDataBridge |

### 1.2 Exacte opslaglocaties & formaten

| Domein | Primair pad in `Fpixel2/server/` | Formaat & inhoud | Opmerkingen / Valkuilen |
| --- | --- | --- | --- |
| **Survival inventory, armor, offhand, ender chest, XP, health, food, locatie** | `plugins/FPixelCore/survival_data/<uuid>.yml` (+ `.yml.bak` & `survival_data_seed/<uuid>.yml`) | Bukkit `YamlConfiguration` (`org.bukkit.inventory.ItemStack`, `DataVersion: 5023`, `schema_version: 1`, `components`-map) | **41-slot duplicatie + SnakeYAML aliases (`&id001`/`*id001`)**: `inventory` bevat slots `0..40` (incl. armor `36..39` en offhand `40`), terwijl `armor` en `offhand` apart zijn opgeslagen. |
| **Legacy JSON-imports (pre-YAML)** | `plugins/FPixelCore/survival_data/imported/*.json` | JSON met `username`, `old_uuid`, `offline_uuid`, `inventory`, `equipment`, `level`, `exp`, `health`, `food` | Dient ook als **historische UUID-koppeltabel** (bevat o.a. `old_uuid` ↔ `offline_uuid` voor `Jay_V0`). |
| **Per-world PlayerWorlds inventory** | `plugins/FPixelCore/player_worlds_data/<WORLD_UID>/<uuid>.yml` + `player_worlds.json` | Zelfde Bukkit YAML-formaat (`inventory`, `armor`, `offhand`, `enderchest`, `exp`, `level`, `health`, `food`, `saturation`, `gamemode`) | `player_worlds.json` bevat `ORIGIN1` (door `PlayerWorldManager` gemigreerd naar `SMP01`). |
| **Vanilla Paper playerdata (fallback)** | `world/players/data/<uuid>.dat` (+ `.dat_old`) | Gzipped binary **NBT** (`DataVersion: 5023`): `Inventory`, `equipment` (`head`/`chest`/`legs`/`feet`/`offhand`), `EnderItems`, `XpLevel`, `XpP`, `Dimension`, `bukkit.lastKnownName` | **Lobby-pollutie**: wie uitlogde in de lobby heeft in `.dat` alleen lobby-items (bijv. `Game Navigator` kompas) en `XpLevel=0`. `survival_data/<uuid>.yml` is altijd leidend. Negeer temp-bestanden zoals `<uuid>-8822141881354560385.dat` (`DataVersion: 4903`). |
| **Ranks** | `plugins/FPixelCore/ranks.yml` | Flat YAML: zowel **UUID's** als **lowercase usernames** (met en zonder `.`-prefix) → `OWNER`, `ADMIN`, `MODERATOR`, `DONOR`, `MEMBER` | `RankManager` resolves case-insensitive + `.`-prefix. |
| **Economy (Coins) & Minigame-stats** | `plugins/FPixelCore/userdata/<uuid>.yml` | YAML (`UserManager`): `name`, `coins` (starter = `100`), `level`, `experience`, `visibility`, `secrets`, `stats.{bedwars,tntrun,sumo,murdermystery,prophunt}` | Ondersteunt BedWars, TNT Run, Sumo, Murder Mystery en Prop Hunt stats. |
| **Vanilla Stats & Advancements** | `world/players/stats/<uuid>.json` & `world/players/advancements/<uuid>.json` | Standaard Minecraft JSON per UUID | Bevat blokken/kills/crafted counters en ontgrendelde advancements. |
| **Skins** | `plugins/SkinsRestorer/skins/*.playerskin` | Flat-file skin-associaties (bijv. `9c61a572-30f1-42cb-a4d4-baf9f91471ee.playerskin`) | `SkinsRestorer/players/` is leeg. |
| **Whitelist & Ops** | `whitelist.json`, `ops.json`, `usercache.json` | JSON met `{uuid, name}` | Cruciale bron om bekende Java- en Bedrock-UUID's aan dezelfde spelernaam te relateren. |

### 1.3 Java- vs. Bedrock/Floodgate-UUID's in `Fpixel2`

In `Fpixel2` zijn zowel **Bedrock/Floodgate-UUID's** als **Java online (v4) én offline (v3) UUID's** naast elkaar aanwezig:

1. **Bedrock (Floodgate)**:
   - Opgeslagen als **Floodgate UUID** met vast prefix `00000000-0000-0000-` en in de onderste 64 bits de exacte **Xbox XUID** in hexadecimaal formaat, plus een `.`-prefix op de gebruikersnaam (`floodgate/config.yml`: `username-prefix: "."`):
     - `.minnieheks`: `00000000-0000-0000-0009-01ff601729dc` → hex `000901ff601729dc` → decimale XUID **`2535471130814940`** (actieve survivaldata `level: 8`, stats, advancements).
     - `.Smileygaming27`: `00000000-0000-0000-0009-01f3ed2691f7` → hex `000901f3ed2691f7` → decimale XUID **`2535421957804535`**.
2. **Java (`online-mode=false` + eerdere `online-mode=true` historie)**:
   - Door het wisselen tussen online-mode en offline-mode hebben spelers vaak **meerdere Java-UUID's**: een Mojang **UUID v4** én één of meer Paper **offline UUID v3** (`UUID.nameUUIDFromBytes("OfflinePlayer:" + exactCaseName)`), soms verschillend door hoofdlettergebruik:
     - `Jay_V0`: offline v3 `150c93d2-8bb4-324d-bb3f-28a55111e649` (actieve `survival_data` lvl 70, `userdata` 500 coins) + online v4 `9c61a572-30f1-42cb-a4d4-baf9f91471ee` (oudere `.dat` lvl 68, SkinsRestorer).
     - `SmileyGaming27` / `Smileygaming27`: online v4 `5b1b0551-cb77-4973-b3f8-306f4292fd0b` + offline v3 `a136f80f-129f-301e-8f30-aed0a221d13e` (`SmileyGaming27`) + offline v3 `b8f0dfa7-eabe-362f-8508-076f3624a9ff` (`Smileygaming27`) — alle drie hebben een gekloonde lvl-55 `survival_data/*.yml` — plus Bedrock Floodgate `00000000-0000-0000-0009-01f3ed2691f7`.
     - `Amigapower2018`: offline v3 `2bf5868b-5810-305c-939b-022744b0e1ad` (lvl 26) + online v4 `1c9bcc6b-59b9-4c63-a57d-acd784faedde` (lvl 14).
     - `minnieheks` / `Minnieheks`: Bedrock Floodgate `00000000-0000-0000-0009-01ff601729dc` + offline v3's `a37d987d-858e-3620-a574-22d23381a621` en `4f70066c-b91a-30f7-9fbb-d6ef32364cd7` in `ranks.yml`/`whitelist.json`.

> **Bijectieve Floodgate UUID ↔ Xbox XUID conversie:**
> Voor `client_type = "bedrock"` verwacht `LinkedClient` (`fpixel-contracts` v0.1.0) in `external_id` de decimale Xbox XUID (`^[0-9]{1,20}$`). De conversie vanuit een Floodgate UUID is exact en omkeerbaar:
> `00000000-0000-0000-XXXX-XXXXXXXXXXXX` → `BigInt("0x" + low16Hex).toString(10)` (mits `> 0n`).

---

## 2. Isolatieprincipe & Sunset-plan

- **Geen v2-hacks in kern-API's**: `src/modules/auth`, `src/modules/yggdrasil` en `src/modules/preferences` kennen geen Mojang-, Floodgate- of v2-concepten. Zij werken uitsluitend met `fpixel_uuid` (`FPixelAccount`).
- **Strikt afgeschermde module**: Alle v2-koppelingslogica leeft uitsluitend in:
  - `v2-migration/` (deze blauwdruk en toekomstige offline import/export-tooling)
  - `src/v2-migration/` (interne API-key beveiligde claim-endpoints)
  - `linked_clients`-tabel (FK naar `fpixel_accounts`)
- **Sunset na migratieperiode**: Zodra de v2-grace-period afloopt, wordt `src/v2-migration/` losgekoppeld uit `app.ts` zonder `FPixelAccount`, auth of Yggdrasil te raken.

---

## 3. Koppelingsflows: Live `/claim` (Optie B) & Offline Batch-Migrator

### 3.1 Live `/claim <CODE>` flow (Optie B)

Spelers registreren eenmalig een nieuw **FPixel v3-account** via de v3 Launcher/Web (`POST /auth/register`) en koppelen daarna hun oude `Fpixel2`-profiel in-game met `/claim <CODE>`:

```text
[FPixel v3 Launcher/Web]               [fpixel-platform-core]               [Fpixel2 Paper + Bridge]
          |                                      |                                   |
  1. Register / Login (JWT)                      |                                   |
  2. Vraag eenmalige claim-code op ------------->| (Slaat code -> fpixel_uuid        |
          |<---- Toon 8-char code (10 min TTL) --|  op in Redis: v2:claim:<code>)    |
          |                                      |                                   |
  3. Speler typt in v2: /claim <CODE> ---------------------------------------------->|
          |                                      |  4. Verifieer code + sessie       |
          |                                      |<--- POST /internal/v2/claim ------|
          |                                      |     (X-Internal-Api-Key +         |
          |                                      |      fpixel_uuid + client_type +  |
          |                                      |      legacy_uuid + username)      |
          |                                      |                                   |
          |                                      |--- 201 Created (LinkedClient) --->|
          |                                      |  5. Trigger idempotente snapshot- |
          |                                      |     overdracht (vault/ranks/eco)  |
```

#### Cruciciale beveiligingseis rond `online-mode=false`
Omdat `Fpixel2` momenteel met `online-mode=false` draait, is een offline Java-username op zichzelf **geen bewijs van eigenaarschap** (iemand anders zou onder `Jay_V0` kunnen joinen en `/claim` proberen). Daarom gelden voor live `/claim` twee verplichte waarborgen:
1. **Geverifieerde migratie-sessie**: Zet de v2-migratielobby tijdens de claim-periode op **`online-mode=true`** (Mojang-verificatie voor Java) met **Floodgate + Geyser** ingeschakeld (`auth-type: online`, Xbox Live-verificatie voor Bedrock).
   - Wanneer een Java-speler met Mojang UUID v4 inlogt en `/claim <CODE>` uitvoert, claimt de bridge automatisch zijn **v4 UUID** én resolveert de gekoppelde **offline v3 UUID** (`OfflinePlayer:<ExactName>`) uit een gecontroleerde server-allowlist/manifest.
   - Wanneer een Bedrock-speler via Floodgate inlogt, leest de bridge zijn `FloodgatePlayer.getCorrectUniqueId()` (of `getXuid()`) en stuurt `client_type: "bedrock"` + Floodgate UUID of decimal XUID naar `POST /internal/v2/claim`.
2. **Alternatief (offline/gecontroleerde server)**: Indien `online-mode=false` tijdelijk actief blijft, mag `/claim` alleen een *pending claim request* aanmaken die via een door admin geverifieerde offline batch-run wordt bevestigd.

### 3.2 Offline Batch-Migrator

Naast live `/claim` draait er een eenmalige, **read-only offline batch-migrator** over `/Users/jayv/Projects/Fpixel2/server`:
1. **Inventory-discovery**: Leest `whitelist.json`, `ops.json`, `plugins/FPixelCore/ranks.yml`, `plugins/FPixelCore/userdata/*.yml`, `plugins/FPixelCore/survival_data/*.yml` (+ `imported/*.json` en `player_worlds_data/*/*.yml`), `world/players/data/<uuid>.dat`, `world/players/stats/<uuid>.json` en `world/players/advancements/<uuid>.json`.
2. **Identiteits-clustering**:
   - Groepeert UUID's per speler via exacte bewijsregels:
     - `survival_data/imported/*.json` (`old_uuid` ↔ `offline_uuid`, bijv. `Jay_V0`).
     - Deterministische `OfflinePlayer:<name>` v3-afleiding vanuit `whitelist.json` / `ranks.yml` / `.dat -> bukkit.lastKnownName`.
     - Floodgate UUID `00000000-0000-0000-XXXX-XXXXXXXXXXXX` ↔ Xbox XUID voor `.`-prefixed Bedrock accounts.
3. **Bulk-registratie van links**:
   - Zodra een speler zijn `fpixel_uuid` heeft geclaimd (of via een door de admin goedgekeurde mapping-tabel `legacy_identity -> fpixel_uuid`), roept de batch-migrator `POST /internal/v2/claim/bulk` (max. 500 claims per request) aan met `X-Internal-Api-Key`.
4. **Deterministische data-export**:
   - Schrijft per `fpixel_uuid` een canonieke, idempotente v3-migratiebundle (inventories, ender chests, ranks, coins, stats, advancements) met SHA-256-checksum van de originele Fpixel2-bronbestanden.

---

## 4. NBT / Bukkit YAML → FPixel v3 Data-Mapping (100% behoud)

### 4.1 Bron-prioriteit voor Survival Inventory & Ender Chest

Voor elke `legacy_uuid` geldt deze strikte fallback-keten (nooit blind `.dat` boven `survival_data` verkiezen):
1. **`plugins/FPixelCore/survival_data/<uuid>.yml`** (en analoog per wereld in `plugins/FPixelCore/player_worlds_data/<WORLD_UID>/<uuid>.yml`).
2. **Backup / Seed** indien (1) ontbreekt of geen niet-lobby survival-items bevat:
   - `plugins/FPixelCore/survival_data/<uuid>.yml.bak`
   - `server/survival_data_seed/<uuid>.yml`
   - `plugins/FPixelCore/survival_data/imported/<uuid_of_naam>.json`
3. **Vanilla Paper NBT fallback (`world/players/data/<uuid>.dat`)**:
   - Alleen matchen op strikte UUID-bestandsnaam `^[0-9a-f-]{36}\.dat$` (zodat corrupte/temp dumps als `9c61a572-...-8822141881354560385.dat` worden overgeslagen).
   - Alleen gebruiken als (1) en (2) geen survivaldata hebben én `.dat` niet uitsluitend uit lobby-items bestaat.

#### Verplichte filters & parsing-valkuilen
- **Lobby-item filter (`isLobbyItem`)**: Verwijder op elke bron items die overeenkomen met `SurvivalProfileManager.isLobbyItem`:
  - `COMPASS` (`Game Navigator`), `PLAYER_HEAD` (`My Profile`), `LIME_DYE`/`GRAY_DYE` (`Players:`), `NETHER_STAR` (`Quick Menu`).
- **Bukkit 41-slot deduplicatie**: In `survival_data/*.yml` bevat `inventory` 41 elementen (`0..35` hotbar/main, `36..39` armor, `40` offhand), terwijl `armor` (4 slots) en `offhand` (1 slot) dezelfde items nogmaals bevatten — soms via **SnakeYAML anchors/aliases** (`&id001` / `*id001`).
  - **Regel**: Gebruik `inventory[0..35]` voor main/hotbar, `armor[0..3]` (of `inventory[36..39]` als `armor` leeg is) voor boots/leggings/chestplate/helmet, en `offhand` (of `inventory[40]`) voor offhand. Los YAML-aliases op vóór serialisatie; importeer nooit zowel slots `36..40` als `armor`/`offhand`.
- **Ender Chest**: Lees `enderchest` (27 slots in `survival_data/*.yml` en `player_worlds_data/*/*.yml`), en val bij ontbreken terug op `EnderItems` uit `<uuid>.dat`.

### 4.2 ItemStack-mapping (`DataVersion: 5023` Components → v3 formaat)

Zowel Bukkit YAML (`survival_data/*.yml`) als Paper 26.3 NBT (`.dat`) gebruiken Minecraft **1.21+/26.3 Data Components** (`DataVersion: 5023`):

| Fpixel2 YAML (`ItemStack`) | Fpixel2 `.dat` NBT | FPixel v3 canoniek item-object |
| --- | --- | --- |
| `id` (`"minecraft:diamond_pickaxe"`) | `id` (`"minecraft:diamond_pickaxe"`) | `item_id` (namespaced string) |
| `count` (`1`) | `count` (`1`) | `count` (integer >= 1) |
| Lijstindex (`0..35`) of `armor[0..3]` / `offhand` / `enderchest[0..26]` | `Slot` (`0..35` / `0..26`) of `equipment.{head,chest,legs,feet,offhand}` | `slot` (0-based integer per container: `main`, `armor`, `offhand`, `ender_chest`) |
| `components` (`minecraft:damage`, `minecraft:repair_cost`, `minecraft:enchantments`, `minecraft:custom_name`, `minecraft:lore`, `minecraft:container`, etc.) | `components` compound (directe NBT tags) | `components` (JSON object met geschoonde types; stringified JSON-componenten in YAML zoals `'{"minecraft:efficiency":4}'` worden geparsed naar geneste JSON/SNBT) |
| `DataVersion: 5023`, `schema_version: 1` | `DataVersion: 5023` | `data_version: 5023` + `raw_nbt_base64` (optioneel verliesvrij fallback-blob voor complexe shulkerboxes/books/trims) |

> **Verliesvrijheidsgarantie**: Voor elk item bewaren we `data_version: 5023`, `item_id`, `count`, `components` én indien aanwezig `custom_data` / container-inhoud (shulkerboxes, bundles, written books, armor trims, firework stars), zodat FPixel v3 bij restauratie exact dezelfde `ItemStack` opbouwt.

### 4.3 Ranks, Economy & Stats mapping

| Domein | Bron in `Fpixel2` | Mapping naar `FPixel v3` |
| --- | --- | --- |
| **Ranks** | `plugins/FPixelCore/ranks.yml` | Map zowel UUID-sleutels als naam-sleutels (`clean` en `.clean`) naar v3-rank (`OWNER`=100, `ADMIN`=90, `MODERATOR`=80, `DONOR`=50, `MEMBER`=10). `Rank.fromString` aliassen (`VIP`/`VIP_PLUS`/`MVP`/`YOUTUBE` → `DONOR`, `MOD` → `MODERATOR`) blijven gehandhaafd. |
| **Economy (Coins)** | `plugins/FPixelCore/userdata/<uuid>.yml` (`coins`) | Boek saldo over naar de v3-wallet als transactie met idempotentie-sleutel `(link_id, "economy")`. Let op: `FPixelUser` start op `100` coins als default; migreer alleen als `userdata/<uuid>.yml` bestaat (of `coins > 0`). |
| **Minigame Stats & Level** | `plugins/FPixelCore/userdata/<uuid>.yml` | Map `level`, `experience`, `visibility`, `secrets[]`, `stats.bedwars.{wins,losses,kills,finalKills,bedsBroken}`, `stats.tntrun.{wins,losses}`, `stats.sumo.{wins,losses,streak}`, `stats.murdermystery.wins`, `stats.prophunt.wins`. |
| **Vanilla Stats & Advancements** | `world/players/stats/<uuid>.json` & `world/players/advancements/<uuid>.json` | Direct hergebruik van de Minecraft JSON-structuur (`stats.*` en `DataVersion: 5023` advancements) gekoppeld aan `fpixel_uuid`. |
| **Survival XP / Health / Food / Positie** | `survival_data/<uuid>.yml` (`level`, `exp`, `health`, `food`, `location`) | Opgeslagen in het v3-survivalprofiel (`world`, `x`, `y`, `z`, `yaw`, `pitch`, `xp_level`, `xp_progress`, `health`, `food`). |

---

## 5. Multi-Account & Java + Bedrock Samenvoeging

Een speler met zowel een Java-account als een Bedrock-account (en mogelijk meerdere Java v3/v4 UUID's uit het `online-mode=false` verleden) koppelt alle eigen legacy-profielen aan **één canonieke `fpixel_uuid`**:

- **Database-ondersteuning**: `linked_clients` staat meerdere rijen per `fpixel_uuid` toe, met `UNIQUE KEY (client_type, legacy_uuid)`. Eén `fpixel_uuid` kan dus bijvoorbeeld bevatten:
  - `(java, "150c93d2-8bb4-324d-bb3f-28a55111e649")` (Java offline v3)
  - `(java, "9c61a572-30f1-42cb-a4d4-baf9f91471ee")` (Java online v4)
  - `(bedrock, "2535421957804535")` (Bedrock XUID van `.Smileygaming27`)

### 5.1 Kloon-deduplicatie & Merge-regels

1. **Kloon-detectie binnen hetzelfde platform (zoals `SmileyGaming27`)**:
   - In `Fpixel2` bleek dat één speler soms identieke gekopieerde `survival_data/*.yml`-bestanden heeft op v3 en v4 UUID's (`5b1b0551-...yml` en `b8f0dfa7-...yml` zijn beide exact 7097 bytes met `level: 55`).
   - **Regel**: Bereken een inhoudshash over `(inventory, armor, offhand, enderchest, level)`. Zijn twee gelinkte profielen inhoudelijk identiek (of is er sprake van een expliciete `old_uuid -> offline_uuid` import-relatie zoals in `imported/*.json`), dan worden **items, coins en stats maar één keer** uitgekeerd (hoogste/meest recente snapshot wint).
2. **Ranks (Hoogste Tier Wint)**:
   - Neem `MAX(weight)` over alle gekoppelde UUID's en bijbehorende usernames uit `ranks.yml`. Downgrade nooit een hogere rank.
3. **Economy (Coins)**:
   - Niet-gekloonde accounts tellen `coins` op via de idempotentie-ledger `(link_id, "economy")` binnen één databasetransactie.
4. **Inventories & Ender Chests (Claim Inbox / Migration Vault)**:
   - Het **primaire profiel** (hoogste voortgang/XP of laatst actief) vult het directe v3-survivalinventory en de v3-enderchest (tenzij de speler in v3 al items bezit).
   - Niet-identieke items uit het **secundaire profiel** (bijv. het gekoppelde Bedrock-account naast het Java-account) worden **nooit overschreven of weggegooid**, maar gestort in de **v3 Claim Inbox / Migration Vault** gekoppeld aan `fpixel_uuid`. De speler kan deze items via `/claimbox` of een GUI in-game veilig overhevelen.
5. **Stats & Advancements**:
   - **Optelbare counters** (`bedwars.wins`, `kills`, `minecraft:mined`, etc.): som over niet-gekloonde profielen.
   - **Piekwaarden / Levels** (`sumo.streak`, `xp_level`, `user.level`): `MAX()`.
   - **Sets** (`secrets`, `advancements` met `done: true`): `UNION` (met behoud van de vroegste `criteria`-timestamp).
6. **Naamconflicten & Ongeclaimde accounts**:
   - Koppelingen gebeuren uitsluitend op onveranderlijke ID's (`client_type`, `external_id`), nooit op muteerbare usernames. Floodgate-prefixes (`.`) worden niet als canonieke v3-naam afgedwongen.
   - Ongeclaimde Fpixel2-profielen krijgen **geen** ghost-accounts in `fpixel_accounts`; de `Fpixel2`-snapshot blijft read-only beschikbaar tijdens de migratieperiode.

---

## 6. Interne Endpoint-Specificatie (`POST /internal/v2/claim`)

Beveiligd met `X-Internal-Api-Key: <INTERNAL_V2_API_KEY>` (of `Authorization: ApiKey <key>`), constant-time SHA-256 vergeleken, fail-closed (`503`) wanneer `INTERNAL_V2_API_KEY` ontbreekt.

### Normalisatie & Validatie (`LinkedClient` v0.1.0)
- `fpixel_uuid`: genormaliseerd naar lowercase hyphenated UUID.
- `client_type`: `"java"` of `"bedrock"`.
- `legacy_uuid` → `external_id`:
  - **`java`**: geaccepteerd als dashed of undashed 32-hex Mojang/offline UUID; genormaliseerd naar canonieke **lowercase hyphenated UUID** (`8-4-4-4-12`).
  - **`bedrock`**: geaccepteerd als **decimale Xbox XUID** (`^[0-9]{1,20}$`) óf als **Floodgate UUID** (`00000000-0000-0000-XXXX-XXXXXXXXXXXX` / 32-hex equivalent), die deterministisch wordt omgerekend naar de decimale XUID (`BigInt("0x" + low16Hex).toString(10)`). De all-zero UUID `00000000-0000-0000-0000-000000000000` wordt geweigerd (`400 VALIDATION_ERROR`).
- Het resultaat wordt strikt gevalideerd tegen `LinkedClient` JSON Schema (`fpixel-contracts` v0.1.0).

### Request
```json
{
  "fpixel_uuid": "01941234-5678-7abc-8def-0123456789ab",
  "client_type": "bedrock",
  "legacy_uuid": "00000000-0000-0000-0009-01ff601729dc",
  "external_username": ".minnieheks",
  "legacy_source": "fpixel_v2"
}
```

### Responses
- **`201 Created`**: Retourneert het gevalideerde `LinkedClient`-object (`external_id` genormaliseerd, bijv. `"2535471130814940"`).
- **`400 Bad Request`**: Ongeldige payload of formaatfout volgens `LinkedClient` v0.1.0 (`VALIDATION_ERROR`).
- **`401 Unauthorized`**: Ontbrekende of ongeldige `X-Internal-Api-Key` (`INVALID_INTERNAL_API_KEY`).
- **`404 Not Found`**: `fpixel_uuid` bestaat niet in `fpixel_accounts` (`ACCOUNT_NOT_FOUND`).
- **`409 Conflict`**:
  - `ALREADY_CLAIMED_BY_ACCOUNT`: zelfde `(client_type, external_id)` is al gekoppeld aan deze `fpixel_uuid`.
  - `LEGACY_CLIENT_ALREADY_CLAIMED`: zelfde `(client_type, external_id)` is al gekoppeld aan een **andere** `fpixel_uuid` (zonder het andere account-ID te lekken).
- **`503 Service Unavailable`**: `INTERNAL_V2_API_KEY` niet geconfigureerd (`INTERNAL_V2_DISABLED`).

Voor geplande nachtelijke/offline batch-imports bestaat daarnaast `POST /internal/v2/claim/bulk` (max. 500 claims per request) die elke claim afzonderlijk normaliseert/valideert en `{ claimed, conflicts, errors }` retourneert.
