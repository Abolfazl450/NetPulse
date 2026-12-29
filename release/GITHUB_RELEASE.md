# GitHub Release description - NetPulse 1.0.0 / متن توضیحات انتشار

Tag: `v1.0.0` · Title: `NetPulse 1.0.0` · Release type: public release (not draft, not pre-release)

---

## فارسی

### نت پلاس ۱.۰.۰

برنامهٔ ویندوزی پایش زندهٔ مصرف اینترنت هر برنامه و قطع/وصل اینترنت برنامه‌ها.

#### فایل‌های این انتشار (Release Assets)

| فایل | حجم (بایت) | SHA-256 |
| --- | --- | --- |
| `NetPulse-Setup-1.0.0.exe` | 135245143 | `820d70de013161f6eba881792ef2878feb8ceffe4ac4b4d165a5cfbea08667ec` |
| `NetPulse-1.0.0-portable.exe` | 121642974 | `c6d99629410923f0ac2c1a3ce142c6a45f8fb63f295b78c6a0d111d1301ce6f7` |
| `latest.yml` | — | Manifest امضاشده با Ed25519 برای آپدیت NSIS |
| `NetPulse-Setup-1.0.0.exe.blockmap` | — | مربوط به همین نصب‌کننده |

#### نصب و به‌روزرسانی

- **NSIS:** فایل `NetPulse-Setup-1.0.0.exe` را نصب کنید. به‌روزرسانی داخل برنامه با تأیید کاربر، بررسی Manifest امضاشده با Ed25519 و SHA-512 انجام می‌شود. `latest.yml` و `.blockmap` باید همراه همین نصب‌کننده در همین Release باشند.
- **Portable:** فایل `NetPulse-1.0.0-portable.exe` را اجرا کنید. نسخهٔ Portable فقط نسخهٔ جدید را اطلاع می‌دهد و چیزی دانلود یا نصب نمی‌کند؛ نسخهٔ جدید را از همین صفحه بردارید و جایگزین کنید.
- داده‌های کاربر در `%APPDATA%\NetPulse` نگه داشته می‌شوند و با نصب یا به‌روزرسانی پاک نمی‌شوند.

#### امنیت و هشدار ویندوز

- فایل‌ها با گواهی Authenticode امضا نشده‌اند (`NotSigned`). ویندوز ممکن است هشدار «ناشر ناشناس» (Unknown publisher) نشان دهد. این هشدار به دلیل نبود گواهی تجاری است؛ هیچ گواهی Self-Signed استفاده نشده است.
- پیش از اجرا، SHA-256 فایل را با جدول بالا یا `release/SHA256SUMS.txt` در مخزن بررسی کنید.
- امضای Ed25519 فایل `latest.yml` با کلید عمومی داخل برنامه بررسی می‌شود؛ تغییر Manifest یا فایل باعث رد به‌روزرسانی می‌شود.

#### تغییرات

- پایش زندهٔ مصرف اینترنت هر برنامه، تاریخچهٔ روزانه، نمودار، خروجی CSV/JSON و پشتیبان‌گیری.
- قطع/وصل اینترنت برنامه‌ها با قاعده‌های فایروال ویندوز و مدیریت پروکسی.
- فهرست مستقل برنامه‌های Firewall جدا از Live Traffic، نمایش Chrome و Firefox پشت پروکسی محلی، ادغام پردازش‌های یک فایل اجرایی و محافظت از پردازش‌ها و مسیرهای حساس ویندوز.
- نگهداری امن داده‌ها: اعتبارسنجی JSON، بازیابی از `.bak`، مهاجرت از NetWatch.
- سیستم به‌روزرسانی NSIS با بررسی پس‌زمینه، نمایش نسخه و تغییرات، دانلود با انتخاب کاربر، درصد پیشرفت، لغو/تلاش مجدد، تأیید نصب و بررسی SHA-512.
- نسخهٔ Portable فقط بررسی و اطلاع‌رسانی نسخهٔ جدید.

---

## English

### NetPulse 1.0.0

Windows desktop app for live per-app internet usage monitoring and cut/reconnect control.

#### Release assets

| File | Size (bytes) | SHA-256 |
| --- | --- | --- |
| `NetPulse-Setup-1.0.0.exe` | 135245143 | `820d70de013161f6eba881792ef2878feb8ceffe4ac4b4d165a5cfbea08667ec` |
| `NetPulse-1.0.0-portable.exe` | 121642974 | `c6d99629410923f0ac2c1a3ce142c6a45f8fb63f295b78c6a0d111d1301ce6f7` |
| `latest.yml` | — | Ed25519-signed update manifest for the NSIS build |
| `NetPulse-Setup-1.0.0.exe.blockmap` | — | Blockmap for this installer |

#### Install and update

- **NSIS:** install `NetPulse-Setup-1.0.0.exe`. In-app updates require user confirmation and are checked against the Ed25519-signed manifest and SHA-512. `latest.yml` and the `.blockmap` must be uploaded with this installer in this release.
- **Portable:** run `NetPulse-1.0.0-portable.exe`. The portable build only announces a new version; it never downloads or installs. Get the new file from this page and replace it yourself.
- User data stays in `%APPDATA%\NetPulse` and is kept on install and update.

#### Security and Windows warning

- Files are not signed with an Authenticode certificate (`NotSigned`). Windows may show an "Unknown publisher" warning. No self-signed certificate is used.
- Check the SHA-256 of each file against the table above or `release/SHA256SUMS.txt` in the repository before running it.
- The Ed25519 signature of `latest.yml` is verified with the public key embedded in the app; a modified manifest or file blocks the update.

#### Changes

- Live per-app internet usage, daily history, chart, CSV/JSON export and backup.
- Cut/reconnect per app with Windows Firewall rules and proxy handling.
- Independent Firewall app list separate from Live Traffic, Chrome and Firefox detection behind a local proxy, one row per executable, and protection for sensitive Windows processes and paths.
- Safe data handling: JSON validation, `.bak` recovery, NetWatch migration.
- NSIS update system: background check, version and release notes, user-initiated download, progress, cancel/retry, install confirmation and SHA-512 checks.
- Portable build only checks and announces new versions.

---

Full notes: `release/RELEASE_NOTES.md` · Hashes: `release/SHA256SUMS.txt` · Guide: `release/RELEASE_GUIDE.md`
