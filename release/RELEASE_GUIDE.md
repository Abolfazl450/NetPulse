# Release guide (Portable and NSIS) / راهنمای انتشار

## فارسی

### ۱. آماده‌سازی نسخه
1. شمارهٔ نسخه را در `package.json` بالا ببرید (مثلاً `1.0.1`).
2. `CHANGELOG.md`، `release/CHANGELOG.md` و `release/RELEASE_NOTES.md` را به‌روز کنید. متن `release/RELEASE_NOTES.md` هنگام Build وارد `latest.yml` می‌شود و در برنامه نمایش داده می‌شود.
3. مطمئن شوید کلید خصوصی Ed25519 در Git یا `dist` نیست. برای CI این متغیرها را در Secrets بگذارید:
   - `NETPULSE_UPDATE_SIGN_KEY` = محتوای PEM کدشده با base64، یا
   - `NETPULSE_UPDATE_SIGN_KEY_FILE` = مسیر فایل PEM.
   برای Build محلی، فایل `secrets/update-signing-key.pem` استفاده می‌شود. کلید عمومی داخل `update-core.js` است و باید با کلید خصوصی جفت باشد؛ در غیر این صورت Build متوقف می‌شود.
4. تست‌ها را اجرا کنید: `npm test`.

### ۲. ساخت
- هر دو خروجی: `npm run dist`
- فقط NSIS: `npm run dist:nsis`
- فقط Portable: `npm run dist:portable`

اسکریپت `build/build-release.js` پوشهٔ `dist` قبلی را پاک می‌کند و فقط این ساختار را می‌سازد:

```text
dist/
├── portable/
│   ├── NetPulse-<version>-portable.exe
│   └── README.txt
└── setup/
    ├── NetPulse-Setup-<version>.exe
    ├── latest.yml
    ├── NetPulse-Setup-<version>.exe.blockmap
    └── README.txt
```

`latest.yml` در Build NSIS با Ed25519 امضا می‌شود. خط اول آن `# netpulse-ed25519-signature: ...` است و امضا روی تمام بایت‌های بعد از خط اول است. `electron-updater` نسخهٔ ۶.۸.۱۱ این کامنت YAML را نادیده می‌گیرد و برنامه امضا را قبل از استفاده بررسی می‌کند.

خروجی‌های نهایی:
- `release/BUILD_INFO.json` (نسخه، حجم، SHA-256، وضعیت Authenticode، امضای Manifest)
- `release/SHA256SUMS.txt`
- `dist/portable/README.txt` و `dist/setup/README.txt`

### ۳. انتشار Portable
1. کل پوشهٔ `dist/portable` را ZIP یا RAR کنید (یا فقط EXE و README.txt را).
2. فایل ZIP و در صورت نیاز EXE را به‌عنوان Release Asset در GitHub Releases بارگذاری کنید.
3. نسخهٔ Portable فقط بررسی و اطلاع‌رسانی می‌کند؛ چیزی دانلود یا نصب نمی‌کند. کاربر فایل جدید را از صفحهٔ Releases می‌گیرد و خودش جایگزین می‌کند. پوشهٔ Portable دست‌کاری نمی‌شود.

### ۴. انتشار NSIS (و سیستم آپدیت)
1. در GitHub Release این فایل‌ها را با هم بارگذاری کنید:
   - `NetPulse-Setup-<version>.exe`
   - `latest.yml` (همان فایل امضاشدهٔ `dist/setup`)
   - `NetPulse-Setup-<version>.exe.blockmap`
   - در صورت تمایل فایل Portable یا ZIP آن
2. Release را منتشر کنید (Draft یا Pre-release نباشد) تا آدرس زیر به آن اشاره کند:
   `https://github.com/Abolfazl450/NetPulse/releases/latest/download/latest.yml`
3. `latest.yml` را دستی ویرایش نکنید؛ هر تغییری امضای Ed25519 را باطل می‌کند و برنامه به‌روزرسانی را رد می‌کند.
4. فایل‌های نسخه‌های قبلی را با فایل‌های جدید ترکیب نکنید. `latest.yml` و `.blockmap` باید مربوط به همان Installer باشند.
5. پس از انتشار، با یک مرورگر یا `curl` بررسی کنید که `latest.yml` در دسترس است و خط امضا و SHA-512 دارد.

