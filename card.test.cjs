const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

class TestCustomEvent {
  constructor(type, options = {}) {
    this.type = type;
    this.detail = options.detail;
  }
}

class TestElement {
  constructor() {
    this.events = [];
    this.attachShadow = () => {
      const root = {
        form: null,
        querySelector(selector) {
          return selector === "ha-form" ? this.form : null;
        },
        set innerHTML(value) {
          this.form = new TestForm();
        },
      };
      this.shadowRoot = root;
      return root;
    };
  }

  dispatchEvent(event) {
    this.events.push(event);
    return true;
  }
}

class TestForm {
  constructor() {
    this.listeners = {};
  }

  addEventListener(name, callback) {
    this.listeners[name] = callback;
  }
}

const loadCard = () => {
  const definitions = new Map();
  const context = {
    HTMLElement: TestElement,
    CustomEvent: TestCustomEvent,
    customElements: { get: (name) => definitions.get(name), define: (name, element) => definitions.set(name, element) },
    document: { createElement: (name) => ({ tagName: name }) },
    window: { customCards: [] },
    console: { info() {} },
    navigator: { language: "en" },
  };
  const source = fs.readFileSync(path.join(__dirname, "custom_components/airport_aware_itinerary/www/airport-itinerary.js"), "utf8");
  vm.runInNewContext(`${source}\nglobalThis.__testApi = { routeProgress, AirportItinerarySchedule, sortItineraries, waitingForFlightDetails, preferredItinerary, isFreshUpdate, retainedJourneyTiming, presentationTiming };`, context);
  return { ...context, definitions, api: context.__testApi };
};

test("journey summary retains actual duration without live data and never invents missing times", () => {
  const { api } = loadCard();
  const now = Date.parse('2026-11-01T08:00:00Z');
  const first = { id: 'first', departure: { utc_timestamp: '2026-10-31T14:05:00Z' },
    evidence: { departure: '2026-10-31T14:27:00Z' } };
  const last = { id: 'last', evidence: { touchdown: '2026-10-31T18:48:57Z', gate_arrival: '2026-10-31T19:04:58Z' } };
  const trip = { id: 'trip', legs: [first, last] };
  assert.equal(api.retainedJourneyTiming(trip, [], now).elapsed, '4h 37m');
  assert.equal(api.retainedJourneyTiming(trip, [], now + 86400000).elapsed, '4h 37m');
  delete last.evidence.gate_arrival;
  assert.equal(api.retainedJourneyTiming(trip, [], now).elapsed, '4h 21m');
  assert.equal(api.retainedJourneyTiming(trip, [], now).status, 'Landed · awaiting gate');
  delete first.evidence.departure;
  assert.equal(api.retainedJourneyTiming(trip, [], now).elapsed, 'Unavailable');
  last.evidence = { manual_completion: '2026-10-31T19:00:00Z' };
  assert.equal(api.retainedJourneyTiming(trip, [], now).elapsed, 'Unavailable');
  last.evidence = {};
  first.evidence = { gate_arrival: '2026-10-31T16:00:00Z' };
  assert.equal(api.retainedJourneyTiming(trip, [], now), null); // An intermediate arrival is not final.
});

test("route progress follows and clamps to the great-circle route", () => {
  const { api } = loadCard();
  const origin = { latitude: 0, longitude: 0 };
  const destination = { latitude: 0, longitude: 10 };

  assert.ok(Math.abs(api.routeProgress(origin, destination, { latitude: 0, longitude: 5 }) - 50) < 0.01);
  assert.equal(api.routeProgress(origin, destination, { latitude: 0, longitude: -1 }), 0);
  assert.equal(api.routeProgress(origin, destination, { latitude: 0, longitude: 11 }), 100);
  assert.equal(api.routeProgress(origin, destination, { latitude: 100, longitude: 0 }), null);
  assert.equal(api.routeProgress(origin, destination, null), null);
});

