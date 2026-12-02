<?php
declare(strict_types=1);

namespace RaceWorks;

/**
 * Checklist templates are plain text, like setup sheet templates, so a crew
 * chief can edit them without touching the database:
 *
 *     ## Between sessions
 *     Clean inside and out
 *     Pump out fuel | link: pumpout
 *     Record pad thickness | input: mm | fields: FA 1, FA 2, FA 3, FA 4, RA 1, RA 2, RA 3, RA 4 | link: pads | note: Across each axle left to right: LF outer, LF inner, RF inner, RF outer
 *     Wheels torqued | note: 140 Nm
 *     Setup changes before next session | text
 *     Tires coming off | choice: Save, Discard
 *
 *   "## Name"            starts a section; "#" alone is a comment
 *   "Label"              an item checked OK / NOT OK / N/A
 *   "| note: …"          a reminder shown under the label
 *   "| input: unit"      one number (with "| fields: a, b, …", one per name)
 *   "| text"             a free-text box
 *   "| choice: a, b"     pick one
 *   "| link: …"          a number or choice that also updates a run sheet:
 *       pumpout          fuel pumped out → the previous session's fuel plan
 *       fuel_next        fuel in for the next session → its fuel installed
 *       tires_next       tire set for the next session → its starting tires
 *       pressures_next   cold pressures for the next session → its actual start
 *       pitlane          tire set (and pressures) taken to pit lane: recorded only
 *       pads             8 pad thicknesses → wear readings on the car's pads in the garage
 *       odometer         the car's odometer (in its own unit) → an odometer reading
 *
 * Each line becomes a checklist item; its options are kept as JSON (spec).
 */
final class Checklist {
	public const LINKS = ['pumpout', 'fuel_next', 'tires_next', 'pressures_next', 'pitlane', 'pads', 'odometer'];

	/** @return list<array{section: ?string, label: string, spec: array}> */
	public static function parse(string $definition): array {
		$items = [];
		$section = null;
		foreach (preg_split('/\R/', $definition) as $line) {
			$line = trim($line);
			if ($line === '' || ($line[0] === '#' && !str_starts_with($line, '##'))) {
				continue;
			}
			if (str_starts_with($line, '##')) {
				$section = trim(substr($line, 2)) ?: null;
				continue;
			}
			$parts = array_map('trim', explode('|', $line));
			$label = mb_substr(array_shift($parts), 0, 255);
			if ($label === '') {
				continue;
			}
			$spec = [];
			foreach ($parts as $part) {
				if ($part === '') {
					continue;
				}
				[$key, $value] = array_pad(array_map('trim', explode(':', $part, 2)), 2, '');
				$key = strtolower($key);
				switch ($key) {
					case 'note':
						$spec['note'] = mb_substr($value, 0, 255);
						break;
					case 'input':
						$spec['input'] = mb_substr($value, 0, 20);
						break;
					case 'fields':
						$spec['fields'] = array_values(array_filter(array_map(fn ($f) => mb_substr(trim($f), 0, 30), explode(',', $value))));
						break;
					case 'text':
						$spec['text'] = true;
						break;
					case 'choice':
						$spec['choice'] = array_values(array_filter(array_map('trim', explode(',', $value))));
						break;
					case 'link':
						if (in_array(strtolower($value), self::LINKS, true)) {
							$spec['link'] = strtolower($value);
						}
						break;
				}
			}
			$items[] = ['section' => $section ? mb_substr($section, 0, 120) : null, 'label' => $label, 'spec' => $spec];
		}
		return $items;
	}

	/** The GMG IMPC 718RS work list, made digital. */
	public const WORK_LIST_718 = <<<'TXT'
# Between-session work list (GMG IMPC 718RS). Edit freely; see the help below the box.
## After the session
Odometer on dash | link: odometer
Fuel used on dash | input: L
Pump out fuel | link: pumpout | note: Actual litres or weight pumped out; goes to the session's fuel plan
Clean inside and out
Clean intakes and side scoops
Visual check of engine compartment fans
Brake inspection
Record pad thickness | input: mm | fields: FA 1, FA 2, FA 3, FA 4, RA 1, RA 2, RA 3, RA 4 | link: pads | note: Across each axle left to right: LF outer, LF inner, RF inner, RF outer
Suspension inspection
Drive line inspection
Tires coming off | choice: Save, Discard
## Before the next session
Setup changes before next session | text
Driver / interior adjustments
Fuel in for next session | link: fuel_next
Low fuel alarm set | input: L
Fuel used reset
Wheels torqued | note: 140 Nm
Drink bottle / cool suit
Tires for next session | link: tires_next
Tire pressures for next session | link: pressures_next
Set to pit lane | link: pitlane
## Other
Other work | text
TXT;

	/** Pre-running checklist (Porsche, from the COTA run sheet workbook). */
	public const PRE_RUNNING = <<<'TXT'
## Calibration
Steering angle sensor
Accelerator pedal position
Throttle calibrations
Clutch paddle calibrations
Pit speed set to series / track regulations
Gearbox potentiometer | note: Check in all gears, including neutral
Camshaft calibrations
Damper travel sensors
Headlamp adjustments
## Before engine start
Dash display: switch through all pages
Dash display: dimmer
Dash pages adjusted as needed
ABS adjustment visible on display
TC adjustment visible on display
Drink system
Daytime running lights
Indicator lights
Hazard lights
Rain light
Wiper motor
Pit speed shows on dash and LEDs
Gearbox emergency display on dash
MAP adjustment visible on display
Fire extinguisher system checked and armed
Brake balance on dash display
Clutch pedal and pressure
Clutch bleed
Accelerator pedal position and voltage on display
Throttle follows accelerator pedal
Yaw rate / accelerometer sensor
Steering angle sensor on display, proper voltage
Suspension potentiometers zeroed on display
Battery | input: V | note: Over 12.2 V and state of charge over 70%
## Engine running
Power steering fluid level
High beam and flasher
Brake lights
Wheel speeds read zero
Gearbox potentiometer in all gears
Gearbox oil temperature after warm-up
Power steering fluid temperature
Intake manifold pressure and temperature
Water temperature in range
Oil temperature in range
Oil pressure in range
Fuel pressure in range
Spare fuel pump tested (if fitted)
Fuel rail pressure in range
Battery voltage in range while running
Fuel reset
VBOX has an SD card and works
Qualifying mode reset for the track
Reference lap time reset
Lap count and outing count reset as needed
Fuel level correct
Wheels torqued
TXT;
}
