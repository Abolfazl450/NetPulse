# GitHub repository setup / تنظیمات مخزن GitHub

Repository: https://github.com/Abolfazl450/NetPulse (public on GitHub)
Remote: `origin` -> `https://github.com/Abolfazl450/NetPulse.git`
Branch: `main` tracks `origin/main`; the commits are pushed
Releases: version 1.0.0 is published. Version 1.0.1 is prepared locally and is not published yet.

## 1. Recommended repository settings / تنظیمات پیشنهادی مخزن

- Visibility: **Public** (done).
- Default branch: **main** (done).
- License: **MIT** (the `LICENSE` file is in the repository root; GitHub detects it automatically).
- README: English in `README.md`, Persian in `README.fa.md`; both files link to each other.
- Issues: **enabled**.
- Releases: **enabled**. Version 1.0.0 is published; the 1.0.1 assets are prepared from `dist/portable` and `dist/setup` (see `RELEASE_GUIDE.md`).
- Secrets: keep the Ed25519 private key and `NETPULSE_UPDATE_SIGN_KEY` only in a secure place or in GitHub Actions Secrets. Never put them in a commit.
- Optional: in Settings > Security, enable **Private vulnerability reporting** so that `SECURITY.md` works through GitHub Security Advisories.
- Optional: add a branch protection rule for `main` (require pull request or prevent force push). The branch is already pushed.
- Do not enable GitHub Pages; the project has no website.

## 2. Suggested repository description / توضیحات پیشنهادی

English:

> Windows desktop app for live per-app internet usage monitoring and cut/reconnect control, with a signed in-app updater (NSIS) and a notify-only portable build.

Persian:

> برنامهٔ دسکتاپ ویندوز برای پایش زندهٔ مصرف اینترنت هر برنامه و قطع/وصل اینترنت برنامه‌ها، با به‌روزرسانی امن داخل برنامه (NSIS) و نسخهٔ Portable فقط‌اطلاع‌رسانی.

## 3. Suggested topics / موضوع‌های پیشنهادی

```text
windows
electron
network-monitor
internet-usage
bandwidth-monitor
firewall
portable
auto-update
electron-updater
persian
farsi
netpulse
```

## 4. Secrets rules / قواعد Secrets

`.gitignore` excludes these paths and they must stay out of Git:

- `secrets/` (Ed25519 private key)
- `dist/` (build output, EXEs and `latest.yml`)
- `backups_before_*/` (local backups)
- `build/python/`, `.venv/`, `node_modules/`, `.freebuff/`, `.cloud-attachments/`
- `NetPulse.exe` (old local launcher)
- `*.log`, `tests/tmp/`, `tests/reports/*.tmp`

Rules:

1. Do not commit executables, installers, ZIP files, keys or certificates. Put large files in GitHub Releases only.
2. Never paste keys, tokens or passwords into issues, pull requests or commit messages.
3. If a secret is committed by mistake, remove it from history and rotate the key immediately; removing it in a later commit is not enough.
4. Keep the release `latest.yml` byte-identical to `dist/setup/latest.yml`; editing it breaks the Ed25519 signature.

## 5. Remote, push and next step / Remote، Push و گام بعدی

Current state (checked on 2026-12-30):

- The local repository has remote `origin` = `https://github.com/Abolfazl450/NetPulse.git`.
- Branch `main` tracks `origin/main`; the commits on `main` are pushed.
- The GitHub repository is public, and the commits on `main` are pushed.
- Version 1.0.0 is published with tag `v1.0.0`; the `releases/latest/download` update feed is active. Version 1.0.1 is prepared locally and not published yet.

To check the state again:

```bash
git status
git remote -v
git branch -vv
git log --oneline origin/main -4
```

`origin` is already correct. Only change it if the URL changes:

```bash
git remote set-url origin https://github.com/Abolfazl450/NetPulse.git
```

Do not run `git remote add origin ...` or `git push -u origin main` again; the remote and the upstream branch already exist.

Next step (after user approval): publish the GitHub Release for version 1.0.1 with tag `v1.0.1` and the assets from `dist/setup` and `dist/portable` plus the ZIP files. Follow `RELEASE_GUIDE.md`. After publishing, check that this URL returns the signed manifest:

```text
https://github.com/Abolfazl450/NetPulse/releases/latest/download/latest.yml
```

Notes:

- Before each push, check that `git status --ignored` still lists `secrets/`, `dist/` and the backup folders as ignored.
- Use HTTPS and sign in with a GitHub personal access token or Git Credential Manager when Git asks for credentials.
- Release publication of 1.0.1 is the remaining step. It is your decision; the preparation work did not publish it.
