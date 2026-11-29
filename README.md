# 🔗 Soullink

Web-App für **Pokémon Nuzlocke Soullink Duo** (FeuerRot/BlattGrün): zwei Spieler, ein gemeinsamer Run, über das Internet synchronisiert.

## Was die App kann
- **Räume:** Einer startet einen Run und schickt den Einladungslink (`?raum=CODE`), der andere tritt bei.
- **Emulator in der App:** GBA-Emulator ([EmulatorJS](https://emulatorjs.org) mit mGBA-Core) läuft im Browser. ROM und `.sav` lädt jeder selbst lokal hoch; sie bleiben im Browser (IndexedDB) und gehen nie an den Server.
- **Split-View:** links dein Spiel, rechts der Live-Bildschirm deines Partners (WebRTC, direkt zwischen euch).
- **Savegame-Parser (Gen 3):** liest Trainer, Orden, Pokédex, Team (KP, Werte, DVs, Attacken, Wesen, Fundort) und alle PC-Boxen. Läuft der Emulator, wird der Spielstand alle 5 s geprüft – nach jedem Speichern im Spiel ist alles synchron.
- **Live-Auslesen:** Läuft das Spiel im Emulator der App, liest sie alle 2 s den Arbeitsspeicher (über einen Savestate): K.O. = sofort tot (Partner stirbt mit), die erste wilde Begegnung pro Gebiet wird erkannt und angezeigt, und wird sie nicht gefangen (nächster wilder Kampf oder Speichern), ist das Gebiet automatisch verpasst. Begegnungen zählen erst, wenn man Pokébälle hat (abschaltbar).
- **Tote automatisch entfernen:** Stirbt ein Pokémon, erscheint bei beiden ein großer Hinweis im Bild, und nach dem Kampf nimmt die App das tote Pokémon und seinen Seelenpartner aus dem jeweiligen Team im Emulator (Savestate bearbeiten). Eine Sicherung bleibt im Browser („Zurück ins Team holen“). Abschaltbar.
- **Automatische Sicherung:** Der komplette Spielzustand wird alle 30 s, bei jedem Ereignis im Run und beim Verlassen des Tabs gesichert. Nach F5/Absturz: „Weiterspielen“.
- **Randomizer (eingebaut):** Wilde Pokémon (pro Gebiet, ähnliche Stärke), Starter (Rivale bekommt passend den „Gegen-Starter“ samt Entwicklungen) und Trainer-Teams werden beim Start im Browser gewürfelt. Der Seed gehört zum Raum: gleiche Original-ROM + gleicher Seed = bei beiden dasselbe Spiel. Die App vergleicht dazu einen SHA-1-Fingerabdruck der ROMs (die ROM selbst verlässt den PC nie). Tabellen werden in der ROM gesucht und geprüft (FeuerRot/BlattGrün, Rev 0/1). Items folgen später.
- **Controller:** Xbox-/Standard-Controller funktionieren direkt (EmulatorJS); zusätzlich steuert der linke Stick das Steuerkreuz.
- **Automatische Seelenlinks:** Der Fundort jedes Pokémon ist das Gebiet. Die erste Begegnung pro Gebiet wird mit der des Partners verlinkt; weitere Fänge werden als Zusatzfang markiert.
- **Regeln & Warnungen:** Tod bei 0 KP (Partner stirbt mit), verpasste Begegnungen sperren das Gebiet für beide, Paare nur gemeinsam im Team, Primärtyp-Klausel, Level-Cap nach Orden, Spitznamen-Pflicht, Shiny-Klausel, Team-Wipe beendet den Run.

## Lokal starten
```bash
npm install        # kopiert auch EmulatorJS nach public/emulatorjs
npm run dev        # App: http://localhost:5173 (Server auf :8787)
npm test           # Tests (SAVE_FIXTURE=/pfad/zu.sav bzw. ROM_FIXTURE=/pfad/zu.gba testen zusätzlich mit echtem Spielstand/ROM)
npm run parse -- /pfad/zu/spiel.sav   # Spielstand in der Konsole anzeigen
```
Produktion: `npm run build && npm start` (ein Node-Prozess liefert App + WebSocket auf `PORT`).

## Hosting
- **Render (kostenlos):** Repo verbinden, `render.yaml` wird erkannt. Der kostenlose Dienst schläft nach 15 min ohne Nutzung ein (erster Aufruf dauert dann ~30 s). Dateien gehen beim Neustart verloren – der Run-Stand wird deshalb zusätzlich in euren Browsern gemerkt und beim Beitreten wiederhergestellt.
- **Fly.io / eigener Server:** `Dockerfile` nutzen, Volume auf `/data` für dauerhafte Räume.

## Live-Bildschirm & Firewall
Keine Port-Freigaben nötig: Beide verbinden sich nur ausgehend per HTTPS/WSS zum Server. Das Bild des Partners läuft zuerst direkt per WebRTC (STUN). Klappt das nicht (z. B. DS-Lite, Mobilfunk, Firmennetz), schickt die App nach 8 s automatisch kleine JPEG-Bilder (240×160, 8 fps) über den Server – ohne weitere Einrichtung.

Optional für flüssigeres Bild in schwierigen Netzen: einen TURN-Server als Umgebungsvariablen beim Hoster eintragen:
- `TURN_URLS` (kommagetrennt, z. B. `turn:turn.example.com:3478`), `TURN_USERNAME`, `TURN_CREDENTIAL`, **oder**
- `CLOUDFLARE_TURN_KEY_ID` + `CLOUDFLARE_TURN_API_TOKEN` (Cloudflare Realtime TURN, kostenloses Kontingent).

## Aufbau
- `src/shared/save.ts` – Gen-3-Save-Parser
- `src/shared/live.ts` – Arbeitsspeicher aus dem mGBA-Savestate lesen (Team, Gegner, Bälle)
- `src/shared/randomizer.ts` – Randomizer (wilde Pokémon, Starter, Trainer)
- `src/shared/run.ts` – Soullink-Regeln, Begegnungen, Warnungen
- `server/index.ts` – HTTP + WebSocket (Räume, Sync, WebRTC-Signalisierung)
- `src/client/` – React-Oberfläche, `public/emu.html` – Emulator-iframe

## Grenzen (bisher)
- Live-Auslesen nutzt die RAM-Adressen von FeuerRot/BlattGrün (mit Suche als Rückfall). Spielt man ohne den App-Emulator, gilt nur der hochgeladene Spielstand.
- Sonderfälle wie die Fang-Demo des alten Mannes können als „verpasst“ erkannt werden – per „Doch nicht verpasst“ korrigierbar.
- Keine ROMs enthalten – jeder nutzt seine eigene Kopie.
