# Starlink Proxy (Bun + Hono + Axios + SQLite)

Backend proxy untuk:
- login ke upstream Starlite (`/api/sales-kit/auth/login`)
- ambil customer dari upstream
- sinkronisasi customer ke database lokal SQLite
- baca customer dari database lokal

## Upstream default

- `https://sales.starliteindonesia.com/api/sales-kit`

## Menjalankan

1. Install dependency

```bash
bun install
```

2. Set environment

```bash
cp .env.example .env
```

3. Jalankan proxy

```bash
bun run proxy
```

## Environment

- `TARGET_BASE_URL` default `https://sales.starliteindonesia.com/api/sales-kit`
- `STARLITE_EMAIL` optional (dipakai jika body login kosong)
- `STARLITE_PASSWORD` optional (dipakai jika body login kosong)
- `SQLITE_PATH` default `./data/starlink.sqlite`
- `UPSTREAM_TIMEOUT_MS` default `20000`
- `SYNC_RETRY_COUNT` default `3`
- `SYNC_RETRY_DELAY_MS` default `1500`
- `PORT` default `3000`

## Endpoint Proxy

### 1) Login

`POST /login`

Body JSON:

```json
{
  "email": "your-email@example.com",
  "password": "your-password"
}
```

Response penting:
- `session_id` untuk dipakai endpoint lain

### 2) Remote customers (passthrough)

- `GET /customers`
- `GET /customers/active`

Wajib kirim session:
- query `session_id=...`
- atau header `x-session-id: ...`

### 3) Sinkronisasi ke SQLite

- `POST /sync/customers`
- `POST /sync/customers/active`

Wajib kirim session:
- query `session_id=...`
- atau header `x-session-id: ...`

Query opsional sync:
- `page` default `1`
- `pageSize` default `50`
- `maxPages` default `100`
- filter upstream tetap didukung:
  `search,status,verified,date_start,date_end,sales_id`
- khusus `active`:
  `billing`
  `pageSize` dipaksa `10` (karena batas dari API upstream)

Perilaku sync:
- Jika request halaman timeout/5xx, sync akan retry otomatis (`SYNC_RETRY_COUNT`).
- Jika data customer sudah ada di SQLite (key `remote_id` sama), data akan **update/replace**, bukan duplicate.

### 4) Baca data lokal SQLite

`GET /customers/local` atau `GET /customer/local`

Query opsional:
- `page` default `1`
- `pageSize` default `20`
- `search`
- `status`
- `verified`
- `sales_id`
- `billing`
- `is_active` (`0` atau `1`)
- `expire_date` format `YYYY-MM-DD` (exact date)
- `expire_date_start` format `YYYY-MM-DD`
- `expire_date_end` format `YYYY-MM-DD`
- alias kompatibel: `expired_date`, `expired_date_start`, `expired_date_end`
- `due_days` (contoh `7` untuk yang jatuh tempo dalam 7 hari ke depan)

### 5) Status sinkronisasi

`GET /sync/status`

## Contoh Flow

1. Login:

```bash
curl -s -X POST http://localhost:3000/login \
  -H "content-type: application/json" \
  -d '{"email":"your-email@example.com","password":"your-password"}'
```

2. Sinkronisasi customer (gunakan `session_id`):

```bash
curl -s -X POST \
  "http://localhost:3000/sync/customers?session_id=SESSION_ID&page=1&pageSize=50&maxPages=5&search=&status=&verified=&date_start=&date_end=&sales_id="
```

3. Sinkronisasi active customer:

```bash
curl -s -X POST \
  "http://localhost:3000/sync/customers/active?session_id=SESSION_ID&page=1&pageSize=10&maxPages=100&search=&status=&billing=&verified=&date_start=&date_end=&sales_id="
```

4. Baca data lokal:

```bash
curl -s "http://localhost:3000/customer/local?page=1&pageSize=20&search=&status=&verified=&sales_id=&billing=&is_active=1"
```

5. Filter jatuh tempo 7 hari ke depan:

```bash
curl -s "http://localhost:3000/customers/local?page=1&pageSize=20&due_days=7"
```

6. Filter exact expire date:

```bash
curl -s "http://localhost:3000/customer/local?page=1&pageSize=20&expire_date=2026-03-16&is_active=1"
```
