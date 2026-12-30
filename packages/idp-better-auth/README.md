# @owox/idp-better-auth

Better Auth IDP provider for OWOX Data Marts authentication.

## Setup

### 1. Environment Configuration

Create or update your `.env` file with the required settings:

```env
# Required
IDP_PROVIDER=better-auth
# Generate your own value: openssl rand -base64 32
IDP_BETTER_AUTH_SECRET=

# Database (SQLite - recommended for getting started)
IDP_BETTER_AUTH_DATABASE_TYPE=sqlite
IDP_BETTER_AUTH_SQLITE_DB_PATH=./data/auth.db

# Optional
IDP_BETTER_AUTH_BASE_URL=http://localhost:3000
IDP_BETTER_AUTH_MAGIC_LINK_TTL=3600
IDP_BETTER_AUTH_SESSION_MAX_AGE=86400
IDP_BETTER_AUTH_TRUSTED_ORIGINS=http://localhost:3000,http://localhost:3001
```

#### Tip

To generate a random secret key, you can use the following command:

```bash
openssl rand -base64 32
```

### 2. MySQL Configuration (Alternative)

If you prefer MySQL instead of SQLite:

```env
IDP_PROVIDER=better-auth
# Generate your own value: openssl rand -base64 32
IDP_BETTER_AUTH_SECRET=

IDP_BETTER_AUTH_DATABASE_TYPE=mysql
IDP_BETTER_AUTH_MYSQL_HOST=localhost
IDP_BETTER_AUTH_MYSQL_USER=root
IDP_BETTER_AUTH_MYSQL_PASSWORD=your-password
IDP_BETTER_AUTH_MYSQL_DATABASE=better_auth
IDP_BETTER_AUTH_MYSQL_PORT=3306
```

#### MySQL SSL

`IDP_BETTER_AUTH_MYSQL_SSL` enables TLS for MySQL (mysql2). Without TLS the provider still connects and writes a warning. Supported formats:

- Boolean-like (strings)
  - `true` → `{}` (enable TLS with default options: `rejectUnauthorized: true`)
  - `false` or empty → no `ssl` field (TLS disabled)

- JSON object (forwarded to mysql2 TLS options)
  - Strict CA verification:
    - `{"rejectUnauthorized": true}`
  - Custom CA bundle (inline PEM):
    - `{"rejectUnauthorized": true, "ca": "-----BEGIN CERTIFICATE-----\\n...\\n-----END CERTIFICATE-----\\n"}`
  - Mutual TLS (client cert + key):
    - `{"rejectUnauthorized": true, "cert": "-----BEGIN CERTIFICATE-----\\n...\\n-----END CERTIFICATE-----\\n", "key": "-----BEGIN PRIVATE KEY-----\\n...\\n-----END PRIVATE KEY-----\\n"}`
  - Minimum TLS version (TLS 1.2):
    - `{"minVersion": "TLSv1.2", "rejectUnauthorized": true}`

### 3. Start the Application

```bash
owox serve
```

or if .env file doesn't exported:

**Linux/macOS:**

```bash
export $(grep -v '^#' .env | grep -v '^$' | xargs) && owox serve
```

**Windows (PowerShell):**

```powershell
Get-Content .env | Where-Object {$_ -notmatch '^#' -and $_ -notmatch '^$'} | ForEach-Object {$name, $value = $_.split('=', 2); Set-Variable -Name $name -Value $value}; owox serve
```

**Windows (Command Prompt):**

```cmd
for /f "usebackq tokens=1,2 delims==" %i in (.env) do set %i=%j
owox serve
```

The authentication system will be available at:

- Sign in page: `http://localhost:3000/auth/sign-in`
- Admin dashboard: `http://localhost:3000/auth/dashboard`

### 4. Add Your First Admin User

```bash
# Add an admin user and get a magic link
export $(grep -v '^#' .env | grep -v '^$' | xargs) && owox idp add-user admin@yourdomain.com
```

Copy the magic link from the output and open it in your browser to set up your admin account.

## Authentication Flow

### For End Users

1. **Sign In**: Navigate to `/auth/sign-in`
2. **Enter credentials**: Email and password
3. **Dashboard access**: After login, admins can open `/auth/dashboard`

### For New Users (Admin Invitation)

1. **Admin invites**: Admin uses the dashboard to invite new users via magic link
2. **Magic link**: New user receives a magic link from user who invited them
3. **Password setup**: User goes to magic link and sets their password
4. **Role activation**: The role works after the user opens the magic link
5. **Access granted**: User can now sign in normally

## Public Better Auth endpoints

- `/auth/better-auth/magic-link/verify`
- `/auth/better-auth/sign-in/email`
- `/auth/better-auth/sign-out`
- `/auth/better-auth/get-session`
- `/auth/better-auth/change-password`

Every other Better Auth path returns 404.

## Admin Panel Features

The admin dashboard (`/auth/dashboard`) provides:

- **User management**: View all users, their roles, and activity
- **Add users**: Invite new users with specific roles (admin/editor/viewer)
- **Role management**: Assign different permission levels
- **Password reset**: Reset passwords for users and generate new magic links
- **User details**: View detailed information including password status
- **Magic links**: Generate new magic links for existing users

### User Roles

- **Admin**: Full access, can manage all users, reset passwords, and invite any role
- **Data Owner**: Cannot open the admin dashboard
- **Business User**: Cannot open the admin dashboard

### Password Reset

