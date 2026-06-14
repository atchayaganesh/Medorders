/**
 * ╔══════════════════════════════════════════════════════════════════╗
 *   MedOrder Backend  –  v2.0
 *   Raavan Technology Pvt. Ltd.  |  atmart.co.in
 *
 *   Integrations:
 *     2Factor  → Real OTP send & verify via SMS API
 *     GST      → Format + Indian state-code validation
 *     Drug Lic → Format validation
 *     RazorPay → Order, verify, refund, webhook
 *     PostgreSQL → sellers, products, orders,,,,,,,
 *
 *   ⚠️  All secrets are in .env — nothing hardcoded here.
 * ╚══════════════════════════════════════════════════════════════════╝
 */

require('dotenv').config();

const express  = require('express');
const cors     = require('cors');
const axios    = require('axios');
const multer   = require('multer');
const csv      = require('csv-parser');
const fs       = require('fs');
const XLSX     = require('xlsx');
const Razorpay = require('razorpay');
const crypto   = require('crypto');
const pool     = require('./db');

const app  = express();
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || 'https://atmart.co.in';

// ── Middleware ────────────────────────────────────────────────────────────────
app.use(cors({
  origin: [HOST, 'http://localhost:3000', 'http://127.0.0.1:5500', 'http://127.0.0.1:5501'],
  credentials: true,
}));
app.use(express.json());

// ── RazorPay Instance ─────────────────────────────────────────────────────────
const razorpay = new Razorpay({
  key_id:     process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET,
});

// ── OTP Session Store (phone → { sessionId, expiresAt }) ─────────────────────
const otpStore = new Map();

// ── File Upload ───────────────────────────────────────────────────────────────
const upload = multer({ dest: 'uploads/' });

// ─────────────────────────────────────────────────────────────────────────────
//  DATABASE AUTO-SETUP
// ─────────────────────────────────────────────────────────────────────────────
pool.query('SELECT NOW()')
  .then(() => { console.log('✅  DB Connected'); setupDB(); })
  .catch(err => console.error('❌  DB Error:', err.message));

