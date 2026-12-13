# Changelog

What changed in each release, written for the people who run the sessions.
The newest version is at the top. Anything not listed here is internal work
that does not change what you see.

The app checks this repository for new versions on launch and shows you the
notes for the release it is offering, so what you read here is what you read
in the update prompt.

## 7.16.0 — 2026-12-13

- **Navdata no longer limited to 5 MB.** The sector and ESE data are now
  kept in the app's database storage, apart from the roughly 5 MB that
  holds scenarios, the pool and settings. Merged packages (LFXXN and LFRR
  together take about 3 MB) no longer fill it: more packages fit, and the
  scenarios have the 5 MB to themselves. STORAGE FULL lists the navdata as
  kept apart, and the MERGE / REPLACE question no longer warns about the
  5 MB.
- **Nothing to do.** At the first start, the navdata already loaded moves
  there by itself.
- **Going back to 7.15 or earlier:** that version finds no navdata — load
  the files there. Back on this version, each kind (sector or ESE) loaded
  or cleared there is taken over; the other kind stays as it was.
- **NAVDATA NOT STORED.** If the app's database refuses the navdata (the
  disk nearly full, or the webview lost its database), the deck says so:
  what NAVDATA shows stays in use until the app closes, scenarios are saved
  as usual, and TRY AGAIN stores it again.
- **NAVDATA NOT READ.** A start that cannot read the stored navdata says
  so, and RELOAD reads it again. Load or clear navdata only once it is
  read.

## 7.15.0 — 2026-12-12

- **NAVDATA: several sector files at once.** The sector file and ESE cards
  in SETUP → NAVDATA take several files: pick them together, or drop a
  whole package on either card (`.sct` and `.ese` sort themselves out).
  Each card names the files it holds.
- **MERGE or REPLACE.** With data of its kind loaded, a new file no longer
  replaces it without a word. **MERGE** adds what is new, **REPLACE** drops
  the loaded data first (what loading always did), **CANCEL** changes
  nothing. The question shows both outcomes list by list before anything
  is stored, and names the loaded files REPLACE would drop.
  - MERGE never moves or removes what is loaded: a name already loaded keeps
    its place, so scenarios build the same. Sector files reuse
    procedure-point names (20LOC, CF27…); the question counts the clashes.
    The package loaded first wins, so load first the one whose procedures
    matter most. A FIR both ESE files outline is joined.
  - To refresh merged packages, pick every file you want loaded and
    REPLACE. Files the card names are taken in its order, so the package
    that came first keeps what it won; a file back under another name (a
    new cycle number), or loaded before this version, is recognised by what
    it holds and takes its package's place. The question counts the loaded
    names, runways and positions REPLACE would change.
  - ESE data stored before 7.12.0 cannot be merged into: the question
    offers REPLACE. A load that does not fit the app's storage is not kept
    in part; FREE SPACE in the STORAGE FULL dialog then stores the sector
    data, and the ESE data, each whole or not at all. IMPORT NAVDATA still
    replaces the sector and ESE data without asking; it leaves the
    performance file alone, and navdata.json does not carry it.
- **Aircraft fly at their own speed.** Load EuroScope's
  `AircraftPerformance.txt` once in SETUP → NAVDATA, on the **Aircraft
  performance** card. EXPORT then writes the performance of every type the
  scenario flies at the top of the file, so the session no longer depends
  on the table of the EuroScope it runs on, and each flight plan files its
  type's cruise TAS from the table instead of 420 kt for everyone. PREVIEW
  flies those speeds from FL250 up.
- **SPEEDS IN THE FILE**, on the filename plate. **IAS VARIATION** sets
  EuroScope's random speed offset for every aircraft (0 for a scripted
  scenario). **EQUIPMENT** writes every type in ICAO form
  (`B738/M-SDE3FGHIJ1RWY/LB1`), so EuroScope and CoFrance show the traffic
  as RVSM and 8.33 kHz capable; CHECKS takes that form. The plate says
  which types the loaded file lacks and which still file 420 kt. The wake
  table knows 48 more heavies (A339, A400, C135…), so COPY FPL in FPLN
  POOL now writes them H, with no "M assumed" note.
