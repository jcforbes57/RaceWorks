<?php
declare(strict_types=1);

namespace RaceWorks;

/**
 * Per-lap logger exports (WinDarab / MoTeC / AiM "lap statistics" CSV): one
 * row per lap, one column per channel, like the ChartData tab of the run
 * sheet workbook.
 *
 * The lap column is the first whose header mentions "lap" and whose cells
 * start with a number ("1 (Out Lap)", "6 (In Lap)", "7"). A file holding
 * several sessions restarts its lap numbers; each restart starts a new
 * block, and the run sheet uses the block chosen for it. Every other column
 * that has numbers is kept; lap times like 02:12.821 are kept as seconds.
 */
final class LoggerImport {
	public const NO_LAPS = 'No laps found. Export lap statistics as CSV: one row per lap, a lap number column, one column per channel.';
	/** The largest export read, in bytes. */
	public const MAX_BYTES = 4_000_000;

	/**
	 * An uploaded export ($request->file(...)) parsed, with what to store for it, or null when it holds no laps
	 * (also when the upload failed or is over MAX_BYTES). A file that isn't UTF-8 is read as Windows-1252, as
	 * logger software on Windows writes it. The chosen block is the last session in the file.
	 *
	 * @return array{source_name: string, columns_json: string, rows_json: string, blocks: int}|null
	 */
	public static function fromUpload(array $file): ?array {
		$text = ($file['error'] ?? 1) === UPLOAD_ERR_OK && ($file['size'] ?? 0) <= self::MAX_BYTES ? (string) file_get_contents($file['tmp_name']) : '';
		if (!mb_check_encoding($text, 'UTF-8')) {
			$text = mb_convert_encoding($text, 'UTF-8', 'Windows-1252');
		}
		$parsed = self::parse($text);
		if (!$parsed['columns'] || !$parsed['blocks']) {
			return null;
		}
		return [
			'source_name' => mb_substr((string) ($file['name'] ?? 'logger.csv'), 0, 160),
			'columns_json' => json_encode(['columns' => $parsed['columns'], 'block' => count($parsed['blocks']) - 1, 'lap_column' => $parsed['lapColumn']], JSON_UNESCAPED_UNICODE),
			'rows_json' => json_encode($parsed['blocks'], JSON_UNESCAPED_UNICODE),
			'blocks' => count($parsed['blocks']),
		];
	}

	public const MAX_ROWS = 3000;
	public const MAX_COLUMNS = 120;

	/**
	 * @return array{columns: string[], blocks: list<list<array{lap: ?int, label: string, values: array<string, float>}>>, lapColumn: ?string}
	 */
	public static function parse(string $csv): array {
		$csv = preg_replace('/^\xEF\xBB\xBF/', '', $csv);   // BOM
		$lines = preg_split('/\R/', trim($csv));
		if (!$lines || $lines[0] === '') {
			return ['columns' => [], 'blocks' => [], 'lapColumn' => null];
		}
		$delimiter = self::delimiter($lines[0]);
		$header = array_map(fn ($h) => mb_substr(trim((string) $h), 0, 80), str_getcsv($lines[0], $delimiter));
		$rows = [];
		foreach (array_slice($lines, 1, self::MAX_ROWS) as $line) {
			if (trim($line) === '') {
				continue;
			}
			$rows[] = str_getcsv($line, $delimiter);
		}
		$lapIdx = null;
		foreach ($header as $i => $h) {
			if (preg_match('/lap/i', $h) && !preg_match('/time|fuel|dist/i', $h)) {
				$hits = 0;
				foreach (array_slice($rows, 0, 20) as $r) {
					if (preg_match('/^\s*\d+/', (string) ($r[$i] ?? ''))) {
						$hits++;
					}
				}
				if ($hits > 0) {
					$lapIdx = $i;
					break;
				}
			}
		}
		// Numeric columns (other than the lap column), with unique names.
		$columns = [];
		$names = [];
		foreach ($header as $i => $h) {
			// Skip the lap column and any repeats of it ("Lap number" again for each channel group).
			if ($i === $lapIdx || $h === '' || preg_match('/^laps?(\s*(number|no\.?|#))?$/i', $h) || count($columns) >= self::MAX_COLUMNS) {
				continue;
			}
			$numbers = 0;
			foreach (array_slice($rows, 0, 30) as $r) {
				if (self::number((string) ($r[$i] ?? '')) !== null) {
					$numbers++;
				}
			}
			if ($numbers === 0) {
				continue;
			}
			$name = $h;
			for ($n = 2; isset($names[$name]); $n++) {
				$name = $h . ' (' . $n . ')';
			}
			$names[$name] = true;
			$columns[$i] = $name;
		}
		$blocks = [];
		$block = [];
		$prevLap = null;
		foreach ($rows as $r) {
			$label = $lapIdx !== null ? trim((string) ($r[$lapIdx] ?? '')) : '';
			$lap = preg_match('/^\s*(\d+)/', $label, $m) ? (int) $m[1] : null;
			if ($lap !== null && $prevLap !== null && $lap < $prevLap && $block) {
				$blocks[] = $block;   // lap numbers restarted: a new session
				$block = [];
			}
			if ($lap !== null) {
				$prevLap = $lap;
			}
			$values = [];
			foreach ($columns as $i => $name) {
				$v = self::number((string) ($r[$i] ?? ''));
				if ($v !== null) {
					$values[$name] = $v;
				}
			}
			$block[] = ['lap' => $lap, 'label' => mb_substr($label, 0, 40), 'values' => $values];
		}
		if ($block) {
			$blocks[] = $block;
		}
		return ['columns' => array_values($columns), 'blocks' => $blocks, 'lapColumn' => $lapIdx !== null ? $header[$lapIdx] : null];
	}

	/** "4.9" / "4,9" / "02:12.821" (→ seconds) / "0:02:12.821" → float; else null. */
	public static function number(string $s): ?float {
		$s = trim($s);
		if ($s === '') {
			return null;
		}
		if (preg_match('/^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/', $s, $m)) {
			return (float) $m[1] * 3600 + (float) $m[2] * 60 + (float) $m[3];
		}
		$s = str_replace(',', '.', $s);
		return is_numeric($s) ? (float) $s : null;
	}

	private static function delimiter(string $headerLine): string {
		$best = ',';
		$most = -1;
		foreach ([',', ';', "\t"] as $d) {
			$n = substr_count($headerLine, $d);
			if ($n > $most) {
				$most = $n;
				$best = $d;
			}
		}
		return $best;
	}
}
