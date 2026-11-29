# global stack

Cloudflare-account-level resources shared by every environment.

## What it owns

- `descope.Project` + minted OIDC client secret (MANAGED mode via the official `@descope/pulumi-descope` provider + `DescopeAccessKey` dynamic resource; MANUAL mode uses hand-configured `descopeClientId`/`descopeClientSecret` config instead)
- `cloudflare.ZeroTrustAccessIdentityProvider` — Descope OIDC IdP federated into CF Access
- `cloudflare.getZone` (data source) for the root domain

There are **no Access groups** — admission is any user who authenticates via the Descope IdP (group routing was removed; isolation is per Descope project, one per client).

## Inputs (Pulumi.global.yaml)

| Key | Type | Description |
|---|---|---|
| `ice-nine-global:accountId` | string | Cloudflare account ID |
| `ice-nine-global:rootDomain` | string | The client domain, e.g. `demo.example.com` |
| `ice-nine-global:zoneName` | string | Registered zone owning `rootDomain` (defaults to `rootDomain`) |
| `ice-nine-global:cfAccessTeam` | string | CF Access team subdomain (used for `.cloudflareaccess.com`) |
| `ice-nine-global:descopeProjectId` | string | Descope project ID (auth context for the management key in MANAGED mode; the project itself in MANUAL mode) |
| `ice-nine-global:descopeManagementKey` | secret | Company-scoped management key; presence selects MANAGED mode |
| `ice-nine-global:descopeClientId` | string | MANUAL mode only: OIDC client ID issued by Descope |
| `ice-nine-global:descopeClientSecret` | secret | MANUAL mode only: OIDC client secret (encrypted by Pulumi) |

Set secrets via (value piped on stdin, never on the command line):
```
pulumi config set --secret ice-nine-global:descopeManagementKey
```

## Outputs

| Output | Description |
|---|---|
| `accountIdOut` | Cloudflare account ID (echo through) |
| `rootDomainOut` | Apex domain |
| `zoneId` | Cloudflare zone ID for `rootDomain` |
| `identityProviderId` | Descope IdP UUID |
| `descopeProjectIdOut` | Descope project ID (= OIDC client ID) |
| `descopeClientSecretOut` | OIDC client secret (secret output) |
| `cfAccessTeamOut` | CF Access team subdomain |

## Commands

```bash
# One-time
pulumi stack init global

# Configure
pulumi config set ice-nine-global:accountId <id>
pulumi config set ice-nine-global:rootDomain example.com
pulumi config set ice-nine-global:cfAccessTeam <team>
pulumi config set ice-nine-global:descopeProjectId <id>
pulumi config set ice-nine-global:descopeClientId <id>
pulumi config set --secret ice-nine-global:descopeClientSecret <secret>

# Plan / apply
pulumi preview
pulumi up
```
