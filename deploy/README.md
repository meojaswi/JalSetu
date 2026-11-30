# Deployment

One Ubuntu 24.04 server runs Caddy and PostgreSQL. Each client gets its own app process, system user, database, login, config and encrypted database secret (decisions D-014 and D-015).

**Status:** these scripts have been syntax-checked only. Run them on a staging server before trusting them.

## 1. Prepare the server (once)

Install the Node.js version named in `.nvmrc`, clone the repository, then:

```bash
sudo bash deploy/setup-server.sh
```

## 2. Add a client

Point the domain's DNS record at the server first, so that Caddy can get a certificate.

```bash
sudo bash deploy/add-client.sh staging 3001 staging.example.com config/sample.yaml
```

## 3. Deploy

```bash
sudo REPO_URL=<repository url> bash deploy/deploy.sh staging origin/main   # first time
sudo bash deploy/deploy.sh staging v0.1.0                                  # later
```

A private repository needs a read-only deploy key for the root user.

To roll back, deploy the previous tag. Database migrations must stay backward compatible.

## Not covered yet

Backups, monitoring and alerts belong to milestone 1.7. A deploy builds inside the live folder, so if it fails, deploy the previous version again before any restart.
