<?php
declare(strict_types=1);

namespace RaceWorks;

/**
 * A save refused because someone else changed the same field since the
 * values it started from. Thrown inside the save's transaction, so nothing of
 * the record is written; the controller answers 409 with the conflicts.
 */
final class ConflictException extends \RuntimeException {
	/** @param list<array<string, mixed>> $conflicts Concurrency::conflict() objects */
	public function __construct(public readonly array $conflicts) {
		parent::__construct('conflict');
	}
}