- **Filed TAS** in the aircraft drawer: the TAS one flight plan files when
  it must differ from its type's. PREVIEW flies it from FL250 up;
  EuroScope's simulator flies its performance table.
- Nothing changes in a scenario until you load a performance file or touch
  those settings.
- **PREVIEW: FULL** (or F) gives the replay the whole window; Escape or FULL
  again brings the deck back.
- **PREVIEW: SEP** measures between two aircraft: switch it on (or press M)
  and click two, or Shift+click them at any time. A line joins the pair
  with the distance, the level difference and the closest they will get,
  or the loss of separation and its worst moment. Up to six pairs, listed
  under **MEASURE**, where a click jumps to the moment that matters and ×
  stops measuring. Like the rest of PREVIEW it reads the replay as flown,
  with nobody intervening.
- **PREVIEW: MAPS.** A **MAPS** key in the corner of the scope lists the
  unit's maps: switch off those the replay does not need, or on those that
  start hidden; **ALL**, **NONE** and **DEFAULT** do it in one go. The
  choice is kept for each unit.

## 7.14.0 — 2026-12-11

- **PREVIEW: watch the scenario fly before you ship it.** A new **PREVIEW**
  key sits in 3 · SHIP, next to EXPORT. It replays the exact file EXPORT
  would write, without EuroScope: every aircraft appears at its start time
  and flies its route on the CoFrance radar background. One slider scrubs
  the whole session; **PLAY** runs it at ×1 to ×16 (Space plays and pauses,
  ← and → move 30 seconds, with Shift 5 minutes, keys 1 to 5 set the speed).
  Click an aircraft, or a row in the lists, to see when, at what level and
  on what heading it starts, the route it flies and its REQALT under
  SELECTED; the scope draws that route from where it starts. PREVIEW only
  reads: it never changes the scenario.
- **CHECKS** lists what is wrong with the file before a trainee finds out:
  a route point your sector file does not know, a callsign used twice, a
  missing flight plan or pseudo-pilot, a REQALT fix that is not on the route,
  a squawk EuroScope shows as a vehicle. Errors and warnings show first;
  the rest is behind **NOTES**.
  - A route that carries on after the flight has left your sector file (to
    Italy, across the ocean) is one note per aircraft, not one error per
    point. A point that is unknown between two known ones is an error, and
    so is every unknown point of a flight that lands at an airport your
    sector file contains — a misspelt last fix is still caught.
  - Limit: on a flight that leaves your sector file, a misspelt point after
    the last known one cannot be told from the rest of its route, so it is
    in the note. SELECTED lists those points under "Beyond the file".
- **SEPARATION** lists the pairs that lose separation if nobody intervenes,
  with the time each loss starts; click one to jump to the moment the two
  are closest. The minimum is 3 NM when the scenario has ILS lines and 5 NM
  otherwise (1000 ft either way), and you can switch it.
- **The map follows the session.** With ILS lines, PREVIEW opens on the
  busiest airport of the traffic that CoFrance has maps for, and marks the
  runways in use from those lines. Without them, or when none of the
  traffic's airports has maps, it opens on the centre or airport the slot
  name spells (a slot named `LFFF_2.3_CONFIG26` opens on the Paris ACC
  maps), and only then guesses the centre from the controller callsigns.
  When nothing names a unit it opens on LFPG. The unit menu and the runway
  summary let you choose otherwise; **FIT** frames the whole scenario.
- The maps are the vACC's public CoFrance maps, fetched when you open
  PREVIEW, so they need an internet connection; without one you get the
  traffic on a plain background. Routes need your navdata loaded in SETUP.
