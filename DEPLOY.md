# Deploying to the home server

Two containers run from one image: `scheduler` (the bot) and `dashboard` (public, through a Cloudflare Tunnel).
Only released versions are deployed. Pushing a tag `vX.Y.Z` (a release, see [AGENTS.md](AGENTS.md#releases)) runs the tests on GitHub, then a self-hosted runner on the server rebuilds the image from that tag and restarts both containers. Merging to `main` deploys nothing.
Pull requests are tested on GitHub's machines only. They never run on the server.

```
tag vX.Y.Z ──► CI (GitHub: bun test + docker build) ──► deploy (runner on server: compose build + up)
```

## One-time server setup

### 1. Data folder

Everything that must survive a redeploy lives in `/opt/autotrader`. The image runs as uid 1000.

```sh
sudo mkdir -p /opt/autotrader/{state,logs,claude}
# from your PC: copy the keys (and, optionally, the bot's memory)
scp secrets.ts server:/tmp/ && ssh server 'sudo mv /tmp/secrets.ts /opt/autotrader/'
scp -r state/baton.json state/history server:/tmp/                    # optional
ssh server 'sudo mv /tmp/baton.json /tmp/history /opt/autotrader/state/'  # optional
```

### 2. Claude login (the brain)

On any machine with Claude Code logged into your subscription:

```sh
claude setup-token
```

Put the token it prints in `/opt/autotrader/claude.env`:

```sh
echo 'CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-...' | sudo tee /opt/autotrader/claude.env
```

Then fix the ownership and permissions:

```sh
sudo chown -R 1000:1000 /opt/autotrader
sudo chmod 600 /opt/autotrader/secrets.ts /opt/autotrader/claude.env
```

The token lasts about a year. When it expires, runs fail with a brain error alert on Telegram. Replace the token and restart: `docker compose -p autotrader restart scheduler`.

### 3. GitHub Actions runner

1. On GitHub, open the repo's **Settings → Actions → Runners → New self-hosted runner → Linux** and run the download commands it shows on the server.
2. When configuring it, add the `autotrader` label:
   ```sh
   ./config.sh --url https://github.com/RossoSimo/autotrader-rosso --token <TOKEN> --labels autotrader
   sudo ./svc.sh install && sudo ./svc.sh start
   ```
3. The runner's user must be able to use Docker: `sudo usermod -aG docker <runner-user>`, then restart the service.

### 4. Lock down the public repo

The repo is public and the runner is on your home network:

- Under **Settings → Actions → General → Fork pull request workflows**, select **Require approval for all external contributors**.
- Under **Settings → Environments**, create `production`. Optionally, restrict it to the `main` branch and add yourself as a required reviewer.

The workflows never send PR code to the runner, and these two settings add a second layer of protection.

### 5. Public dashboard (Cloudflare Tunnel)

The dashboard has no host port. Your existing `cloudflared` container reaches it over a shared Docker network.

1. Find the network your cloudflared container is on:
   ```sh
   docker ps --filter ancestor=cloudflare/cloudflared --format '{{.Names}}'
   docker inspect <cloudflared-container> --format '{{range $k, $v := .NetworkSettings.Networks}}{{println $k}}{{end}}'
   ```
2. Create `/opt/autotrader/compose.override.yaml`, replacing `<network>` with that name:
   ```yaml
   services:
     dashboard:
       networks:
         default:
         tunnel:
           aliases: [autotrader-dashboard]
   networks:
     tunnel:
       external: true
       name: <network>
   ```
   The deploy picks this file up automatically. To apply it now, run **Actions → Deploy → Run workflow**.
3. In **Cloudflare Zero Trust → Networks → Tunnels → your tunnel → Public hostname → Add**:
   - Subdomain and domain: e.g. `autotrader.yourdomain.com`
   - Service: `HTTP`, URL: `autotrader-dashboard:4173`

The dashboard is read-only (GET only, no orders, secrets redacted). All viewers share one Alpaca snapshot, refreshed at most every 30 s, so traffic can't eat the bot's Alpaca rate limit.

### 6. Stop the bot on your PC

Only **one** scheduler may run against the paper account. Stop `bun run schedule` everywhere else before the first deploy.

## Day to day

| What | Command (on the server) |
| --- | --- |
| Deploy | push a tag `vX.Y.Z` that is on `main` (publishing a release does it) |
| Redeploy or roll back | **Actions → Deploy → Run workflow**, and pick the tag under *Use workflow from* (a branch is refused) |
| Bot status | `docker compose -p autotrader exec scheduler bun src/cli.ts status` |
| Scheduler log | `docker compose -p autotrader logs -f scheduler` or `/opt/autotrader/logs/` |
| Run a slot now | `docker compose -p autotrader exec scheduler bun src/cli.ts once --slot 15:40` |
| Dashboard | your Cloudflare hostname, e.g. `https://autotrader.yourdomain.com` |
| Stop everything | `docker compose -p autotrader down` |

The deploy waits up to 10 minutes for a run in progress (`state/run.lock`) to finish before restarting.
No timezone setup is needed. The slots compute Rome and New York time themselves.
