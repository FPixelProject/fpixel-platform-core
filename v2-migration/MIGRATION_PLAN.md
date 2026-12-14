# FPixel v2 → FPixel v3 Migratie- & Claim-Flow Blauwdruk

Dit document beschrijft de geïsoleerde migratiearchitectuur voor het veilig overzetten van bestaande **FPixel v2**-spelers (Java Edition en Bedrock Edition via Floodgate/Geyser) naar een nieuw, zelfstandig **FPixel v3**-account (`fpixel_uuid`).

## 1. Isolatieprincipe & Sunset-plan

- **Geen v2-hacks in kern-API's**: `src/modules/auth`, `src/modules/yggdrasil` en `src/modules/preferences` kennen geen Mojang/Bedrock/v2-concepten. Zij werken uitsluitend met `fpixel_uuid` (`FPixelAccount`).
- **Strikt afgeschermde module**: Alle v2-koppelingslogica leeft uitsluitend in:
  - `v2-migration/` (documentatie en toekomstige eenmalige importscripts)
  - `src/v2-migration/` (interne API-key beveiligde claim-endpoints)
  - `linked_clients`-tabel (FK naar `fpixel_accounts`)
- **Sunset na migratieperiode**: Zodra de v2-grace-period afloopt, kan `src/v2-migration/` uit `app.ts` worden ontkoppeld zonder dat kernfunctionaliteit of `FPixelAccount` wordt geraakt.

---

## 2. Gebruikersflow op de v2 Velocity-proxy (`/register` & `/claim`)

In Sprint 2 draait op de bestaande v2 Velocity-proxy een lichte **FPixel Migration Bridge-plugin**. Omdat de speler op dat moment al **geauthenticeerd** op de v2-proxy zit (online-mode Mojang-sessie voor Java, of Xbox Live/Floodgate-sessie voor Bedrock), vormt de proxy het vertrouwde bewijs van eigenaarschap van `legacy_uuid`.

### Optie A: Speler heeft nog geen FPixel v3-account (`/register`)

1. Speler joint de v2 Velocity-proxy (of migratie-lobby) met zijn oude Java- of Bedrock-client.
2. Speler typt `/register <email> <wachtwoord>` (of krijgt een eenmalige beveiligde web-link `/register` om wachtwoord/email niet in serverlogs te typen — **aanbevolen**).
3. De v2-proxy roept eerst `POST /auth/register` aan op `fpixel-platform-core` om een nieuw canoniek `FPixelAccount` (`fpixel_uuid`) aan te maken.
4. Direct daarna roept de v2-proxy het interne endpoint `POST /internal/v2/claim` aan (met `X-Internal-Api-Key`) om `(client_type, legacy_uuid)` aan de zojuist aangemaakte `fpixel_uuid` te koppelen in `linked_clients`.
5. De v2-proxy triggert/markeert de overdracht van ranks/stats/inventories naar de nieuwe `fpixel_uuid` en bevestigt in-game dat de speler nu met de FPixel v3 PC-client kan inloggen.

### Optie B: Speler heeft al een FPixel v3-account (`/claim <code_of_login>`)

Om te voorkomen dat een v2-speler een willekeurig ander v3-account aanvalt of dat wachtwoorden via Minecraft-chat worden ingevoerd, gebruiken we een **one-time claim code**:

```text
[FPixel v3 Launcher/Web]               [fpixel-platform-core]               [v2 Velocity Proxy]
          |                                      |                                   |
  1. Login (JWT)                                 |                                   |
  2. Vraag eenmalige claim-code op ------------->| (Slaat code -> fpixel_uuid        |
          |<---- Toon 8-char code (10 min TTL) --|  op in Redis: v2:claim:<code>)    |
          |                                      |                                   |
  3. Speler typt in v2-game: /claim <CODE> ----------------------------------------->|
          |                                      |  4. Verifieer code + sessie       |
          |                                      |<--- POST /internal/v2/claim ------|
          |                                      |     (X-Internal-Api-Key +         |
          |                                      |      fpixel_uuid + client_type +  |
          |                                      |      legacy_uuid + username)      |
          |                                      |                                   |
          |                                      |--- 201 Created (LinkedClient) --->|
```

> **Beveiliging**: De code in Redis is eenmalig (`GETDEL`) en verloopt na 10 minuten. Zo hoeft de speler nooit zijn v3-wachtwoord in Minecraft-chat te typen en kan niemand anders zijn `legacy_uuid` kapen.

---

## 3. Edge-Cases & Oplossingsstrategieën

### A. Dubbele gebruikersnamen tussen Java & Bedrock (zelfde speler)
Een speler heeft in v2 vaak zowel een Java-account (`JayV`, Mojang UUID) als een Bedrock-account (`.JayV` via Floodgate, Xbox XUID).
- **Oplossing**:
  - Eén `fpixel_uuid` mag **meerdere** rijen in `linked_clients` hebben (bijv. 1× `java` en 1× `bedrock`).
  - `linked_clients` heeft `UNIQUE KEY (client_type, legacy_uuid)`: elk specifiek Java- of Bedrock-ID kan dus maar één keer geclaimd worden, maar Java + Bedrock samen onder dezelfde `fpixel_uuid` zijn volledig toegestaan.
  - Floodgate-prefixes (zoals `.JayV`) worden **nooit** als canonieke v3-naam afgedwongen; `fpixel_accounts.username` blijft de enige canonieke handle en `linked_clients.external_username` dient uitsluitend als historische audit-metadata.