- PREVIEW is a tester, not EuroScope:
  - Speeds, climbs and descents come from generic figures per aircraft
    category. An aircraft keeps its level until it has to move to meet a
    REQALT and aims to be at that level at the fix; one that starts too
    close to the fix arrives high or low.
  - **Ground traffic is not modelled.** Aircraft that GROUND puts on the
    field are replayed as if they flew off from where they stand at their
    start time, so in a ground session ignore the SEPARATION rows and the
    CHECKS about their routes. With ILS lines, CHECKS also warns that each
    of them may be treated as on the ground, which is what a ground session
    wants.
  - Treat the timing of a separation loss as an indication and check the
    session in EuroScope before you run it.

## 7.13.0 — 2026-12-10

- **The pool now checks its flight plans' routes.** Every entry in FPLN POOL
  carries a small chip at the start of its route: **✓** the route reads
  correctly against your sector files, **!** something looks off, **×** the
  plan has an error, **VFR** a VFR plan (not checked). Hover the route to
  see why. It catches what makes a route wrong for your trainees:
  - a fix your navdata does not know where the route is inside your own
    FIRs — a typo or an old name. Points over a neighbour's airspace, or on
    a stretch where the route leaves your FIRs and comes back, are never
    flagged; your sector file cannot judge them, and the hover text counts
    them as outside your navdata;
  - broken syntax: DCT DCT, an airway followed or preceded by DCT, a
    runway or the airport written into the route, a bad speed/level change
    (`OKIPA/N450`), "SID"/"STAR" placeholders, words that are not route
    items;
  - a cruise level that is missing, was assumed by the import (VATSIM had
    none), or does not end in 0 above FL195, and a route whose speed/level
    group says another level;
  - a STAR your ESE knows under another number, and a route that doubles
    back on itself.

  It is an IFPS-style check against your own files, **not** a Eurocontrol
  validation — that service is only open to airlines and air navigation
  providers.

- **PROBLEMS** (next to the pool filters) shows only the flights with a **!**
  or a **×**. Open one (pencil or double-click) to see every finding under
  its route; they update as you type, and never stop you saving.
- **COPY FPL** in the open row copies the flight as an ICAO flight plan. Paste
  it into Eurocontrol's public NOP portal (Flight Planning → IFPUV, no login)
  for the real IFPS verdict. The route goes in exactly as the pool holds it,
  mistakes included, so IFPS judges the same plan; only an airport written
  at either end is moved out, and the toast says so. Equipment and PBN are
  placeholders, because the pool does not keep them.
- **Flights with an incorrect route are no longer used without asking.** ADD
  TO BOARD and RUN RULES now stop and ask when a flight whose route has an
  error would be used: **SKIP** leaves them out (RUN RULES draws other
  flights in their place where the pool allows), **USE ANYWAY** keeps them —
  an invalid plan can be the exercise — and **CANCEL** does nothing.
  Warnings (**!**) never ask, nor does a missing type or level, which stays
  marked in the pool (a rule fills those in itself). With no flagged
  flight, or with USE ANYWAY, the rules generate exactly what they did
  before.
- For the most reliable check, load an ESE parsed by 7.12 or later; with an
  older one, unknown fixes show as **!** instead of **×**. Flights fetched
  before this version show no "level assumed" warning until fetched again.

## 7.12.0 — 2026-11-14

- **Traffic departing close to the FIR now arrives climbing.** An
  auto-boundary rule placed every aircraft at its filed cruise level,
  `preEntryNm` before its entry — further back than a flight from a nearby
  airport could have climbed. A Nantes departure to Toulouse popped at
  FL290 13 NM from Nantes; Paris departures appeared level at FL290 just
  past the Paris TMA. A new **CLIMBING ENTRIES** latch (auto-boundary rules,
  next to SPAWN ANCHOR) fixes that. Such a flight now pops in the climb:
  - at least 15 NM from its departure airport where the route allows,
  - at the altitude a normal climb gives at that distance,
  - cleared (`REQALT`) to the transfer level your ESE publishes for its
    airport and gate — Nantes via TUPAR then CNA is handed over climbing
    FL230, so it pops at TUPAR — or to its cruise level when none is
    published.

  A published level below cruise applies at its gate whatever the distance;
  other flights from far away are untouched, and the rule's note says how
  many climbed in and from where. The latch needs FILED CRUISE (FLIGHT ·
  ALTITUDES); a fixed spawn altitude is left exactly as you set it.

