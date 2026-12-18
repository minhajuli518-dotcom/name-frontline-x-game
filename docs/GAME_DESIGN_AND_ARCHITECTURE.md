# Frontline X — Game Design & Production Architecture Blueprint

## 1. Core Vision & Differentiator
**Frontline X** is a mobile-first combined-arms tactical shooter built in the responsive third/first-person spirit of *Call of Duty: Mobile*, fused with an asymmetric human-operated **Radar & Air-Defense Command** layer and physical **Combat Engineering** logistics.

Unlike conventional mobile shooters where air strikes and anti-air defense are automated killstreaks, **Frontline X** turns air defense, radar integrity, and frontline fortification breaching into real human decisions across an open, fortified battlefield divided by an active border wall.

---

## 2. The 3-Phase Border Breach Victory Loop
To ensure neither an unchecked fighter ace nor a lone ground rush can bypass combined-arms teamwork, every match requires victory across **both air and ground** through three interlocked phases:

### Phase 1 — Blind the Shield (Radar & Air Superiority)
- **Topology:** Each faction operates **1 Main Radar Control Center (HQ)** in the rear sector and **3 Forward Radar Stations** (`Alpha`, `Bravo`, `Charlie`) positioned behind the border wall.
- **Active Air Defense:** As long as a Forward Radar Station stays above **25% HP (`250 / 1000`)**, the team's **Radar & SAM Commander** receives live radar sweeps in that sector and can lock and launch **SAM Interceptor Missiles** against enemy fighter jets, helicopters, and incoming cruise ordnance.
- **Sector Blindness (`< 25% HP`):** When SEAD airstrikes, MLRS barrages, or flanking raiders cripple a Forward Radar Station below `25% HP`, that sector goes **OFFLINE**:
  - The Radar Commander's scope renders radar static and loses automatic tracking in that sector.
  - SAM battery launches from that sector lock out until restored above `35% HP` (`350 / 1000`).
  - Long-range sector radio degrades into static until a Ground Engineer repairs the station or the Radar Commander deploys a temporary Recon Drone.

### Phase 2 — Break the Border (Combined Air + Ground Required)
- **Fortified Border Wall:** Splits the map (`z = 0`) with **3 Reinforced Sector Gates** (`Alpha`, `Bravo`, `Charlie`, each `2000 HP`).
- **Combined-Arms Gate Lock:** Long-range aircraft bombs, MLRS rockets, and stand-off artillery can weaken a Border Gate only down to **30% HP (`600 / 2000`)** due to hardened subterranean bunker armor.
- **Ground Breach Requirement:** To destroy the final `30% HP` and open the breach lane (`breached = true`), **Ground Troops (with rifles, rockets, or planted Demolition Charges) or close-range Main Battle Tanks (`<= 32m`)** must fight into the gate breach zone under cover.

### Phase 3 — Capture / Destroy the Main Control Center (Finale)
- **HQ Defense Shield:** Both teams' **Main Control Center HQs (`4500 HP`)** maintain an **85% damage-reduction blast shield** while all three enemy Border Gates remain intact.
- **Final Push:** Once at least one Border Gate breaches, armor and infantry push across enemy soil while jets suppress defending air cover to destroy the enemy Main Control Center HQ.
- **Mobile-Paced Tiebreaker:** Matches run **10:00 (5v5)** or **18:00 (50v50)**. If the timer hits `00:00`, the victor is decided by **Breached Gates** first, followed by **Frontline Dominance Score** (active radar uptime + sector control + HQ integrity).

---

## 3. Team Role Matrix: Scaling from 5v5 to 50v50

| Role | **5v5 Tactical Squad** | **50v50 Grand War** | Primary Responsibilities |
| :--- | :--- | :--- | :--- |
| **Radar & SAM Commander** | **1 Player** | **2–3 Players** (SAM Defense, Recon/Strike, Sector Ping) | Operates live phosphor radar console, locks & fires SAMs at hostile air, pings threats to teammates' minimaps, deploys Recon Drones & Precision Cruise Strikes. |
| **Strike Air Wing (Jets / Helis)** | **1 Player** (flex-swappable) | **8 Players** (Interceptors & SEAD Strike) | Hunts enemy Forward Radar Stations (SEAD), engages hostile jets in dogfights, drops bunker bombs on armor and border gates, pops IR flares against SAM locks. |
| **Main Battle Tank (Armor)** | **1 Player** | **8 Players** | Spearheads lane pushes, absorbs frontline fire, engages enemy tanks, shells Border Gates at close range (`<= 32m`) to finish breaches. |
| **MLRS Rocket Artillery** | **1 Player** | **4 Players** | Fires 6-rocket salvo barrages to suppress radar stations, soften border gates from stand-off distance, and break clustered armor. |
| **Ground Infantry & Combat Engineer** | **1 Player** | **28 Players** | *CoD Mobile*-style ground combat with Assault Rifle, Anti-Tank/Stinger Launcher, Demolition Breach Charges, and **Repair Wrench / Drone** to restore vehicles & radar towers. |

> **5v5 Flex Rule:** In 5v5 matches, human players can redeploy between Ground, Tank, MLRS, Jet, and Radar roles at any moment so a small squad can always counter enemy armor or air threats.

---

## 4. Disabled States, Scrap Logistics & Fair Monetization

