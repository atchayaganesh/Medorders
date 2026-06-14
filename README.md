# MedOrder – Complete Project
**Raavan Technology Pvt. Ltd. | atmart.co.in**
Prepared by Dharshika | v2.0

---

## 📁 Project Structure

```
MEDORDER/
├── Backend/
│   ├── server.js        ← Main backend (all API routes)
│   ├── db.js            ← PostgreSQL connection
│   ├── .env             ← 🔒 Secrets (never share/commit)
│   ├── .gitignore
│   └── package.json
│
└── Frontend/
    ├── index.html       ← Home / role selector
    ├── login.html       ← Sign In + Sign Up (OTP, GST, DL)
    ├── seller.html      ← Seller dashboard
    ├── buyer.html       ← Buyer order page
    ├── admin.html       ← Admin panel
    ├── styles.css       ← Shared global styles
    ├── js/
    │   └── api-config.js  ← Auto-switches localhost ↔ atmart.co.in
    └── images/
        └── logo.png
```

---

## 🚀 Setup in VS Code

### Step 1 – Install Backend Dependencies
```bash
cd Backend
npm install
```

### Step 2 – Configure .env
Open `Backend/.env` and fill in:
```
RAZORPAY_KEY_ID=rzp_live_...        ← from easy.razorpay.com → Developers → API Keys
RAZORPAY_KEY_SECRET=...             ← same page
RAZORPAY_WEBHOOK_SECRET=...         ← from RazorPay → Settings → Webhooks
DB_PASSWORD=1234                    ← your PostgreSQL password
```
Everything else (2Factor key, Merchant ID) is already filled in.

### Step 3 – Start PostgreSQL
Make sure PostgreSQL is running locally and a database named `MEDORDER` exists:
```sql
CREATE DATABASE "MEDORDER";
```
Tables are created automatically on first server start.

### Step 4 – Start Backend
```bash
cd Backend
npm run dev     # development (auto-restart)
# or
npm start       # production
```
Visit http://localhost:3000/health to confirm it's running.

### Step 5 – Open Frontend
Use **Live Server** extension in VS Code:
- Right-click `Frontend/index.html` → **Open with Live Server**
- Or open `http://127.0.0.1:5500/Frontend/index.html`

---

## 🔗 Third-Party Services

### 2Factor (OTP SMS)
| Field | Value |
|---|---|
| Dashboard | https://2factor.in |
| Login | 9865577237 |
| API Docs | https://documenter.getpostman.com/view/301893/TWDamFGh |
| Credits | Dashboard → Credits & Recharge |

### RazorPay (Payments)
| Field | Value |
|---|---|
| Dashboard | https://easy.razorpay.com |
| Merchant ID | PdNOSaktQGVMNq |
| Webhook URL | https://atmart.co.in/payment/webhook |

### Gmail (Notifications)
| Field | Value |
|---|---|
| Email | atmart.manishtech@gmail.com |
| Purpose | RazorPay invoices, renewal alerts |

### VILPOWER (Hosting)
| Field | Value |
|---|---|
| Dashboard | https://www.vilpower.in/signin/ |
| Purpose | Backend hosting & power services |

---

## 📡 All API Endpoints

| Method | Endpoint | Description |
|---|---|---|
| POST | `/send-otp` | Send OTP via 2Factor SMS |
| POST | `/verify-otp` | Verify OTP (2Factor session) |
| POST | `/verify-gst` | GST format + state code check |
| POST | `/verify-dl` | Drug License format check |
| POST | `/signup` | Register new user |
| POST | `/login` | Login user |
| GET | `/districts` | List all seller districts |
| GET | `/sellers` | List sellers (filter by district) |
| GET | `/seller-products/:id` | Get products for a seller |
| GET | `/orders/:sellerId` | Get orders for a seller |
| POST | `/orders/update` | Update order status |
| POST | `/central-ai-call` | Place order + WhatsApp link |
| POST | `/add-product` | Admin: add product |
| POST | `/map-product` | Admin: map product to seller |
| GET | `/search-products` | Search products |
| POST | `/bulk-upload` | Bulk CSV/XLSX upload |
| POST | `/payment/create-order` | Create RazorPay order |
| POST | `/payment/verify` | Verify payment signature |
| POST | `/payment/refund` | Issue refund |
| POST | `/payment/webhook` | RazorPay event webhook |
| GET | `/health` | Server health check |

---

## 🛡️ Security Checklist
- [x] All secrets in `.env` — never in code
- [x] `.env` in `.gitignore`
- [x] API auto-switches localhost ↔ atmart.co.in
- [x] RazorPay signature verified server-side
- [x] OTP expires after 10 minutes
- [x] CORS restricted to known origins
- [ ] Change passwords every 90 days (policy requirement)
- [ ] Add HTTPS/SSL before going live

---

*Powered by Manish Tech Services | atmart.co.in*