- **Fixed: the wrong airports were treated as "inside the FIR".** A flight
  leaving one of the session FIR's own fields is not boundary traffic, and
  the app guessed those fields from the destinations named on the entry
  gates. For LFBB that guess included Barcelona, Lyon, Montpellier and
  others, so Barcelona → Paris and Lyon → Nantes transits were dropped, and
  it missed real Bordeaux fields such as LFBZ and LFBH. The FIR's sector
  outlines now decide, and an airport the ESE publishes a climb-out for is
  outside by definition. **This changes results even with CLIMBING ENTRIES
  off:** plans from LEBL, LERS, LFLC, LFLL, LFLS, LFLV, LFLY, LFMH and LFMP
  are generated again, and plans from Bordeaux fields the guess missed are
  now left out. LEGE, LEDA and LELL have no coordinates in the sector file
  and no published climb-out, so they are still judged the old way.
- **Re-parse your ESE once** (SETUP → NAVDATA → LOAD .ESE) with this version. The climb
  levels and the sector outlines are read at parse time; until you re-parse,
  climbing entries climb to cruise and the inside test uses the old guess.
  The re-parsed navdata takes a little more storage; if the STORAGE FULL
  dialog opens, FREE SPACE makes room.

## 7.11.1 — 2026-10-20

- **Fixed: scenarios that would not open.** Everything the app saves lives in
  the webview's local storage, which has a hard limit of about 5 MB. When it
  filled up, the app carried on as if it had saved: a scenario created at
  that point was listed in the rail but never written, and clicking it later
  did nothing at all — the "frozen" scenario. REWIND history was the usual
  culprit: ten full copies of the traffic board per scenario add up fast.
  - A refused save now opens a **STORAGE FULL** dialog that shows what takes
    the space (scenarios, REWIND history, navdata, pool) and offers
    **FREE SPACE** — hold to confirm — which drops every scenario's REWIND
    history, the one thing that is always safe to lose, and saves again. A
    webview that refuses to store anything at all gets its own message
    instead, since freeing space would not help there.
  - A new scenario, a clone, an import or a rename is only added to the rail
    once it is actually saved; a refused rename or slot switch leaves the
    scenario exactly where it was and says so.
  - Slots that already are ghosts show **NO SAVED DATA** on the rail; click
    one and it opens empty with a note (there was nothing to lose). A slot
    whose data is unreadable shows **UNREADABLE** and says so when clicked;
    ⋯ → DELETE removes it.
  - Each scenario's REWIND history is now capped by size as well as depth.
- If the display ever stops on an error, a recovery screen now offers a
  **rescue copy** — every saved scenario, the pool and the navdata as one
  file, never your GitHub token — and a reload, instead of a blank window.

## 7.11.0 — 2026-10-16

- **Departures carry on after the SID.** A pool departure rule with a shared
  SIM ROUTE TEMPLATE used to end every aircraft's sim route at the template's
  last fix, so in EuroScope they stopped following a route one or two
  waypoints out. A new JOIN FILED ROUTE latch (DEPARTURE ROUTING, next to
  ROUTE MUST CONTAIN) makes each aircraft fly the template up to its SID exit
  — the first fix of its plan that ROUTE MUST CONTAIN names, or failing that
  the last template fix its plan shares — then its own filed route from
  there. `DCT`, the destination and fixes not in your navdata are left out of
  the tail, and FP RTE is untouched. A plan with no join point keeps the
  template only and the rule's note says how many. Rulesets that already
  carry `joinFiledRoute: true` start working as written; everything else
  generates exactly as before.