Admins can reset user passwords through the Admin Dashboard:

1. Navigate to `/auth/dashboard`
2. Click on a user to view their details
3. Click **Reset Password** (for users with password) or **Generate Magic Link** (for users without password)
4. Copy the generated magic link and share it securely via email. Earlier links of this person stop working

> **Note**: If you need to reset the password for the only admin account, you'll need to create a new admin first using the `IDP_BETTER_AUTH_PRIMARY_ADMIN_EMAIL` environment variable (see below).

### Automatic Primary Admin

Set the `IDP_BETTER_AUTH_PRIMARY_ADMIN_EMAIL` environment variable to automatically create or manage a primary admin on startup:

```bash
IDP_BETTER_AUTH_PRIMARY_ADMIN_EMAIL=admin@yourdomain.com
```

The system will:

- Create the admin if it doesn't exist
- Generate a magic link if the admin exists but has no password
- Do nothing if the admin has a password and has opened a magic link before. Otherwise generate a new magic link

The magic link will be displayed in the server logs.

## Database Management

The database schema is automatically created on first startup. For SQLite, the file will be created at the path specified in `IDP_BETTER_AUTH_SQLITE_DB_PATH` or default path in the system application data directory.

### SQLite (Default)

- File-based database
- No additional setup required
- Good for development and small deployments

### MySQL

- Requires MySQL server
- Create database manually: `CREATE DATABASE better_auth;`
- Create user if needed: `CREATE USER 'better_auth_user'@'localhost' IDENTIFIED BY 'your_password';`
- Grant privileges: `GRANT ALL PRIVILEGES ON better_auth.* TO 'better_auth_user'@'localhost';`
- Flush privileges: `FLUSH PRIVILEGES;`
- Tables are created automatically

## Command Line Tools

### Add User

```bash
# Add an admin and get a magic link. An existing user becomes an admin too.
owox idp add-user user@example.com
```

## Configuration Reference

| Variable                              | Required |                   Default                   | Description                                 |
| ------------------------------------- | :------: | :-----------------------------------------: | ------------------------------------------- |
| `IDP_PROVIDER`                        | **Yes**  |                      –                      | Set to `better-auth`                        |
| `IDP_BETTER_AUTH_SECRET`              | **Yes**  |                      –                      | Secret key for signing (min. 32 characters) |
| `IDP_BETTER_AUTH_DATABASE_TYPE`       |    No    |            `DB_TYPE` → 'sqlite'             | Database type: `sqlite` or `mysql`          |
| `IDP_BETTER_AUTH_SQLITE_DB_PATH`      |    No    |    `<system application data directory>`    | SQLite database file path                   |
| `IDP_BETTER_AUTH_BASE_URL`            |    No    | `PUBLIC_ORIGIN` → '<http://localhost:3000>' | Base URL for magic links                    |
| `IDP_BETTER_AUTH_MAGIC_LINK_TTL`      |    No    |               `3600` (1 hour)               | Magic link expiration (seconds)             |
| `IDP_BETTER_AUTH_SESSION_MAX_AGE`     |    No    |              `604800` (7 days)              | Session duration (seconds)                  |
| `IDP_BETTER_AUTH_MYSQL_HOST`          |    No    |                  `DB_HOST`                  | MySQL host                                  |
| `IDP_BETTER_AUTH_MYSQL_USER`          |    No    |                  `DB_USER`                  | MySQL user                                  |
| `IDP_BETTER_AUTH_MYSQL_PASSWORD`      |    No    |                `DB_PASSWORD`                | MySQL password                              |
| `IDP_BETTER_AUTH_MYSQL_DATABASE`      |    No    |                `DB_DATABASE`                | MySQL database                              |
| `IDP_BETTER_AUTH_MYSQL_PORT`          |    No    |                  `DB_PORT`                  | MySQL port                                  |
| `IDP_BETTER_AUTH_MYSQL_SSL`           |    No    |                   `false`                   | Enable SSL: `true`, JSON, or string         |
| `IDP_BETTER_AUTH_TRUSTED_ORIGINS`     |    No    |         `IDP_BETTER_AUTH_BASE_URL`          | Trusted origins for auth service            |
| `IDP_BETTER_AUTH_PRIMARY_ADMIN_EMAIL` |    No    |                      –                      | Email for automatic primary admin creation  |

`IDP_BETTER_AUTH_TRUSTED_ORIGINS` does not apply to the sign-in form, the password form and the admin actions: over HTTPS, only the pages of the deployment can submit them.

`TRUST_PROXY_HOPS` decides which client address the sign-in limit counts. Set it to `0` for a server without a reverse proxy: if the number is too large, a client can choose its own address, and the limit does not work.

## Troubleshooting

### "IDP_BETTER_AUTH_SECRET is not set" Error

Make sure your `.env` file contains a valid `IDP_BETTER_AUTH_SECRET` with at least 32 characters.

### "IDP_BETTER_AUTH_SECRET has an example value from the documentation" Error

The value was printed in a guide, so other people know it. Set your own value (`openssl rand -base64 32`) and start the application again. All members then sign in again. Their passwords do not change.

### Database Connection Issues

For MySQL, verify your connection settings and ensure the database exists.

### Magic Links Not Working

Check that `IDP_BETTER_AUTH_BASE_URL` matches your application URL and that the magic link hasn't expired.

### Permission Denied

Ensure the user has the correct role permissions for the action they're trying to perform.
