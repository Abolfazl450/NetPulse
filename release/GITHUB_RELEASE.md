# GitHub Release description - NetPulse 1.0.1

Tag: `v1.0.1` · Title: `NetPulse 1.0.1` · Public release (not draft, not pre-release)

## فارسی

NetPulse 1.0.1 منتشر شد.

### تغییرات
- اصلاح محاسبهٔ مصرف دانلود و آپلود سیستم و برنامه‌ها.
- مصرف نمایش‌داده‌شده به نشست فعلی ویندوز تعلق دارد و با Restart واقعی ویندوز از صفر شروع می‌شود.
- بستن و باز کردن دوبارهٔ NetPulse یا Collector، مصرف نشست فعلی را صفر یا چند برابر نمی‌کند.
- اصلاح نسبت‌دادن مصرف به پردازش‌ها و جلوگیری از انتقال آمار PID قدیمی به پردازش جدید.
- افزودن انتخاب زبان (فارسی / English) در اولین اجرای برنامه و ذخیرهٔ انتخاب زبان.

### فایل‌های این انتشار
| فایل | SHA-256 |
| --- | --- |
| `NetPulse-Setup-1.0.1.exe` | `0e780b675c9b77b606d2151496c5f43be12bb96a014d5323a4c8d074123a08fb` |
| `NetPulse-1.0.1-portable.exe` | `f2abe3394be384b8b8bda7bf6c7dadb25da315c283412cce8042de6a08612f4c` |
| `latest.yml` | `cee69271878a19b37a5a165e485ba5e7e51cb763b9959e23171aebfae5d4bc59` |
| `NetPulse-Setup-1.0.1.exe.blockmap` | `b8de984f07e50b41e50b8234958ff984be19d8f69659ab04b5289e9c2fe6103d` |
| `NetPulse-Setup-1.0.1.zip` | `40acfa7fd3d7f373c2b6c1908c5b24e00ca2704e9364ebb22fee58aab235e445` |
| `NetPulse-Portable-1.0.1.zip` | `f394fb3370c1d8d9ed8a0155319d107aa10276c513a436cd0af34c939b886027` |

- **NSIS:** فایل `NetPulse-Setup-1.0.1.exe` را نصب کنید. `latest.yml` و `.blockmap` باید همراه همین نصب‌کننده در همین Release باشند.
- **Portable:** فایل `NetPulse-1.0.1-portable.exe` را اجرا کنید. نسخهٔ Portable فقط نسخهٔ جدید را اطلاع می‌دهد و چیزی دانلود یا نصب نمی‌کند.
- فایل‌ها با گواهی Authenticode امضا نشده‌اند (`NotSigned`)؛ ویندوز ممکن است هشدار «ناشر ناشناس» نشان دهد. امضای Ed25519 فایل `latest.yml` با کلید عمومی داخل برنامه بررسی می‌شود.

## English

NetPulse 1.0.1 released.

### Changes
- Fixed system and per-app download/upload usage calculation.
- The displayed usage belongs to the current Windows session and starts from zero after a real Windows restart.
- Closing and reopening NetPulse or the collector no longer resets or multiplies current-session usage.
- Fixed per-process attribution and prevented old PID counters from moving to a new process.
- Added the first-run language choice (Persian / English) and saved the selection.

### Release assets
| File | SHA-256 |
| --- | --- |
| `NetPulse-Setup-1.0.1.exe` | `0e780b675c9b77b606d2151496c5f43be12bb96a014d5323a4c8d074123a08fb` |
| `NetPulse-1.0.1-portable.exe` | `f2abe3394be384b8b8bda7bf6c7dadb25da315c283412cce8042de6a08612f4c` |
| `latest.yml` | `cee69271878a19b37a5a165e485ba5e7e51cb763b9959e23171aebfae5d4bc59` |
| `NetPulse-Setup-1.0.1.exe.blockmap` | `b8de984f07e50b41e50b8234958ff984be19d8f69659ab04b5289e9c2fe6103d` |
| `NetPulse-Setup-1.0.1.zip` | `40acfa7fd3d7f373c2b6c1908c5b24e00ca2704e9364ebb22fee58aab235e445` |
| `NetPulse-Portable-1.0.1.zip` | `f394fb3370c1d8d9ed8a0155319d107aa10276c513a436cd0af34c939b886027` |

- **NSIS:** install `NetPulse-Setup-1.0.1.exe`. `latest.yml` and the `.blockmap` must be uploaded with this installer in this release.
- **Portable:** run `NetPulse-1.0.1-portable.exe`. The portable build only announces a new version and never downloads or installs.
- Files are not signed with an Authenticode certificate (`NotSigned`); Windows may show an "Unknown publisher" warning. The Ed25519 signature of `latest.yml` is verified with the public key embedded in the app.

ZIP structure:
- `NetPulse-Setup-1.0.1.zip` → `Setup/NetPulse-Setup-1.0.1.exe`, `Setup/latest.yml`, `Setup/NetPulse-Setup-1.0.1.exe.blockmap`
- `NetPulse-Portable-1.0.1.zip` → `Portable/NetPulse-1.0.1-portable.exe`