test("scheduled FR24 matches show fresh estimated times without live position status", () => {
  const { api } = loadCard();
  const card = Object.create(api.AirportItinerarySchedule.prototype);
  card._config = {};
  card._legCollapseOverrides = new Map();
  card._hass = { locale: { language: "en-US" } };
  const now = Date.parse("2026-10-23T12:00:00Z");
  const trip = {
    id: "trip-1",
    legs: [{ id: "leg-1" }],
  };
  const leg = {
    id: "leg-1",
    flight_number: "UA760",
    origin_airport: "DEN",
    destination_airport: "MUC",
    departure: { utc_timestamp: "2026-10-23T20:00:00Z", timezone: "America/Denver" },
    arrival: { utc_timestamp: "2026-10-24T12:00:00Z", timezone: "Europe/Berlin" },
  };
  const tracked = [{
    itinerary_id: "trip-1",
    leg_id: "leg-1",
    is_live: false,
    tracked_type: "scheduled",
    position_updated_at: new Date(now - 60_000).toISOString(),
    time_estimated_departure: "2026-10-23T22:00:00Z",
    time_estimated_arrival: "2026-10-24T14:30:00Z",
  }];

  leg.timing = { version: 1, departure_at: tracked[0].time_estimated_departure,
    departure_source: 'fr24', arrival_at: tracked[0].time_estimated_arrival,
    arrival_source: 'fr24', valid_until: new Date(now + 240000).toISOString(), reason: 'estimated' };
  const html = card.renderLeg(trip, leg, 0, tracked, now);

  assert.match(html, /Estimated departure/);
  assert.match(html, /Estimated arrival/);
  assert.match(html, /FR24 matched this scheduled flight/);
  assert.match(html, /Awaiting departure/);
  assert.doesNotMatch(html, /Live position/);
});

test("both cards register visual editors", () => {
  const { definitions } = loadCard();

  assert.equal(
    definitions.get("airport-itinerary-input").getConfigElement().tagName,
    "airport-itinerary-input-editor",
  );
  assert.equal(
    definitions.get("airport-itinerary-schedule").getConfigElement().tagName,
    "airport-itinerary-schedule-editor",
  );
});

test("input editor exposes its entity and title settings", () => {
  const { definitions } = loadCard();
  const Editor = definitions.get("airport-itinerary-input-editor");
  const editor = new Editor();
  editor.setConfig({ entity: "sensor.flight_itineraries", title: "Add a flight" });

  assert.deepEqual(Array.from(editor._form.schema, (field) => field.name), ["entity", "title", "initial_fold", "fold_empty_itineraries"]);
});

test("schedule editor exposes all supported options and preserves unknown config", () => {
  const { definitions } = loadCard();
  const Editor = definitions.get("airport-itinerary-schedule-editor");
  const editor = new Editor();
  editor.setConfig({
    entity: "sensor.flight_itineraries",
    title: "Trip",
    custom_existing_setting: "keep-me",
    status_colors: { custom_status: "purple" },
    airport_names: { CPH: "Copenhagen" },
  });
  const names = editor._form.schema.flatMap((field) => [
    field.name,
    ...(field.schema?.map((item) => item.name) ?? []),
  ]);
  for (const name of [
    "entity", "title", "itinerary_id", "header_background",
    "header_background_opacity", "progress_color", "finished_color",
    "finish_delay_seconds", "auto_collapse_after_minutes", "status_colors",
    "airport_names", "show_fr24_connection_control", "show_finish_flight_control",
  ]) {
    assert.ok(names.includes(name), `missing editor setting: ${name}`);
  }
  assert.equal(editor._form.data.show_fr24_connection_control, false);
  assert.equal(editor._form.data.show_finish_flight_control, false);

  editor._form.listeners["value-changed"]({
    stopPropagation() {},
    detail: {
      value: {
        title: "Updated",
        show_fr24_connection_control: true,
        show_finish_flight_control: true,
        status_colors: { scheduled: "var(--primary-text-color)" },
        airport_names: { LAX: "Los Angeles" },
      },
    },
  });
  const config = editor.events.at(-1).detail.config;
  assert.equal(config.show_fr24_connection_control, true);
  assert.equal(config.show_finish_flight_control, true);
  assert.equal(config.custom_existing_setting, "keep-me");
  assert.equal(config.status_colors.custom_status, "purple");
  assert.equal(config.status_colors.scheduled, "var(--primary-text-color)");
  assert.equal(config.airport_names.CPH, undefined);
  assert.equal(config.airport_names.LAX, "Los Angeles");
});