async function setupDB() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS sellers (
      id           SERIAL PRIMARY KEY,
      shop_name    TEXT NOT NULL,
      phone        TEXT,
      password     TEXT,
      role         TEXT DEFAULT 'seller',
      gst          TEXT DEFAULT '',
      drug_license TEXT DEFAULT '',
      district     TEXT DEFAULT '',
      village      TEXT DEFAULT '',
      is_verified  BOOLEAN DEFAULT false
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS seller_products (
      id           SERIAL PRIMARY KEY,
      seller_id    INTEGER,
      product_name TEXT NOT NULL,
      price        NUMERIC DEFAULT 0,
      priority     INTEGER DEFAULT 1
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS orders (
      id              SERIAL PRIMARY KEY,
      seller_id       INTEGER,
      item            TEXT,
      quantity        TEXT,
      status          TEXT DEFAULT 'pending',
      phone           TEXT DEFAULT '',
      address         TEXT DEFAULT '',
      delivery_option TEXT DEFAULT 'pickup',
      delivery_note   TEXT DEFAULT '',
      source          TEXT DEFAULT 'Manish Tech Services',
      created_at      TIMESTAMP DEFAULT NOW()
    )
  `);

  // Safe ALTER – silently skip if column already exists
  const alters = [
    "ALTER TABLE sellers ADD COLUMN district     TEXT DEFAULT ''",
    "ALTER TABLE sellers ADD COLUMN village      TEXT DEFAULT ''",
    "ALTER TABLE sellers ADD COLUMN gst          TEXT DEFAULT ''",
    "ALTER TABLE sellers ADD COLUMN drug_license TEXT DEFAULT ''",
    "ALTER TABLE sellers ADD COLUMN is_verified  BOOLEAN DEFAULT false",
    "ALTER TABLE sellers ADD COLUMN role         TEXT DEFAULT 'seller'",
    "ALTER TABLE orders  ADD COLUMN phone           TEXT DEFAULT ''",
    "ALTER TABLE orders  ADD COLUMN address         TEXT DEFAULT ''",
    "ALTER TABLE orders  ADD COLUMN delivery_option TEXT DEFAULT 'pickup'",
    "ALTER TABLE orders  ADD COLUMN delivery_note   TEXT DEFAULT ''",
    "ALTER TABLE orders  ADD COLUMN source          TEXT DEFAULT 'Manish Tech Services'",
    "ALTER TABLE orders  ADD COLUMN created_at      TIMESTAMP DEFAULT NOW()",
  ];
  for (const sql of alters) {
    try { await pool.query(sql); } catch (_) { /* column exists – fine */ }
  }
  console.log('✅  Tables ready');
}

// ─────────────────────────────────────────────────────────────────────────────
//  SECTION 1 ── 2Factor OTP
//  API Docs: https://documenter.getpostman.com/view/301893/TWDamFGh
// ─────────────────────────────────────────────────────────────────────────────

/**
 * POST /send-otp
 * Body: { phone: "9XXXXXXXXX" }
 */
app.post('/send-otp', async (req, res) => {
  const { phone } = req.body;
  if (!phone) return res.status(400).json({ success: false, message: 'Phone number required' });

  const clean = phone.toString().replace(/^\+91/, '').replace(/\s/g, '').trim();
  if (!/^[6-9]\d{9}$/.test(clean)) {
    return res.status(400).json({ success: false, message: 'Enter a valid 10-digit Indian mobile number' });
  }

  try {
    // 2Factor AUTOGEN endpoint – generates & sends OTP via SMS
    const url  = `https://2factor.in/API/V1/${process.env.TWOFACTOR_API_KEY}/SMS/${clean}/AUTOGEN`;
    const resp = await axios.get(url, { timeout: 8000 });

    if (resp.data.Status === 'Success') {
      otpStore.set(clean, {
        sessionId: resp.data.Details,
        expiresAt: Date.now() + 10 * 60 * 1000, // 10 min
      });
      console.log(`📲  OTP sent → ${clean}  session: ${resp.data.Details}`);
      return res.json({ success: true, message: `OTP sent to ${clean}` });
    } else {
      console.error('2Factor send error:', resp.data);
      return res.status(500).json({ success: false, message: resp.data.Details || 'Failed to send OTP' });
    }
  } catch (err) {
    console.error('send-otp error:', err.message);
    return res.status(500).json({ success: false, message: 'OTP service unavailable. Try again.' });
  }
});

/**
 * POST /verify-otp
 * Body: { phone: "9XXXXXXXXX", otp: "123456" }
 * Ref: https://documenter.getpostman.com/view/301893/TWDamFGh#5ac86c3d-878e-455fab77-f0eb2b6fa61b
 */
