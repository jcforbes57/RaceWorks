<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Crypto;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Units;

/**
 * CSV import for the team spreadsheets: tracks, crew/people and cars.
 *
 * In Google Sheets: File → Download → Comma-separated values (.csv), one
 * tab at a time. Columns are matched by heading, so order doesn't matter and
 * the headings in your sheets ("Track Name", "G.Maps Dist. BFR", "Alergies",
 * "Coffee Drinker?", "AAdvantage #"...) work as they are.
 *
 * Two steps: upload → preview (nothing saved) → import. Rows whose name
 * already exists are skipped, so importing the same file twice is harmless.
 */
final class ImportController {
	private const MAX_BYTES = 2_000_000;

	/** Accepted headings per field, compared after lowercasing and removing everything but letters and digits. */
	private const COLUMNS = [
		'tracks' => [
			'name' => ['trackname', 'track', 'name'],
			'short_name' => ['shortname', 'abbreviation', 'code'],
			'address' => ['address', 'streetaddress'],
			'city' => ['city', 'town'],
			'state' => ['state', 'region', 'province'],
			'postal_code' => ['zip', 'zipcode', 'postalcode', 'postcode'],
			'length' => ['lengthmiles', 'lengthmi', 'length', 'lengthkm', 'tracklength'],
			'distance' => ['gmapsdistbfr', 'gmapsdist', 'distancefromshop', 'distance', 'dist', 'milesfromshop'],
			'logo_url' => ['logo', 'logourl'],
			'map_url' => ['trackmap', 'map', 'mapurl'],
			'website_url' => ['website', 'url', 'web'],
		],
		'people' => [
			'name' => ['name', 'fullname'],
			'first_name' => ['firstname', 'first'],
			'last_name' => ['lastname', 'last', 'surname'],
			'phone' => ['phone', 'phonenumber', 'cell', 'mobile'],
			'email' => ['email', 'emailaddress'],
			'primary_role' => ['primaryrole', 'role', 'position'],
			'secondary_role' => ['secondaryrole'],
			'fav_snacks' => ['fav3snacks', 'favsnacks', 'snacks', 'favoritesnacks'],
			'fav_drinks' => ['fav3drinks', 'favdrinks', 'drinks', 'favoritedrinks'],
			'allergies' => ['alergies', 'allergies'],
			'dietary' => ['dietaryrestrictions', 'dietary', 'diet'],
			'coffee' => ['coffeedrinker', 'coffee'],
			'fav_driver' => ['favdriver', 'favoritedriver'],
			'roommate' => ['hotelroommate', 'roommate'],
			'shirt_size' => ['shirtsize', 'shirt', 'size'],
			'known_traveler' => ['tsa', 'tsanumber', 'ktn', 'knowntraveler', 'knowntravelernumber'],
			'loyalty:American AAdvantage' => ['aadvantage', 'americanairlines', 'aa'],
			'loyalty:Delta SkyMiles' => ['delta', 'skymiles', 'deltaskymiles'],
			'loyalty:United MileagePlus' => ['united', 'mileageplus'],
			'loyalty:Southwest Rapid Rewards' => ['southwest', 'rapidrewards'],
			'loyalty:Hilton Honors' => ['hhonors', 'hiltonhonors', 'hilton'],
			'loyalty:Marriott Bonvoy' => ['bonvoy', 'marriott', 'marriottbonvoy'],
			'loyalty:IHG One Rewards' => ['ihg'],
			'loyalty:National Emerald Club' => ['emeraldclub', 'emerald', 'national'],
			'loyalty:Hertz Gold Plus' => ['hertz', 'goldplus'],
		],
		'assets' => [
			'nickname' => ['carnickname', 'nickname', 'name', 'car'],
			'year' => ['year'],
			'make' => ['make'],
			'model' => ['model'],
			'default_number' => ['number', 'racenumber', 'carnumber'],
			'color' => ['color', 'colour'],
			'vin' => ['vinserial', 'vin', 'serial', 'chassis'],
			'owner' => ['owner'],
			'mechanic' => ['preferredmech', 'preferredmechanic', 'mechanic'],
			'engineer' => ['preferredengineer', 'engineer'],
			'fuel_type' => ['fueltype', 'fuel'],
		],
	];

