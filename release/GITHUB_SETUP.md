# GitHub repository setup / تنظیمات مخزن GitHub

Repository: https://github.com/Abolfazl450/NetPulse
Remote: `https://github.com/Abolfazl450/NetPulse.git`
Local branch: `main`

## 1. Recommended repository settings / تنظیمات پیشنهادی مخزن

- Visibility: **Public**.
- Default branch: **main**.
- License: **MIT** (the `LICENSE` file is in the repository root; GitHub detects it automatically).
- README: English in `README.md`, Persian in `README.fa.md`; both files link to each other.
- Issues: **enabled**.
- Releases: **enabled**; publish release assets from `dist/portable` and `dist/setup` (see `RELEASE_GUIDE.md`).
- Secrets: keep the Ed25519 private key and `NETPULSE_UPDATE_SIGN_KEY` only in a secure place or in GitHub Actions Secrets. Never put them in a commit.
- Optional: in Settings > Security, enable **Private vulnerability reporting** so that `SECURITY.md` works through GitHub Security Advisories.
- Optional: add a branch protection rule for `main` (require pull request or prevent force push) after the first push.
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

## 5. Connect remote and push / اتصال Remote و Push

The local repository already has commit `Prepare NetPulse 1.0.0 open-source release` on `main`. Run these commands only when you are ready to publish:

```bash
git status
git remote -v
git remote add origin https://github.com/Abolfazl450/NetPulse.git
git push -u origin main
```

If `origin` already exists with another URL:

```bash
git remote set-url origin https://github.com/Abolfazl450/NetPulse.git
git push -u origin main
```

Notes:

- Use HTTPS and sign in with a GitHub personal access token or Git Credential Manager when Git asks for credentials.
- Check that `git status --ignored` still lists `secrets/`, `dist/` and the backup folders as ignored before the first push.
- No push was done by the preparation work; publishing the repository and the Release is your decision.
- After the push: check the repository page (description, topics, MIT license, README preview), then publish the GitHub Release with assets from `dist/portable` and `dist/setup` as described in `RELEASE_GUIDE.md`.
