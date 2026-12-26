# Scanning GitHub repositories

The **GitHub** page has two parts. In both, a repository is copied to this computer and gets the usual source scan: the code is read, nothing is run and nothing is ever tested online. Local folders work without any of it.

- **My repositories:** connect your GitHub account, see the repositories you allow and press **Analyze**. Off until you connect.
- **Audit a public repository:** paste a link. No account is needed.

## Audit a public repository

Paste `https://github.com/owner/repository`, with or without `.git`, a branch (`/tree/branch`) or a query. Any other host or address is refused. The repository is downloaded with no token and none of the logins saved on this machine, so a private one cannot be read this way.

Reading public code is fine. Testing the running service needs its owner's permission, and report what you find privately to the maintainers.

Every audit asks who authorized it and for the box **I am authorized to audit this repository**, which is never ticked in advance. The server refuses the request without both, and the scan keeps who authorized it, when, and the link (shown on the scan's page). **Run again** on such a scan goes back to this form with the link filled in, so it is confirmed again. (The downloaded copy is an ordinary folder: choosing it in New scan, or `omniwarrant scan` on it, scans it like any folder on this machine.)

## One-time setup: the GitHub App

OmniWarrant has no servers of its own, so it uses a GitHub App that you create once. It is not an OAuth App: the `repo` access of an OAuth App can also write to your repositories, and a GitHub App can be limited to reading.

1. Open `github.com/settings/apps/new` (or GitHub → your picture → Settings → Developer settings → GitHub Apps → New GitHub App).
2. Give it a name that is free on GitHub and any homepage address.
3. Tick **Enable Device Flow**. Under **Webhook**, untick **Active**.
4. Under **Permissions → Repository permissions**, set **Contents** to **Read-only** and **Metadata** to **Read-only**. Nothing else.
5. Keep **Only on this account**, then press **Create GitHub App**.
6. On the app's page, copy the **Client ID** (it starts with `Iv`) and the **Public link** (`github.com/apps/...`). No client secret and no private key are needed: do not generate them.
7. Press **Install App** in the app's menu, choose your account, then choose the repositories it may read.

Paste the Client ID and the public link into the GitHub page, press **Save and connect**, type the code it shows at `github.com/login/device` and approve. A copy of OmniWarrant can carry both values instead (`GITHUB_CLIENT_ID` and `GITHUB_APP_SLUG` in `src/shared/identity.ts`, empty here).

GitHub Apps give tokens that expire after a few hours and are renewed on their own. If GitHub refuses a renewal, the page asks you to connect again; to avoid expiry, turn off **User-to-server token expiration** under the app's **Optional features**.

## What is sent, and when

Opening the page reads this machine only. Every connection is in the record on Settings → Privacy, and strict offline mode refuses all of them.

| When you | Goes to | Carries |
| --- | --- | --- |
| press Connect GitHub, and while the code waits | `github.com` | the app's public client ID and the code GitHub gave |
| approve the code | `api.github.com` | your new token, to read your account name |
| open the GitHub page once connected, or press Refresh | `api.github.com` | your token, to list the repositories the app may read |
| press Analyze on your repository | `github.com` (through git) | your token in a request header, to download that repository |
| press Audit on a link | `github.com` (through git) | the repository's name; no token and no account |

No source code, finding or target data is sent to GitHub. The scan itself sends source excerpts to the AI provider chosen in Settings, as for any folder.

## On this machine

- The token is saved with the provider keys (`<data folder>/credentials.json`, sealed when encryption is on), never shown again, never in a backup, and erased by **Disconnect**. To withdraw it on GitHub too: GitHub → Settings → Applications → Authorized GitHub Apps → Revoke.
- `<data folder>/github.json` holds the client ID, the app's name, your account name and when the token expires. No secret.
- Copies are in `<data folder>/repositories/<owner>/<name>` (in lower case), and are replaced when you press Analyze or Audit again. They have no `.git` folder. Delete the folder to remove them.
- git must be installed. The copy is shallow and runs nothing: no hooks, no submodules, no filters or Git LFS, symbolic links written as plain files, https only and no redirect (`src/core/github.ts`). Tests: `tests/github.test.ts`.