- **Arrivals spawned on an IAF now sit on the STAR track.** The pre-entry
  offset reads the rule's STAR template as a last resort for the inbound
  bearing. A real flight plan ends at the STAR entry and the sim route starts
  at the spawn fix, so an aircraft placed on an IAF used to be backed off
  along the reverse of the NEXT leg — off the STAR, as seen at OKIPA. The
  editor's offset preview shows the same position the file gets, and the
  rule's never-on-fix check reads the same routes, so a few aircraft it used
  to skip for lack of an inbound leg are now kept. Scenarios whose aircraft
  already had a fix before the spawn point are unchanged, and the parity
  fixtures are byte-identical.

## 7.10.0 — 2026-10-12

- **Strip the DCTs.** Real filed routes are cluttered with `DCT` tokens you
  may not want in a sweatbox file. A STRIP DCT key, with a count of what it
  will change, now appears wherever there is something to strip:
  - **Aircraft editor** — beside FP ROUTE and beside SIM ROUTE (the count is
    the tokens in that field). Press, check the result, SAVE.
  - **Traffic board** — with the CLEAR keys, counting the airborne aircraft
    still carrying DCT; one press cleans every one of them. A snapshot is
    taken first, so REWIND brings the DCTs back. Ground traffic keeps its
    routes: its `DCT <dest>` placeholders are the ground generator's own.
  - **FPLN POOL** — in the row editor beside ROUTE, and in the footer for
    the selected rows you can see. The footer key is hold-to-confirm,
    because the pool has no REWIND.
  - **Rule editor** — in the ROUTE TEMPLATES header, covering the FP
    template, the routes picked from the pool and the sim template, so
    RUN RULES stops bringing the DCTs back.
- Only the `DCT` tokens go; fixes, airways, speed and level suffixes stay
  exactly as filed, and a route with no DCT is left untouched. The aircraft
  then behaves exactly as if the route had been filed without them. Nothing
  is removed unless you press the key — existing scenarios export exactly as
  before.

## 7.9.0 — 2026-10-06

- **Edit a flight plan without leaving the pool.** Every row in FPLN POOL →
  POOL now has a pencil. Press it and the row opens in place: callsign,
  aircraft type, departure, arrival, flight level, squawk and the full route,
  each in its own box. Enter saves, Escape cancels. A callsign that another
  entry already uses is refused on the spot, with the reason shown — two
  entries sharing one would silently merge the next time anything was added.
- **Copy a plan into a whole family.** The copy button next to the pencil
  makes a copy of the entry under the next free callsign: the last character
  is swapped for a letter, A to Z — `AFR1234` becomes `AFR123A`, then
  `AFR123B`, and so on. Select several entries and the footer offers
  COPY ×N for up to 25 copies of each in one go. A copy is the entire entry
  — route, squawk, type, level, where it came from — and a pool rule spawns
  one aircraft per entry, so ten spaced inbounds on a route you fetched once
  are a few clicks away. Copies sit right under their original, and copies of
  a selected entry are selected too, ready for ADD TO BOARD.
- Letters already taken in the pool are skipped, so copying twice never makes
  a duplicate, two originals that differ only in their last digit never
  collide, and the family stops when the alphabet runs out. The footer only
  copies the selected rows you can see, and if the callsign filter would hide
  the fresh copies it is cleared and the message says so.
- The row actions (edit · copy · remove) appear when you hover a row, as they
  do on the traffic board.

## 7.8.2 — 2026-09-20

- **No more hard-coded LFPG.** A rule with no home airport of its own used to
  be given Paris — an old default from the app's LFPG origins. It now takes
  **this scenario's airport**: the ICAO on the export plate (pinned, or read
  from the slot name / your Setup controllers). Importing an older ruleset
  stamps that airport onto each rule, visible and editable in HOME ICAO; a
  rule left without one shows "inherits LFBB from the scenario" in the editor.
- If the scenario has no airport yet and a rule needs one, RUN RULES says so —
  "No home airport: set HOME ICAO on the rule, or give the scenario one" —
  instead of quietly generating traffic for an airport nobody chose.