	private const LABELS = ['tracks' => 'Tracks', 'people' => 'Crew / people', 'assets' => 'Cars'];

	/** Rough US state → time zone, so imported tracks start in the right zone. Edit any that are off. */
	private const STATE_ZONES = [
		'CT' => 'America/New_York', 'DE' => 'America/New_York', 'FL' => 'America/New_York', 'GA' => 'America/New_York',
		'ME' => 'America/New_York', 'MD' => 'America/New_York', 'MA' => 'America/New_York', 'MI' => 'America/New_York',
		'NH' => 'America/New_York', 'NJ' => 'America/New_York', 'NY' => 'America/New_York', 'NC' => 'America/New_York',
		'OH' => 'America/New_York', 'PA' => 'America/New_York', 'RI' => 'America/New_York', 'SC' => 'America/New_York',
		'VT' => 'America/New_York', 'VA' => 'America/New_York', 'WV' => 'America/New_York', 'IN' => 'America/New_York',
		'KY' => 'America/New_York', 'AL' => 'America/Chicago', 'AR' => 'America/Chicago', 'IL' => 'America/Chicago',
		'IA' => 'America/Chicago', 'KS' => 'America/Chicago', 'LA' => 'America/Chicago', 'MN' => 'America/Chicago',
		'MS' => 'America/Chicago', 'MO' => 'America/Chicago', 'NE' => 'America/Chicago', 'ND' => 'America/Chicago',
		'OK' => 'America/Chicago', 'SD' => 'America/Chicago', 'TN' => 'America/Chicago', 'TX' => 'America/Chicago',
		'WI' => 'America/Chicago', 'AZ' => 'America/Phoenix', 'CO' => 'America/Denver', 'ID' => 'America/Denver',
		'MT' => 'America/Denver', 'NM' => 'America/Denver', 'UT' => 'America/Denver', 'WY' => 'America/Denver',
		'CA' => 'America/Los_Angeles', 'NV' => 'America/Los_Angeles', 'OR' => 'America/Los_Angeles', 'WA' => 'America/Los_Angeles',
	];

	public function index(Request $request): string {
		return view('import/index', [
			'title' => 'Import',
			'labels' => self::LABELS,
			'columns' => self::COLUMNS,
			'type' => $request->query('type', 'tracks'),
		]);
	}

	public function preview(Request $request): Response|string {
		$type = $this->type($request);
		$text = $this->csvText($request);
		if ($text === null) {
			flash('Choose a CSV file or paste the CSV text (2 MB at most).', 'error');
			return redirect('/import?type=' . $type);
		}
		[$headers, $rows] = self::parseCsv($text);
		$map = self::mapHeaders($type, $headers);
		if (!$map) {
			flash('None of the column headings were recognised. The first row must be the headings.', 'error');
			return redirect('/import?type=' . $type);
		}
		$plan = $this->plan($type, $rows, $map);
		return view('import/preview', [
			'title' => 'Import preview',
			'type' => $type,
			'label' => self::LABELS[$type],
			'headers' => $headers,
			'map' => $map,
			'plan' => $plan,
			'payload' => base64_encode($text),
			'privateSkipped' => $type === 'people' && !can('people.private'),
		]);
	}

	public function run(Request $request): Response {
		$type = $this->type($request);
		$text = base64_decode((string) $request->post('payload', ''), true);
		if ($text === false || $text === '' || strlen($text) > self::MAX_BYTES) {
			flash('The import data was lost. Upload the file again.', 'error');
			return redirect('/import?type=' . $type);
		}
		[$headers, $rows] = self::parseCsv($text);
		$map = self::mapHeaders($type, $headers);
		$plan = $this->plan($type, $rows, $map);
		$created = scope()->transaction(fn () => match ($type) {
			'tracks' => $this->importTracks($plan),
			'people' => $this->importPeople($plan),
			'assets' => $this->importAssets($plan),
		});
		$skipped = count(array_filter($plan, fn ($p) => $p['status'] !== 'new'));
		flash("Imported {$created} " . strtolower(self::LABELS[$type]) . ($skipped ? ", skipped {$skipped}." : '.'));
		return redirect(['tracks' => '/tracks', 'people' => '/people', 'assets' => '/garage'][$type]);
	}

	// ── Parsing ───────────────────────────────────────────────────────────────

