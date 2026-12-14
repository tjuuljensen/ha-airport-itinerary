"""Arrival decisions for delayed, missing and stale provider data."""

from copy import deepcopy
from datetime import datetime
import pytest

from custom_components.airport_aware_itinerary.timing import effective_timing, remember_timing


def ts(value):
    return datetime.fromisoformat(value).timestamp()


NOW = ts("2026-12-10T13:21:00+01:00")
LEG = {"departure": {"utc_timestamp": "2026-12-10T12:00:00+01:00"},
       "arrival": {"utc_timestamp": "2026-12-10T13:30:00+01:00"},
       "origin_coordinates": {"latitude": 50.03, "longitude": 8.55}}
FLIGHT = {"time_scheduled_departure": ts("2026-12-10T12:05:00+01:00"),
          "time_scheduled_arrival": ts("2026-12-10T13:30:00+01:00"),
          "time_estimated_departure": ts("2026-12-10T13:23:00+01:00"),
          "details_updated_at": NOW, "position_updated_at": NOW,
          "latitude": 50.04, "longitude": 8.56, "on_ground": True}


def test_delay_uses_complete_provider_schedule_without_changing_booking():
    original = deepcopy(LEG)
    t = effective_timing(LEG, FLIGHT, NOW)
    assert t["arrival_at"] == "2026-12-10T13:48:00+00:00"  # 14:48 CET
    assert t["arrival_source"] == "calculated"
    assert t["duration_seconds"] == 85 * 60
    assert t["delay_seconds"] == 78 * 60
    assert t["known_delay"]
    assert t["valid_until"] == "2026-12-10T12:23:00+00:00"
    assert LEG == original


def test_partial_provider_schedule_uses_complete_saved_pair():
    flight = {**FLIGHT, "time_scheduled_departure": None}
    t = effective_timing(LEG, flight, NOW)
    assert t["arrival_at"] == "2026-12-10T13:53:00+00:00"
    assert t["duration_source"] == "saved"


def test_provider_eta_supersedes_projection_and_can_recover_time():
    t = effective_timing(LEG, {**FLIGHT, "time_estimated_arrival": NOW + 3600}, NOW)
    assert t["arrival_source"] == "fr24"
    assert ts(t["arrival_at"]) == NOW + 3600


@pytest.mark.parametrize("flight", [
    {**FLIGHT, "details_updated_at": NOW - 301},
    {**FLIGHT, "details_updated_at": None},
    {**FLIGHT, "details_updated_at": NOW + 61},
    {**FLIGHT, "position_updated_at": NOW - 301},
])
def test_position_updates_never_refresh_old_or_missing_timing(flight):
    t = effective_timing(LEG, flight, NOW)
    assert t["arrival_at"] is None
    assert not t["details_fresh"]


def test_passed_departure_with_no_departure_evidence_withdraws_projection():
    t = effective_timing(LEG, FLIGHT, NOW + 121)
    assert t["arrival_at"] is None
    assert t["reason"] == "waiting_departure"


def test_actual_departure_can_anchor_projection_but_needs_responsive_tracking():
    leg = {**LEG, "evidence": {"departure": NOW - 60}}
    flight = {**FLIGHT, "details_updated_at": NOW - 1000, "on_ground": False}
    t = effective_timing(leg, flight, NOW)
    assert t["arrival_source"] == "calculated"
    assert ts(t["arrival_at"]) == NOW - 60 + 5100
    assert effective_timing(leg, flight, NOW, fetching=False)["arrival_at"] is None


def test_history_survives_provider_loss_without_reverting_to_schedule():
    saved = remember_timing(LEG, FLIGHT, NOW)
    t = effective_timing(LEG, {}, NOW + 100, deepcopy(saved))
    assert t["arrival_at"] is None
    assert t["known_delay"]
    assert t["last_estimate"]["arrival_at"] == "2026-12-10T13:48:00+00:00"
    assert remember_timing(LEG, FLIGHT, NOW + 10, saved) == saved  # No clock-driven writes.


