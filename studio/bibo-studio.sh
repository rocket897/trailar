#!/data/data/com.termux/files/usr/bin/env bash
# bibo-studio.sh — Continuity-locked content generator, verifier & publisher for bibo.run
# Pure Bash + POSIX awk/sed + git + gh (works natively on Android/Termux with zero Node/Python deps).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
STATE_FILE="$SCRIPT_DIR/state.env"
BIBLE_FILE="$SCRIPT_DIR/BIBO_BIBLE.md"

if [[ ! -f "$STATE_FILE" ]]; then
  echo "ERROR: Missing $STATE_FILE" >&2
  exit 1
fi
# shellcheck source=/dev/null
source "$STATE_FILE"

pad2() {
  printf "%02d" "$1"
}

cmd_status() {
  local skins pets hats blogs comics_files
  skins=$(grep -c "slot: 'skin'" "$ROOT_DIR/js/wardrobe.js" || true)
  pets=$(grep -c "slot: 'pet'" "$ROOT_DIR/js/wardrobe.js" || true)
  hats=$(grep -c "slot: 'headgear'" "$ROOT_DIR/js/wardrobe.js" || true)
  blogs=$(grep -c '<article class="post"' "$ROOT_DIR/blog.html" || true)
  comics_files=$(find "$ROOT_DIR/assets/comics" -maxdepth 1 -name '*.jpg' 2>/dev/null | wc -l | tr -d ' ')

  cat <<EOF
============================================================
  BIBO.RUN — CONTENT STUDIO STATUS
============================================================
  Version / Cache Rev : v${APP_VERSION} (?v=${ASSET_REV})
  Global Lore Canon   : ${TOTAL_PLAYERS_M}M players · ${TOTAL_COUNTRIES} countries · ${TOTAL_STEPS_TRILLION}T steps
  Manga Arc Progress  : ${BEACONS_FOUND}/${BEACONS_TOTAL} Hidden Beacons uncovered
  Last Published Issue: ${LAST_MANGA_TITLE}
  Next Manga Issue    : ISSUE #$(pad2 "$NEXT_MANGA_ISSUE") — ${NEXT_MANGA_TITLE}
  Next Skin Drop #    : Drop #${NEXT_SKIN_DROP}
------------------------------------------------------------
  Published Assets:
    • Blog Dispatches : ${blogs}
    • Manga Pages     : ${comics_files}
    • Marketplace     : ${skins} whole bibos, ${pets} pets, ${hats} hats
============================================================
EOF
}