### Vehicle & Radar Critical States
Rather than exploding instantaneously, Forward Radar Stations (`<= 25% HP`) and friendly armored vehicles (`<= 25% HP`) enter a **Critical / Disabled State** emitting heavy smoke and electrical arcs. Ground Engineers carrying **Scrap Parts** (refilled at HQ, forward depots, or dropped Supply Crates) can weld them back to operational status.

### Free vs. Purchasable Armory (Zero Pay-to-Win)
Every stat-critical tool is unlockable through normal match credits; purchases accelerate progression or customize appearance without boosting bullet damage or armor HP:
- **Free Standard Kit:** Standard Repair Wrench (repairs friendly radars/vehicles at `55 HP/s`), standard Assault Rifle, Stinger AT/AA Launcher, standard desert/savanna armor camo, and Phosphor Green radar scope.
- **Unlockable / Store Tactical Kits & Cosmetics:**
  - **Heavy Plasma Welder:** High-output field torch (`95 HP/s` repair speed, earnable in-match or bundle).
  - **Autonomous Repair Drone:** Orbits within `22m` and automatically welds damaged friendly radars/vehicles while the engineer keeps fighting.
  - **Decoy Radar Jammer Pod:** Spoofs false aircraft blips on the enemy Radar Commander's scope for 12s to mask real strike runs.
  - **Visual Themes & Skins:** *Desert Amber* Radar Console UI, *Night Ops* stealth jet/tank camo, tracer/contrail packs, and operator skins.

---

## 5. Proximity Voice (35m) & Radar-Linked Comms
1. **3D Local Proximity Voice (`<= 35m`):** Ground players hear nearby allies directionally based on distance and bearing—encouraging squad cohesion around disabled tanks, trenches, and demolition charges without cluttering a 50-player channel.
2. **Sector Tactical Radio (Radar-Linked):** Squad-wide alerts from the Radar Commander and Pilots (*"SAM away on Bandit-02!"*, *"Sector Bravo Radar critical — need engineer!"*) route clearly only while the listener's local **Forward Radar Station** is online. If that tower drops below `25% HP`, long-range radio degrades into static until repaired.

---

## 6. Roadmap & Stage-3 Native Mobile Production Architecture

| Stage | Target Stack | Scope |
| :--- | :--- | :--- |
| **Stage 1 (Milestone M1 — Completed)** | **Three.js + TypeScript + Vite** | Playable 3D mobile-touch & desktop prototype supporting all 5 roles, 3-Phase breach rules, Radar SAM console, and vehicle/radar repair. |
| **Stage 2A (PR #2 — Current Authoritative Netcode)** | **Headless `20 Hz` Node/TS Authoritative Server + `ws` Gateway** | Intent-only client protocol, isolated `5v5` / `20v20` / `50v50` match rooms with AI backfill & 90s reconnect tokens, server-side hit/repair/breach validation, anti-speed-hack movement budgets, and server-enforced Radar Fog-of-War + 50v50 spatial interest culling. |
| **Stage 2B (Next — Live Spatial Voice)** | **WebRTC DataChannels / SFU + Spatial WebAudio (`PannerNode`)** | Real-time microphone positional voice attenuated across `35m` proximity plus radar-gated team radio channels. |
| **Stage 3 (50v50 Native iOS & Android)** | **Unity 6 (C# + URP Mobile)** + **Photon Fusion 2 / FishNet** + **Agora / Vivox** | Native 60 FPS mobile client using GPU instancing for 100-player battlefields, porting the Stage 2A authoritative room, interest management, and fog-of-war rules directly to dedicated native servers with PlayFab/Firebase persistence. |

---

## 7. Authoritative 50v50-Ready Multiplayer Architecture (PR #2)

Every system in `server/` is designed around the **100-player (`50v50`) architectural rule**:

1. **Zero Client Trust (`src/net/protocol.ts`):** Clients cannot transmit `player_state` positions, HP, or damage events. Legacy `player_state` packets are explicitly rejected. Clients transmit sequenced `input_cmd` and tactical intent envelopes sanitized for bounds, `NaN`/`Infinity`, and spin-rate limits.
2. **Anti-Speed-Hack Time Budgets (`server/authoritativeRoom.ts`):** Each player session receives a refilling movement time budget tied strictly to the server's `20 Hz` (`50 ms`) simulation clock, preventing high-rate packet flooding from accelerating unit travel speed.
3. **Isolated Matchmaking Rooms, AI Backfill & Mobile Session Recovery (`server/roomManager.ts`):** Rooms support `5v5` (10 slots), `20v20` (40 slots), and `50v50` (100 slots) via public queues (`PUB-*`) or private squad codes (`SQD-*`). Joining players claim AI backfill slots seamlessly; dropped mobile connections retain a `90s` session token lease while AI temporarily protects the unit.
4. **Server-Enforced Radar Fog-of-War & 50v50 Spatial Culling (`server/interestFilter.ts`):** When a team's Forward Radar Station drops below `25% HP` (`online = false`), deep-sector enemy units in that lane are stripped from outbound `world_snapshot` packets unless within direct line-of-sight, swept by a Recon Drone, or spotted by a nearby radio-linked teammate. Distant ground units and high-rate projectiles beyond spatial relevancy radii are culled in `50v50` rooms to bound per-client bandwidth.
