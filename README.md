# دفترکار

اپ وب مدیریت دفتر برای شرکت‌های کوچک و متوسط: جلسات، وظایف، مخاطبین، تنخواه و تیم.
فارسی، راست‌به‌چپ، موبایل‌اول و قابل نصب به‌صورت PWA.

## نقش‌ها

- **مدیر شرکت (`owner`)**: همهٔ بخش‌ها، مدیریت دفاتر، اعضا و دسترسی تکی هر شخص به هر بخش.
- **رئیس دفتر (`office_manager`)**: میز کار دفتر خودش؛ می‌تواند جلسه، وظیفه و هزینه ثبت کند.
- **همکار (`team`)**: فقط بخش‌هایی که مدیر برایش فعال کرده است.

تنخواه یک حساب واحد در سطح شرکت است: موجودی = واریز − هزینه.
هزینهٔ بیش از موجودی یا سقف رد می‌شود. زیر ۲۰٪ سقف، هشدار ساخته می‌شود.

## اجرای محلی

پیش‌نیاز: [Bun](https://bun.sh).

```bash
bun install          # وابستگی‌ای ندارد؛ در صورت نیاز اجرا شود
bun server.js        # http://127.0.0.1:3000
```

برای تست روی گوشی در شبکهٔ محلی، روی همهٔ واسط‌ها گوش کن:

```bash
HOST=0.0.0.0 PORT=3000 bun server.js
```

داده‌ها در `data/daftarkar.sqlite` ذخیره می‌شود (این پوشه در `.gitignore` است).

### متغیرهای محیطی

| نام | پیش‌فرض | توضیح |
| --- | --- | --- |
| `PORT` | `3000` | پورت سرور محلی |
| `HOST` | `127.0.0.1` | نشانی گوش‌دادن سرور محلی |
| `DB_FILE` | `data/daftarkar.sqlite` | مسیر فایل دیتابیس محلی |
| `KAVENEGAR_API_KEY` | — | کلید کاوه‌نگار برای ارسال واقعی پیامک. بدون آن، اپ در حالت آزمایشی است و کد بازیابی در پاسخ برمی‌گردد. |
| `KAVENEGAR_TEMPLATE` | — | نام قالب (verify/lookup) کاوه‌نگار. اگر خالی باشد، از سرویس `sms/send` استفاده می‌شود. |
| `KAVENEGAR_SENDER` | — | شمارهٔ فرستنده برای سرویس `sms/send` |

نمونهٔ فایل: `.env.example`.

## تست‌ها

```bash
bun run test          # جریان کامل API روی سرور محلی
bun run test:worker   # همان API از مسیر Cloudflare Worker با D1 ساختگی
```

هر دو تست از `bun scripts/...` استفاده می‌کنند و به سرور یا شبکهٔ بیرونی نیاز ندارند.

## امنیت

- رمز فقط ۴ رقم است، بنابراین ورود محدود شده است: ۵ تلاش نادرست پشت‌سرهم → قفل ۱۵ دقیقه‌ای همان شماره.
- فراموشی رمز: حداقل ۶۰ ثانیه فاصله بین دو کد برای یک شماره؛ هر کد حداکثر ۵ تلاش نادرست دارد و بعد از آن باطل می‌شود. کد ۱۰ دقیقه اعتبار دارد.
- توکن نشست در دیتابیس به‌صورت هش SHA-256 ذخیره می‌شود، نه متن ساده.
- کوکی نشست `HttpOnly` و `SameSite=Lax` است و روی HTTPS (درخواست‌های امن) `Secure` هم دارد.
- یادآوری‌های وظیفه فقط یک بار برای هر وظیفه و هر تاریخ پیامک می‌شوند (`notifications.sms_sent_at`).

## ساختار پروژه

```
public/            فرانت‌اند بدون بیلد (app.js، styles.css، jalali.js، sw.js، آیکون‌ها، فونت‌ها)
src/api.js         همهٔ مسیرهای /api/*
src/auth.js        هش رمز، توکن، نرمال‌سازی شماره
src/sms.js         ارسال پیامک کاوه‌نگار (یا حالت آزمایشی)
src/schema.js      جدول‌های دیتابیس
src/migrate.js     ساخت جدول‌ها و ستون‌های بعدی (بی‌خطر در هر شروع)
src/db.js          آداپتور bun:sqlite برای سرور محلی
src/db-d1.js       آداپتور Cloudflare D1 برای Worker
src/seed.js        دادهٔ نمونه (اختیاری)
server.js          سرور محلی Bun
worker.js          ورودی Cloudflare Worker
deploy.manifest.json  مانیفست انتشار روی Cloudflare
```

## مستندات API

همهٔ پاسخ‌ها JSON هستند. احراز هویت با کوکی `dk_session` است.

| متد و مسیر | توضیح |
| --- | --- |
| `POST /api/auth/companies` | ساخت شرکت و مدیر (ثبت‌نام) |
| `POST /api/auth/login` | ورود با موبایل و رمز ۴ رقمی |
| `POST /api/auth/logout` | خروج |
| `POST /api/auth/forgot` | درخواست کد بازیابی (حداقل ۶۰ ثانیه فاصله) |
| `POST /api/auth/reset` | تعیین رمز جدید با کد |
| `GET /api/me` | کاربر، شرکت، دفاتر، دسترسی‌ها |
| `PATCH /api/me` | تغییر نام یا «چیدمان داشبورد» |
| `POST /api/auth/change-pin` | تغییر رمز |
| `GET/PATCH /api/company` | تنظیمات شرکت و سقف تنخواه |
| `GET/POST/DELETE /api/offices` | دفاتر |
| `GET/POST /api/offices/:id/members` | اعضای دفتر |
| `PATCH /api/offices/:id/manager` | تعیین رئیس دفتر |
| `PATCH /api/users/:id` | تغییر نقش، دسترسی، فعال/غیرفعال |
| `GET/POST/PATCH/DELETE /api/contacts` | مخاطبین (اعضای شرکت هم در فهرست هستند) |
| `GET/POST/PATCH/DELETE /api/appointments` | جلسات |
| `POST /api/appointments/:id/approval` | تأیید یا رد جلسهٔ نیازمند تأیید |
| `GET/POST/PATCH/DELETE /api/tasks` | وظایف |
| `GET /api/petty-cash/*`، `POST /api/petty-cash/deposits`، `POST /api/petty-cash/expenses` | تنخواه |
| `GET /api/dashboard` | دادهٔ داشبورد و ساخت یادآوری‌ها |
| `GET /api/notifications`، `POST /api/notifications/read-all` | اعلان‌ها |

## انتشار

روی Cloudflare Workers با D1 منتشر می‌شود. فایل `deploy.manifest.json` ورودی، ماژول‌ها و پوشهٔ `public` را تعیین می‌کند.
پایگاه داده باید با نام `DB` به Worker بایند شود. `KAVENEGAR_API_KEY` و بقیهٔ متغیرها را در تنظیمات Worker قرار دهید.

نسخه‌ها در [CHANGELOG.md](CHANGELOG.md) ثبت می‌شوند.
