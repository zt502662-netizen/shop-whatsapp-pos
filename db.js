const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'shop_db.json');

const DEFAULT_ITEMS = [
  { id: 'item-aalu', name: 'Aalu', unit: 'kg', rate: 120 },
  { id: 'item-pyaaz', name: 'Pyaaz', unit: 'kg', rate: 180 },
  { id: 'item-tamatar', name: 'Tamatar', unit: 'kg', rate: 150 },
  { id: 'item-maida', name: 'Maida', unit: 'kg', rate: 160 },
  { id: 'item-besan', name: 'Besan', unit: 'kg', rate: 280 },
  { id: 'item-chawal', name: 'Chawal', unit: 'kg', rate: 320 },
  { id: 'item-kheera', name: 'Kheera', unit: 'kg', rate: 100 },
  { id: 'item-matar', name: 'Matar', unit: 'kg', rate: 220 },
  { id: 'item-chips', name: 'Chips Packet', unit: 'pcs', rate: 50 },
];

const DEFAULT_DB = {
  settings: {
    shopName: process.env.SHOP_NAME || 'Bismillah Kiryana & General Store',
    shopPhone: '',
    shopAddress: 'Main Bazar, City Center',
  },
  items: DEFAULT_ITEMS,
  bills: [],
  expenses: [],
  nextBillSeq: 1001,
};

let mongoConnected = false;
let ShopStateModel = null;

async function initDb() {
  const uri = (process.env.MONGODB_URI || '').trim();
  if (uri) {
    try {
      await mongoose.connect(uri);
      const schema = new mongoose.Schema({ _id: String, data: mongoose.Schema.Types.Mixed });
      ShopStateModel = mongoose.models.ShopState || mongoose.model('ShopState', schema);
      mongoConnected = true;
      console.log('Connected to MongoDB Atlas (Permanent Cloud Storage)');
      const doc = await ShopStateModel.findById('main_shop');
      if (!doc) {
        await ShopStateModel.create({ _id: 'main_shop', data: DEFAULT_DB });
      }
      return;
    } catch (err) {
      console.error('MongoDB connection failed, using local JSON fallback:', err.message);
    }
  }
  ensureLocalFile();
}

function ensureLocalFile() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify(DEFAULT_DB, null, 2), 'utf8');
  }
}

async function readDb() {
  if (mongoConnected && ShopStateModel) {
    const doc = await ShopStateModel.findById('main_shop').lean();
    if (doc && doc.data) return doc.data;
  }
  ensureLocalFile();
  return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
}

async function writeDb(data) {
  if (mongoConnected && ShopStateModel) {
    await ShopStateModel.findByIdAndUpdate(
      'main_shop',
      { data },
      { upsert: true, new: true }
    );
    return;
  }
  ensureLocalFile();
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, DB_FILE);
}

function getTodayDateString() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' });
}

function getCurrentTimeString() {
  return new Date().toLocaleTimeString('en-US', {
    timeZone: 'Asia/Karachi',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
}

async function createBill({
  customerName,
  customerPhone,
  items,
  paymentType = 'paid',
  paidAmount = null,
  source = 'Counter',
  rawMessage = '',
}) {
  const db = await readDb();
  const date = getTodayDateString();
  const time = getCurrentTimeString();

  const normalizedItems = (items || []).map((it) => {
    const qty = Number(it.qty) || 1;
    // Look up rate in shop's Rate List if missing or 0
    let rate = Number(it.rate) || 0;
    if (rate <= 0) {
      const matched = db.items.find(
        (r) =>
          r.name.toLowerCase() === (it.name || '').toLowerCase() ||
          (it.name || '').toLowerCase().includes(r.name.toLowerCase())
      );
      if (matched) rate = matched.rate;
    }
    const total = Math.round(qty * rate);
    return {
      name: it.name || 'Item',
      qty,
      unit: it.unit || 'pcs',
      rate,
      total,
    };
  });

  const grandTotal = normalizedItems.reduce((sum, i) => sum + i.total, 0);
  const actualPaid =
    paidAmount !== null && paidAmount !== undefined
      ? Number(paidAmount)
      : paymentType === 'udhaar'
      ? 0
      : grandTotal;
  const udhaarAmount = Math.max(0, grandTotal - actualPaid);
  const status = udhaarAmount === 0 ? 'PAID' : actualPaid === 0 ? 'UDHAAR' : 'PARTIAL';

  const seq = db.nextBillSeq || 1001;
  db.nextBillSeq = seq + 1;
  const randomCheck = Math.floor(1000 + Math.random() * 9000);
  const checkingCode = `CHK-${seq}-${randomCheck}`;

  const bill = {
    id: `bill_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
    billNumber: seq,
    checkingCode,
    date,
    time,
    createdAt: new Date().toISOString(),
    source, // 'WhatsApp Voice Note' | 'WhatsApp Text' | 'Counter'
    rawMessage,
    customerName: customerName || 'Walk-in Customer',
    customerPhone: customerPhone || '-',
    items: normalizedItems,
    grandTotal,
    paidAmount: actualPaid,
    udhaarAmount,
    status,
    paidAt: status === 'PAID' ? `${date} ${time}` : null,
  };

  db.bills.unshift(bill);
  await writeDb(db);
  return bill;
}

async function markBillPaid(billId) {
  const db = await readDb();
  const bill = db.bills.find((b) => b.id === billId);
  if (!bill) return null;
  bill.paidAmount = bill.grandTotal;
  bill.udhaarAmount = 0;
  bill.status = 'PAID';
  bill.paidAt = `${getTodayDateString()} ${getCurrentTimeString()}`;
  await writeDb(db);
  return bill;
}

async function addExpense({ title, amount }) {
  const db = await readDb();
  const expense = {
    id: `exp_${Date.now()}`,
    date: getTodayDateString(),
    time: getCurrentTimeString(),
    title: title || 'Dukan Kharcha',
    amount: Number(amount) || 0,
  };
  db.expenses.unshift(expense);
  await writeDb(db);
  return expense;
}

async function getCalendarReport() {
  const db = await readDb();
  const map = {};

  for (const b of db.bills) {
    if (!map[b.date]) {
      map[b.date] = { date: b.date, bills: 0, totalSale: 0, cashIn: 0, udhaar: 0, expenses: 0 };
    }
    map[b.date].bills += 1;
    map[b.date].totalSale += Number(b.grandTotal || 0);
    map[b.date].cashIn += Number(b.paidAmount || 0);
    map[b.date].udhaar += Number(b.udhaarAmount || 0);
  }

  for (const e of db.expenses) {
    if (!map[e.date]) {
      map[e.date] = { date: e.date, bills: 0, totalSale: 0, cashIn: 0, udhaar: 0, expenses: 0 };
    }
    map[e.date].expenses += Number(e.amount || 0);
  }

  return Object.values(map).sort((a, b) => b.date.localeCompare(a.date));
}

module.exports = {
  initDb,
  readDb,
  writeDb,
  getTodayDateString,
  getCurrentTimeString,
  createBill,
  markBillPaid,
  addExpense,
  getCalendarReport,
};
