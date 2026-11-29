<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Crypto;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;

/**
 * People: crew, drivers and clients. The private details (allergies, travel
 * ID, loyalty numbers) only load for users with the people.private
 * permission, and numbers stay masked until someone clicks "Show" — which
 * is itself written to the change log.
 */
final class PeopleController {
	private const FILTERS = ['all' => 'Everyone', 'crew' => 'Crew', 'drivers' => 'Drivers', 'clients' => 'Clients', 'inactive' => 'Inactive'];

	public function index(Request $request): string {
		$filter = (string) $request->query('show', 'all');
		$filter = isset(self::FILTERS[$filter]) ? $filter : 'all';
		$where = match ($filter) {
			'crew' => 'AND p.is_crew = 1 AND p.is_active = 1',
			'drivers' => 'AND p.is_driver = 1 AND p.is_active = 1',
			'clients' => 'AND p.is_client = 1 AND p.is_active = 1',
			'inactive' => 'AND p.is_active = 0',
			default => 'AND p.is_active = 1',
		};
		$people = scope()->all(
			"SELECT p.*, (SELECT COUNT(*) FROM event_assignments ea WHERE ea.person_id = p.id) AS events
			 FROM people p WHERE p.team_id = :team_id {$where} ORDER BY p.first_name, p.last_name"
		);
		return view('people/index', [
			'title' => 'People',
			'nav' => 'people',
			'people' => $people,
			'filter' => $filter,
			'filters' => self::FILTERS,
		]);
	}

	public function show(Request $request, string $id): string {
		$person = scope()->findOrFail('people', $id);
		$canPrivate = can('people.private');
		$private = null;
		$loyalty = [];
		$reveal = false;
		if ($canPrivate) {
			$private = scope()->one('SELECT * FROM person_private WHERE team_id = :team_id AND person_id = :person', ['person' => $id]);
			$loyalty = scope()->all('SELECT * FROM person_loyalty WHERE team_id = :team_id AND person_id = :person ORDER BY program', ['person' => $id]);
			$reveal = $request->query('reveal') === '1';
			if ($reveal) {
				scope()->audit('person_private', $id, 'update', ['viewed' => 'travel and loyalty numbers shown']);
			}
			foreach ($loyalty as &$l) {
				$plain = Crypto::decrypt($l['number_enc']);
				$l['shown'] = $reveal ? (string) $plain : Crypto::mask($plain);
			}
			unset($l);
			if ($private !== null) {
				$ktn = Crypto::decrypt($private['known_traveler_enc']);
				$private['ktn_shown'] = $reveal ? (string) $ktn : Crypto::mask($ktn);
			}
		}
		$events = scope()->all(
			'SELECT e.id, e.name, e.start_date, e.end_date, ea.position, ea.pit_duty FROM event_assignments ea
			 JOIN events e ON e.id = ea.event_id WHERE ea.team_id = :team_id AND ea.person_id = :person ORDER BY e.start_date DESC',
			['person' => $id],
		);
		$related = [
			'fav_driver' => $person['fav_driver_id'] ? scope()->find('people', $person['fav_driver_id']) : null,
			'roommate' => $person['roommate_id'] ? scope()->find('people', $person['roommate_id']) : null,
		];
		$account = scope()->one(
			'SELECT m.role, u.email, u.last_login_at FROM team_members m JOIN users u ON u.id = m.user_id
			 WHERE m.team_id = :team_id AND m.person_id = :person',
			['person' => $id],
		);
		$cars = scope()->all(
			'SELECT id, nickname, kind FROM assets WHERE team_id = :team_id AND (owner_person_id = :person OR preferred_mechanic_id = :person OR preferred_engineer_id = :person) ORDER BY nickname',
			['person' => $id],
		);
		return view('people/show', [
			'title' => person_name($person),
			'nav' => 'people',
			'person' => $person,
			'canPrivate' => $canPrivate,
			'private' => $private,
			'loyalty' => $loyalty,
			'reveal' => $reveal,
			'events' => $events,
			'related' => $related,
			'account' => $account,
			'cars' => $cars,
		]);
	}

	public function savePrivate(Request $request, string $id): Response {
		scope()->findOrFail('people', $id);
		$data = [
			'allergies' => $this->text($request, 'allergies', 255),
			'dietary' => $this->text($request, 'dietary', 255),
			'emergency_contact' => $this->text($request, 'emergency_contact', 255),
		];
		// The travel ID box is left blank on purpose when editing (we never send
		// the number back to the browser). Blank means "keep"; "-" means "clear".
		$ktn = $request->str('known_traveler');
		if ($ktn === '-') {
			$data['known_traveler_enc'] = null;
		} elseif ($ktn !== '') {
			$data['known_traveler_enc'] = Crypto::encrypt(mb_substr($ktn, 0, 40));
		}
		$existing = scope()->one('SELECT id FROM person_private WHERE team_id = :team_id AND person_id = :person', ['person' => $id]);
		if ($existing) {
			scope()->update('person_private', $existing['id'], $data);
		} else {
			scope()->insert('person_private', $data + ['person_id' => $id]);
		}
		flash('Private details saved.');
		return redirect('/people/' . $id);
	}

	public function addLoyalty(Request $request, string $id): Response {
		scope()->findOrFail('people', $id);
		$program = mb_substr($request->str('program'), 0, 60);
		$number = mb_substr($request->str('number'), 0, 60);
		if ($program === '' || $number === '') {
			flash('Enter both the program and the number.', 'error');
			return redirect('/people/' . $id);
		}
		scope()->insert('person_loyalty', ['person_id' => $id, 'program' => $program, 'number_enc' => Crypto::encrypt($number)]);
		flash($program . ' number saved.');
		return redirect('/people/' . $id);
	}

	public function deleteLoyalty(Request $request, string $id, string $loyaltyId): Response {
		$row = scope()->findOrFail('person_loyalty', $loyaltyId);
		if ($row['person_id'] === $id) {
			scope()->delete('person_loyalty', $loyaltyId);
			flash('Number removed.');
		}
		return redirect('/people/' . $id);
	}

	private function text(Request $request, string $key, int $max): ?string {
		$value = mb_substr($request->str($key), 0, $max);
		return $value === '' ? null : $value;
	}
}
