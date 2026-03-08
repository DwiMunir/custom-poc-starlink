# Starlink Proxy (Bun + Hono + Axios)

Backend proxy sederhana untuk:
- login ke upstream Starlite (`/api/sales-kit/auth/login`)
- simpan token per session lokal
- ambil customer dari upstream (`/api/sales-kit/customer`) lewat endpoint proxy
- ambil active customer dari upstream (`/api/sales-kit/customer/active`) lewat endpoint proxy

## Upstream default

- `https://sales.starliteindonesia.com/api/sales-kit`

## Menjalankan

1. Install dependency

```bash
bun install
```

2. (Opsional) set environment

```bash
cp .env.example .env
```

3. Jalankan proxy

```bash
bun run proxy
```

## Endpoint proxy

### 1) Login

`POST /login`

Body JSON:

```json
{
  "email": "your-email@example.com",
  "password": "your-password"
}
```

Catatan:
- Jika body kosong, proxy akan coba pakai `STARLITE_EMAIL` dan `STARLITE_PASSWORD` dari environment.

### 2) Get customers

`GET /customers`

Wajib kirim session:
- query: `session_id=...`
- atau header: `x-session-id: ...`

Query yang diteruskan ke upstream:
- `page` (default `1`)
- `pageSize` (default `10`)
- `search` (default `""`)
- `status` (default `""`)
- `verified` (default `""`)
- `date_start` (default `""`)
- `date_end` (default `""`)
- `sales_id` (default `""`)

### 3) Get active customers

`GET /customers/active`

Wajib kirim session:
- query: `session_id=...`
- atau header: `x-session-id: ...`

Query yang diteruskan ke upstream:
- `page` (default `1`)
- `pageSize` (default `10`)
- `search` (default `""`)
- `status` (default `""`)
- `billing` (default `""`)
- `verified` (default `""`)
- `date_start` (default `""`)
- `date_end` (default `""`)
- `sales_id` (default `""`)

## Contoh curl

1. Login:

```bash
curl -s -X POST http://localhost:3000/login \
  -H "content-type: application/json" \
  -d '{"email":"your-email@example.com","password":"your-password"}'
```

2. Ambil customer:

```bash
curl -s "http://localhost:3000/customers?session_id=SESSION_ID&page=1&pageSize=10&search=&status=&verified=&date_start=&date_end=&sales_id="
```

3. Ambil active customer:

```bash
curl -s "http://localhost:3000/customers/active?session_id=SESSION_ID&page=1&pageSize=10&search=&status=&billing=&verified=&date_start=&date_end=&sales_id="
```