	/** @return array{0: string[], 1: array<int, string[]>} headings and data rows (blank rows dropped) */
	public static function parseCsv(string $text): array {
		$text = preg_replace('/^\xEF\xBB\xBF/', '', $text);   // Excel's byte-order mark
		$stream = fopen('php://temp', 'r+');
		fwrite($stream, $text);
		rewind($stream);
		$headers = null;
		$rows = [];
		while (($row = fgetcsv($stream, 0, ',', '"', '')) !== false) {
			$row = array_map(fn ($v) => trim((string) $v), $row);
			if (count(array_filter($row, fn ($v) => $v !== '')) === 0) {
				continue;
			}
			if ($headers === null) {
				$headers = $row;
				continue;
			}
			$rows[] = $row;
		}
		fclose($stream);
		return [$headers ?? [], $rows];
	}

	/** @return array<int, string> column index => field */
	public static function mapHeaders(string $type, array $headers): array {
		$map = [];
		$taken = [];
		foreach ($headers as $i => $heading) {
			$key = preg_replace('/[^a-z0-9]/', '', strtolower($heading));
			foreach (self::COLUMNS[$type] as $field => $aliases) {
				if (!isset($taken[$field]) && in_array($key, $aliases, true)) {
					$map[$i] = $field;
					$taken[$field] = true;
					if ($field === 'length' && str_contains($key, 'km')) {
						$map[$i] = 'length_km';
					}
					break;
				}
			}
		}
		return $map;
	}

	/** Turn CSV rows into records, marking each new / duplicate / invalid. */
	private function plan(string $type, array $rows, array $map): array {
		$existing = match ($type) {
			// A sheet may say "CMP" for a track saved as "Carolina Motorsports Park" (short name CMP).
			'tracks' => array_map('mb_strtolower', array_filter(array_merge(
				// Shared tracks count as already there: importing a sheet doesn't duplicate the master list.
				scope()->column('SELECT t.name FROM tracks t WHERE ' . \RaceWorks\Tracks::visible()),
				scope()->column('SELECT t.short_name FROM tracks t WHERE ' . \RaceWorks\Tracks::visible() . ' AND t.short_name IS NOT NULL'),
			))),
			'people' => array_map(fn ($p) => mb_strtolower(person_name($p)), scope()->all('SELECT first_name, last_name FROM people WHERE team_id = :team_id')),
			'assets' => array_map('mb_strtolower', scope()->column('SELECT nickname FROM assets WHERE team_id = :team_id')),
		};
		$seen = [];
		$plan = [];
		foreach ($rows as $row) {
			$values = [];
			foreach ($map as $i => $field) {
				$values[$field] = $row[$i] ?? '';
			}
			if ($type === 'people') {
				[$first, $last] = self::splitName($values);
				$values['first_name'] = $first;
				$values['last_name'] = $last;
				$label = trim($first . ' ' . $last);
			} else {
				$label = $values[$type === 'tracks' ? 'name' : 'nickname'] ?? '';
			}
			$key = mb_strtolower($label);
			$status = match (true) {
				$label === '' => 'invalid',
				in_array($key, $existing, true) => 'exists',
				isset($seen[$key]) => 'repeat',
				default => 'new',
			};
			$seen[$key] = true;
			$plan[] = ['label' => $label, 'values' => $values, 'status' => $status];
		}
		return $plan;
	}

	/** "Cody Forbes", "Eldred, Cody", or separate first/last columns. */
	private static function splitName(array $values): array {
		if (($values['first_name'] ?? '') !== '') {
			return [$values['first_name'], $values['last_name'] ?? ''];
		}
		$name = trim(preg_replace('/\s+/', ' ', $values['name'] ?? ''));
		if (str_contains($name, ',')) {
			[$last, $first] = array_map('trim', explode(',', $name, 2));
			return [$first, $last];
		}
		$parts = explode(' ', $name, 2);
		return [$parts[0] ?? '', $parts[1] ?? ''];
	}

	// ── Importing ─────────────────────────────────────────────────────────────

