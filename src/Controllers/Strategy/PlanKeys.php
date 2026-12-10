<?php
declare(strict_types=1);

namespace RaceWorks\Controllers\Strategy;

/** The plan columns the browser's engine reads. */
final class PlanKeys {
	/** The plan's own columns the browser's engine reads (planPayload, PaceHistory). */
	public const ALL = ['id', 'name', 'mode', 'race_start_at', 'race_length_ms', 'track_length_km', 'tank_capacity_l', 'reserve_l', 'start_fuel_l',
		'fuel_per_lap_l', 'fuel_per_lap_caution_l', 'fuel_per_lap_pace_l', 'fuel_per_lap_save_l', 'target_lap_ms', 'full_fill_seconds',
		'jug_fill_l', 'required_stops', 'min_stop_ms', 'pit_lane_ms', 'min_drive_ms', 'max_stint_ms', 'max_drive_ms', 'drive_warn_ms', 'stint_rule_text', 'session_id',
		'fuel_warn_l', 'fuel_danger_l', 'laps_warn', 'laps_danger', 'caution_lap_factor', 'caution_fuel_factor', 'caution_laps',
		'tire_base_tire_c', 'tire_base_track_c', 'cold_min_front_kpa', 'cold_min_rear_kpa', 'hot_min_kpa',
		'transit_fuel_l', 'intended_laps', 'pumpout_l', 'dash_start_l', 'dash_end_l',
		'summary_best_ms', 'summary_avg_green_ms', 'summary_fuel_per_lap_l', 'summary_fuel_laps', 'summary_rev', 'timing_fill', 'retired_lap', 'retired_at'];
}
