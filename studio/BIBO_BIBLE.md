# BIBO.RUN — Canonical Character, Art & Continuity Bible

This document is the **Single Source of Truth** for every new Bibo Skin, Pet, Wearable, Japanese Manga Issue, and Field Blog Dispatch. Every generator prompt and script MUST follow these exact visual and lore rules so Bibo never drifts off-model or breaks story continuity.

---

## 1. Visual Brand DNA (Anti-Slop Sunlit Field-Paper)
- **Paper Background:** `#F4EEE2` (warm bone field paper) / `#E7DECB` (deep paper)
- **Ink Outlines:** `#141914` (thick hand-inked deep forest-ink outlines, never thin neon glows)
- **Primary Accent (Orange Bibo):** `#FF4D1A` (Trail-Blaze Vermilion)
- **Gold Accent (Orbs / Scarf / Backpack / Beacons):** `#F4B400` (Sun Gold)
- **Partner Accent (Blue Bibo):** `#2155CD` (Vivid Cobalt)
- **Nature Accent:** `#1F6E43` (Pine Green)
- **Blush Accent:** `#FF857A` (Rosy Cheek Coral)
- **Tone:** Cozy Nintendo / Studio Ghibli / Paper Mario sunlit outdoor adventure. NEVER dark cyberpunk neon.

---

## 2. Canonical Character Models (NEVER Drift Proportions!)

### Orange Bibo (Main Mascot — Your AR Guide)
- **Body:** Plump, round, chubby cartoon bear with stubby arms, stubby legs, round tummy patch in `#F4EEE2` cream, and vermilion-orange `#FF4D1A` fur.
- **Face:** Cream-white round face, big glossy dark eyes with white sparkle highlights, rosy coral cheeks (`#FF857A`), tiny dark oval nose, warm cheerful smile.
- **Signature Gear:** Explorer cap (vermilion/tan with dark brim), sun-gold `#F4B400` knitted trail scarf, chunky sun-gold `#F4B400` backpack, vermilion boots.
- **Personality:** Enthusiastic, polite, never rushes the player (waits & waves when you fall behind), loves high-fives, secretly turns into **MEGA CHONK** if booped 5 times.

### Blue Bibo (Duo Mode Partner — Other Live Player)
- **Body:** Identical plump chubby bear proportions as Orange Bibo, but vivid cobalt-blue `#2155CD` fur, cream belly/face, matching sun-gold `#F4B400` scarf, cheerful wave.
- **Behavior Lore:** Stays hidden until Orange Bibo leads you close (`<=22m`), then pops out for a squishy hug, high-five jump, and confetti explosion.

### Canonical Following Pets
1. **Pebble Duck** — Chubby bright-yellow duckling, orange beak, rosy cheeks (`25 steps`).
2. **Mochi Shiba** — Plump smiling Shiba Inu pup wearing a vermilion trail bandana (`4 orbs`).
3. **Mini Kitsune** — Tiny cream spirit fox cub with twin gold-tipped tails & floating golden diamond (`260 steps`).
4. **Orb Buddy** — Smiling floating golden diamond sprite (`12 orbs`).
5. **Leaf Tanuki** — Chubby brown raccoon-dog cub with a lucky green leaf on its head (`1 Duo meetup`).

---

## 3. Nano Banana Asset Specs (Strict Consistency Rules)

### A. Marketplace Sprite Sheets (`assets/market/*.jpg`) — Strictly 3 Polished Categories
Only **WHOLE BIBOS**, **HATS**, and **PETS** (never awkward 2D clothes or shoes pasted onto a 2D sprite!).
- **Background:** Uniform flat solid neon magenta **`#FF00FF`** (flood-filled to transparent alpha by `js/wardrobe.js`; preserves green & pastel pink safely!).
- **Rules:** NO grid lines, NO borders, NO floor shadows, NO text labels, generous magenta padding around every cell.
- **WHOLE BIBOS (Skins) — 8-Frame (`4×2` landscape 16:9 or 2:1) Animated Sprite Sheets:**
  - **NEVER flat recolors!** Every Whole Bibo skin MUST have its own iconic full costume silhouette, accessories & sparkles while keeping Bibo's exact cute chubby round proportions.
  - File: `assets/market/skin-<slug>-sprites.jpg` registered in `ANIMATED_SHEETS` with `{ cols: 4, rows: 2 }` (4-frame `2×2` legacy sheets also supported!).
  - **Row 0 (4 Walk Frames):** `walk1` (left step forward), `walk2` (mid-stride bounce), `walk3` (right step forward), `walk4` (smiling glance back).
  - **Row 1 (2 Idle + 2 Cheer Frames):** `idle1` (front friendly wave), `idle2` (happy wink/wave peak), `cheer1` (squash anticipation), `cheer2` (mid-air joyful jump with both paws raised & sparkles!).
