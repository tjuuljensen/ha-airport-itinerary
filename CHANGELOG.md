# Changelog

## 0.3.19 - 2026-12-29

Includes dashboard card version 1.6.17.

- Load saved itineraries, airport data and dashboard resources concurrently.
  Existing trips, flight IDs and booked times need no migration.
- Validate the saved airport map first. Use the bundled map when the cache is
  missing or invalid, and verify the bundle before discarding a working cache
  on restore. Check each distinct time zone once per map.
- Record [startup timings](docs/configuration.md#startup-timings) at debug level.

## 0.3.18 - 2026-12-14

Includes dashboard card version 1.6.17.

- Restore **Finished (scheduled)** and optional auto-collapse for schedule-only
  flights after the configured delay. This display change leaves arrival
  unconfirmed. Known delays and expired estimates still require an update.

## 0.3.17 - 2026-12-10

Includes dashboard card version 1.6.16.

If you use the [badge examples](examples/README.md), update both the adapter
template and the badge configuration. Installing AaFI leaves local copies unchanged.

- Share arrival selection between the integration, card and badge: prefer fresh
  FR24 estimates, calculate a labelled departure-delay fallback, and withdraw
  unavailable or stale predictions instead of reverting to the booked arrival.
- Separate timing-detail freshness from position updates; retain bounded timing
  history and known delays across restart and source loss.
- Keep delayed flights visible, guard countdowns and progress, and preserve
  actual landing/gate evidence and manual controls.
- Add backend, card, badge and narrow-layout browser regression coverage.

## 0.3.16 - 2026-11-01

Includes dashboard card version 1.6.15.

- Report the installed card version through the itinerary sensor. Both cards
  show a reload notice when the loaded version differs, without polling FR24
  or GitHub. Version changes arrive through the existing HA state connection.
- Keep the notice visible on folded cards and during focused edits, without
  replacing form fields or automatically reloading. Disable reload during saves.
  One manual reload is needed to activate this feature in existing clients.

## 0.3.15 - 2026-11-01

Includes dashboard card version 1.6.14.

- Use saved actual departure-to-landing/gate timing in Itinerary details after
  arrival, alongside scheduled duration and confirmed arrival status. Do not
  keep a running counter or claim actual times require ongoing live tracking.
- Cover next-day arrival display, actual endpoint times, colours and notices
  with fetching off, no provider records, and a disconnected source.

## 0.3.14 - 2026-11-01

Includes dashboard card version 1.6.13.

- Persist automatic fetching ownership and manual keep-on overrides across
  restarts, bound to the configured switch and flight sensor. Reconcile overdue
  sessions on startup while preserving manual pauses and unrelated flights.
- Allow an unchanged empty available sensor to complete idle shutdown; keep
  freshness checks for flight evidence and cleanup operations.
- Expose tracking.fetching_reason and tracking.manual_keep_on diagnostics.
  Legacy sessions without recorded ownership remain external.

## 0.3.13 - 2026-10-31

Includes dashboard card version 1.6.13.

- Replace the running elapsed counter after landing with a fixed **Departure to
  landing** duration, then **Departure to gate** once gate arrival is confirmed.
  Use actual timestamps and retained evidence; show **Unavailable** when actual
  timing is missing instead of substituting the schedule or current clock.
- Before arrival, label the running counter **Time since departure**, or **Time
  since scheduled departure** when an actual departure has not been observed.

## 0.3.12 - 2026-10-31

Includes dashboard card version 1.6.12.

- After gate arrival, keep Departed, Final arrival and the progress bar in the
  same colour as the status badge, including after the finish delay and FR24
  cleanup. A configured finished colour applies consistently to all four;
  a separate progress colour no longer overrides confirmed gate arrival.

## 0.3.11 - 2026-10-31

Includes dashboard card version 1.6.11.

- Suppress FR24 waiting messages when every displayed leg already has retained
  landing, gate arrival or completion evidence, including after provider cleanup.
- Keep a confirmed arrived itinerary selected until its journey API/reconcile
  deadline (or a longer configured finish delay), instead of moving to an upcoming
  trip after the default five-minute colour delay. Read retained gate evidence
  from older sensor payloads as well as the new journey attributes.

## 0.3.10 - 2026-10-31

Includes dashboard card version 1.6.10.

- Distinguish landing, observed taxiing and final gate arrival. Read FR24's
  `has_landed` and `gate_arrived_sent` flags and retain transition evidence across
  restarts and provider cleanup. `time_real_arrival` alone does not confirm a gate.
- Keep landing colours active while awaiting gate confirmation, then retain the
  arrival colour until the configured finish delay. Start automatic collapse
  from gate confirmation and preserve final arrival during automatic selection.
- Expose `arrival_phase`, `arrival_pending` and `final_arrival_at` for consumers.
  Update the reusable badge examples to show these transitions and retain final
  arrival until their configured display window ends.

## 0.3.9 - 2026-10-31

Includes dashboard card version 1.6.9.

- Keep scheduled and estimated arrival times in normal text colour until landing
  or arrival is confirmed. Custom status, progress and finished colours respect
  the same rule. An overdue schedule, pre-departure ground position or manual
  completion does not colour arrival; retained arrival evidence survives cleanup.

## 0.3.8 - 2026-10-31

First consolidated AaFI release, including dashboard card version 1.6.8.
Requires Home Assistant 2026.2.3 or later.

### Integration and tracking

- Keep schedules offline with airport-local dates, IANA timezones and independent
  departure/arrival choices for repeated daylight-saving times.
- Connect or disconnect FR24 with one switch while retaining entity selections
  and control preferences.
- Reconcile tracking requests persistently, match dated occurrences and confirm
  additions/removals through FR24's tracked sensor. Automatic additions, owned
  cleanup, API enablement and guarded shutdown are individually opt-in.
- Group connected legs into journeys and expose tracking demand and API timing.
  Preserve completion evidence, pending cleanup and itinerary history.
- Support manual completion and deduplicated lifecycle events for user automations.
- Refresh airport data on demand into validated HA-managed storage, with a bundled
  fallback. Existing saved timestamps and timezones remain unchanged.

### Bundled dashboard cards

- Install and register both cards with AaFI; no separate Dashboard repository is
  required. Migrate recognized standalone resource URLs for UI-managed resources.
- Keep flight drafts while folding, editing names, receiving updates or correcting
  errors. Improve narrow layouts and native date/time field alignment.
- Suggest arrival dates and prepare an unsaved reversed return-trip draft after
  saving a single outbound flight.
- Select the active itinerary or nearest upcoming one by default; sort the dropdown
  by itinerary start time, earliest first, while preserving manual selection.
- Explain tracking state, distinguish live ground/airborne status and tolerate
  small browser/server clock differences to prevent status flicker.
- Apply flight colours only to departure time, arrival time, status and progress.
  Explicit card colours also apply without FR24.
- Hide the FR24 connection and Finish flight controls by default; enable each in
  the card editor when wanted.

### Installation and upgrade

Add `https://github.com/tjuuljensen/ha-airport-itinerary` to HACS as a custom
**Integration** repository and download this release. Restart HA, add the AaFI
integration if needed, and reload the browser. YAML-managed Lovelace resources
still require the module entry documented in the card guide.

For a legacy YAML itinerary package, disable its tracking writers and select one
shutdown owner before enabling AaFI's automatic controls. Badge presentation,
notifications and existing map entities remain in the HA configuration; follow
the [migration checklist](docs/package-migration.md). New installs can begin
with saved schedules and no FR24 connection.

Back up HA configuration, itinerary storage and dashboard resources before an
upgrade. Do not clear stored trips or manually tracked FR24 flights to migrate.
See the [README](README.md#update-and-recovery) for recovery guidance.
