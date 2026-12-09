require('dotenv').config();
const express = require('express');
const path = require('path');
const {
  initDb,
  readDb,
  writeDb,
  getTodayDateString,
  upsertRateItems,
  createBill,
  getBillByCodeOrId,
  markBillPaid,
  addExpense,
  getCalendarReport,
} = require('./db');
const { handleIncomingMessage, sendWhatsAppMessage, buildDailyReportText } = require('./whatsapp');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === process.env.VERIFY_TOKEN) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

app.post('/webhook', async (req, res) => {
  try {
    const body = req.body;
    if (body.object === 'whatsapp_business_account') {
      const message = body.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
      if (message) {
        const from = message.from;
        console.log(`Incoming WhatsApp ${message.type} from ${from}`);
        if (message.type === 'text') {
          await handleIncomingMessage(from, message.text.body, 'text');
        } else if (message.type === 'audio') {
          await handleIncomingMessage(from, '', 'audio', message.audio?.id);
        } else if (message.type === 'interactive') {
          const btnId = message.interactive?.button_reply?.id || null;
          const btnTitle = message.interactive?.button_reply?.title || '';
          await handleIncomingMessage(from, btnTitle, 'interactive', null, btnId);
        }
      }
      return res.sendStatus(200);
    }
    return res.sendStatus(404);
  } catch (err) {
    console.error('Webhook error:', err);
    return res.sendStatus(200);
  }
});

