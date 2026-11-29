# 🔗 Soullink

Web-App für **Pokémon Nuzlocke Soullink Duo** (FeuerRot/BlattGrün): zwei Spieler, ein gemeinsamer Run, über das Internet synchronisiert.

## Was die App kann
- **Räume:** Einer startet einen Run und schickt den Einladungslink (`?raum=CODE`), der andere tritt bei.
- **Emulator in der App:** GBA-Emulator ([EmulatorJS](https://emulatorjs.org) mit mGBA-Core) läuft im Browser. ROM und `.sav` lädt jeder selbst lokal hoch; sie bleiben im Browser (IndexedDB) und gehen nie an den Server.
- **Split-View:** links dein Spiel, rechts der Live-Bildschirm deines Partners (WebRTC, direkt zwischen euch).
- **Savegame-Parser (Gen 3):** liest Trainer, Orden, Pokédex, Team (KP, Werte, DVs, Attacken, Wesen, Fundort) und alle PC-Boxen. Läuft der Emulator, wird der Spielstand alle 5 s geprüft – nach jedem Speichern im Spiel ist alles synchron.
- **Automatische Seelenlinks:** Der Fundort jedes Pokémon ist das Gebiet. Die erste Begegnung pro Gebiet wird mit der des Partners verlinkt; weitere Fänge werden als Zusatzfang markiert.
- **Regeln & Warnungen:** Tod bei 0 KP (Partner stirbt mit), verpasste Begegnungen sperren das Gebiet für beide, Paare nur gemeinsam im Team, Primärtyp-Klausel, Level-Cap nach Orden, Spitznamen-Pflicht, Shiny-Klausel, Team-Wipe beendet den Run.

## Lokal starten
```bash
npm install        # kopiert auch EmulatorJS nach public/emulatorjs
npm run dev        # App: http://localhost:5173 (Server auf :8787)
npm test           # Regel-Tests (SAVE_FIXTURE=/pfad/zu.sav testet zusätzlich einen echten Spielstand)
npm run parse -- /pfad/zu/spiel.sav   # Spielstand in der Konsole anzeigen
```
Produktion: `npm run build && npm start` (ein Node-Prozess liefert App + WebSocket auf `PORT`).

## Hosting
- **Render (kostenlos):** Repo verbinden, `render.yaml` wird erkannt. Der kostenlose Dienst schläft nach 15 min ohne Nutzung ein (erster Aufruf dauert dann ~30 s). Dateien gehen beim Neustart verloren – der Run-Stand wird deshalb zusätzlich in euren Browsern gemerkt und beim Beitreten wiederhergestellt.
- **Fly.io / eigener Server:** `Dockerfile` nutzen, Volume auf `/data` für dauerhafte Räume.

## Aufbau
- `src/shared/save.ts` – Gen-3-Save-Parser
- `src/shared/run.ts` – Soullink-Regeln, Begegnungen, Warnungen
- `server/index.ts` – HTTP + WebSocket (Räume, Sync, WebRTC-Signalisierung)
- `src/client/` – React-Oberfläche, `public/emu.html` – Emulator-iframe

## Grenzen (bisher)
- Erkennung läuft über den Spielstand: Wer nach einem K.O. vor dem Speichern ins Pokémon-Center geht, markiert den Tod per Knopf.
- Der Live-Bildschirm nutzt nur STUN. In sehr strikten Netzen (manche Mobilfunk-/Firmennetze) braucht es zusätzlich einen TURN-Server.
- Keine ROMs enthalten – jeder nutzt seine eigene Kopie.
