"""Shared, provider-aware presentation timing; never establishes flight completion."""

from copy import deepcopy
from math import cos, radians, hypot

from .lifecycle import timestamp, iso

FRESH_SECONDS = 300
CLOCK_SKEW_SECONDS = 60
TIMING_FIELDS = ("time_scheduled_departure", "time_scheduled_arrival",
                 "time_estimated_departure", "time_estimated_arrival")


def fresh(value, now):
    value = timestamp(value)
    return bool(value and -CLOCK_SKEW_SECONDS <= now - value < FRESH_SECONDS)


def at_origin(leg, flight):
    """Ground alone is not origin evidence (it may be the destination)."""
    if flight.get("on_ground") not in (True, 1):
        return False
    origin = leg.get("origin_coordinates") or {}
    try:
        lat = float(origin.get("latitude", flight.get("airport_origin_latitude")))
        lon = float(origin.get("longitude", flight.get("airport_origin_longitude")))
        return hypot((float(flight["latitude"]) - lat) * 111,
                     (float(flight["longitude"]) - lon) * 111 * cos(radians(lat))) <= 15
    except (TypeError, ValueError, KeyError):
        return False


def effective_timing(leg, flight, now, history=None, *, source_updated=None, fetching=True):
    """Resolve one occurrence in UTC; cached estimates are secondary information only."""
    flight, history = flight or {}, history or {}
    evidence = leg.get("evidence") or {}
    source_updated = timestamp(source_updated or flight.get("position_updated_at"))
    source_fresh = bool(fetching and fresh(source_updated, now))
    details_updated = timestamp(flight.get("details_updated_at"))
    details_fresh = (source_fresh and fresh(details_updated, now)
                     and details_updated >= timestamp(history.get("details_updated_at")))
    previous = history.get("details") or {}
    # Never borrow one endpoint from another schedule.
    pair = flight if timestamp(flight.get("time_scheduled_departure")) and timestamp(flight.get("time_scheduled_arrival")) > timestamp(flight.get("time_scheduled_departure")) else previous
    sd = timestamp(pair.get("time_scheduled_departure"))
    sa = timestamp(pair.get("time_scheduled_arrival"))
    provider_pair = sd and sa > sd
    if not provider_pair:
        sd = timestamp((leg.get("departure") or {}).get("utc_timestamp"))
        sa = timestamp((leg.get("arrival") or {}).get("utc_timestamp"))
    duration = sa - sd if sd and sa > sd else None
    actual_dep = timestamp(evidence.get("departure"))
    if source_fresh:
        actual_dep = actual_dep or timestamp(flight.get("time_real_departure"))
    if actual_dep > now + CLOCK_SKEW_SECONDS:
        actual_dep = 0
    etd = timestamp(flight.get("time_estimated_departure")) if details_fresh else 0
    eta = timestamp(flight.get("time_estimated_arrival")) if details_fresh else 0
    origin_wait = source_fresh and not actual_dep and at_origin(leg, flight)
    delayed = bool(history.get("known_delay") or sd and (actual_dep > sd or etd > sd or origin_wait and now > sd)
                   or sa and eta > sa)
    result = {"version": 1, "scheduled_departure_at": iso(sd), "scheduled_arrival_at": iso(sa),
              "duration_seconds": duration, "duration_source": "fr24" if provider_pair else "saved",
              "departure_at": iso(actual_dep or etd or sd),
              "departure_source": "actual" if actual_dep else "fr24" if etd else "scheduled",
              "arrival_at": None, "arrival_source": "unavailable", "reason": "unavailable",
              "known_delay": delayed, "details_updated_at": iso(details_updated),
              "details_fresh": bool(details_fresh), "evaluated_at": iso(now), "valid_until": None,
              "last_estimate": deepcopy(history.get("last_estimate")), "delay_seconds": None}

    def select(value, source, reason, deadline=0):
        result.update(arrival_at=iso(value), arrival_source=source, reason=reason,
                      valid_until=iso(deadline), delay_seconds=value - sa if value and sa else None)
        return result

    gate = timestamp(evidence.get("gate_arrival") or leg.get("final_arrival_at"))
    landed = timestamp(evidence.get("touchdown") or evidence.get("actual_arrival") or leg.get("finished_at"))
    if gate and gate <= now + CLOCK_SKEW_SECONDS:
        return select(gate, "actual_gate", "at_gate")
    if landed and landed <= now + CLOCK_SKEW_SECONDS:
        return select(landed, "actual_landing", "landed")
    if leg.get("completed") or evidence.get("manual_completion") or evidence.get("inferred_completion"):
        result["reason"] = "completed"
        return result
    status = str((flight.get("flight_status") or flight.get("status")) if details_fresh else history.get("flight_status") or leg.get("status") or "").lower()
    if status in {"cancelled", "canceled", "diverted"}:
        result["reason"] = "cancelled" if status == "canceled" else status
        return result
    if eta:
        if eta <= now:
            result["reason"] = "arrival_overdue"
            return result
        # A provider ETA may recover time; reject only contradictory endpoints.
        if eta > (actual_dep or etd or sd):
            return select(eta, "fr24", "estimated", min(eta, details_updated + FRESH_SECONDS,
                                                        source_updated + FRESH_SECONDS))
    anchor = actual_dep or etd
    if anchor and duration:
        projected = anchor + duration
        if not actual_dep and etd <= now:
            result["reason"] = "waiting_departure"
            return result
        if projected <= now:
            result["reason"] = "arrival_overdue"
            return result
        if source_fresh and (actual_dep or details_fresh):
            deadline = min(projected, source_updated + FRESH_SECONDS)
            if not actual_dep:
                deadline = min(deadline, details_updated + FRESH_SECONDS, etd)
            return select(projected, "calculated", "calculated", deadline)
    had_estimate = bool(history.get("last_estimate") or flight.get("time_estimated_arrival")
                        or flight.get("time_estimated_departure"))
    if delayed or had_estimate or actual_dep:
        result["reason"] = "stale" if not source_fresh or not details_fresh and not actual_dep else "delay_unavailable"
        return result
    if sa and sa <= now:
        # A booking can age out of the display without proving a landing.
        # Expired provider predictions and known delays returned above.
        result["reason"] = "schedule_elapsed"
        return result
    if sa:
        return select(sa, "scheduled", "scheduled", sa)
    return result


def remember_timing(leg, flight, now, history=None, *, source_updated=None, fetching=True):
    """Bounded persisted timing history; positions and clock ticks are not stored."""
    saved = deepcopy(history or {})
    timing = effective_timing(leg, flight, now, saved, source_updated=source_updated, fetching=fetching)
    if timing["details_fresh"]:
        updated = timestamp(flight.get("details_updated_at"))
        if updated >= timestamp(saved.get("details_updated_at")):
            saved["details"] = {key: flight.get(key) for key in TIMING_FIELDS}
            saved["details_updated_at"] = iso(updated)
            saved["flight_status"] = str(flight.get("flight_status") or flight.get("status") or "").lower()
    if timing["known_delay"]:
        saved["known_delay"] = True
    if timing["arrival_source"] in {"fr24", "calculated"}:
        estimate = {key: timing[key] for key in ("arrival_at", "arrival_source", "departure_at", "duration_seconds")}
        if any((saved.get("last_estimate") or {}).get(key) != value for key, value in estimate.items()):
            estimate["observed_at"] = iso(now)
            saved["last_estimate"] = estimate
    return saved