// Direct 1-click Thermal/Normal Receipt Print page (linked from WhatsApp)
app.get('/print/:code', async (req, res) => {
  const { bill, settings } = await getBillByCodeOrId(req.params.code);
  if (!bill) {
    return res.status(404).send('<h3>Bill nahi mila (Invalid Checking Code).</h3>');
  }
  const rows = bill.items
    .map(
      (it) =>
        `<tr><td>${it.name} (${it.qty} ${it.unit} × ${it.rate})</td><td style="text-align:right;">Rs.${it.total}</td></tr>`
    )
    .join('');

  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Print ${bill.checkingCode}</title>
  <style>
    body { font-family: monospace; width: 300px; margin: 16px auto; padding: 10px; font-size: 13px; color: #000; }
    h3, p { text-align: center; margin: 4px 0; }
    table { width: 100%; border-collapse: collapse; margin: 10px 0; }
    td { padding: 4px 0; border-bottom: 1px dashed #999; }
    .tot { font-size: 16px; font-weight: bold; text-align: right; margin-top: 8px; }
    .print-btn { display: block; width: 100%; padding: 10px; margin-top: 14px; background: #0f172a; color: #fff; border: none; border-radius: 6px; font-size: 14px; cursor: pointer; }
    @media print { .print-btn { display: none; } body { margin: 0; } }
  </style>
</head>
<body>
  <h3>${settings.shopName}</h3>
  <p>${settings.shopAddress || ''}</p>
  <p><strong>Code: ${bill.checkingCode}</strong></p>
  <p>${bill.date} | ${bill.time}</p>
  <p>Customer: ${bill.customerName}</p>
  <hr />
  <table>${rows}</table>
  <div class="tot">Total: Rs. ${bill.grandTotal}</div>
  <div style="text-align:right;">Status: ${bill.status}${bill.udhaarAmount > 0 ? ' (Baqi: Rs.' + bill.udhaarAmount + ')' : ''}</div>
  <hr />
  <p>Shukriya! Dobara tashreef layein.</p>
  <button class="print-btn" onclick="window.print()">🖨️ Print Raseed</button>
  <script>window.onload = function(){ setTimeout(function(){ window.print(); }, 300); };</script>
</body>
</html>`);
});

// PIN Check for Security
app.post('/api/auth', (req, res) => {
  const expected = process.env.SHOP_PIN || '1234';
  if (String(req.body.pin || '') === String(expected)) {
    return res.json({ ok: true });
  }
  res.status(401).json({ ok: false, message: 'Galat PIN code hai!' });
});

app.get('/api/dashboard', async (req, res) => {
  const db = await readDb();
  const date = req.query.date || getTodayDateString();
  const dayBills = db.bills.filter((b) => b.date === date);
  const dayExpenses = db.expenses.filter((e) => e.date === date);

  const totalSale = Number(dayBills.reduce((s, b) => s + Number(b.grandTotal || 0), 0).toFixed(2));
  const totalCash = Number(dayBills.reduce((s, b) => s + Number(b.paidAmount || 0), 0).toFixed(2));
  const totalUdhaar = Number(dayBills.reduce((s, b) => s + Number(b.udhaarAmount || 0), 0).toFixed(2));
  const totalExpense = Number(dayExpenses.reduce((s, e) => s + Number(e.amount || 0), 0).toFixed(2));

  const allUdhaar = db.bills.filter((b) => Number(b.udhaarAmount || 0) > 0);
  res.json({
    date,
    settings: db.settings,
    items: db.items,
    allUdhaar,
    stats: {
      billCount: dayBills.length,
      totalSale,
      totalCash,
      totalUdhaar,
      totalExpense,
      netCash: Number((totalCash - totalExpense).toFixed(2)),
    },
    bills: dayBills,
    expenses: dayExpenses,
  });
});

app.post('/api/bills', async (req, res) => {
  const { customerName, customerPhone, items, paymentType, paidAmount } = req.body;
  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ ok: false, message: 'Kam az kam ek item zaroori hai.' });
  }
  const bill = await createBill({
    customerName,
    customerPhone,
    items,
    paymentType,
    paidAmount,
    source: 'Counter',
  });
  res.json({ ok: true, bill });
});

app.post('/api/bills/:id/pay', async (req, res) => {
  const bill = await markBillPaid(req.params.id);
  if (!bill) return res.status(404).json({ ok: false });
  res.json({ ok: true, bill });
});

app.post('/api/expenses', async (req, res) => {
  const { title, amount } = req.body;
  if (!title || !amount) return res.status(400).json({ ok: false });
  const expense = await addExpense({ title, amount });
  res.json({ ok: true, expense });
});

app.post('/api/items', async (req, res) => {
  const { name, unit, rate, stock, shopName, shopAddress } = req.body;
  const db = await readDb();
  if (shopName) db.settings.shopName = shopName;
  if (shopAddress) db.settings.shopAddress = shopAddress;
  if (shopName || shopAddress) await writeDb(db);

  if (name && rate) {
    const out = await upsertRateItems([{ name, unit, rate, stock }]);
    return res.json({ ok: true, items: out.allItems, settings: out.settings });
  }
  res.json({ ok: true, items: db.items, settings: db.settings });
});

app.get('/api/calendar', async (req, res) => {
  const days = await getCalendarReport();
  res.json({ ok: true, days });
});

app.post('/api/simulate-whatsapp', async (req, res) => {
  const { phone, message } = req.body;
  if (!phone || !message) return res.status(400).json({ ok: false });
  await handleIncomingMessage(phone, message, 'text');
  res.json({ ok: true });
});

function startNightlyInventoryAlert() {
  setInterval(async () => {
    try {
      const pkNow = new Date().toLocaleTimeString('en-GB', {
        timeZone: 'Asia/Karachi',
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
      });
      // Trigger nightly summary & low-stock alert between 20:30 and 20:35 PKT (8:30 PM)
      if (pkNow >= '20:30' && pkNow <= '20:35') {
        const db = await readDb();
        const today = getTodayDateString();
        const ownerPhone = (process.env.OWNER_PHONE || db.settings.ownerPhone || '').trim();
        if (ownerPhone && db.settings.lastNightAlertDate !== today) {
          db.settings.lastNightAlertDate = today;
          await writeDb(db);
          const msg = buildDailyReportText(db, '🌙 *Raat 8:30 PM — Dukan Inventory aur Hisab Report*');
          await sendWhatsAppMessage(ownerPhone, msg);
          console.log('Sent nightly 8:30 PM inventory & hisab alert to', ownerPhone);
        }
      }
    } catch (err) {
      console.error('Nightly alert error:', err.message);
    }
  }, 60 * 1000);
}

const PORT = process.env.PORT || 3000;
initDb().then(() => {
  app.listen(PORT, () => {
    console.log(`Shop WhatsApp POS running at http://localhost:${PORT}`);
    startNightlyInventoryAlert();
  });
});
