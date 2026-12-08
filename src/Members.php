<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Perm;

/** Who may change, reset or remove whom on the members screen. */
final class Members {
	/** Roles from least to most senior. */
	private const RANK = ['viewer' => 0, 'crew' => 1, 'engineer' => 2, 'manager' => 3, 'admin' => 4, 'owner' => 5];

	/**
	 * Whether a member in callerRole may change the role of, remove, or (reset) reset the password of a member in
	 * targetRole. Only team managers do any of it, and only to a member of a lower rank, so an admin manages
	 * managers and below and only an owner manages an admin or an owner. An owner may also change the role of,
	 * or remove, another owner; an owner can't reset a co-owner's password directly (an owner can demote one first: owners are fully trusted). A password belongs to the whole account, so a
	 * reset is refused when the account is also on another team (targetOtherTeams).
	 */
	public static function canManage(?string $callerRole, string $targetRole, bool $targetOtherTeams = false, bool $reset = false): bool {
		if ($callerRole === null || !Perm::roleCan($callerRole, 'team.manage') || !isset(self::RANK[$callerRole], self::RANK[$targetRole])) {
			return false;
		}
		if (self::RANK[$callerRole] > self::RANK[$targetRole]) {
			return !$reset || !$targetOtherTeams;
		}
		return !$reset && $callerRole === 'owner' && $targetRole === 'owner';
	}
}