- Rules with an explicit home, or an explicit blank (overflight), are
  untouched. Pool-sourced rules never needed one and are unaffected.

## 7.8.1 — 2026-09-20

Housekeeping release — nothing you do changes, two things get quicker.

- **The scenario rail no longer slows down as you save more sessions.** It
  used to re-read every saved slot from disk on every keystroke anywhere in
  the app; it now only re-reads a slot when that slot actually changes.
- **Slightly smaller download.** The old tabbed interface from before
  FLIGHTDECK was still being shipped inside the app even though nothing could
  reach it any more. It is gone from the build (and kept on the `classic`
  branch of the repository for reference).
- Under the hood: a lookup table replaces a per-aircraft scan when writing the
  `.scn`, and a duplicate autosave copy that only the old interface read is no
  longer written. The generated file is byte-for-byte identical — the parity
  suite against the original prototype still passes.

## 7.8.0 — 2026-09-15

- **Name your export files whatever you like.** The filename plate now has a
  CONVENTION / CUSTOM switch. CONVENTION is what you had — ICAO, version,
  config, number. CUSTOM is one field: type the name and that is the file, so a
  session called "LFBB north — session 3" no longer has to be squeezed into
  four boxes. The extension is still added for you, and characters Windows
  rejects are dropped, so a custom name can never produce a file EuroScope
  won't read.
- The choice belongs to the save slot, like the rest of the plate: one scenario
  on a typed name and the next on the convention, and neither borrows from the
  other.
- **SAVE RULESET asks where to put it.** It used to drop a file straight into
  Downloads named after the scenario, with no dialog — which is how you lose
  one. It now opens the same Save-As dialog as EXPORT and uses the same name
  you chose on the plate, ending in `_RULESET.json`.

## 7.7.1 — 2026-09-14

- **Release notes you can actually read.** Every release now carries proper
  notes, both on the Releases page and in the update prompt, instead of a bare
  link to a list of commits. The history back to 7.0.0 is written up in
  `CHANGELOG.md`.
- **Clearer sharing.** The third block in FPLN POOL → SHARE was called PUBLISH,
  which read as "publish to the library" — it does not. It is now **SHARE THIS
  POOL**, it makes a private share code, and it says in as many words that a
  code is not a library entry and that getting into the library means opening
  a pull request.
- **Your share codes are listed.** Codes you have made are kept in a list with
  a COPY button each, instead of only ever showing the most recent one, so a
  code from last week is still findable. Codes saved by 7.7.0 appear there too.
- This is also the first release that installs itself: if you are on 7.7.0,
  the app should offer it to you on launch rather than sending you to the
  Releases page.

## 7.7.0 — 2026-09-14

- **Update from inside the app.** When a new version is out, launching
  Sweatbox Builder offers it: UPDATE NOW downloads and installs in place,
  SKIP THIS VERSION stays quiet until the release after it, LATER asks again
  next time. No more hunting the Releases page. Your scenarios, navdata and
  pool are untouched by an update.
- **Share flight-plan pools with other mentors.** FPLN POOL has a new SHARE
  section with two ways to do it:
  - **PUBLISH POOL** puts your pool online and gives you a short code like
    `sbx:8f3a21c9` — hand it to a colleague, they paste it into GET, and they
    have your traffic. Publishing once needs a free GitHub token (the app
    walks you through it); importing a code needs nothing at all.
  - **LIBRARY** lists pools published for everyone, one click to load. To add
    yours to the list, see `pools/README.md`.
- Loading a shared pool **adds** to what you already have rather than
  replacing it, so a colleague's link can never wipe traffic you have staged.

**Upgrading to this version:** install it by hand from the Releases page one
last time. Earlier versions have no updater in them, so they cannot fetch it
themselves. From 7.7.1 onward it is automatic.

## 7.6.0 — 2026-09-10