cmd_plan_comic() {
  local num next_num
  num="$(pad2 "$NEXT_MANGA_ISSUE")"
  next_num="$(pad2 $((NEXT_MANGA_ISSUE + 1)))"
  local beacon_num=$((BEACONS_FOUND + 1))

  cat <<EOF
====================================================================
  NANO BANANA MANGA BRIEF — ISSUE #${num}: ${NEXT_MANGA_TITLE}
  Continuity: Beacon #${beacon_num} of ${BEACONS_TOTAL}
  Recap: ${LAST_MANGA_CLIFFHANGER}
  Setting: ${NEXT_MANGA_SETTING}
  Featured Cameos: ${NEXT_MANGA_FEATURED_PET}, ${NEXT_MANGA_FEATURED_GEAR}
====================================================================

[PAGE 1 — COVER: assets/comics/issue${NEXT_MANGA_ISSUE}-p1-cover.jpg]
Generate a vertical 3:4 portrait Japanese manga cover page for "BIBO MYSTERY — ISSUE #${num}: ${NEXT_MANGA_TITLE}".
Visual style: Authentic high-contrast Japanese manga ink illustration on warm off-white manga paper (#F4EEE2), crisp black G-pen ink linework, classic halftone dot screentones, dramatic crosshatching, selective spot-color accents ONLY in vermilion-orange (#FF4D1A), sun-gold (#F4B400), and cobalt-blue (#2155CD).
Characters (strictly on-model): Plump round chubby Orange Bibo (white face, rosy cheeks, explorer cap, yellow scarf, yellow backpack, vermilion fur) and chubby Blue Bibo (cobalt fur, yellow scarf) accompanied by tiny chubby ${NEXT_MANGA_FEATURED_PET}.
Scene: ${NEXT_MANGA_SETTING} Glowing vermilion dotted trail arrows wind toward Beacon #${beacon_num} piercing dramatic manga clouds.
Typography: Bold authentic Japanese manga cover title "BIBO MYSTERY" with katakana "ビボ" and stamp "ISSUE #${num}: ${NEXT_MANGA_TITLE}".

[PAGE 2 — CLUES: assets/comics/issue${NEXT_MANGA_ISSUE}-p2-clues.jpg]
Generate a vertical 3:4 portrait 4-panel Japanese manga comic page (Page 2 of Issue #${num}: ${NEXT_MANGA_TITLE}).
Same strict G-pen ink + halftone screentone + #F4EEE2 paper + selective vermilion (#FF4D1A), sun-gold (#F4B400), cobalt (#2155CD) spot color. Clean black rectangular panel borders and crisp uppercase English lettering.
Continue immediately from Issue #$(pad2 $((NEXT_MANGA_ISSUE - 1))): Orange Bibo, Blue Bibo, and ${NEXT_MANGA_FEATURED_PET} investigate ${NEXT_MANGA_SETTING} following glowing dotted vermilion arrows and discovering a mysterious clue tied to ${NEXT_MANGA_FEATURED_GEAR}.

[PAGE 3 — ACTION & REVEAL: assets/comics/issue${NEXT_MANGA_ISSUE}-p3-reveal.jpg]
Generate a vertical 3:4 portrait 4-panel Japanese manga action page (Page 3 of Issue #${num}: ${NEXT_MANGA_TITLE}).
Same strict manga ink + halftone + vermilion/gold/cobalt spot colors + dynamic action speed lines + bold SFX lettering ("FWOOSH!!", "WHOA!!").
Orange Bibo and Blue Bibo chase the mystery signal through swirling mist with ${NEXT_MANGA_FEATURED_PET} hopping behind them, uncovering Beacon #${beacon_num} of ${BEACONS_TOTAL}!

[PAGE 4 — FINALE & CLIFFHANGER: assets/comics/issue${NEXT_MANGA_ISSUE}-p4-finale.jpg]
Generate a vertical 3:4 portrait 4-panel Japanese manga finale page (Page 4 of Issue #${num}: ${NEXT_MANGA_TITLE}).
Same strict manga ink + halftone + vermilion/gold/cobalt spot colors.
Panel 1: Orange Bibo & Blue Bibo celebrate unlocking Beacon #${beacon_num} with a joyful high-five and star confetti.
Panel 2-3: The ancient topographic map updates (${beacon_num}/${BEACONS_TOTAL} beacons linked!) pointing to the next mystery location.
Panel 4: Dramatic wide cliffhanger panel with clean black-bordered caption box: "TO BE CONTINUED IN ISSUE #${next_num}..."
EOF
}

cmd_plan_drop() {
  local theme="${1:-}"
  local slot="${2:-skin}"
  if [[ -z "$theme" ]]; then
    echo "Usage: $0 plan-drop <theme-slug> [skin|pet|headgear]" >&2
    exit 1
  fi
  local slug
  slug="$(echo "$theme" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9-]/-/g')"

  if [[ "$slot" == "skin" || "$slot" == "pet" ]]; then
    local sheet_path="assets/market/${slot}-${slug}-sprites.jpg"
    cat <<EOF
====================================================================
  NANO BANANA 8-FRAME ANIMATED ${slot^^} DROP #${NEXT_SKIN_DROP} — THEME: ${theme}
  Target 8-Frame (4x2) Sheet: ${sheet_path}
====================================================================

[NANO BANANA PROMPT (16:9 LANDSCAPE 4x2 8-FRAME ANIMATED #FF00FF SHEET)]
Generate a clean 16:9 landscape 4-columns by 2-rows (8 distinct animation frames!) game sprite sheet of a super cool, iconic "${theme}" ${slot} for sunlit hand-inked indie game bibo.run (Nintendo / Studio Ghibli storybook cel shading, thick #141914 dark ink outlines).
STRICT CONSISTENCY RULES:
- NO boring flat recolors! Give this ${slot} bold unique costume accessories, theme props & sparkles while keeping Bibo's exact cute chubby round proportions.
- Uniform flat solid neon magenta (#FF00FF) background for flood-fill transparent cutout. NO grid lines, NO borders, NO floor shadows, NO text labels, clean even spacing across 4 columns x 2 rows.
- Row 1 (4 smooth walk frames facing right):
  (1,1) Walk 1: Left foot stepping forward, arms swinging.
  (1,2) Walk 2: Mid-stride bounce passing pose.
  (1,3) Walk 3: Right foot stepping forward, scarf/cape fluttering.
  (1,4) Walk 4: Cheerful stride glancing happily back over shoulder.
- Row 2 (2 idle + 2 cheer frames facing front):
  (2,1) Idle 1: Facing forward smiling warmly, waving one paw.
  (2,2) Idle 2: Facing forward blinking/giggling with wave at peak.
  (2,3) Cheer 1: Happy crouched anticipation squash before jumping.
  (2,4) Cheer 2: Mid-air joyful jump with BOTH paws raised high & theme sparkles!

[WARDROBE.JS REGISTRATION]
1. Register in ANIMATED_SHEETS in js/wardrobe.js:
   '${slot}-${slug}': { url: './${sheet_path}?v=$((ASSET_REV + 1))', key: 'magenta', cols: 4, rows: 2 },
2. Add '${slot}-${slug}' entry to CATALOG in js/wardrobe.js.
3. Increment NEXT_SKIN_DROP in studio/state.env and run: ./studio/bibo-studio.sh release "Add ${theme} 8-frame animated ${slot}"
EOF
    return 0
  fi

  local sheet_path="assets/market/${slug}-${slot}-sheet.jpg"

  cat <<EOF
====================================================================
  NANO BANANA MARKETPLACE DROP #${NEXT_SKIN_DROP} — THEME: ${slug} (${slot})
  Target Sheet: ${sheet_path}
====================================================================

[NANO BANANA PROMPT (1:1 2x2 #FF00FF CHROMA-KEY SHEET)]
Generate a clean 1:1 square 2x2 grid sprite sheet of 4 "${theme}" themed ${slot} items for our cute chubby cartoon bear mascot Bibo (thick #141914 forest-ink outlines, sunlit Nintendo/Studio Ghibli storybook cel shading, warm #F4EEE2 highlights, vermilion #FF4D1A / sun-gold #F4B400 / cobalt #2155CD accents).
STRICT CONSISTENCY RULES:
- Exactly 2 columns x 2 rows, evenly centered in each quadrant.
- Uniform flat solid neon magenta (#FF00FF) background for automatic flood-fill transparent cutout.
- NO grid lines, NO borders, NO floor shadows, NO text labels, generous magenta padding around every item.
- Standalone forward-facing items sized for a chubby bear with NO head/body inside.

[WARDROBE.JS REGISTRATION REMINDER]
1. Add sheet to MARKET_SHEETS in js/wardrobe.js:
   ${slug}_${slot}: './${sheet_path}?v=$((ASSET_REV + 1))',
2. Add 4 unique IDs (${slot}-${slug}-1 .. ${slot}-${slug}-4) to ITEM_SHEET_MAP & CATALOG with varied unlock requirements (steps / orbs / duos / boops).
3. Increment NEXT_SKIN_DROP in studio/state.env and run: ./studio/bibo-studio.sh verify
EOF
}

cmd_add_blog() {
  if [[ $# -lt 6 ]]; then
    echo "Usage: $0 add-blog <cat:stories|cities|impact|events|updates> <TAG> <TITLE> <EXCERPT> <IMG_REL_PATH> <BODY_HTML_FILE>" >&2
    exit 1
  fi
  local cat="$1" tag="$2" title="$3" excerpt="$4" img="$5" body_file="$6"
  local date_label
  date_label="$(date -u '+%b %Y' | tr '[:lower:]' '[:upper:]')"

  local img_clean="${img#./}"
  if [[ ! -f "$ROOT_DIR/$img_clean" ]]; then
    echo "ERROR: Blog image not found: $ROOT_DIR/$img_clean" >&2
    exit 1
  fi
  if [[ ! -f "$body_file" ]]; then
    echo "ERROR: Body HTML file not found: $body_file" >&2
    exit 1
  fi

  local tag_class=""
  case "$cat" in
    stories|cities|impact|events) tag_class=" $cat" ;;
    updates) tag_class="" ;;
    *) echo "ERROR: Invalid category '$cat' (use stories|cities|impact|events|updates)" >&2; exit 1 ;;
  esac

  local tmp_card="$SCRIPT_DIR/.tmp_blog_card.html"
  {
    echo "      <!-- Auto-added by bibo-studio.sh (${date_label}) -->"
    echo "      <article class=\"post\" data-cat=\"${cat}\">"
    echo "        <img class=\"post-img\" src=\"./${img_clean}\" alt=\"${title}\" loading=\"eager\" />"
    echo "        <div class=\"post-body\">"
    echo "          <div class=\"post-meta\">"
    echo "            <span class=\"tag${tag_class}\">${tag}</span>"
    echo "            <span class=\"date\">${date_label}</span>"
    echo "          </div>"
    echo "          <h2>${title}</h2>"
    echo "          <p class=\"excerpt\">${excerpt}</p>"
    echo "          <div class=\"full-copy\">"
    cat "$body_file"
    echo "          </div>"
    echo "          <button class=\"read-btn\" type=\"button\">READ STORY →</button>"
    echo "        </div>"
    echo "      </article>"
    echo ""
  } > "$tmp_card"

  local tmp_blog="$SCRIPT_DIR/.tmp_blog.html"
  awk -v card_file="$tmp_card" '
    { print }
    !inserted && /<main class="grid">/ {
      while ((getline line < card_file) > 0) print line
      close(card_file)
      inserted = 1
    }
  ' "$ROOT_DIR/blog.html" > "$tmp_blog"

  mv "$tmp_blog" "$ROOT_DIR/blog.html"
  rm -f "$tmp_card"
  echo "OK: Added blog post '${title}' to blog.html"
}

cmd_verify() {
  local errors=0
  echo "[bibo-studio] Running continuity & asset integrity audit..."

  # 1. Version sync check between studio/state.env and index.html
  local html_ver
  html_ver="$(grep -oE 'v[0-9]+\.[0-9]+\.[0-9]+' "$ROOT_DIR/index.html" | head -n 1 || true)"
  if [[ "$html_ver" != "v${APP_VERSION}" ]]; then
    echo "FAIL: Version mismatch — index.html has '${html_ver}' but studio/state.env has 'v${APP_VERSION}'"
    errors=$((errors + 1))
  else
    echo "  OK: Version matches (v${APP_VERSION})"
  fi

  # 2. Verify all local ./assets/... and ./js/... and ./*.html references exist on disk
  local ref clean
  while IFS= read -r ref; do
    clean="${ref#./}"
    clean="${clean%%\?*}"
    clean="${clean%%#*}"
    if [[ ! -f "$ROOT_DIR/$clean" ]]; then
      echo "FAIL: Broken reference './${clean}'"
      errors=$((errors + 1))
    fi
  done < <(
    grep -hoE '\./(assets|js)/[^"'\'' )>]+|\./[a-z0-9_-]+\.(html|css|json)' \
      "$ROOT_DIR/index.html" \
      "$ROOT_DIR/blog.html" \
      "$ROOT_DIR/comics.html" \
      "$ROOT_DIR/market.html" \
      "$ROOT_DIR/art.html" \
      "$ROOT_DIR/js/wardrobe.js" \
      "$ROOT_DIR/js/bibo-sprites.js" 2>/dev/null | sort -u
  )

  # 3. Verify no duplicate item IDs in js/wardrobe.js CATALOG
  local dups
  dups="$(grep -oE "id: '[a-z0-9-]+'" "$ROOT_DIR/js/wardrobe.js" | sort | uniq -d || true)"
  if [[ -n "$dups" ]]; then
    echo "FAIL: Duplicate CATALOG item IDs in js/wardrobe.js:"
    echo "$dups"
    errors=$((errors + 1))
  else
    echo "  OK: All Marketplace item IDs unique"
  fi

  # 4. Verify every manga page referenced in comics.html exists
  local comic_count
  comic_count="$(grep -c 'class="manga-img"' "$ROOT_DIR/comics.html" || true)"
  echo "  OK: ${comic_count} manga page(s) registered in comics.html"

  # 5. Verify Bible, state & PWA Service Worker files exist and stay synced
  if [[ ! -f "$BIBLE_FILE" ]]; then
    echo "FAIL: Missing BIBO_BIBLE.md"
    errors=$((errors + 1))
  else
    echo "  OK: BIBO_BIBLE.md present"
  fi
  if [[ ! -f "$ROOT_DIR/sw.js" ]]; then
    echo "FAIL: Missing sw.js"
    errors=$((errors + 1))
  else
    local sw_ver
    sw_ver="$(grep -oE 'bibo-run-v[0-9]+\.[0-9]+\.[0-9]+' "$ROOT_DIR/sw.js" | head -n 1 || true)"
    if [[ "$sw_ver" != "bibo-run-v${APP_VERSION}" ]]; then
      echo "FAIL: sw.js cache version '${sw_ver}' != 'bibo-run-v${APP_VERSION}'"
      errors=$((errors + 1))
    else
      echo "  OK: PWA Service Worker synced (${sw_ver})"
    fi
  fi

  if [[ "$errors" -gt 0 ]]; then
    echo "[bibo-studio] Audit FAILED with ${errors} error(s)." >&2
    return 1
  fi
  echo "[bibo-studio] ALL CHECKS PASSED!"
}

cmd_release() {
  local msg="${1:-}"
  if [[ -z "$msg" ]]; then
    echo "Usage: $0 release \"<commit message>\"" >&2
    exit 1
  fi

  # Bump patch version (e.g. 2.0.9 -> 2.0.10) & ASSET_REV
  local major minor patch new_ver new_rev
  IFS='.' read -r major minor patch <<< "$APP_VERSION"
  patch=$((patch + 1))
  new_ver="${major}.${minor}.${patch}"
  new_rev=$((ASSET_REV + 1))

  sed -i "s/v${APP_VERSION}/v${new_ver}/g" "$ROOT_DIR/index.html"
  if [[ -f "$ROOT_DIR/sw.js" ]]; then
    sed -i "s/bibo-run-v${APP_VERSION}/bibo-run-v${new_ver}/g" "$ROOT_DIR/sw.js"
  fi
  sed -i "s/^APP_VERSION=.*/APP_VERSION=\"${new_ver}\"/" "$STATE_FILE"
  sed -i "s/^ASSET_REV=.*/ASSET_REV=\"${new_rev}\"/" "$STATE_FILE"

  # Reload state and verify before committing
  # shellcheck source=/dev/null
  source "$STATE_FILE"
  cmd_verify

  cd "$ROOT_DIR"
  git add -A
  git commit -m "${msg} (v${new_ver})"
  git push origin main
  echo "[bibo-studio] Pushed v${new_ver}! Check live site in ~30s: https://rocket897.github.io/trailar/"
}

usage() {
  cat <<EOF
bibo-studio.sh — Bibo Content Continuity & Release System

Commands:
  status                                   Show version, lore canon & asset counts
  plan-comic                               Print Bible-locked Nano Banana prompts for the next Manga Issue
  plan-drop <theme> [slot]                 Print Bible-locked 2x2 #FF00FF Nano Banana drop prompt
  add-blog <cat> <tag> <title> <excerpt> <img_path> <body_html_file>
                                           Safely prepend a new dispatch to blog.html
  verify                                   Audit all assets, versions, duplicate IDs & continuity
  release "<commit message>"               Verify, bump version, commit & push to GitHub Pages
EOF
}

case "${1:-}" in
  status) shift; cmd_status "$@" ;;
  plan-comic) shift; cmd_plan_comic "$@" ;;
  plan-drop) shift; cmd_plan_drop "$@" ;;
  add-blog) shift; cmd_add_blog "$@" ;;
  verify) shift; cmd_verify "$@" ;;
  release) shift; cmd_release "$@" ;;
  *) usage; exit 1 ;;
esac