def test_older_detail_snapshot_cannot_replace_newer_estimate():
    saved = remember_timing(LEG, FLIGHT, NOW)
    older = {**FLIGHT, "details_updated_at": NOW - 10, "time_estimated_arrival": NOW + 1000}
    assert effective_timing(LEG, older, NOW, saved)["arrival_at"] is None
    assert remember_timing(LEG, older, NOW, saved) == saved


@pytest.mark.parametrize("status", ["cancelled", "canceled", "diverted"])
def test_disrupted_flight_has_no_projection(status):
    assert effective_timing(LEG, {**FLIGHT, "status": status}, NOW)["arrival_at"] is None


def test_no_duration_no_projection_and_no_distance_guess():
    leg = {**LEG, "arrival": {}}
    flight = {**FLIGHT, "time_scheduled_arrival": None}
    assert effective_timing(leg, flight, NOW)["arrival_at"] is None


def test_eta_in_past_never_confirms_arrival():
    t = effective_timing(LEG, {**FLIGHT, "time_estimated_arrival": NOW - 1}, NOW)
    assert t["arrival_at"] is None and t["reason"] == "arrival_overdue"


def test_only_the_unrevised_schedule_can_finish_by_the_clock():
    arrival = ts(LEG["arrival"]["utc_timestamp"])
    assert effective_timing(LEG, {}, arrival - 1)["arrival_source"] == "scheduled"
    timing = effective_timing(LEG, {}, arrival)
    assert timing["reason"] == "schedule_elapsed"
    assert timing["arrival_source"] == "unavailable"
    assert timing["arrival_at"] is None
    for history in ({"known_delay": True}, {"last_estimate": {"arrival_at": LEG["arrival"]["utc_timestamp"]}}):
        assert effective_timing(LEG, {}, arrival, history)["reason"] == "stale"
    overdue = {**FLIGHT, "time_estimated_arrival": arrival, "time_estimated_departure": None,
               "position_updated_at": arrival, "details_updated_at": arrival, "on_ground": False}
    assert effective_timing(LEG, overdue, arrival)["reason"] == "arrival_overdue"


def test_actual_landing_gate_and_manual_completion_have_priority():
    leg = {**LEG, "evidence": {"touchdown": NOW - 600}}
    assert effective_timing(leg, FLIGHT, NOW)["arrival_source"] == "actual_landing"
    leg["evidence"]["gate_arrival"] = NOW - 60
    assert effective_timing(leg, {}, NOW, fetching=False)["arrival_source"] == "actual_gate"
    assert effective_timing({**LEG, "completed": True}, FLIGHT, NOW)["arrival_at"] is None


def test_overnight_and_different_offsets_use_utc_duration():
    leg = {"departure": {"utc_timestamp": "2026-10-24T23:30:00-04:00"},
           "arrival": {"utc_timestamp": "2026-10-25T13:00:00+01:00"}}
    now = ts("2026-10-25T04:00:00+00:00")
    t = effective_timing(leg, {"time_estimated_departure": now + 600,
                              "position_updated_at": now, "details_updated_at": now}, now)
    assert t["duration_seconds"] == 8.5 * 3600
    assert t["arrival_at"] == "2026-10-25T12:40:00+00:00"


def test_schedule_only_and_origin_delay_are_distinguished():
    assert effective_timing(LEG, {}, NOW)["arrival_source"] == "scheduled"
    flight = {**FLIGHT, "time_estimated_departure": None}
    assert effective_timing(LEG, flight, NOW)["known_delay"]
    assert effective_timing(LEG, flight, NOW)["arrival_at"] is None


@pytest.mark.parametrize("age", [300, 301])
def test_freshness_deadline_matches_consumer_expiry(age):
    t = effective_timing(LEG, {**FLIGHT, "details_updated_at": NOW - age}, NOW)
    assert t["arrival_at"] is None


def test_cancelled_status_survives_source_loss_until_new_details():
    cancelled = {**FLIGHT, "status": "cancelled"}
    saved = remember_timing(LEG, cancelled, NOW)
    assert effective_timing(LEG, {}, NOW + 60, saved)["reason"] == "cancelled"
    recovered = {**FLIGHT, "status": "scheduled", "details_updated_at": NOW + 60, "position_updated_at": NOW + 60}
    assert effective_timing(LEG, recovered, NOW + 60, saved)["arrival_source"] == "calculated"