	private function importTracks(array $plan): int {
		$unit = distance_unit();
		$count = 0;
		foreach ($plan as $p) {
			if ($p['status'] !== 'new') {
				continue;
			}
			$v = $p['values'];
			$state = strtoupper(trim($v['state'] ?? ''));
			$distance = self::number($v['distance'] ?? null);
			$id = scope()->insert('tracks', [
				'name' => mb_substr($p['label'], 0, 120),
				'short_name' => self::text($v['short_name'] ?? null, 20) ?? (mb_strlen($p['label']) <= 20 ? $p['label'] : null),
				'address' => self::text($v['address'] ?? null, 255),
				'city' => self::text($v['city'] ?? null, 80),
				'state' => self::text($v['state'] ?? null, 40),
				'postal_code' => self::text($v['postal_code'] ?? null, 20),
				'timezone' => self::STATE_ZONES[$state] ?? tz(),
				'distance_from_base_km' => $distance !== null ? Units::toKm($distance, $unit) : null,
				'logo_url' => self::url($v['logo_url'] ?? null),
				'map_url' => self::url($v['map_url'] ?? null),
				'website_url' => self::url($v['website_url'] ?? null),
			]);
			$length = self::number($v['length'] ?? $v['length_km'] ?? null);
			if ($length !== null && $length > 0) {
				// "Length (Miles)" is miles whatever the team's unit; a "km" heading is km.
				$km = isset($v['length_km']) ? $length : Units::toKm($length, 'mi');
				scope()->insert('track_layouts', ['track_id' => $id, 'name' => 'Full course', 'length_km' => $km, 'is_default' => 1]);
			}
			$count++;
		}
		return $count;
	}

	private function importPeople(array $plan): int {
		$private = can('people.private');
		$ids = [];
		$count = 0;
		foreach ($plan as $p) {
			if ($p['status'] !== 'new') {
				continue;
			}
			$v = $p['values'];
			$roles = strtolower(($v['primary_role'] ?? '') . ' ' . ($v['secondary_role'] ?? ''));
			$coffee = strtolower(trim($v['coffee'] ?? ''));
			$id = scope()->insert('people', [
				'first_name' => mb_substr($v['first_name'], 0, 80),
				'last_name' => self::text($v['last_name'] ?? null, 80),
				'email' => filter_var($v['email'] ?? '', FILTER_VALIDATE_EMAIL) ? strtolower($v['email']) : null,
				'phone' => self::text($v['phone'] ?? null, 40),
				'primary_role' => self::text($v['primary_role'] ?? null, 80),
				'secondary_role' => self::text($v['secondary_role'] ?? null, 80),
				'is_crew' => 1,
				'is_driver' => str_contains($roles, 'driver') ? 1 : 0,
				'fav_snacks' => self::text(rtrim($v['fav_snacks'] ?? '', ', '), 255),
				'fav_drinks' => self::text(rtrim($v['fav_drinks'] ?? '', ', '), 255),
				'coffee' => in_array($coffee, ['yes', 'y', 'true', '1'], true) ? 'yes' : (in_array($coffee, ['no', 'n', 'false', '0'], true) ? 'no' : null),
				'shirt_size' => self::text($v['shirt_size'] ?? null, 10),
			]);
			$ids[mb_strtolower($p['label'])] = $id;
			$ids['first:' . mb_strtolower($v['first_name'])] ??= $id;

			if ($private) {
				$data = array_filter([
					'allergies' => self::text($v['allergies'] ?? null, 255),
					'dietary' => self::text($v['dietary'] ?? null, 255),
					'known_traveler_enc' => ($v['known_traveler'] ?? '') !== '' ? Crypto::encrypt(mb_substr($v['known_traveler'], 0, 40)) : null,
				], fn ($x) => $x !== null);
				if ($data) {
					scope()->insert('person_private', $data + ['person_id' => $id]);
				}
				foreach ($v as $field => $value) {
					if (str_starts_with($field, 'loyalty:') && trim($value) !== '') {
						scope()->insert('person_loyalty', [
							'person_id' => $id,
							'program' => substr($field, 8),
							'number_enc' => Crypto::encrypt(mb_substr(trim($value), 0, 60)),
						]);
					}
				}
			}
			$count++;
		}

		// Second pass: "Fav Driver" and "Hotel Roommate" name other people,
		// who may appear later in the file.
		foreach ($plan as $p) {
			$id = $ids[mb_strtolower($p['label'])] ?? null;
			if ($p['status'] !== 'new' || $id === null) {
				continue;
			}
			$links = [];
			foreach (['fav_driver' => 'fav_driver_id', 'roommate' => 'roommate_id'] as $field => $column) {
				$name = mb_strtolower(trim($p['values'][$field] ?? ''));
				if ($name === '') {
					continue;
				}
				$target = $ids[$name] ?? $ids['first:' . $name] ?? $this->findPerson($name);
				if ($target !== null && $target !== $id) {
					$links[$column] = $target;
				}
			}
			if ($links) {
				scope()->update('people', $id, $links);
			}
		}
		return $count;
	}

