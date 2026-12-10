<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;
use RaceWorks\Core\Token;

/**
 * Files uploaded for logos, maps, photos and rule books.
 *
 * Kept in storage/uploads/{team}/{token}.{ext}, outside the web root, and
 * served by FilesController at /f/{token}. A field stores the link
 * "/f/{token}"; media_url() turns it into a full address for the page.
 *
 * What a file *is* comes from its contents (finfo), never its name or what
 * the browser claims, so a renamed script can't pass as a picture. The same
 * file uploaded twice is stored once.
 */
final class Uploads {
	public const IMAGE = ['image/png' => 'png', 'image/jpeg' => 'jpg', 'image/gif' => 'gif', 'image/webp' => 'webp', 'image/svg+xml' => 'svg'];
	public const PDF = ['application/pdf' => 'pdf'];
	public const MAX_BYTES = 20 * 1024 * 1024;

	public static function dir(string $teamId): string {
		return RW_ROOT . '/storage/uploads/' . $teamId;
	}

	/**
	 * Store an uploaded file ($_FILES entry). $accept is 'image' or 'image,pdf'.
	 * Returns ['url' => '/f/…'] or ['error' => message].
	 *
	 * @return array{url?: string, error?: string}
	 */
	public static function store(Scope $s, string $teamId, array $file, string $accept = 'image'): array {
		$err = (int) ($file['error'] ?? UPLOAD_ERR_NO_FILE);
		if ($err === UPLOAD_ERR_INI_SIZE || $err === UPLOAD_ERR_FORM_SIZE) {
			return ['error' => 'That file is larger than the server accepts (' . ini_get('upload_max_filesize') . ').'];
		}
		// is_uploaded_file: only files PHP itself received (tests copy a fixture instead).
		if ($err !== UPLOAD_ERR_OK || (!is_uploaded_file((string) ($file['tmp_name'] ?? '')) && !defined('RW_TESTING'))) {
			return ['error' => 'The upload didn\'t arrive. Try again.'];
		}
		$tmp = (string) $file['tmp_name'];
		$size = (int) filesize($tmp);
		if ($size <= 0 || $size > self::MAX_BYTES) {
			return ['error' => 'Files can be up to ' . (self::MAX_BYTES / 1048576) . ' MB.'];
		}
		$allowed = self::IMAGE + (str_contains($accept, 'pdf') ? self::PDF : []);
		$mime = (string) (new \finfo(FILEINFO_MIME_TYPE))->file($tmp);
		if ($mime === 'text/xml' || $mime === 'application/xml' || $mime === 'text/plain') {
			// finfo sometimes calls an SVG plain XML: check the contents.
			$head = (string) file_get_contents($tmp, false, null, 0, 4096);
			if (preg_match('/<svg[\s>]/i', $head)) {
				$mime = 'image/svg+xml';
			}
		}
		if (!isset($allowed[$mime])) {
			return ['error' => 'That isn\'t a ' . (isset($allowed['application/pdf']) ? 'PNG, JPEG, GIF, WebP, SVG or PDF' : 'PNG, JPEG, GIF, WebP or SVG image') . '.'];
		}
		$width = $height = null;
		if ($mime !== 'image/svg+xml' && $mime !== 'application/pdf') {
			$dims = @getimagesize($tmp);
			if (!$dims) {
				return ['error' => 'That image file is damaged or not really an image.'];
			}
			[$width, $height] = $dims;
		}
		$hash = hash_file('sha256', $tmp);
		$existing = $s->one('SELECT token FROM uploads WHERE team_id = :team_id AND sha256 = :h', ['h' => $hash]);
		if ($existing) {
			return ['url' => '/f/' . $existing['token']];
		}
		$token = Token::mint();
		$ext = $allowed[$mime];
		$dir = self::dir($teamId);
		if (!is_dir($dir) && !mkdir($dir, 0775, true) && !is_dir($dir)) {
			return ['error' => 'The server couldn\'t save the file (storage folder not writable).'];
		}
		$dest = $dir . '/' . $token . '.' . $ext;
		$moved = defined('RW_TESTING') ? copy($tmp, $dest) : move_uploaded_file($tmp, $dest);
		if (!$moved) {
			return ['error' => 'The server couldn\'t save the file.'];
		}
		$s->insert('uploads', [
			'token' => $token,
			'original_name' => mb_substr(basename((string) ($file['name'] ?? 'file')), 0, 255),
			'mime' => $mime,
			'ext' => $ext,
			'size_bytes' => $size,
			'width' => $width,
			'height' => $height,
			'sha256' => $hash,
			'created_by' => Core\Auth::userId(),
		]);
		return ['url' => '/f/' . $token];
	}

	/** Is this stored value one of our uploads (vs a link to another site)? */
	public static function isLocal(?string $value): bool {
		return $value !== null && (bool) preg_match('#^/f/[a-f0-9]{32}$#', $value);
	}

	/** The original file name for a stored "/f/…" value (for showing on forms). */
	public static function name(?string $value): ?string {
		if (!self::isLocal($value)) {
			return null;
		}
		return scope()->value('SELECT original_name FROM uploads WHERE team_id = :team_id AND token = :t', ['t' => substr((string) $value, 3)]) ?: null;
	}
}
