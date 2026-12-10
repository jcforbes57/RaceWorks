<?php
declare(strict_types=1);

namespace RaceWorks\Core;

/**
 * Builds and reads forms from a list of field definitions.
 *
 * Most RaceWorks forms (tracks, cars, events, travel legs...) are "a list of
 * fields saved into one table row". Instead of hand-writing each form, a
 * resource lists its fields once (see src/Resources.php) and this class:
 *
 *   render() — draws the inputs, labels, help text and error messages
 *   parse()  — validates the POST and converts it for the database
 *              (miles → km, local time → UTC, "1:35.5" → 95500 ms)
 *   fromRow()— converts a database row back for editing
 *
 * Field definition keys:
 *   label       text shown above the input
 *   type        text | textarea | email | tel | url | int | decimal | date |
 *               datetime | select | checkbox | distance | tread | fuel |
 *               weight | density | volume | duration | hidden
 *   required    true to refuse empty values
 *   max         maximum length for text
 *   options     [value => label] for selects
 *   blank       label for the empty choice of a select (omit for none)
 *   help        small hint under the input
 *   after       raw HTML after the hint (a button next to the input)
 *   wide        true to span the full form width
 *   suggest     [string, ...] offered as you type (a datalist); any text is still accepted
 *   readonly    shown but not editable (inputs only, not selects); parse() leaves it out, so the stored value stands
 *   placeholder, step, decimals, tz (datetime fields: zone override)
 */
final class Form {
	public static function render(array $fields, array $values, array $errors = [], array $ctx = []): string {
		$html = '<div class="form-grid">';
		foreach ($fields as $name => $field) {
			$html .= self::field((string) $name, $field, $values[$name] ?? null, $errors[$name] ?? null, $ctx);
		}
		return $html . '</div>';
	}

	public static function field(string $name, array $f, mixed $value, ?string $error, array $ctx): string {
		$type = $f['type'] ?? 'text';
		$id = 'f_' . $name;
		$value = $value === null ? '' : (string) $value;

		if ($type === 'hidden') {
			return '<input type="hidden" name="' . e($name) . '" value="' . e($value) . '">';
		}

		$attrs = ' id="' . e($id) . '" name="' . e($name) . '"';
		if (!empty($f['required']) && $type !== 'checkbox') {
			$attrs .= ' required';
		}
		if (!empty($f['placeholder'])) {
			$attrs .= ' placeholder="' . e($f['placeholder']) . '"';
		}
		if (!empty($f['readonly'])) {
			// Shown, not sent back: parse() skips it, so the stored value stands.
			$attrs .= ' readonly';
		}
		if ($error !== null) {
			$attrs .= ' aria-invalid="true"';
		}
		$datalist = '';
		if (!empty($f['suggest'])) {
			$attrs .= ' list="' . e($id) . '_list"';
			$datalist = '<datalist id="' . e($id) . '_list">';
			foreach ($f['suggest'] as $option) {
				$datalist .= '<option value="' . e((string) $option) . '">';
			}
			$datalist .= '</datalist>';
		}

		$label = e($f['label'] ?? $name);
		$suffix = self::unitSuffix($type, $ctx, $f);
		if ($suffix !== '') {
			$label .= ' <span class="unit">' . e($suffix) . '</span>';
		}
		if (!empty($f['required'])) {
			$label .= ' <span class="req" title="Required">*</span>';
		}

		if ($type === 'upload') {
			return self::uploadField($name, $f, $value, $error, $label);
		}

		$input = match ($type) {
			'textarea' => '<textarea' . $attrs . ' rows="' . (int) ($f['rows'] ?? 4) . '"'
				. (isset($f['max']) ? ' maxlength="' . (int) $f['max'] . '"' : '') . '>' . e($value) . '</textarea>',
			'select' => self::select($attrs, $f, $value),
			'checkbox' => '<label class="check"><input type="checkbox" id="' . e($id) . '" name="' . e($name) . '" value="1"'
				. ($value !== '' && $value !== '0' ? ' checked' : '') . '> ' . e($f['check_label'] ?? 'Yes') . '</label>',
			default => '<input type="' . self::htmlType($type) . '"' . $attrs . ' value="' . e($value) . '"'
				. self::extraAttrs($type, $f) . '>',
		};

		$classes = 'field field-' . $type . (!empty($f['wide']) ? ' wide' : '') . ($error !== null ? ' has-error' : '');
		$html = '<div class="' . $classes . '">';
		$html .= '<label for="' . e($id) . '">' . $label . '</label>' . $input . $datalist;
		if (!empty($f['help'])) {
			$html .= '<div class="help">' . e($f['help']) . '</div>';
		}
		if (!empty($f['after'])) {
			$html .= $f['after'];
		}
		if ($error !== null) {
			$html .= '<div class="field-error">' . e($error) . '</div>';
		}
		return $html . '</div>';
	}

