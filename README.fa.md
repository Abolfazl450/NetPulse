# نت پلاس (NetPulse)

نت پلاس یک برنامهٔ دسکتاپ ویندوز است که مصرف اینترنت هر برنامه را به‌صورت زنده نشان می‌دهد و می‌تواند اینترنت برنامه‌های انتخاب‌شده را با قاعده‌های فایروال ویندوز قطع یا وصل کند.

[English](README.md)

## امکانات

- نمایش زندهٔ سرعت دریافت/ارسال و مصرف هر برنامه و پروسه.
- تاریخچهٔ روزانه، نمودار ساعتی، خروجی CSV/JSON و پشتیبان‌گیری.
- قطع و وصل اینترنت برنامه‌های انتخاب‌شده (قاعده‌های فایروال ویندوز و مدیریت پروکسی).
- نگهداری امن داده‌ها: اعتبارسنجی ساختاری، بازیابی از `.bak`، پشتیبان‌گیری قبل از پاک‌سازی و مهاجرت NetWatch به NetPulse.
- به‌روزرسانی:
  - **نصب‌کنندهٔ NSIS:** بررسی پس‌زمینه، نمایش نسخهٔ فعلی و جدید و تغییرات، دانلود و نصب فقط با تأیید کاربر، Manifest امضاشده با Ed25519، بررسی SHA-512، لغو و تلاش مجدد.
  - **نسخهٔ Portable:** فقط بررسی و اطلاع‌رسانی نسخهٔ جدید. این نسخه چیزی دانلود یا نصب نمی‌کند. فایل جدید را از GitHub Releases دریافت کنید و خودتان جایگزین کنید.

## دانلود

فایل‌ها را از [GitHub Releases](https://github.com/Abolfazl450/NetPulse/releases) دریافت کنید:

- `NetPulse-Setup-1.0.0.exe` - نصب‌کننده (NSIS، برای کاربر جاری).
- `NetPulse-1.0.0-portable.exe` - نسخهٔ Portable بدون نصب.
- `latest.yml` و `NetPulse-Setup-1.0.0.exe.blockmap` - فایل‌های لازم برای بررسی به‌روزرسانی NSIS.

> **هشدار ویندوز:** فایل‌های انتشار هنوز با گواهی Authenticode امضا نشده‌اند. ویندوز ممکن است هشدار «ناشر ناشناس» نشان دهد. پیش از اجرا، مقدار SHA-256 را با توضیحات انتشار یا فایل `release/SHA256SUMS.txt` بررسی کنید.

## داده‌های کاربر

داده‌ها در `%APPDATA%\NetPulse` نگهداری می‌شوند و با به‌روزرسانی یا جایگزینی فایل Portable پاک نمی‌شوند. فایل‌ها هنگام بارگذاری بررسی می‌شوند؛ فایل خراب در `backups/` نگه داشته می‌شود و در صورت امکان از `.bak` بازیابی می‌شود.

## اجرا از سورس

نیازمندی‌ها: ویندوز ۱۰/۱۱ ۶۴بیتی، Node.js نسخهٔ ۲۲ یا جدیدتر، Python 3.14 با `psutil` در `.venv`.

```powershell
npm install
npm start
```

## ساخت فایل‌های انتشار

```powershell
# NSIS و Portable، خروجی نهایی در dist/portable و dist/setup
npm run dist

# فقط یک خروجی
npm run dist:nsis
npm run dist:portable
```

Manifest به‌روزرسانی NSIS با Ed25519 امضا می‌شود. کلید خصوصی را به یکی از این روش‌ها بدهید:

- `NETPULSE_UPDATE_SIGN_KEY` - PEM کدشده با base64 (پیشنهادی برای Secrets در CI).
- `NETPULSE_UPDATE_SIGN_KEY_FILE` - مسیر فایل PEM.
- فقط Build محلی: `secrets/update-signing-key.pem` (در Git نیست و داخل بسته قرار نمی‌گیرد).

کلید عمومی داخل `update-core.js` قرار دارد. اثر انگشت کلید عمومی و اطلاعات Build در `release/VERSION.md` و `release/BUILD_INFO.json` است.

ساختار `dist` بعد از Build:

```text
dist/
├── portable/
│   ├── NetPulse-1.0.0-portable.exe
│   └── README.txt
└── setup/
    ├── NetPulse-Setup-1.0.0.exe
    ├── latest.yml
    ├── NetPulse-Setup-1.0.0.exe.blockmap
    └── README.txt
```

فایل‌های آماده‌سازی انتشار (Release Notes، چک‌لیست، Hash، راهنما) در `release/` هستند. فایل اجرایی در `release/` قرار نمی‌گیرد.

## تست‌ها

```powershell
npm test
```

- تست واحد: `tests/unit/update-core.test.js` (امضای Manifest، SHA-512، مسیر، نسخه و URL).
- تست یکپارچهٔ UI: `tests/integration/update-ui.test.cjs` (Electron واقعی با سرور محلی و دادهٔ موقت؛ جریان NSIS و Portable؛ هیچ نصب‌کننده‌ای اجرا نمی‌شود).
- بررسی انتشار: `tests/integration/verify-release.test.js` (ساختار dist، امضای Manifest، Hash و بررسی رمزها).
- گزارش تست‌ها در `tests/reports/last-run.txt` ذخیره می‌شود.

تست‌ها از پوشه‌های موقت و سرور محلی استفاده می‌کنند و دادهٔ واقعی کاربر، پروکسی یا فایروال سیستم را تغییر نمی‌دهند. راهنما: `tests/README.md`.

## ساختار پروژه

- `main.js` - پردازش اصلی Electron، ذخیرهٔ داده، فایروال/پروکسی و منطق به‌روزرسانی.
- `preload.js` - پل امن IPC برای صفحه.
- `update-core.js` - امضا و بررسی Ed25519 و کمک‌تابع‌های SHA-512.
- `renderer/` - رابط کاربری، تم‌ها و ترجمه‌ها (فارسی/انگلیسی).
- `collector/collector.py` - کالکتور پایتون مصرف ترافیک.
- `build/` - اسکریپت‌ها و منابع Build.
- `tests/` - تست‌ها، اسکریپت‌ها و گزارش‌ها.
- `release/` - Release Notes، Changelog، چک‌لیست و راهنماها.
- `dist/` - فقط فایل‌های نهایی انتشار (تولیدشده، در Git نیست).
- `secrets/` - کلید خصوصی محلی (در Git نیست و داخل بسته نمی‌رود).

## امنیت

- Manifest به‌روزرسانی پیش از بررسی، دانلود و نصب با Ed25519 بررسی می‌شود.
- SHA-512 فایل نصب‌کنندهٔ دانلودشده پیش از نصب بررسی می‌شود.
- به‌روزرسانی از HTTPS و آدرس رسمی GitHub Releases همین پروژه استفاده می‌کند.
- راهنمای نگهداری کلید و گزارش آسیب‌پذیری: [SECURITY.md](SECURITY.md).

## پیوندها

- مخزن: https://github.com/Abolfazl450/NetPulse
- گزارش مشکل: https://github.com/Abolfazl450/NetPulse/issues
- انتشارها: https://github.com/Abolfazl450/NetPulse/releases

## مجوز

MIT - فایل [LICENSE](LICENSE). مجوز وابستگی‌های اصلی بررسی شد؛ همهٔ وابستگی‌های اجرایی مجوز MIT یا ISC دارند.