- **PETS — 8-Frame (`4×2`) Animated Sprite Sheets:**
  - File: `assets/market/pet-<slug>-sprites.jpg` registered in `ANIMATED_SHEETS` with `{ cols: 4, rows: 2 }`: 4 waddle/trot frames on Row 0, 2 cute idle frames + 2 joyful jump/cheer frames on Row 1.
- **HATS (Headgear) — 2×2 Icon Sheet (`#FF00FF`):**
  - 4 standalone forward-facing hats/crowns/masks per 1:1 2×2 sheet (NO head inside!), cleanly perched & animated on top of Bibo's head in AR.

### B. Japanese Manga Comics (`assets/comics/issueN-p*.jpg`)
- **Aspect Ratio:** `3:4` vertical portrait.
- **Art Style:** Authentic high-contrast Japanese manga ink on warm cream paper (`#F4EEE2`), crisp black G-pen linework, classic halftone dot screentones, dramatic speed lines, clean black panel borders with white gutters.
- **Spot Color Rule:** Strictly monochrome ink + halftone EXCEPT selective spot-color accents in vermilion `#FF4D1A`, sun-gold `#F4B400`, and cobalt `#2155CD`.
- **Lettering:** Crisp, accurately spelled uppercase English comic speech bubbles & SFX (e.g. `FWOOSH!!`, `SHING!`, `GLOW...`).
- **Issue Format:** 4 pages per issue — Page 1 Cover, Page 2 Investigation/Clues (4 panels), Page 3 Action/Reveal (4 panels), Page 4 Climax & Cliffhanger (4 panels ending with `TO BE CONTINUED IN ISSUE #0X...`).

---

## 4. Canonical World Lore & Continuity Timeline

### Global Milestones (Blog Canon)
- **Dec 2026:** `bibo.run` added **432 million players worldwide** across **142 countries**, logging **1.4 trillion outdoor steps** with zero app-store downloads.
- **Recurring Community Canon:**
  - **Maya & Aarav (`GOLD FOX` & `PINE OTTER`):** Met under a Golden Bibo Beacon on a rainy Sunday and got married with custom vermilion & cobalt Bibo cake toppers.
  - **Grandpa Kenji (72):** Started a 14-neighbor 6:30 AM sunrise Bibo walking club because Bibo waits patiently when you slow down.
  - **Ji-hoon (Seoul):** Set the unofficial 500-boop Mega Chonk bus-stop record.
  - **2027 World Tour:** BiboWalk Live & Indie WebXR Meetups in Bengaluru, Tokyo, Lisbon, and Austin.

### Manga Arc — *BIBO MYSTERY: THE SIX HIDDEN BEACONS*
- **Issue #01 — *The Phantom Beacon*** *(Published)*:
  - Orange Bibo follows glowing dotted vermilion arrows and mysterious cobalt pawprints up misty Japanese hillside shrine steps at twilight.
  - Discovers **Blue Bibo** holding a glowing golden diamond key (`"YOU FINALLY FOUND ME!"`).
  - Their `"HIGH FIVE!!"` cracks open the golden orb, projecting an ancient topographic map revealing **SIX hidden beacons** flaring across mountains and coastline (`1 / 6` uncovered).
  - *Cliffhanger:* Orange Bibo & Blue Bibo stand overlooking the sunlit Japanese city skyline as a colossal golden beacon rises across the bay.
- **Issue #02 — *The Harbor Mist Signal*** *(Next Planned — Beacon #2 of 6)*:
  - Orange Bibo, Blue Bibo, and newly debuted **Pebble Duck** follow the coastal beacon to an old Japanese lighthouse pier where footprints vanish into the tide.
- **Issue #03 — *The Bamboo Maze of Kyoto*** *(Planned — Beacon #3 of 6)*:
  - Features **Matcha Moss Bibo**, **Ronin Straw Hat**, and **Leaf Tanuki** deciphering glowing arrow carvings inside a whispering bamboo forest.
- **Issue #04 — *The Midnight Ramen Express*** *(Planned — Beacon #4 of 6)*:
  - Features **Phantom Ink Bibo** and **Mochi Shiba** tracking a moving golden beacon aboard a mountain tram.
- **Issue #05 — *The Kitsune Shrine Festival*** *(Planned — Beacon #5 of 6)*:
  - Features **Shrine Fox Mask**, **Cobalt Manga Haori**, and **Mini Kitsune** solving a lantern riddle at twilight.
- **Issue #06 — *Summit of the Golden Crown*** *(Season 1 Finale — Beacon #6 of 6)*:
  - All 6 beacons connect into a planet-wide glowing dotted trail uniting 432 million Bibos!
