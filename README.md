# Frontline X

A mobile-first 3D combined-arms tactical war game prototype combining *Call of Duty: Mobile*-style ground combat, armored warfare, fighter jets, and a live human-operated **Radar & SAM Air-Defense Console**.

For the full 3-Phase design, monetization philosophy, proximity comms model, and Unity/Photon 50v50 production scaling roadmap, see [docs/GAME_DESIGN_AND_ARCHITECTURE.md](./docs/GAME_DESIGN_AND_ARCHITECTURE.md).

## Key Features Implemented
- **Authoritative `20 Hz` Multiplayer Server & Match Rooms (`5v5`, `20v20`, `50v50`):**
  - Headless server simulation (`server/authoritativeRoom.ts`) where clients send validated input intents (`input_cmd`, `radar_action`, `armory_action`, `switch_role`) rather than client-trusted coordinates or health.
  - Isolated public matchmaking pools (`PUB-5V5-*`, `PUB-20V20-*`, `PUB-50V50-*`) plus custom **Squad Room Codes** (`SQD-*`) with automatic **AI backfill** and **90-second session reconnect tokens**.
  - **50v50 Spatial Interest Culling & Server-Enforced Radar Fog-of-War** (`server/interestFilter.ts`): destroying an enemy Forward Radar Station physically removes deep-sector enemy coordinates from their network packets unless spotted locally or swept by a Recon Drone.
  - **Multiplayer Security** (`server/securityGuard.ts`): per-IP connection limits, dual token-bucket rate limiters, anti-speed-hack movement time budgets, and strict payload schema sanitization.
  - **Client Prediction & `60 fps` Entity Interpolation:** Responsive local movement prediction paired with smooth remote entity interpolation and automatic offline single-player fallback.
- **5 Playable Roles (Instant Redeploy Switching):**
  - **Ground Soldier & Combat Engineer:** Third/First-person *CoD*-style movement, Assault Rifle, Stinger AT/AA Launcher, Repair Tool (or Autonomous Repair Drone), and Demolition Breach Charges.
  - **Radar & SAM Commander:** Live sweeping phosphor/amber radar console with Sector Alpha/Bravo/Charlie tracking, SAM Interceptor target locking & firing, Recon Drone deployment, Precision Cruise Strikes, and squad minimap pings.
  - **Main Battle Tank:** Independent turret aiming, 120mm HE cannon, and close-range border gate breaching.
  - **MLRS Rocket Artillery:** Mobile 4-rocket parabolic salvo barrages against radar stations, tanks, and border gates.
  - **Strike Fighter Jet:** High-speed flight physics, air-to-air / strike missiles, bunker bombs, and IR flare countermeasures.
- **3-Phase Border Breach Rules:**
  1. Cripple enemy Forward Radar Stations below `25% HP` to create sector radar blind spots and lock out SAMs (or repair your own to restore coverage).
  2. Soften Border Gates (`Alpha`, `Bravo`, `Charlie`) with air/artillery (capped at `30% HP`), then push with Ground Troops or close-range Tanks to finish the breach.
  3. Assault and destroy the enemy **Main Control Center HQ** once a gate is breached.
- **35m Proximity Voice & Radar-Linked Radio:** Nearby teammate callouts within 35 meters, plus long-range tactical radio that turns to server-enforced static if your sector's Forward Radar Station goes offline.
- **Armory & Engineering Store:** Equip Free base kits or server-validated unlock/equip of Heavy Plasma Welder, Autonomous Repair Drone, Decoy Radar Jammer, HUD themes, and vehicle camos.

## Controls

### Mobile Touch Controls
- **Left Virtual Thumbstick:** Move (Ground), Drive/Steer (Tank/MLRS), Bank/Pitch (Jet).
- **Right Screen Drag:** Aim camera & turret freely (`360°`).
- **Action Cluster (Bottom-Right):**
  - **FIRE:** Shoot primary weapon / drop bomb / launch salvo.
  - **ALT / LOCK:** Fire Stinger AA/AT missile, Jet missile, or Tank MG.
  - **REPAIR / DRONE:** Weld damaged friendly Tank, MLRS, or Radar Station within `22m` (consumes Scrap Parts).
  - **BREACH:** Plant Demolition Charge when within `26m` of a weakened Border Gate (`<= 35% HP`).
  - **FLARES:** Deploy IR flares in a Jet when locked by enemy SAMs.
  - **ADS / CAM:** Toggle First-Person / Third-Person view.
- **Radar Console:** Tap any hostile air blip on the radar scope to select target, then tap **FIRE SAM**, **PING**, **RECON**, or **CRUISE**.

### Desktop Keyboard & Mouse
- `W A S D` / Arrow Keys: Move / Drive / Pitch & Bank
- Click & Drag on viewport (or Mouse Move when pointer-locked): Aim
- `Left Click` or `Space`: Fire Primary Weapon
- `Right Click` or `Q`: Fire Secondary Missile / Salvo
- `E`: Repair nearby friendly Radar/Vehicle (Ground) or Drop Bunker Bomb (Jet)
- `F`: Plant Demolition Breach Charge (near weakened Gate) or Deploy IR Flares (Jet)
- `V`: Toggle 1st-Person ADS / 3rd-Person Camera
- `1` / `2` / `3`: Switch Ground Weapon (Rifle / Stinger / Repair Tool)

## Local Development & Verification

```bash
npm install
npm run dev        # Runs Vite client + embedded 20Hz authoritative /ws gateway
npm run server     # Optional standalone dedicated authoritative server (PORT=8787)
npm test           # Runs authoritative server, security, reconnect & 50v50 fog-of-war tests
npm run build      # Strict TypeScript check (client + server) & production bundle
```