### B. Naamconflicten tussen verschillende spelers
Wat als Java-speler `Alex` en Bedrock-speler `.Alex` twee verschillende personen zijn, of iemand anders in v3 al `Alex` heeft geclaimd?
- **Oplossing**:
  - Koppelingen in `linked_clients` gebeuren strikt op onveranderlijke ID's (`client_type` + `legacy_uuid`), **nooit** op muteerbare usernames.
  - Voor canonieke v3-usernames (`fpixel_accounts.username`) geldt *first-come-first-served* (met optionele 14-daagse reservering voor actieve v2-spelers op basis van v2-last-seen). Als de gewenste v3-naam bezet is, kiest de speler een nieuwe unieke v3-username tijdens `/register`, terwijl zijn v2 `legacy_uuid` nog steeds probleemloos wordt gekoppeld.

### C. Ongeclaimde legacy-accounts
Veel v2-accounts zijn van oud-spelers die nooit terugkeren naar v3.
- **Oplossing**:
  - We maken **geen** ghost-accounts aan in `fpixel_accounts` voor ongeclaimde v2-spelers. De v3-accounttabel blijft schoon.
  - De v2-database blijft gedurende een vaste migratieperiode (bijv. 6–12 maanden) beschikbaar als **read-only migratiebron**.
  - Na afloop van de grace period worden ongeclaimde PII-gegevens (zoals oude IP's/e-mails uit v2) geanonimiseerd of verwijderd conform privacybeleid.

### D. Veilig overzetten van Ranks, Stats & Inventories
Wanneer een speler zijn Java- én Bedrock-profiel (of één daarvan) koppelt aan één `fpixel_uuid`, mag er niets verloren gaan en mag dubbele uitvoering geen dubbele beloningen geven.
- **Idempotentie-ledger**: Elke verplaatste datagroep krijgt een ledger-record `(link_id, domain)` (bijv. `ranks`, `stats`, `inventory`), zodat een retry nooit dubbel uitkeert.
- **Ranks / Entitlements (Unie / Hoogste Tier)**:
  - Als zowel een Java- als Bedrock-profiel aan dezelfde `fpixel_uuid` wordt gekoppeld, krijgt het v3-account de **hoogste rank** en de **unie van gekochte/ontgrendelde cosmetische entitlements** (nooit downgraden).
- **Stats**:
  - Optelbare statistieken (`playtime_seconds`, `kills`, `wins`, `blocks_mined`) worden bij een multi-link netjes **opgeteld** per spelmodus.
  - Recordwaarden (`highest_streak`, `best_lap_ms`) worden met `MAX()`/`MIN()` samengevoegd.
- **Inventories & Economy (Claim Inbox / Vault)**:
  - In plaats van een bestaand v3-inventory blind te overschrijven (wat tot dataverlies zou leiden als de speler in v3 al items heeft verzameld), worden gemigreerde v2-items en valuta gestort in een **Claim Inbox / Migration Vault** gekoppeld aan `fpixel_uuid`.
  - De transfer gebeurt binnen een **atomaire transactie** (of outbox-pattern) pas nadat `linked_clients` de claim met `201 Created` heeft vastgelegd.

### E. Dubbele claim-preventie
- **Database-garantie**: `UNIQUE KEY uq_linked_clients_type_legacy (client_type, legacy_uuid)` in `migrations/002_create_linked_clients.sql`.
- **API-gedrag**:
  - Poging om hetzelfde `(client_type, legacy_uuid)` opnieuw aan **hetzelfde** `fpixel_uuid` te koppelen → `409 Conflict` (`ALREADY_CLAIMED_BY_ACCOUNT`).
  - Poging om hetzelfde `(client_type, legacy_uuid)` aan een **ander** `fpixel_uuid` te koppelen → `409 Conflict` (`LEGACY_CLIENT_ALREADY_CLAIMED`), **zonder** het andere `fpixel_uuid` in de response te lekken.

---

## 4. Interne Endpoint-Specificatie (`POST /internal/v2/claim`)

Beveiligd met header `X-Internal-Api-Key: <INTERNAL_V2_API_KEY>` (vergeleken met constant-time hash-vergelijking) en strikt gevalideerd tegen `LinkedClient` (`fpixel-contracts` v0.1.0).

### Request
```json
{
  "fpixel_uuid": "01941234-5678-7abc-8def-0123456789ab",
  "client_type": "java",
  "legacy_uuid": "550e8400-e29b-41d4-a716-446655440000",
  "external_username": "JayV_Legacy",
  "legacy_source": "fpixel_v2"
}
```

### Responses
- **`201 Created`**: Retourneert het gevalideerde `LinkedClient`-object (`link_id`, `fpixel_uuid`, `client_type`, `external_id`, `external_username`, `legacy_source`, `created_at`, `verified_at`).
- **`400 Bad Request`**: Ongeldige input of formaatfout volgens `LinkedClient` JSON Schema (bijv. ongeldige Mojang UUID voor `java` of niet-numerieke XUID voor `bedrock`).
- **`401 Unauthorized`**: Ontbrekende of ongeldige `X-Internal-Api-Key`.
- **`404 Not Found`**: `fpixel_uuid` bestaat niet in `fpixel_accounts`.
- **`409 Conflict`**: Legacy client is al geclaimd (`ALREADY_CLAIMED_BY_ACCOUNT` of `LEGACY_CLIENT_ALREADY_CLAIMED`).
- **`503 Service Unavailable`**: `INTERNAL_V2_API_KEY` is niet geconfigureerd (fail-closed).

Voor geplande nachtelijke imports bestaat daarnaast `POST /internal/v2/claim/bulk` (max. 500 claims per batch) dat elke claim afzonderlijk valideert en een samenvatting (`claimed`, `conflicts`, `errors`) teruggeeft.