- **The export plate now belongs to the scenario.** Switching save slots used
  to leave the filename tokens and the mentor pseudo-pilot showing whatever
  you last typed in some other slot — an LFBB session offering to export as
  `LFPG_3.3_WEST26.txt`, with a pseudo-pilot marked "no longer in Setup".
  Each slot now carries its own.
- A slot named to the convention (`LFBB_1_1_NORTH32`) fills the whole plate in
  by itself. Otherwise the ICAO is taken from the slot name or your Setup
  controllers, and the runway config is left blank for you to set — it is
  never borrowed from another slot.
- Fixed: with the aircraft editor open, pressing Ctrl+N (new slot) and then
  SAVE used to drop that aircraft into the new slot.
- The "last exported to…" tab now follows the slot it belongs to.

## 7.5.0 — 2026-08-25

- **Fixed: local departures appearing as transit traffic.** An aircraft
  leaving an airport inside your session's FIR has no entry point by
  definition, but auto-boundary rules were finding its *exit* and spawning it
  in the middle of the sector at cruise — a Toulouse departure 73 NM inside
  LFBB at FL280. Those flights are now excluded, and the rule's funnel line
  tells you how many and from which airports.

## 7.4.0 — 2026-08-25

- **Fixed: aircraft spawning exactly on the FIR boundary.** Boundary-anchored
  spawns ignored your pre-entry distance and put the aircraft on the line
  itself. They now start the distance you asked for upstream, tracking down
  the leg they came in on.
- **Fixed: "spawn one fix before the boundary" never engaging.** It measured
  the wrong distance — from the first fix *inside* rather than to the crossing
  — so the limit was always exceeded and it silently fell back.
- Each generated aircraft now records where it was placed and why
  (`LFBB boundary · ARKIP→ARNAV`), visible in the aircraft editor and on the
  traffic board, so an odd spawn explains itself.

## 7.3.0 — 2026-08-25

- **Fixed: the same flight plan generated twice by two rules.** Rules now
  claim plans from the pool in list order — the rules at the top get first
  pick, and a plan one rule uses is invisible to the rest.
- **Fixed: aircraft pointing back down their own route.** Filed routes with
  speed and level suffixes (`ETAMO/N0453F370`) were not recognised, which left
  the aircraft aiming at the wrong end of its track.
- Filed routes keep their suffixes in the flight plan, while the simulator
  route is written with plain fixes, which is what EuroScope expects.

## 7.2.0 — 2026-08-25

- **Arrivals now join the STAR.** With CONTINUE ON STAR enabled, a pool
  arrival's filed route is extended with the published arrival for the runway
  in use, instead of stopping at the last filed fix.

## 7.1.0 — 2026-08-25

- **Pair whole countries when importing from VATSIM.** As well as two
  airports, you can now fetch everything between a country and another country
  or a single airport — shown as `LE** — Spain`.

## 7.0.2 — 2026-08-25

- **Fixed: entry points that are only correct at some levels.** FIR boundaries
  are level-dependent; a fix published for FL195–265 was being used for an
  FL360 flight, spawning it well inside the sector. Levels are now respected,
  with a note when a flight matches nothing at its level.

## 7.0.1 — 2026-08-24

- **Boundaries are traced from the sector file itself.** Instead of relying on
  published crossing points, the app reads the FIR's geometry from your ESE
  and finds where each route actually crosses the edge — so it works with any
  AIRAC and any FIR.
- **Fixed: no crossing points found in a real ESE.** Three separate parsing
  faults meant COPX lines from actual EuroScope files were skipped entirely.

## 7.0.0 — 2026-08-24

- **FLIGHTDECK is now the app.** The rebuilt interface — save slots down the
  left, the traffic board in the middle, live scenario file on the right, and
  three numbered steps along the bottom — replaces the old panel layout.
  Existing saved scenarios appear as slots on first launch; nothing to import.
- Signed and notarized macOS builds, so the app opens without Gatekeeper
  warnings, alongside the Windows installer and portable build.