app.post('/verify-otp', async (req, res) => {
  const { phone, otp } = req.body;
  if (!phone || !otp) return res.status(400).json({ success: false, message: 'Phone and OTP required' });

  const clean  = phone.toString().replace(/^\+91/, '').replace(/\s/g, '').trim();
  const record = otpStore.get(clean);

  if (!record)              return res.status(400).json({ success: false, message: 'No OTP requested. Please send OTP first.' });
  if (Date.now() > record.expiresAt) {
    otpStore.delete(clean);
    return res.status(400).json({ success: false, message: 'OTP expired. Please request a new one.' });
  }

  try {
    // 2Factor verify endpoint
    const url  = `https://2factor.in/API/V1/${process.env.TWOFACTOR_API_KEY}/SMS/VERIFY/${record.sessionId}/${otp.toString().trim()}`;
    const resp = await axios.get(url, { timeout: 8000 });

    if (resp.data.Status === 'Success' && resp.data.Details === 'OTP Matched') {
      otpStore.delete(clean);
      console.log(`✅  OTP verified → ${clean}`);
      return res.json({ success: true, message: 'OTP verified successfully' });
    } else {
      return res.status(400).json({ success: false, message: 'Invalid OTP. Please try again.' });
    }
  } catch (err) {
    console.error('verify-otp error:', err.message);
    return res.status(500).json({ success: false, message: 'OTP verification failed. Try again.' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
//  SECTION 2 ── GST Verification
// ─────────────────────────────────────────────────────────────────────────────
const GST_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const STATE_CODES = {
  '01':'Jammu & Kashmir','02':'Himachal Pradesh','03':'Punjab','04':'Chandigarh',
  '05':'Uttarakhand','06':'Haryana','07':'Delhi','08':'Rajasthan','09':'Uttar Pradesh',
  '10':'Bihar','11':'Sikkim','12':'Arunachal Pradesh','13':'Nagaland','14':'Manipur',
  '15':'Mizoram','16':'Tripura','17':'Meghalaya','18':'Assam','19':'West Bengal',
  '20':'Jharkhand','21':'Odisha','22':'Chhattisgarh','23':'Madhya Pradesh',
  '24':'Gujarat','25':'Daman & Diu','26':'Dadra & Nagar Haveli','27':'Maharashtra',
  '28':'Andhra Pradesh (old)','29':'Karnataka','30':'Goa','31':'Lakshadweep',
  '32':'Kerala','33':'Tamil Nadu','34':'Puducherry','35':'Andaman & Nicobar',
  '36':'Telangana','37':'Andhra Pradesh',
};

/**
 * POST /verify-gst
 * Body: { gst: "33AAAAA0000A1Z5" }
 */
app.post('/verify-gst', (req, res) => {
  const gst = (req.body.gst || '').toString().trim().toUpperCase();
  if (!gst) return res.status(400).json({ success: false, message: 'GST number required' });

  if (!GST_REGEX.test(gst)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid GST format',
      hint: 'Expected 15-char format: 33AAAAA0000A1Z5',
    });
  }

  const stateCode = gst.substring(0, 2);
  const stateName = STATE_CODES[stateCode];
  if (!stateName) {
    return res.status(400).json({ success: false, message: `Invalid state code "${stateCode}"` });
  }

  console.log(`🧾  GST ok: ${gst} (${stateName})`);
  return res.json({ success: true, message: 'GST verified', gstin: gst, state: stateName, stateCode });
});

// ─────────────────────────────────────────────────────────────────────────────
//  SECTION 3 ── Drug License Verification
// ─────────────────────────────────────────────────────────────────────────────

/**
 * POST /verify-dl
 * Body: { dl: "TN/DRUGS/R/1/2020/12345" }
 */
app.post('/verify-dl', (req, res) => {
  const dl = (req.body.dl || '').toString().trim().toUpperCase();
  if (!dl) return res.status(400).json({ success: false, message: 'Drug License number required' });

  const DL_REGEX = /^[A-Z]{2,3}[\/\-][A-Z0-9\/\-]+[0-9]{4}[\/\-][0-9]+$/i;
  if (!DL_REGEX.test(dl)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid Drug License format',
      hint: 'Expected format: TN/DRUGS/R/1/2020/12345',
    });
  }

  console.log(`📋  Drug License ok: ${dl}`);
  return res.json({ success: true, message: 'Drug License format verified', dl });
});

// ─────────────────────────────────────────────────────────────────────────────
//  SECTION 4 ── Auth
// ─────────────────────────────────────────────────────────────────────────────

/** POST /signup */
app.post('/signup', async (req, res) => {
  try {
    const { name, phone, password, role, gst, drug, district, village } = req.body;
    if (!name || !phone || !password)
      return res.json({ success: false, message: 'Name, phone, password are required.' });

    const exists = await pool.query('SELECT id FROM sellers WHERE phone=$1', [phone]);
    if (exists.rows.length)
      return res.json({ success: false, message: 'Phone number already registered.' });

    await pool.query(
      `INSERT INTO sellers (shop_name,phone,password,role,gst,drug_license,district,village,is_verified)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [name, phone, password, role || 'buyer', gst || '', drug || '', district || '', village || '', !!(gst || drug)]
    );
    console.log(`👤  Signup: ${name} (${role})`);
    res.json({ success: true, message: 'Account created!' });
  } catch (e) {
    console.error('POST /signup:', e.message);
    res.json({ success: false, message: e.message });
  }
});

/** POST /login */
app.post('/login', async (req, res) => {
  try {
    const { phone, password } = req.body;
    const r = await pool.query(
      'SELECT * FROM sellers WHERE phone=$1 AND password=$2', [phone, password]
    );
    if (!r.rows.length)
      return res.json({ success: false, message: 'Wrong phone or password.' });
    const u = r.rows[0];
    console.log(`🔑  Login: ${u.shop_name} (${u.role})`);
    res.json({ success: true, seller: { id: u.id, name: u.shop_name, phone: u.phone, role: u.role, district: u.district, village: u.village } });
  } catch (e) {
    console.error('POST /login:', e.message);
    res.json({ success: false, message: 'Server error.' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
//  SECTION 5 ── RazorPay Payment Gateway
// ─────────────────────────────────────────────────────────────────────────────

/** POST /payment/create-order */
app.post('/payment/create-order', async (req, res) => {
  const { amount, currency = 'INR', receipt, notes = {} } = req.body;
  if (!amount) return res.status(400).json({ success: false, message: 'Amount required' });
  try {
    const order = await razorpay.orders.create({
      amount:   Math.round(Number(amount) * 100),
      currency,
      receipt:  receipt || `rcpt_${Date.now()}`,
      notes,
    });
    console.log(`💳  RazorPay order: ${order.id} ₹${amount}`);
    return res.json({
      success: true,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId: process.env.RAZORPAY_KEY_ID,
      merchantId: process.env.RAZORPAY_MERCHANT_ID,
    });
  } catch (err) {
    console.error('create-order error:', err.message);
    return res.status(500).json({ success: false, message: 'Payment order creation failed' });
  }
});

/** POST /payment/verify – HMAC-SHA256 signature check */
app.post('/payment/verify', (req, res) => {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature)
    return res.status(400).json({ success: false, message: 'All three payment fields required' });

  const expected = crypto
    .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(`${razorpay_order_id}|${razorpay_payment_id}`)
    .digest('hex');

  if (expected === razorpay_signature) {
    console.log(`✅  Payment verified: ${razorpay_payment_id}`);
    return res.json({ success: true, paymentId: razorpay_payment_id });
  } else {
    console.warn(`❌  Signature mismatch: ${razorpay_payment_id}`);
    return res.status(400).json({ success: false, message: 'Payment verification failed – signature mismatch' });
  }
});

/** POST /payment/refund */
app.post('/payment/refund', async (req, res) => {
  const { paymentId, amount } = req.body;
  if (!paymentId) return res.status(400).json({ success: false, message: 'Payment ID required' });
  try {
    const refund = await razorpay.payments.refund(paymentId, {
      amount: amount ? Math.round(Number(amount) * 100) : undefined,
    });
    console.log(`↩️  Refund: ${refund.id}`);
    return res.json({ success: true, refundId: refund.id, status: refund.status });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Refund failed: ' + err.message });
  }
});

/**
 * POST /payment/webhook
 * Configure in RazorPay Dashboard → Settings → Webhooks
 * Webhook URL: https://atmart.co.in/payment/webhook
 */
app.post('/payment/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  const secret  = process.env.RAZORPAY_WEBHOOK_SECRET || '';
  const sigHeader = req.headers['x-razorpay-signature'] || '';
  const expected  = crypto.createHmac('sha256', secret).update(req.body).digest('hex');

  if (secret && sigHeader !== expected) {
    console.warn('❌  Webhook signature invalid');
    return res.status(400).send('Invalid signature');
  }

  const event = JSON.parse(req.body);
  console.log(`🔔  Webhook: ${event.event}`);

  switch (event.event) {
    case 'payment.captured':
      // TODO: mark order paid in DB
      break;
    case 'payment.failed':
      // TODO: mark order failed in DB
      break;
    case 'refund.created':
      // TODO: update refund status in DB
      break;
  }
  res.json({ received: true });
});

// ─────────────────────────────────────────────────────────────────────────────
//  SECTION 6 ── App Routes (sellers / products / orders)
// ─────────────────────────────────────────────────────────────────────────────

/** GET /districts */
app.get('/districts', async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT DISTINCT TRIM(district) AS district FROM sellers
       WHERE district IS NOT NULL AND TRIM(district)<>'' ORDER BY district`
    );
    res.json(r.rows.map(row => row.district));
  } catch (e) { console.error('GET /districts:', e.message); res.json([]); }
});

/** GET /sellers?district=Tenkasi */
app.get('/sellers', async (req, res) => {
  try {
    const { district } = req.query;
    let q = 'SELECT id, shop_name, village, district, phone FROM sellers';
    const params = [];
    if (district && district.trim()) {
      q += ' WHERE TRIM(district) ILIKE $1';
      params.push(district.trim());
    }
    q += ' ORDER BY shop_name';
    const r = await pool.query(q, params);
    res.json(r.rows);
  } catch (e) { console.error('GET /sellers:', e.message); res.json([]); }
});

/** GET /seller-products/:sellerId */
app.get('/seller-products/:sellerId', async (req, res) => {
  try {
    const r = await pool.query(
      'SELECT product_name, price FROM seller_products WHERE seller_id=$1 ORDER BY product_name',
      [parseInt(req.params.sellerId)]
    );
    res.json(r.rows);
  } catch (e) { console.error('GET /seller-products:', e.message); res.json([]); }
});

/** GET /orders/:sellerId */
app.get('/orders/:sellerId', async (req, res) => {
  try {
    const r = await pool.query(
      'SELECT * FROM orders WHERE seller_id=$1 ORDER BY id DESC',
      [req.params.sellerId]
    );
    res.json(r.rows);
  } catch (e) { res.json([]); }
});

/** POST /orders/update */
app.post('/orders/update', async (req, res) => {
  try {
    const { orderId, status } = req.body;
    await pool.query('UPDATE orders SET status=$1 WHERE id=$2', [status, orderId]);
    res.json({ success: true });
  } catch (e) { res.json({ success: false }); }
});

/** POST /central-ai-call – place order + generate WhatsApp link */
app.post('/central-ai-call', async (req, res) => {
  try {
    const { sellerId, name, phone, address, deliveryOption, deliveryNote, items } = req.body;
    if (!sellerId)               return res.json({ message: 'Please select a seller.' });
    if (!items || !items.length) return res.json({ message: 'Cart is empty.' });
    if (!phone?.toString().trim()) return res.json({ message: 'Please enter your mobile number.' });

    const safePhone = phone.toString().trim();
    const safeName  = (name || 'Buyer').toString().trim();
    const safeAddr  = (address || '').toString().trim();
    const safeOpt   = (deliveryOption || 'pickup').toString().trim();
    const safeNote  = (deliveryNote || '').toString().trim();

    for (const obj of items) {
      await pool.query(
        `INSERT INTO orders (seller_id,item,quantity,status,phone,address,delivery_option,delivery_note,source)
         VALUES ($1,$2,$3,'pending',$4,$5,$6,$7,'Manish Tech Services')`,
        [sellerId, obj.item, obj.qty, safePhone, safeAddr, safeOpt, safeNote]
      );
    }

    const sr = await pool.query('SELECT phone, shop_name FROM sellers WHERE id=$1', [sellerId]);
    if (!sr.rows.length) return res.json({ message: 'Seller not found.' });

    const { phone: sellerPhone, shop_name: shopName } = sr.rows[0];
    if (!sellerPhone) return res.json({ message: `Order saved for ${shopName}. (No WhatsApp number on file)` });

    const icons     = { pickup: '🏪', delivery: '🚚', urgent: '⚡' };
    const itemLines = items.map(i => `  • ${i.item}  ×  ${i.qty}`).join('\n');

    const msg = [
      '🛒 *New Order – MedOrder*',
      '─────────────────────────',
      `👤 Name    : ${safeName}`,
      `📱 Phone   : ${safePhone}`,
      safeAddr ? `📍 Address : ${safeAddr}` : null,
      `${icons[safeOpt] || '📦'} Delivery : ${safeOpt}`,
      safeNote ? `📝 Note    : ${safeNote}` : null,
      '─────────────────────────',
      '*Items:*',
      itemLines,
      '─────────────────────────',
      `_Manish Tech Services | ${HOST}_`,
    ].filter(Boolean).join('\n');

    const waLink = `https://wa.me/91${sellerPhone}?text=${encodeURIComponent(msg)}`;
    res.json({ message: `Order placed with ${shopName}!`, whatsappLink: waLink });
  } catch (e) {
    console.error('POST /central-ai-call:', e.message);
    res.json({ message: 'Server error: ' + e.message });
  }
});

// ── Admin – Products ──────────────────────────────────────────────────────────

app.post('/add-product', async (req, res) => {
  try {
    await pool.query('INSERT INTO seller_products (product_name, price) VALUES ($1,$2)', [req.body.name, req.body.price]);
    res.json({ message: 'Product added.' });
  } catch (e) { res.json({ message: e.message }); }
});

app.post('/map-product', async (req, res) => {
  try {
    const { seller_id, product_name, priority } = req.body;
    await pool.query(
      'INSERT INTO seller_products (seller_id, product_name, priority) VALUES ($1,$2,$3)',
      [seller_id, product_name, priority || 1]
    );
    res.json({ message: 'Product mapped.' });
  } catch (e) { res.json({ message: e.message }); }
});

app.get('/search-products', async (req, res) => {
  try {
    const r = await pool.query(
      'SELECT DISTINCT product_name, price FROM seller_products WHERE product_name ILIKE $1 ORDER BY product_name LIMIT 20',
      [`%${req.query.q || ''}%`]
    );
    res.json(r.rows);
  } catch (e) { res.json([]); }
});

app.post('/bulk-upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.json({ message: 'No file uploaded.' });
    let rows = [];
    if (req.file.originalname.endsWith('.csv')) {
      await new Promise(resolve =>
        fs.createReadStream(req.file.path).pipe(csv()).on('data', r => rows.push(r)).on('end', resolve)
      );
    } else {
      const wb = XLSX.readFile(req.file.path);
      rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]);
    }
    let inserted = 0;
    for (const row of rows) {
      const pName = row.product_name || row['Product Name'];
      const price = parseFloat(row.price || row['Price']) || 0;
      const sName = row.seller_name  || row['Seller Name'];
      if (!pName || !sName) continue;
      const sr = await pool.query('SELECT id FROM sellers WHERE shop_name ILIKE $1', [sName]);
      if (sr.rows.length) {
        await pool.query(
          'INSERT INTO seller_products (seller_id, product_name, price) VALUES ($1,$2,$3)',
          [sr.rows[0].id, pName, price]
        );
        inserted++;
      }
    }
    try { fs.unlinkSync(req.file.path); } catch (_) {}
    res.json({ message: `Bulk upload done. ${inserted} products added.` });
  } catch (e) {
    console.error('POST /bulk-upload:', e.message);
    res.json({ message: 'Upload failed: ' + e.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
//  Health Check
// ─────────────────────────────────────────────────────────────────────────────
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'MedOrder Backend v2.0',
    host: HOST,
    timestamp: new Date().toISOString(),
    integrations: { otp: '2Factor', gst: 'Format+StateCode', payment: 'RazorPay', db: 'PostgreSQL' },
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Start
// ─────────────────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`
╔════════════════════════════════════════════════════════╗
║   MedOrder Backend v2.0  –  port ${PORT}                  ║
║   Host: ${HOST}
╠════════════════════════════════════════════════════════╣
║  /send-otp          /verify-otp     (2Factor SMS)     ║
║  /verify-gst        /verify-dl      (Validation)      ║
║  /signup            /login                            ║
║  /sellers           /districts      /seller-products  ║
║  /orders/:id        /orders/update  /central-ai-call  ║
║  /add-product       /map-product    /search-products  ║
║  /bulk-upload                                         ║
║  /payment/create-order  /verify  /refund  /webhook    ║
║  /health                                              ║
╚════════════════════════════════════════════════════════╝
  `);
});
