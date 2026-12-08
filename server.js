require('dotenv').config();
const express = require('express');
const path = require('path');
const {
  initDb,
  readDb,
  writeDb,
  getTodayDateString,
  createBill,
  markBillPaid,
  addExpense,
  getCalendarReport,
} = require('./db');
const { handleIncomingMessage } = require('./whatsapp');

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
        if (message.type === 'text') {
          await handleIncomingMessage(from, message.text.body, 'text');
        } else if (message.type === 'audio') {
          await handleIncomingMessage(from, '', 'audio', message.audio?.id);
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

  const totalSale = dayBills.reduce((s, b) => s + Number(b.grandTotal || 0), 0);
  const totalCash = dayBills.reduce((s, b) => s + Number(b.paidAmount || 0), 0);
  const totalUdhaar = dayBills.reduce((s, b) => s + Number(b.udhaarAmount || 0), 0);
  const totalExpense = dayExpenses.reduce((s, e) => s + Number(e.amount || 0), 0);

  res.json({
    date,
    settings: db.settings,
    items: db.items,
    stats: {
      billCount: dayBills.length,
      totalSale,
      totalCash,
      totalUdhaar,
      totalExpense,
      netCash: totalCash - totalExpense,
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
  const { name, unit, rate, shopName, shopAddress } = req.body;
  const db = await readDb();
  if (shopName) db.settings.shopName = shopName;
  if (shopAddress) db.settings.shopAddress = shopAddress;
  if (name && rate) {
    const existing = db.items.find((i) => i.name.toLowerCase() === name.trim().toLowerCase());
    if (existing) {
      existing.rate = Number(rate);
      existing.unit = unit || existing.unit;
    } else {
      db.items.push({
        id: 'item-' + Date.now(),
        name: name.trim(),
        unit: unit || 'kg',
        rate: Number(rate),
      });
    }
  }
  await writeDb(db);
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

const PORT = process.env.PORT || 3000;
initDb().then(() => {
  app.listen(PORT, () => {
    console.log(`Shop WhatsApp POS running at http://localhost:${PORT}`);
  });
});