test("itineraries sort earliest departure first without mutating source", () => {
  const { api } = loadCard();
  const leg = (date) => ({ departure: { utc_timestamp: date } });
  const trips = [
    { id: "empty", legs: [] },
    { id: "older", legs: [leg("2026-11-20T10:00:00Z"), leg("2026-10-01T10:00:00Z")] },
    { id: "newest", legs: [leg("2026-11-01T12:00:00+02:00")] },
    { id: "tie", legs: [leg("2026-11-01T10:00:00Z")] },
    { id: "invalid", legs: [leg("not a date")] },
  ];
  const original = JSON.stringify(trips);
  assert.deepEqual(Array.from(api.sortItineraries(trips), x => x.id), ["older", "newest", "tie", "empty", "invalid"]);
  assert.equal(JSON.stringify(trips), original);
});

test("waiting details requires a compatible number-only scheduled watch", () => {
  const { api } = loadCard();
  const leg = { flight_number: "MS0760", origin_airport: "CPH", destination_airport: "CAI" };
  const watch = { flight_number: "MS760", tracked_type: "schedule" };
  assert.equal(api.waitingForFlightDetails([leg], [watch]), true);
  for (const change of [{ flight_number: "MS761" }, { airport_origin_code_iata: "CAI" },
    { airport_destination_code_iata: "LHR" }, { tracked_type: "live" },
    { time_scheduled_departure: "2026-10-31T14:05:00Z" }]) {
    assert.equal(api.waitingForFlightDetails([leg], [{ ...watch, ...change }]), false);
  }
  assert.equal(api.waitingForFlightDetails([{ ...leg, completed: true }], [watch]), false);
  assert.equal(api.waitingForFlightDetails([leg], []), false);
  assert.equal(api.waitingForFlightDetails([leg], undefined), false);
});


test("default itinerary selection prefers active then nearest upcoming journeys", () => {
  const { api } = loadCard();
  const now = Date.parse('2026-10-31T12:00:00Z');
  const iso = offset => new Date(now + offset * 3600000).toISOString();
  const trips = ['latest', 'next', 'active', 'past'].map(id => ({ id, legs: [] }));
  const journeys = [
    { itinerary_id: 'latest', departure_at: iso(48), expires_at: iso(50) },
    { itinerary_id: 'next', departure_at: iso(2), expires_at: iso(4) },
    { itinerary_id: 'active', departure_at: iso(-1), expires_at: iso(1) },
    { itinerary_id: 'past', departure_at: iso(-10), expires_at: iso(-8) },
  ];
  assert.equal(api.preferredItinerary(trips, journeys, now).id, 'active');
  assert.equal(api.preferredItinerary(trips, journeys, now + 3600000).id, 'next');
  journeys[2].completed = true;
  assert.equal(api.preferredItinerary(trips, journeys, now).id, 'next');
  journeys[2].final_arrival_at = iso(0);
  assert.equal(api.preferredItinerary(trips, journeys, now).id, 'active');
  assert.equal(api.preferredItinerary(trips, journeys, now + 300000).id, 'next');
  assert.equal(api.preferredItinerary(trips, journeys, now + 300000, 600).id, 'active');
  delete journeys[2].final_arrival_at;
  journeys[2].completed = false;
  journeys[2].expires_at = iso(-0.5);
  journeys[2].airborne = true;
  assert.equal(api.preferredItinerary(trips, journeys, now).id, 'active');
  assert.equal(api.preferredItinerary(trips.filter(t => t.id !== 'active'), journeys, now).id, 'next');
  assert.equal(api.preferredItinerary([], journeys, now), undefined);
  assert.equal(api.preferredItinerary(trips, [], now).id, 'latest');
});

