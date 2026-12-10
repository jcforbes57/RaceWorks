# Deploying to cPanel (HostGator)

Same server and tools as ShopWorks: cPanel Git Version Control plus `.cpanel.yml`.

## One-time setup

### 1. Database

cPanel → **MySQL Databases**:

1. Create a database, e.g. `raceworks` (cPanel names it `jcforbes_raceworks`).
2. Create a user with a long generated password (`jcforbes_rw`).
3. Add the user to the database with **All Privileges**.

### 2. PHP

cPanel → **MultiPHP Manager**: the domain should be on PHP 8.3 or newer. Older versions no longer get security fixes.
cPanel → **Select PHP Version → Extensions**: make sure `pdo_mysql` (or `nd_pdo_mysql`), `openssl` and `mbstring` are ticked. The setup screen checks these and says which is missing.

### 3. Get the code onto the server

cPanel → **Git Version Control → Create**:

- Clone URL: `https://github.com/jcforbes57/RaceWorks.git` (private repo: use the same access method as ShopWorks)
- Repository path: `/home4/jcforbes/repositories/raceworks`

Then **Manage → Pull or Deploy**. "Update from Remote" pulls the latest commit, and "Deploy HEAD Commit" runs `.cpanel.yml`, which copies the app to `/home4/jcforbes/public_html/raceworks`.

If the checked-out branch isn't the one you want, switch it on the same Manage screen.

### 4. Choose the address

Either works. You can use both at once.

**Subdomain (recommended):** cPanel → **Domains → Create a New Domain** → `raceworks.blackforestracing.com`, and set its **Document Root** to `public_html/raceworks/public`. Only the `public/` folder is reachable from the web, which is the tidiest setup.

**Folder:** `https://blackforestracing.com/raceworks` works as soon as the files are deployed. The root `.htaccess` forwards every request into `public/` and refuses everything else.

You don't need to set `base_path` in the config for either. The app works out where it lives from each request.

Make sure HTTPS is on (cPanel → SSL/TLS Status → Run AutoSSL). Sign-in cookies are marked Secure on HTTPS.

### 5. Configure

cPanel → **File Manager** → `public_html/raceworks/config/`:

1. Copy `config.example.php` to `config.php`.
2. Fill in the database name, user and password from step 1.
3. Visit the site. With no `app_key` yet, it shows a freshly generated key: paste it into `config.php` as `app_key`.
4. **Save a copy of the app key** somewhere safe (a password manager). It encrypts TSA and loyalty numbers. Without it those fields can't be read again, even from a database backup.

### 6. First run

Reload the site. The setup page asks for:

- the **setup code**: the last 6 characters of `app_key`, which proves you control the server
- team name, home time zone, miles or km
- your name, email and a password (10+ characters)

It then creates the tables, your team (with Tire / Brake disc / Brake pad part types and starter doc text) and your owner account.

## Updating after new commits

1. cPanel → Git Version Control → Manage → **Update from Remote**, then **Deploy HEAD Commit**.
2. If the update included database changes, the first owner or admin to sign in sees **"Database update needed → Apply updates"**. Back up first (phpMyAdmin → Export) if the data matters. Or apply them from the terminal:
   ```bash
   cd ~/public_html/raceworks && php bin/migrate.php
   ```

`.cpanel.yml` copies files but never deletes them, so a file removed from the repository stays on the server until you delete it by hand. Nothing in the app depends on that, but it's good to know.

## Backups

- **Database:** cPanel → Backup, or phpMyAdmin → Export (SQL).
- **`config/config.php`:** keep a copy with the database backup. The app key in it is needed to read encrypted fields.
- `storage/` holds logs (and uploads later).

## When something goes wrong

| Symptom | Look at |
|---|---|
| Blank page or "Something went wrong" | `storage/logs/app.log` (full error and stack trace); PHP's own `error_log` file in `public/` |
| "Can't reach the database" | Database name/user/password in `config.php`, including the `jcforbes_` prefix; the user is added to the database |
| A server check says "Fix" | The hint next to it names the cPanel screen |
| Signed out on every click | Check the site is HTTPS throughout. Clear cookies for the domain |
| 404 on every page except the home page | `mod_rewrite` / `.htaccess` not applied: confirm `.htaccess` files were deployed (File Manager → Settings → Show hidden files) |
| "This form expired" | The page sat open for a long time or you signed in again in another tab. Reload and resubmit |

To see full errors in the browser while debugging, set `'debug' => true` in `config.php`, and turn it back off afterwards.