### ۵. امضای Authenticode (اختیاری)
- در حال حاضر گواهی Authenticode وجود ندارد و فایل‌ها `NotSigned` هستند. ویندوز ممکن است هشدار «ناشر ناشناس» نشان دهد. این موضوع در README و توضیحات انتشار ذکر شده است.
- هرگز گواهی Self-Signed را به‌عنوان گواهی معتبر ناشر استفاده نکنید.
- اگر بعداً گواهی معتبر تهیه شد، با تنظیمات امضای electron-builder (مثلاً `WIN_CSC_LINK` و `WIN_CSC_KEY_PASSWORD`) Build کنید. electron-builder فایل‌ها را امضا می‌کند و `publisherName` را در `app-update.yml` می‌نویسد؛ بررسی Ed25519 و SHA-512 همچنان فعال می‌ماند.

### ۶. بررسی‌های دستی پس از انتشار
- روی ویندوز، نسخهٔ NSIS قبلی را نصب کنید و به‌روزرسانی به نسخهٔ جدید را تأیید کنید. باید داده‌های `%APPDATA%\NetPulse` حفظ شوند.
- نسخهٔ Portable را اجرا کنید و اعلان نسخهٔ جدید و دکمهٔ «مشاهده نسخه جدید» را بررسی کنید.
- این بررسی‌های دستی در تست‌های خودکار انجام نشده‌اند؛ در چک‌لیست `release/CHECKLIST.md` ثبت شده‌اند.

---

## English

### 1. Prepare the version
1. Bump the version in `package.json` (for example `1.0.1`).
2. Update `CHANGELOG.md`, `release/CHANGELOG.md` and `release/RELEASE_NOTES.md`. `release/RELEASE_NOTES.md` is put into `latest.yml` at build time and shown in the app.
3. Make sure the Ed25519 private key is not in Git or `dist`. For CI use Secrets:
   - `NETPULSE_UPDATE_SIGN_KEY` = base64 encoded PEM content, or
   - `NETPULSE_UPDATE_SIGN_KEY_FILE` = path to the PEM file.
   Local builds use `secrets/update-signing-key.pem`. The public key is embedded in `update-core.js`; the build fails if the key pair does not match.
4. Run `npm test`.

### 2. Build
- Both targets: `npm run dist`
- NSIS only: `npm run dist:nsis`
- Portable only: `npm run dist:portable`

`build/build-release.js` removes the old `dist` and creates only the structure shown above. The NSIS build signs `latest.yml` with Ed25519. Line 1 is `# netpulse-ed25519-signature: ...`; the signature covers all bytes after line 1. `electron-updater` 6.8.11 ignores this YAML comment and the app verifies the signature before use.

### 3. Publish the Portable build
1. Zip the whole `dist/portable` folder (or just the EXE and README.txt).
2. Upload the ZIP (and EXE if you want) as GitHub Release Assets.
3. The portable build only checks and notifies. It never downloads, installs, or changes its folder. Users get the new file from GitHub Releases and replace it themselves.

### 4. Publish the NSIS build (and update feed)
1. Upload these files to the same GitHub Release:
   - `NetPulse-Setup-<version>.exe`
   - `latest.yml` (the signed file from `dist/setup`)
   - `NetPulse-Setup-<version>.exe.blockmap`
   - optionally the portable file or its ZIP
2. Publish the release (not Draft, not Pre-release) so that this URL resolves to it:
   `https://github.com/Abolfazl450/NetPulse/releases/latest/download/latest.yml`
3. Do not edit `latest.yml` by hand; any change breaks the Ed25519 signature and the app rejects the update.
4. Do not mix files from older versions. `latest.yml` and the `.blockmap` must belong to the same installer.
5. After publishing, check that `latest.yml` is reachable and contains the signature line and SHA-512.

### 5. Authenticode (optional)
- There is no Authenticode certificate yet; files are reported as `NotSigned`. Windows may show an "Unknown publisher" warning. This is documented in the README and release notes.
- Never use a self-signed certificate as a trusted publisher certificate.
- If a valid certificate is available later, configure electron-builder signing (`WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` or equivalent). electron-builder signs the files and writes `publisherName` to `app-update.yml`; Ed25519 and SHA-512 checks stay active.

### 6. Manual checks after publishing
- Install the previous NSIS version and accept the update to the new version. `%APPDATA%\NetPulse` data must be preserved.
- Run the portable build and check the update notice and "View new version" button.
- These manual checks are not automated; they are listed in `release/CHECKLIST.md`.