test("selection uses a later journey in the same trip and supports schedule-only fallback", () => {
  const { api } = loadCard();
  const now = Date.parse('2026-10-31T12:00:00Z');
  const trips = [{ id: 'later', legs: [] }, { id: 'return', legs: [] }];
  const journeys = [
    { itinerary_id: 'later', departure_at: '2026-11-10T12:00:00Z' },
    { itinerary_id: 'return', departure_at: '2026-10-01T12:00:00Z', completed: true },
    { itinerary_id: 'return', departure_at: '2026-11-01T12:00:00Z' },
  ];
  assert.equal(api.preferredItinerary(trips, journeys, now).id, 'return');
  trips[1].legs = [{ departure: { utc_timestamp: '2026-10-31T11:00:00Z' }, arrival: { utc_timestamp: '2026-10-31T13:00:00Z' } }];
  assert.equal(api.preferredItinerary(trips, [], now).id, 'return');
  trips[1].legs[0].completed = true;
  assert.equal(api.preferredItinerary(trips, [], now).id, 'later');
});

test("saved gate arrival retains selection until the journey stop, including older sensor data", () => {
  const { api } = loadCard();
  const now = Date.parse('2026-10-31T19:18:00Z');
  const leg = { id: 'landed', departure: { utc_timestamp: '2026-10-31T14:05:00Z' },
    evidence: { touchdown: '2026-10-31T18:48:57Z', gate_arrival: '2026-10-31T19:04:58Z' } };
  const trips = [{ id: 'next', legs: [] }, { id: 'arrived', legs: [leg] }];
  const stop = '2026-10-31T20:48:57Z';
  const journeys = [{ itinerary_id: 'arrived', leg_ids: ['landed'], completed: true, status: 'completed',
    departure_at: leg.departure.utc_timestamp, api_stop_at: stop, expires_at: '2026-11-01T23:00:00Z' },
    { itinerary_id: 'next', departure_at: '2026-11-11T08:50:00Z' }];
  assert.equal(api.preferredItinerary(trips, journeys, now).id, 'arrived');
  assert.equal(api.preferredItinerary(trips, journeys, Date.parse(stop) - 1).id, 'arrived');
  assert.equal(api.preferredItinerary(trips, journeys, Date.parse(stop)).id, 'next');
  journeys[0].final_arrival_at = leg.evidence.gate_arrival;
  assert.equal(api.preferredItinerary(trips, journeys, now).id, 'arrived');
  journeys[0].api_stop_at = null;
  assert.equal(api.preferredItinerary(trips, journeys, now).id, 'next');
  // A manual completion is not an arrival to retain for an API grace period.
  journeys[0].api_stop_at = stop;
  delete journeys[0].final_arrival_at;
  leg.evidence = { manual_completion: '2026-10-31T19:04:58Z' };
  assert.equal(api.preferredItinerary(trips, journeys, now).id, 'next');
});


