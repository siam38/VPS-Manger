# VPS Manager

A self-hosted control panel for a Linux server. Check resource usage, edit files, open a terminal, and manage processes from a desktop or phone.

The panel uses a single password and runs with the permissions of its server process. Anyone who can sign in can run shell commands as that account.

![VPS Manager dashboard](docs/screenshots/dashboard-v4.png)

## Features

| Page | What you can do |
|---|---|
| Dashboard | Follow CPU, memory, disk and network usage, view system details, and run maintenance commands. |
| Files | Browse folders, upload files, download directories as ZIP, and preview images, media and PDFs. |
| Editor | Edit code with syntax highlighting, search, and warnings for unsaved work or conflicting changes. |
| Terminal | Open PTY sessions in tabs, split panes on desktop, and use the extra key bar on mobile. |
| Processes | Sort running processes by resource usage and send signals to stop them. |
| PM2 | Create and manage apps, stream logs, inspect resource usage, and check startup persistence. |
| Git sync | Browse repositories, review diffs, stage and commit changes, manage branches and stashes, or configure background sync. |
| Settings | Check the installed version, install releases, and configure automatic updates. |

## Requirements

Use a Linux server with Node.js 24, npm and Git. PM2 is optional; install it if you want to manage PM2 apps.

The terminal depends on `node-pty`. If it needs to compile during installation, you'll need Python 3 and a C/C++ build toolchain. On Debian or Ubuntu:

```bash
sudo apt install build-essential python3 git
```

File saves use GNU coreutils to preserve ownership, permissions and other metadata.

## Install

```bash
git clone https://github.com/siam38/VPS-Manger.git
cd VPS-Manger
NODE_ENV=development npm ci --include=dev
```

Include development dependencies even on a production server: Vite and TypeScript are needed to build the frontend.

Create `.env` in the project root:

```env
PORT=48292
PASSWORD=a_long_random_password
JWT_SECRET=a_long_random_secret
```

Generate separate values for the password and signing key:

```bash
openssl rand -base64 32   # PASSWORD
openssl rand -hex 48      # JWT_SECRET
```

Protect the file, build, and start the panel:

```bash
chmod 600 .env
npm run build
node --env-file=.env server/index.cjs
```

Open `http://<server-ip>:48292` and sign in with `PASSWORD`.

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `PORT` | No | `48292` | HTTP listening port. |
| `PASSWORD` | Yes | — | Panel login password. |
| `JWT_SECRET` | Yes | — | Signs access tokens. Keep it stable across restarts and updates. |

The server reads configuration from its environment. The `--env-file` flag loads `.env` for a direct run; `npm start` alone does not load it.

## Run as a service

### systemd

This example assumes the project is installed at `/opt/vps-manager` and Node is at `/usr/bin/node`. Change the paths and service user to match your installation.

Save this as `/etc/systemd/system/vps-manager.service`:

```ini
[Unit]
Description=VPS Manager
After=network.target

[Service]
Type=simple
User=root
WorkingDirectory=/opt/vps-manager
EnvironmentFile=/opt/vps-manager/.env
ExecStart=/usr/bin/node server/index.cjs
Restart=on-failure
RestartSec=10
UMask=0077

[Install]
WantedBy=multi-user.target
```

Enable it and check the logs:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now vps-manager
sudo journalctl -u vps-manager -f
```

Choose the service account carefully. It determines which files, processes and PM2 apps the panel can access.

### PM2

You can run the panel under PM2 instead. From the project directory:

```bash
pm2 start server/index.cjs --name vps-manager --node-args="--env-file=$(pwd)/.env"
pm2 save
pm2 startup
```

Run the command printed by `pm2 startup` to finish boot setup. Use either systemd or PM2 to manage the panel, so two instances don't compete for the same port.

To manage other PM2 apps from the panel, run it as the account that owns those apps and use the same `PM2_HOME`.

## Remote access

Use HTTPS or a private network for remote access. The panel itself serves HTTP; a reverse proxy can handle TLS.

The proxy must support WebSockets for the terminal, live metrics and log streams. Example Nginx configuration:

```nginx
server {
    listen 443 ssl;
    server_name panel.example.com;

    ssl_certificate     /etc/letsencrypt/live/panel.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/panel.example.com/privkey.pem;

    client_max_body_size 100m;

    location / {
        proxy_pass http://127.0.0.1:48292;
        proxy_http_version 1.1;

        proxy_set_header Upgrade    $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        proxy_read_timeout 86400;
    }
}
```

Adjust the upload limit for your needs. Once the proxy works, restrict direct access to the panel's listening port. A private tunnel is another option.

## Updates

Open **Settings** to check for a release and install it. The updater downloads from GitHub, builds in a staging directory, checks that the new server starts, then swaps the installation and restarts it. If the new version fails its health check, it restores the previous installation.

Save your work and finish terminal commands before installing: the restart closes shell sessions. Automatic installs are off by default. If you enable them, you can set a maintenance window.

Updates refuse to overwrite uncommitted tracked changes. Keep `.env`, `server/sessions.json`, and your local configuration when moving or restoring an installation. Browser sessions can last up to 30 days and survive server restarts.

For a manual update from a Git checkout:

```bash
git pull --ff-only
NODE_ENV=development npm ci --include=dev
npm run build
sudo systemctl restart vps-manager
```

If you use PM2, replace the last command with `pm2 restart vps-manager`.

## Development

Start the backend from the project root:

```bash
node --env-file=.env server/index.cjs
```

In another terminal:

```bash
npm run dev
```

Vite proxies `/api` and `/socket.io` to the backend. The frontend uses React, TypeScript and Tailwind; the backend uses Express and Socket.IO. CodeMirror handles editing and xterm.js handles the terminal.

Before committing code:

```bash
npm run typecheck
npm test
npm run build
```

Production assets are served from `dist/`. Rebuild after frontend changes and restart the service after backend changes.

## Troubleshooting

| Problem | Check |
|---|---|
| `vite: not found` | Run `NODE_ENV=development npm ci --include=dev` before building. |
| Missing `PASSWORD` or `JWT_SECRET` | Check `.env` and start with `--env-file=.env`, or load it through your service manager. |
| `node-pty` fails to install | Install Python 3 and the native build tools listed above. |
| Terminal or live updates won't connect | Check the proxy's WebSocket headers. |
| PM2 apps are missing | Check the service user and `PM2_HOME`; run `pm2 list` as that user. |
| Sign-in expires while using the panel | Use one consistent HTTPS origin and check that the proxy forwards cookies and `Set-Cookie`. |
| Update refuses a dirty working tree | Review `git status` and commit or discard your own changes before retrying. |

## License

[MIT](./LICENSE).

Made by [SiAM](https://github.com/siam38).
