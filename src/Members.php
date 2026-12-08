<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Perm;

/** Who may change, reset or remove whom on the members screen. */
final class Members {
	/** Roles from least to most senior. */
	private const RANK = ['viewer' => 0, 'crew' => 1, 'engineer' => 2, 'manager' => 3, 'admin' => 4, 'owner' => 5];

	/**
	 * Whether a member in callerRole may change the role of, reset the password of, or remove a member in targetRole.
	 * Only team managers do any of it, and only to a member of their own rank or below, so only an owner manages
	 * an owner. A password belongs to the whole account, so a reset is refused when the account is also on
	 * another team (targetOtherTeams).
	 */
	public static function canManage(?string $callerRole, string $targetRole, bool $targetOtherTeams = false): bool {
		if ($callerRole === null || !Perm::roleCan($callerRole, 'team.manage') || !isset(self::RANK[$callerRole], self::RANK[$targetRole])) {
			return false;
		}
		return !$targetOtherTeams && self::RANK[$callerRole] >= self::RANK[$targetRole];
	}
}