test("live ground status is distinct from scheduled, airborne and completed", () => {
  const { api } = loadCard();
  const card = Object.create(api.AirportItinerarySchedule.prototype);
  card._config = {}; card._legCollapseOverrides = new Map(); card._hass = { locale: { language: 'en-GB' } };
  const now = Date.parse('2026-10-31T14:30:00Z');
  const leg = { id: 'leg', flight_number: 'MS760', origin_airport: 'CPH', destination_airport: 'CAI',
    departure: { utc_timestamp: '2026-10-31T14:05:00Z', timezone: 'Europe/Copenhagen' },
    arrival: { utc_timestamp: '2026-10-31T18:30:00Z', timezone: 'Africa/Cairo' } };
  const trip = { id: 'trip', legs: [leg] };
  const live = { itinerary_id: 'trip', leg_id: 'leg', is_live: true, on_ground: true, position_updated_at: new Date(now).toISOString() };
  const status = (tracking, row=leg) => card.renderLeg(trip, row, 0, tracking, now).match(/<span class="badge"[^>]*>(.*?)<\/span>/)[1];
  assert.equal(status([live]), 'On ground');
  assert.equal(status([{ ...live, on_ground: false }]), 'Airborne');
  assert.equal(status([]), 'Scheduled');
  assert.equal(status([{ ...live, is_live: false }]), 'Scheduled');
  assert.equal(status([{ ...live, position_updated_at: new Date(now - 301000).toISOString() }]), 'Scheduled');
  assert.equal(status([{ ...live, time_real_landing: now / 1000 }]), 'Landed · awaiting gate');
  assert.equal(status([{ ...live, time_real_arrival: now / 1000 }]), 'Landed · awaiting gate');
  assert.equal(status([{ ...live, gate_arrived_sent: true }]), 'Final arrival · at gate');
  assert.equal(status([live], { ...leg, completed: true, evidence: { manual_completion: true } }), 'Completed manually');
  const delayed = { ...leg, arrival: { ...leg.arrival, utc_timestamp: '2026-10-31T13:00:00Z' } };
  assert.equal(status([live], delayed), 'On ground');
  assert.equal(card.getFinishedAt({ ...trip, legs: [delayed] }, [live], now), null);
});


test("freshness tolerates bounded server clock skew without extending stale data", () => {
  const { api } = loadCard();
  const now=Date.parse('2026-10-31T14:50:00Z');
  for(const offset of [-300000, -1000, 0, 750, 15000, 60000]) assert.equal(api.isFreshUpdate(now+offset,now), true);
  for(const offset of [-300001, 60001]) assert.equal(api.isFreshUpdate(now+offset,now), false);
  assert.equal(api.isFreshUpdate(null,now),false);
  const card=Object.create(api.AirportItinerarySchedule.prototype);card._config={};card._legCollapseOverrides=new Map();card._hass={locale:{language:'en-GB'}};
  const leg={id:'leg',flight_number:'MS760',departure:{utc_timestamp:'2026-10-31T12:00:00Z',timezone:'UTC'},arrival:{utc_timestamp:'2026-10-31T14:00:00Z',timezone:'UTC'}};
  const trip={id:'trip',legs:[leg]};
  const tracked=[{itinerary_id:'trip',leg_id:'leg',is_live:true,on_ground:false,time_real_departure:now/1000-3600,position_updated_at:new Date(now+750).toISOString()}];
  assert.ok(card.renderLeg(trip,leg,0,tracked,now).includes(">Airborne</span>"));
  assert.equal(card.getFinishedAt(trip,tracked,now),null);
});

test("elapsed flight detail stops at landing and uses actual departure-to-gate duration", () => {
  const { api } = loadCard();
  const card = Object.create(api.AirportItinerarySchedule.prototype);
  card._config = {}; card._legCollapseOverrides = new Map(); card._hass = { locale: { language: 'en-GB' } };
  const now = Date.parse('2026-10-31T20:27:00Z');
  const leg = { id: 'leg', flight_number: 'MS760', origin_airport: 'CPH', destination_airport: 'CAI',
    departure: { utc_timestamp: '2026-10-31T14:05:00Z', timezone: 'Europe/Copenhagen' },
    arrival: { utc_timestamp: '2026-10-31T18:30:00Z', timezone: 'Africa/Cairo' },
    evidence: { departure: '2026-10-31T14:27:00Z', touchdown: '2026-10-31T18:48:57Z' } };
  const trip = { id: 'trip', legs: [leg] };
  const render = (row, time = now, tracked = []) => card.renderLeg(trip, row, 0, tracked, time);
  for (const time of [now, now + 3600000, now + 86400000]) {
    let html = render(leg, time);
    assert.match(html, /Departure to landing<\/span><strong>4h 21m<\/strong>/);
    assert.doesNotMatch(html, /Time since|Scheduled time elapsed/);
    html = render({ ...leg, evidence: { ...leg.evidence, gate_arrival: '2026-10-31T19:04:58Z' } }, time);
    assert.match(html, /Departure to gate<\/span><strong>4h 37m<\/strong>/);
    assert.match(html, /Scheduled flight time<\/span><strong>4h 25m<\/strong>/);
    assert.doesNotMatch(html, /Time since|Scheduled time elapsed/);
  }
  const missingDeparture = { ...leg, evidence: { touchdown: leg.evidence.touchdown } };
  assert.match(render(missingDeparture), /Departure to landing<\/span><strong>Unavailable/);
  const flagsOnly = { itinerary_id: 'trip', leg_id: 'leg', is_live: true, has_landed: true,
    position_updated_at: new Date(now).toISOString() };
  assert.match(render({ ...leg, evidence: {} }, now, [flagsOnly]), /Departure to landing<\/span><strong>Unavailable/);
  assert.match(render(leg, now, [{ ...flagsOnly, gate_arrived_sent: true }]), /Departure to gate<\/span><strong>Unavailable/);
  assert.match(render({ ...leg, completed: true, evidence: { manual_completion: new Date(now).toISOString() } }), /Actual duration<\/span><strong>Unavailable/);
  assert.match(render({ ...leg, evidence: { departure: leg.evidence.departure } }), /Time since departure<\/span><strong>6h 0m/);
  assert.match(render({ ...leg, evidence: {} }), /Time since scheduled departure<\/span><strong>6h 22m/);
});