	/**
	 * Validate and convert submitted values. Returns [column => value] ready
	 * for the database; problems are written into $errors[field] = message.
	 */
	public static function parse(array $fields, array $input, array $ctx, array &$errors): array {
		$data = [];
		foreach ($fields as $name => $f) {
			$type = $f['type'] ?? 'text';
			if (!empty($f['readonly'])) {
				continue;
			}
			$raw = $input[$name] ?? null;
			$raw = is_string($raw) ? trim($raw) : $raw;
			$label = $f['label'] ?? $name;

			if ($type === 'checkbox') {
				$data[$name] = ($raw !== null && $raw !== '' && $raw !== '0') ? 1 : 0;
				continue;
			}
			if ($type === 'upload') {
				// A new file wins; "Remove" clears; otherwise keep what was there
				// (sent back in a hidden field). Files arrive in $_FILES, not $input.
				$file = $_FILES[$name . '__file'] ?? null;
				if (is_array($file) && ($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_NO_FILE) {
					$team = \RaceWorks\Core\Auth::team();
					$stored = $team ? \RaceWorks\Uploads::store(scope(), $team['id'], $file, $f['accept'] ?? 'image') : ['error' => 'Sign in to upload.'];
					if (isset($stored['error'])) {
						$errors[$name] = $stored['error'];
					} else {
						$data[$name] = $stored['url'];
					}
				} elseif (!empty($input[$name . '__remove'])) {
					$data[$name] = null;
				} elseif (is_string($raw) && $raw !== '' && !\RaceWorks\Uploads::isLocal($raw) && !preg_match('#^https?://#i', $raw)) {
					$errors[$name] = "{$label}: upload a file.";
				} else {
					$data[$name] = ($raw === '' ? null : $raw);
				}
				if (!empty($f['required']) && empty($data[$name]) && !isset($errors[$name])) {
					$errors[$name] = "{$label} is required.";
				}
				continue;
			}
			if ($raw === null || $raw === '') {
				if (!empty($f['required'])) {
					$errors[$name] = "{$label} is required.";
				}
				$data[$name] = $f['empty'] ?? null;
				continue;
			}
			if (!is_string($raw)) {
				$errors[$name] = "{$label} is not valid.";
				continue;
			}

			switch ($type) {
				case 'int':
					if (!preg_match('/^-?\d+$/', str_replace(',', '', $raw))) {
						$errors[$name] = "{$label} must be a whole number.";
						break;
					}
					$data[$name] = (int) str_replace(',', '', $raw);
					break;

				case 'decimal':
				case 'distance':
				case 'tread':
				case 'fuel':
				case 'weight':
				case 'density':
				case 'volume':
				case 'pressure':
				case 'temp':
					$number = str_replace(',', '', $raw);
					if (!is_numeric($number)) {
						$errors[$name] = "{$label} must be a number.";
						break;
					}
					$n = (float) $number;
					$data[$name] = match ($type) {
						'distance' => Units::toKm($n, self::distanceUnit($f, $ctx)),
						'tread' => Units::toMm($n, $ctx['tread_unit'] ?? 'mm'),
						'fuel' => Units::toLitres($n, $ctx['fuel_unit'] ?? 'L'),
						'weight' => Units::toKg($n, $ctx['weight_unit'] ?? 'kg'),
						'density' => Units::toDensity($n, $ctx['weight_unit'] ?? 'kg'),
						'volume' => Units::toLitres($n, self::volumeUnit($f, $ctx)),
						'pressure' => Units::toKpa($n, $ctx['pressure_unit'] ?? 'kPa'),
						'temp' => Units::toC($n, $ctx['temp_unit'] ?? 'C'),
						default => $n,
					};
					if (isset($f['min']) && $n < $f['min']) {
						$errors[$name] = "{$label} must be at least {$f['min']}.";
					}
					break;

				case 'duration':
					$ms = Time::parseDuration($raw);
					if ($ms === null) {
						$errors[$name] = "{$label} should look like 1:35.500 or 2:00:00.";
						break;
					}
					$data[$name] = $ms;
					break;

				case 'date':
					$d = \DateTimeImmutable::createFromFormat('!Y-m-d', $raw);
					if (!$d || $d->format('Y-m-d') !== $raw) {
						$errors[$name] = "{$label} must be a date.";
						break;
					}
					$data[$name] = $raw;
					break;

				case 'datetime':
					$utc = Time::toUtc($raw, $f['tz'] ?? $ctx['tz'] ?? 'UTC');
					if ($utc === null) {
						$errors[$name] = "{$label} must be a date and time.";
						break;
					}
					$data[$name] = $utc;
					break;

				case 'email':
					if (!filter_var($raw, FILTER_VALIDATE_EMAIL)) {
						$errors[$name] = "{$label} must be an email address.";
						break;
					}
					$data[$name] = strtolower($raw);
					break;

				case 'url':
					$url = self::webAddress($raw);
					if ($url === null) {
						$errors[$name] = "{$label} must be a web address.";
						break;
					}
					$data[$name] = $url;
					break;

				case 'select':
					// Only accept a value that was actually offered. For selects of
					// team records (people, cars) the options came from a
					// team-scoped query, so this also blocks another team's ids.
					if (!array_key_exists($raw, $f['options'] ?? [])) {
						$errors[$name] = "Choose a valid {$label}.";
						break;
					}
					$data[$name] = $raw;
					break;

				default:
					$data[$name] = $raw;
			}

			if (isset($f['max']) && is_string($data[$name] ?? null) && mb_strlen($data[$name]) > $f['max']) {
				$errors[$name] = "{$label} can be at most {$f['max']} characters.";
			}
		}
		return $data;
	}

	/** Database row → values for render() (units and time zones converted for display). */
	public static function fromRow(array $fields, array $row, array $ctx): array {
		$values = [];
		foreach ($fields as $name => $f) {
			// A virtual field (not a column) can carry its current value.
			$v = $row[$name] ?? ($f['value'] ?? null);
			$type = $f['type'] ?? 'text';
			if ($v === null) {
				$values[$name] = null;
				continue;
			}
			$decimals = $f['decimals'] ?? null;
			$values[$name] = match ($type) {
				'distance' => self::trim(Units::kmTo((float) $v, self::distanceUnit($f, $ctx)), $decimals ?? 3),
				'tread' => self::trim(Units::mmTo((float) $v, $ctx['tread_unit'] ?? 'mm'), $decimals ?? 3),
				'fuel' => self::trim(Units::litresTo((float) $v, $ctx['fuel_unit'] ?? 'L'), $decimals ?? 2),
				'weight' => self::trim(Units::kgTo((float) $v, $ctx['weight_unit'] ?? 'kg'), $decimals ?? 2),
				'density' => self::trim(Units::densityTo((float) $v, $ctx['weight_unit'] ?? 'kg'), $decimals ?? 3),
				'volume' => self::trim(Units::litresTo((float) $v, self::volumeUnit($f, $ctx)), $decimals ?? 2),
				'pressure' => self::trim(Units::kpaTo((float) $v, $ctx['pressure_unit'] ?? 'kPa'), $decimals ?? 2),
				'temp' => self::trim(Units::cTo((float) $v, $ctx['temp_unit'] ?? 'C'), $decimals ?? 1),
				'decimal' => self::trim((float) $v, $decimals ?? 4),
				'duration' => Time::duration((int) $v, (bool) ($f['hours'] ?? false)),
				'datetime' => Time::inputValue((string) $v, $f['tz'] ?? $ctx['tz'] ?? 'UTC'),
				default => (string) $v,
			};
		}
		return $values;
	}

	/** 2.27900 → "2.279" */
	/**
	 * An upload: the current image (or file name), a file picker, and
	 * "Remove". The current value rides along in a hidden field, so saving
	 * without picking a file keeps it. A link to another site still shows,
	 * with a nudge to upload a copy (links elsewhere break).
	 */
	private static function uploadField(string $name, array $f, string $value, ?string $error, string $label): string {
		$id = 'f_' . $name;
		$pdf = str_contains($f['accept'] ?? 'image', 'pdf');
		$html = '<div class="field field-upload' . (!empty($f['wide']) ? ' wide' : '') . ($error !== null ? ' has-error' : '') . '">';
		$html .= '<label for="' . e($id) . '">' . $label . '</label>';
		$html .= '<input type="hidden" name="' . e($name) . '" value="' . e($value) . '">';
		if ($value !== '') {
			$src = media_url($value);
			$isPdf = str_ends_with(strtolower(\RaceWorks\Uploads::name($value) ?? $value), '.pdf');
			$html .= '<div class="upload-current">'
				. ($isPdf
					? '<a href="' . e($src) . '" target="_blank" rel="noopener">' . e(\RaceWorks\Uploads::name($value) ?? 'Current file') . '</a>'
					: '<a href="' . e($src) . '" target="_blank" rel="noopener"><img src="' . e($src) . '" alt=""></a>')
				. '<label class="check"><input type="checkbox" name="' . e($name) . '__remove" value="1"> Remove</label></div>';
			if (!\RaceWorks\Uploads::isLocal($value)) {
				$html .= '<div class="help warn-text">Linked from another site, so it can break. Upload a copy to keep it.</div>';
			}
		}
		$html .= '<input type="file" id="' . e($id) . '" name="' . e($name) . '__file" accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml' . ($pdf ? ',application/pdf' : '') . '"'
			. ($error !== null ? ' aria-invalid="true"' : '') . '>';
		$html .= '<div class="help">' . e(($f['help'] ?? '') . (($f['help'] ?? '') !== '' ? ' ' : '') . ($pdf ? 'PNG, JPEG, GIF, WebP, SVG or PDF' : 'PNG, JPEG, GIF, WebP or SVG') . ', up to ' . (\RaceWorks\Uploads::MAX_BYTES / 1048576) . ' MB.') . '</div>';
		if ($error !== null) {
			$html .= '<div class="field-error">' . e($error) . '</div>';
		}
		return $html . '</div>';
	}

	/** Does this set of fields need a multipart form (an upload)? */
	public static function hasUpload(array $fields): bool {
		foreach ($fields as $f) {
			if (($f['type'] ?? '') === 'upload') {
				return true;
			}
		}
		return false;
	}

	/**
	 * A distance field's unit: its own ('distance_unit' => 'km', e.g. a car
	 * whose odometer reads km) or the team's. Typing, showing and the label
	 * all use this one answer, so they can't disagree.
	 */
	private static function distanceUnit(array $f, array $ctx): string {
		$u = $f['distance_unit'] ?? null;
		return in_array($u, ['km', 'mi'], true) ? $u : ($ctx['distance_unit'] ?? 'km');
	}

	private static function trim(?float $n, int $decimals): string {
		if ($n === null) {
			return '';
		}
		$s = number_format($n, $decimals, '.', '');
		return str_contains($s, '.') ? rtrim(rtrim($s, '0'), '.') : $s;
	}

	private static function select(string $attrs, array $f, string $value): string {
		$html = '<select' . $attrs . '>';
		if (array_key_exists('blank', $f)) {
			$html .= '<option value="">' . e($f['blank']) . '</option>';
		}
		foreach ($f['options'] ?? [] as $key => $label) {
			$html .= '<option value="' . e($key) . '"' . ((string) $key === $value ? ' selected' : '') . '>' . e($label) . '</option>';
		}
		return $html . '</select>';
	}

	private static function htmlType(string $type): string {
		return match ($type) {
			'email' => 'email',
			'tel' => 'tel',
			'url' => 'url',
			'date' => 'date',
			'datetime' => 'datetime-local',
			'int', 'decimal', 'distance', 'tread', 'fuel', 'weight', 'density', 'volume', 'pressure', 'temp' => 'text',
			default => 'text',
		};
	}

	/**
	 * Numbers use type="text" with inputmode="decimal": phones show a number
	 * pad, but people can still type "1,234.5" or a leading minus without the
	 * browser rejecting it.
	 */
	private static function extraAttrs(string $type, array $f): string {
		$attrs = '';
		if (in_array($type, ['int', 'decimal', 'distance', 'tread', 'fuel', 'weight', 'density', 'volume', 'pressure', 'temp'], true)) {
			$attrs .= ' inputmode="' . ($type === 'int' ? 'numeric' : 'decimal') . '" autocomplete="off"';
		}
		if ($type === 'duration') {
			$attrs .= ' inputmode="decimal" autocomplete="off" placeholder="' . e($f['placeholder'] ?? '1:35.500') . '"';
		}
		if (isset($f['max']) && !in_array($type, ['int', 'decimal'], true)) {
			$attrs .= ' maxlength="' . (int) $f['max'] . '"';
		}
		return $attrs;
	}

	private static function unitSuffix(string $type, array $ctx, array $f): string {
		return match ($type) {
			'distance' => '(' . self::distanceUnit($f, $ctx) . ')',
			'tread' => '(' . Units::treadLabel($ctx['tread_unit'] ?? 'mm') . ')',
			'fuel' => '(' . ($ctx['fuel_unit'] ?? 'L') . ')',
			'weight' => '(' . ($ctx['weight_unit'] ?? 'kg') . ')',
			'pressure' => '(' . ($ctx['pressure_unit'] ?? 'kPa') . ')',
			'temp' => '(°' . ($ctx['temp_unit'] ?? 'C') . ')',
			'density' => '(' . Units::densityLabel($ctx['weight_unit'] ?? 'kg') . ')',
			'volume' => '(' . self::volumeUnit($f, $ctx) . ')',
			default => isset($f['unit']) ? '(' . $f['unit'] . ')' : '',
		};
	}

	/** Display unit for a 'volume' field: the field's own, else gallons with lb / litres with kg. */
	private static function volumeUnit(array $f, array $ctx): string {
		return $f['volume'] ?? Units::jugVolumeUnit($ctx['weight_unit'] ?? 'kg');
	}

	/**
	 * A web address as typed, or as rw.js sends it (it strips https:// from
	 * form fields before submitting, for the host's firewall): https:// put
	 * back when there is no scheme, then checked. Null when it isn't one.
	 */
	public static function webAddress(string $raw): ?string {
		$raw = trim($raw);
		if (!preg_match('#^https?://#i', $raw)) {
			$raw = 'https://' . $raw;
		}
		return filter_var($raw, FILTER_VALIDATE_URL) ? $raw : null;
	}
}
