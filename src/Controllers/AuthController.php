<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Auth;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\View;

final class AuthController {
	public function loginForm(Request $request): Response|string {
		if (Auth::user() !== null) {
			return redirect(safe_next($request->query('next')));
		}
		return View::render('auth/login', [
			'title' => 'Sign in',
			'email' => '',
			'error' => null,
			'next' => safe_next($request->query('next'), ''),
		], 'layout_bare');
	}

	public function login(Request $request): Response|string {
		$email = $request->str('email');
		$error = Auth::attempt($request, $email, (string) $request->post('password', ''));
		if ($error === null) {
			return redirect(safe_next($request->post('next')));
		}
		return new Response(View::render('auth/login', [
			'title' => 'Sign in',
			'email' => $email,
			'error' => $error,
			'next' => safe_next($request->post('next'), ''),
		], 'layout_bare'), 401);
	}

	public function logout(Request $request): Response {
		Auth::logout($request);
		return redirect('/login');
	}

	public function account(Request $request): string {
		return view('auth/account', [
			'title' => 'My account',
			'user' => Auth::user(),
			'errors' => [],
			'forced' => Auth::user()['force_password_change'],
		]);
	}

	public function accountSave(Request $request): Response|string {
		$user = Auth::user();
		$row = db()->one('SELECT * FROM users WHERE id = :id', ['id' => $user['id']]);
		$errors = [];
		$name = $request->str('name');
		$current = (string) $request->post('current_password', '');
		$new = (string) $request->post('new_password', '');

		if ($name === '') {
			$errors['name'] = 'Name is required.';
		}
		$changingPassword = $new !== '' || $user['force_password_change'];
		if ($changingPassword) {
			if (!password_verify($current, $row['password_hash'])) {
				$errors['current_password'] = 'Your current password is not right.';
			}
			if (strlen($new) < 10) {
				$errors['new_password'] = 'Use at least 10 characters.';
			} elseif ($new !== $request->post('new_password_confirm')) {
				$errors['new_password_confirm'] = 'The new passwords do not match.';
			} elseif ($new === $current) {
				$errors['new_password'] = 'Choose a password different from the current one.';
			}
		}

		if ($errors) {
			return view('auth/account', [
				'title' => 'My account',
				'user' => ['name' => $name] + $user,
				'errors' => $errors,
				'forced' => $user['force_password_change'],
			]);
		}

		$update = ['name' => $name, 'updated_at' => gmdate('Y-m-d H:i:s')];
		if ($changingPassword) {
			$update['password_hash'] = password_hash($new, PASSWORD_DEFAULT);
			$update['force_password_change'] = 0;
		}
		db()->update('users', $update, ['id' => $user['id']]);
		if ($changingPassword) {
			Auth::revokeOtherSessions();
			flash('Password changed. Other devices have been signed out.');
		} else {
			flash('Account saved.');
		}
		return redirect($changingPassword && $user['force_password_change'] ? '/' : '/account');
	}

	public function switchTeam(Request $request): Response {
		if (!Auth::switchTeam($request->str('team_id'))) {
			flash('You are not a member of that team.', 'error');
		}
		return redirect('/');
	}
}