test("landing stays coloured and expanded until the final gate arrival timer", () => {
  const { api } = loadCard();
  const card = Object.create(api.AirportItinerarySchedule.prototype);
  card._config = { finish_delay_seconds: 300, auto_collapse_after_minutes: 1, finished_color: '#aabbcc' };
  card._legCollapseOverrides = new Map(); card._hass = { locale: { language: 'en-GB' } };
  const now = Date.parse('2026-10-31T18:30:00Z');
  const landing = new Date(now - 1800000).toISOString();
  const leg = { id: 'leg', flight_number: 'MS760', finished_at: landing,
    departure: { utc_timestamp: '2026-10-31T13:00:00Z', timezone: 'UTC' },
    arrival: { utc_timestamp: '2026-10-31T18:00:00Z', timezone: 'UTC' },
    evidence: { actual_arrival: landing, touchdown: landing } };
  const trip = { id: 'trip', legs: [leg] };
  const live = { itinerary_id: 'trip', leg_id: 'leg', is_live: true, on_ground: true,
    has_landed: true, gate_arrived_sent: false, ground_speed: 12, position_updated_at: new Date(now).toISOString() };
  let html = card.renderLeg(trip, leg, 0, [live], now);
  assert.match(html, />Taxiing to gate<\/span>/);
  assert.match(html, /background:var\(--airport-itinerary-status-landed\)/);
  assert.doesNotMatch(html, /class="leg [^"]*(finished|finishing|completed)/);
  assert.doesNotMatch(html, /class="leg-body" hidden/);
  assert.equal(card.getFinishedAt(trip, [live], now), null);
  // Loss of tracking and old finished_at values cannot promote landing to final arrival.
  html = card.renderLeg(trip, leg, 0, [], now);
  assert.match(html, /Landed · awaiting gate/);
  assert.match(html, /background:var\(--airport-itinerary-status-landed\)/);
  assert.equal(card.getFinishedAt(trip, [], now), null);
  html = card.renderLeg(trip, leg, 0, [{ ...live, position_updated_at: landing }], now);
  assert.doesNotMatch(html, /Taxiing to gate/);
  for (const invalid of ['false', 'true', false, 1]) {
    html = card.renderLeg(trip, leg, 0, [{ ...live, gate_arrived_sent: invalid }], now);
    assert.doesNotMatch(html, /Final arrival · at gate/);
  }
  const manual = { ...leg, completed: true, evidence: { ...leg.evidence, manual_completion: new Date(now).toISOString() } };
  html = card.renderLeg(trip, manual, 0, [live], now);
  assert.match(html, /Completed manually/);
  assert.doesNotMatch(html, /Taxiing to gate|Landed · awaiting gate/);
  leg.evidence.gate_arrival = new Date(now).toISOString();
  html = card.renderLeg(trip, leg, 0, [], now);
  assert.match(html, /Final arrival · at gate/);
  assert.match(html, /background:var\(--airport-itinerary-status-arrived\)/);
  assert.equal(card.getFinishedAt(trip, [], now), now + 300000);
  html = card.renderLeg(trip, leg, 0, [], now + 299999);
  assert.doesNotMatch(html, /background:var\(--airport-itinerary-finished-color/);
  html = card.renderLeg(trip, leg, 0, [], now + 300000);
  assert.match(html, /background:var\(--airport-itinerary-finished-color/);
  assert.doesNotMatch(html, /class="leg-body" hidden/);
  html = card.renderLeg(trip, leg, 0, [], now + 360000);
  assert.match(html, /class="leg-body" hidden/);
});


test("schedule-only finish survives the local deadline and the next sensor update", () => {
  const { api } = loadCard();
  const card = Object.create(api.AirportItinerarySchedule.prototype);
  card._config = { auto_collapse_after_minutes: 1 };
  card._legCollapseOverrides = new Map();
  card._hass = { locale: { language: "en-GB" } };
  const arrival = "2026-12-10T12:30:00Z";
  const end = Date.parse(arrival);
  const leg = { id: "leg", flight_number: "LH826",
    departure: { utc_timestamp: "2026-12-10T11:00:00Z", timezone: "UTC" },
    arrival: { utc_timestamp: arrival, timezone: "UTC" } };
  const trip = { id: "trip", legs: [leg] };
  for (const timing of [
    { arrival_source: "scheduled", arrival_at: arrival, valid_until: arrival, reason: "scheduled" },
    { arrival_source: "unavailable", arrival_at: null, reason: "schedule_elapsed" },
  ]) {
    leg.timing = { ...timing, known_delay: false, departure_source: "scheduled" };
    assert.equal(card.getFinishedAt(trip, [], end), end + 300000);
    assert.match(card.renderLeg(trip, leg, 0, [], end), /Scheduled arrival passed/);
    const html = card.renderLeg(trip, leg, 0, [], end + 360000);
    assert.match(html, /Finished \(scheduled\)/);
    assert.match(html, /class="leg-body" hidden/);
    assert.doesNotMatch(html, /Final arrival · at gate|Landed · awaiting gate|100% complete/);
    const live = { itinerary_id: "trip", leg_id: "leg", is_live: true, on_ground: false, position_updated_at: arrival };
    assert.equal(card.getFinishedAt(trip, [live], end), null);
  }
  for (const reason of ["arrival_overdue", "stale", "cancelled", "diverted"]) {
    leg.timing = { arrival_source: "unavailable", reason, known_delay: false };
    assert.equal(card.getFinishedAt(trip, [], end + 360000), null);
    assert.doesNotMatch(card.renderLeg(trip, leg, 0, [], end + 360000), /Finished \(scheduled\)/);
  }
});

test("shared calculated ETA replaces schedule, expires locally and never auto-finishes delayed flights", () => {
  const { api } = loadCard();
  const now = Date.parse('2026-12-10T12:21:00Z');
  const card = Object.create(api.AirportItinerarySchedule.prototype);
  card._config = {auto_collapse_after_minutes: 1};
  card._legCollapseOverrides = new Map();
  card._hass = {locale: {language: 'en-GB'}};
  const leg = {id: 'leg', flight_number: 'LH826',
    departure: {utc_timestamp: '2026-12-10T11:00:00Z', timezone: 'Europe/Berlin'},
    arrival: {utc_timestamp: '2026-12-10T12:30:00Z', timezone: 'Europe/Copenhagen'},
    timing: {version: 1, departure_at: '2026-12-10T12:23:00Z', departure_source: 'fr24',
      arrival_at: '2026-12-10T13:48:00Z', arrival_source: 'calculated', known_delay: true,
      valid_until: '2026-12-10T12:23:00Z', reason: 'calculated', delay_seconds: 4680,
      details_updated_at: '2026-12-10T12:21:00Z'}};
  const trip = {id: 'trip', legs: [leg]};
  let html = card.renderLeg(trip, leg, 0, [], now);
  assert.match(html, /Estimated arrival - calculated/);
  assert.match(html, /14:48/);
  assert.match(html, /1h 18m later/);
  assert.doesNotMatch(html, /7m remaining|100% complete/);
  html = card.renderLeg(trip, leg, 0, [], now + 121000);
  assert.match(html, /Still awaiting departure/);
  assert.match(html, /Last estimate:/);
  assert.doesNotMatch(html, /Estimated arrival - calculated|Finished \(scheduled\)/);
  assert.equal(card.getFinishedAt(trip, [], now + 3600000), null);
});

test("stale arrival model cannot fall back to raw provider or saved schedule", () => {
  const { api } = loadCard();
  const now = Date.parse('2026-12-10T12:21:00Z');
  const leg = {arrival: {utc_timestamp: '2026-12-10T12:30:00Z'}, timing: {
    arrival_at: '2026-12-10T13:48:00Z', arrival_source: 'fr24',
    valid_until: '2026-12-10T12:20:00Z', known_delay: true}};
  const t = api.presentationTiming(leg, {time_estimated_arrival: now + 100000}, now);
  assert.equal(t.arrival_at, null);
  assert.equal(t.reason, 'stale');
  assert.equal(t.last_estimate.arrival_at, '2026-12-10T13:48:00Z');
});

test("confirmed arrival survives an expired prediction deadline", () => {
  const { api } = loadCard();
  const t = {arrival_source: 'actual_gate', arrival_at: '2026-12-10T12:00:00Z', valid_until: '2026-12-10T12:00:00Z'};
  assert.equal(api.presentationTiming({timing: t}, null, Date.parse('2026-12-11T00:00:00Z')).arrival_source, 'actual_gate');
});


const badgeTemplate = (key) => {
  const yaml = fs.readFileSync(path.join(__dirname, 'examples/flight_itinerary_display_badge.yaml'), 'utf8');
  const script = yaml.slice(yaml.indexOf(`${key}: |`)).match(/\[\[\[([\s\S]*?)\]\]\]/)[1];
  return new Function('entity', 'variables', 'states', 'Date', script);
};

test("badge counts shared ETA, labels its source, and expires without a new HA update", () => {
  const now = Date.parse('2026-12-10T12:21:00Z');
  class Clock extends Date { static now() { return now; } }
  const timing = {version: 1, arrival_source: 'calculated', arrival_at: new Date(now + 5220000).toISOString(),
    valid_until: new Date(now + 120000).toISOString(), known_delay: true};
  const entity = {state: 'delayed', attributes: {data: {badge_active: true, flight: {timing,
    arrival: (now + 540000) / 1000, data: {time_estimated_arrival: (now + 600000) / 1000}}}}};
  const variables = {timing_phase: 'arrival'};
  assert.equal(badgeTemplate('timing_phase')(entity, {}, {}, Clock), 'arrival');
  assert.equal(badgeTemplate('label')(entity, variables, {}, Clock), 'Calculated arrival in');
  assert.equal(badgeTemplate('state_display')(entity, variables, {}, Clock), '1h 27m');
  timing.valid_until = new Date(now - 1000).toISOString();
  assert.equal(badgeTemplate('label')(entity, variables, {}, Clock), 'Delayed - awaiting ETA');
  assert.equal(badgeTemplate('state_display')(entity, variables, {}, Clock), 'ETA unavailable');
  timing.reason = 'waiting_departure'; timing.arrival_source = 'unavailable'; timing.arrival_at = null;
  assert.equal(badgeTemplate('state_display')(entity, variables, {}, Clock), 'Awaiting departure');
  timing.reason = 'cancelled';
  assert.equal(badgeTemplate('state_display')(entity, variables, {}, Clock), 'Cancelled');
  entity.attributes.data.flight.timing = {};
  assert.equal(badgeTemplate('state_display')(entity, variables, {}, Clock), '9m');
});
