<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;

/**
 * Who posts a run sheet's official laps: one writer, never every open screen.
 *
 * 1. The bridge, while it follows the event's race live: a status report
 *    under REPORT_S old whose race_monitor entry for the event's race says
 *    Race Monitor or Red Mist is live, with a line under LINE_S old. The
 *    bridge posts /api/timing with the team's telemetry key, so no browser
 *    posts at all.
 * 2. Otherwise one browser tab holds a lease on the plan row
 *    (writer_client_id): any tab with strategy.edit and a live timing feed
 *    asks with each poll, and gets it when it is free or lapsed (LEASE_S
 *    without a renewal). The holder renews it with its polls.
 */
final class TimingWriter {
	public const LEASE_S = 20;
	/** The holder's poll renews the lease only when it is older than this, to save writes. */
	private const RENEW_S = 8;
	public const REPORT_S = 90;
	public const LINE_S = 60;

	/** The bridge whose latest report says it follows this sheet's race live, or null. */
	public static function liveBridge(Scope $s, array $plan, ?int $nowMs = null): ?string {
		$race = (string) ($s->value('SELECT race_monitor_race FROM events WHERE id = :id AND team_id = :team_id', ['id' => $plan['event_id']]) ?? '');
		if ($race === '') {
			return null;
		}
		$nowMs ??= (int) floor(microtime(true) * 1000);
		$active = Bridge::active($s)['bridge_id'];
		foreach ($s->all(
			'SELECT bridge_id, report_json FROM bridge_reports WHERE team_id = :team_id AND reported_at >= UTC_TIMESTAMP() - INTERVAL ' . self::REPORT_S . ' SECOND ORDER BY reported_at DESC',
		) as $r) {
			if ($active !== null && $r['bridge_id'] !== $active) {
				continue;
			}
			foreach ((json_decode((string) $r['report_json'], true)['race_monitor'] ?? []) as $feed) {
				if (!is_array($feed) || (string) ($feed['race'] ?? '') !== $race) {
					continue;
				}
				$rm = ($feed['state'] ?? null) === 'live' && is_numeric($feed['last_line_utc'] ?? null) && $nowMs - (int) $feed['last_line_utc'] <= self::LINE_S * 1000;
				$red = is_array($feed['redmist'] ?? null) && ($feed['redmist']['state'] ?? null) === 'live'
					&& is_numeric($feed['redmist']['last_data_utc'] ?? null) && $nowMs - (int) $feed['redmist']['last_data_utc'] <= self::LINE_S * 1000;
				if ($rm || $red) {
					return (string) $r['bridge_id'];
				}
			}
		}
		return null;
	}

	/**
	 * The writer as one tab sees it, after it asked for the lease ($wants: it has a live timing feed and may
	 * edit). {source: bridge|browser|null, me, name}.
	 *
	 * @return array{source: ?string, me: bool, name: ?string}
	 */
	public static function poll(Scope $s, array $plan, ?string $clientId, ?string $userId, bool $wants): array {
		if (self::liveBridge($s, $plan) !== null) {
			return ['source' => 'bridge', 'me' => false, 'name' => null];
		}
		if ($wants && $clientId !== null && $userId !== null && self::claimable($s, $plan['id'], $clientId)) {
			$s->execute(
				'UPDATE strategy_plans SET writer_client_id = :client, writer_user_id = :user, writer_seen_at = UTC_TIMESTAMP(3)
				 WHERE id = :id AND team_id = :team_id
				 AND ((writer_client_id = :client AND writer_seen_at < UTC_TIMESTAMP(3) - INTERVAL ' . self::RENEW_S . ' SECOND)
					OR writer_client_id IS NULL OR writer_seen_at IS NULL OR writer_seen_at < UTC_TIMESTAMP(3) - INTERVAL ' . self::LEASE_S . ' SECOND)',
				['id' => $plan['id'], 'client' => $clientId, 'user' => $userId],
			);
		}
		return self::current($s, $plan['id'], $clientId);
	}

	/**
	 * Whether this tab's poll would take or renew the lease: a plain read first, so most polls (someone else's
	 * live lease, or mine renewed under RENEW_S ago) never queue for the plan row's write lock behind a lap save.
	 * The UPDATE that follows re-checks the same conditions, so two tabs claiming at once still serialise.
	 */
	private static function claimable(Scope $s, string $planId, string $clientId): bool {
		$row = $s->one(
			'SELECT writer_client_id, writer_seen_at IS NULL OR writer_seen_at < UTC_TIMESTAMP(3) - INTERVAL ' . self::LEASE_S . ' SECOND AS lapsed,
				writer_seen_at < UTC_TIMESTAMP(3) - INTERVAL ' . self::RENEW_S . ' SECOND AS renew
			 FROM strategy_plans WHERE id = :id AND team_id = :team_id',
			['id' => $planId],
		);
		if ($row === null) {
			return false;
		}
		return $row['writer_client_id'] === null || (int) $row['lapsed'] === 1 || ($row['writer_client_id'] === $clientId && (int) $row['renew'] === 1);
	}

	/** @return array{source: ?string, me: bool, name: ?string} */
	private static function current(Scope $s, string $planId, ?string $clientId): array {
		$row = $s->one(
			'SELECT p.writer_client_id, u.name FROM strategy_plans p LEFT JOIN users u ON u.id = p.writer_user_id
			 WHERE p.id = :id AND p.team_id = :team_id AND p.writer_seen_at >= UTC_TIMESTAMP(3) - INTERVAL ' . self::LEASE_S . ' SECOND',
			['id' => $planId],
		);
		if ($row === null || $row['writer_client_id'] === null) {
			return ['source' => null, 'me' => false, 'name' => null];
		}
		return ['source' => 'browser', 'me' => $clientId !== null && $row['writer_client_id'] === $clientId, 'name' => $row['name']];
	}

	/** May this tab post official laps now? Null when yes; else the writer, for the 409. */
	public static function refuse(Scope $s, array $plan, ?string $clientId): ?array {
		$bridge = self::liveBridge($s, $plan);
		if ($bridge !== null) {
			return ['source' => 'bridge', 'me' => false, 'name' => null, 'bridge_id' => $bridge];
		}
		$w = self::current($s, $plan['id'], $clientId);
		return $w['me'] ? null : $w;
	}
}