	private function importAssets(array $plan): int {
		$count = 0;
		foreach ($plan as $p) {
			if ($p['status'] !== 'new') {
				continue;
			}
			$v = $p['values'];
			$owner = trim($v['owner'] ?? '');
			$ownerId = $owner !== '' ? $this->findPerson(mb_strtolower($owner)) : null;
			$year = self::number($v['year'] ?? null);
			scope()->insert('assets', [
				'kind' => 'car',
				'nickname' => mb_substr($p['label'], 0, 60),
				'year' => $year !== null && $year > 1900 && $year < 2100 ? (int) $year : null,
				'make' => self::text($v['make'] ?? null, 60),
				'model' => self::text($v['model'] ?? null, 80),
				'default_number' => self::text($v['default_number'] ?? null, 10),
				'color' => self::text($v['color'] ?? null, 40),
				'vin' => self::text($v['vin'] ?? null, 40),
				'fuel_type' => self::text($v['fuel_type'] ?? null, 40),
				'owner_person_id' => $ownerId,
				'owner_text' => $ownerId === null ? self::text($owner, 120) : null,
				'preferred_mechanic_id' => ($v['mechanic'] ?? '') !== '' ? $this->findPerson(mb_strtolower($v['mechanic'])) : null,
				'preferred_engineer_id' => ($v['engineer'] ?? '') !== '' ? $this->findPerson(mb_strtolower($v['engineer'])) : null,
				'base_km' => 0,
			]);
			$count++;
		}
		return $count;
	}

	/** Match "Cody Forbes" or just "Cody" to a person on this team. */
	private function findPerson(string $name): ?string {
		foreach (scope()->all('SELECT id, first_name, last_name, nickname FROM people WHERE team_id = :team_id') as $p) {
			if (mb_strtolower(person_name($p)) === $name || mb_strtolower((string) $p['first_name']) === $name || mb_strtolower((string) $p['nickname']) === $name) {
				return $p['id'];
			}
		}
		return null;
	}

	// ── Small helpers ─────────────────────────────────────────────────────────

	private function type(Request $request): string {
		$type = (string) $request->input('type', 'tracks');
		return isset(self::COLUMNS[$type]) ? $type : 'tracks';
	}

	private function csvText(Request $request): ?string {
		$file = $request->file('csv');
		if ($file !== null) {
			if (($file['error'] ?? 1) !== UPLOAD_ERR_OK || $file['size'] > self::MAX_BYTES) {
				return null;
			}
			$text = (string) file_get_contents($file['tmp_name']);
		} else {
			$text = (string) $request->post('csv_text', '');
		}
		$text = trim($text);
		if ($text === '' || strlen($text) > self::MAX_BYTES) {
			return null;
		}
		// Excel sometimes saves CSV as Windows-1252; make it UTF-8.
		if (!mb_check_encoding($text, 'UTF-8')) {
			$text = mb_convert_encoding($text, 'UTF-8', 'Windows-1252');
		}
		return $text;
	}

	private static function text(?string $value, int $max): ?string {
		$value = trim((string) $value);
		return $value === '' ? null : mb_substr($value, 0, $max);
	}

	private static function number(?string $value): ?float {
		$value = str_replace([',', ' '], '', trim((string) $value));
		return is_numeric($value) ? (float) $value : null;
	}

	private static function url(?string $value): ?string {
		$value = trim((string) $value);
		if ($value === '') {
			return null;
		}
		if (!preg_match('#^https?://#i', $value)) {
			$value = 'https://' . $value;
		}
		return filter_var($value, FILTER_VALIDATE_URL) && strlen($value) <= 255 ? $value : null;
	}
}
