const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'shop_db.json');

const DEFAULT_ITEMS = [
  { id: 'item-aalu', name: 'Aalu', unit: 'kg', rate: 120, stock: null },
  { id: 'item-pyaaz', name: 'Pyaaz', unit: 'kg', rate: 180, stock: null },
  { id: 'item-tamatar', name: 'Tamatar', unit: 'kg', rate: 150, stock: null },
  { id: 'item-maida', name: 'Maida', unit: 'kg', rate: 160, stock: null },
  { id: 'item-besan', name: 'Besan', unit: 'kg', rate: 280, stock: null },
  { id: 'item-chawal', name: 'Chawal', unit: 'kg', rate: 320, stock: null },
  { id: 'item-kheera', name: 'Kheera', unit: 'kg', rate: 100, stock: null },
  { id: 'item-matar', name: 'Matar', unit: 'kg', rate: 220, stock: null },
  { id: 'item-chips', name: 'Chips Packet', unit: 'pcs', rate: 50, stock: null },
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
  paymentLogs: [],
  pendingDrafts: {},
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
  let db;
  if (mongoConnected && ShopStateModel) {
    const doc = await ShopStateModel.findById('main_shop').lean();
    if (doc && doc.data) db = doc.data;
  }
  if (!db) {
    ensureLocalFile();
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  }
  if (!db.pendingDrafts) db.pendingDrafts = {};
  if (!db.bills) db.bills = [];
  if (!db.expenses) db.expenses = [];
  if (!db.paymentLogs) db.paymentLogs = [];
  if (!db.items) db.items = DEFAULT_ITEMS;
  return db;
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

function findMatchingItem(dbItems, itemName) {
  const q = (itemName || '').trim().toLowerCase();
  if (!q) return null;
  return (
    dbItems.find((r) => r.name.toLowerCase() === q) ||
    dbItems.find((r) => q.includes(r.name.toLowerCase()) || r.name.toLowerCase().includes(q)) ||
    null
  );
}

function normalizeDraftItems(dbItems, items) {
  return (items || []).map((it) => {
    let qty = Number(it.qty) || 1;
    const matched = findMatchingItem(dbItems, it.name);
    let rate = Number(it.rate) || 0;
    let unit = (it.unit || (matched ? matched.unit : 'pcs')).toLowerCase().trim();

    if (['paav', 'pao', 'pav', 'پاؤ', 'پاوہ'].includes(unit)) {
      qty = qty * 0.25;
      unit = 'kg';
    } else if (['g', 'gm', 'gms', 'gram', 'grams', 'گرام'].includes(unit)) {
      qty = qty / 1000;
      unit = 'kg';
    } else if (matched && matched.unit) {
      unit = matched.unit;
    }

    if (rate <= 0 && matched) {
      rate = matched.rate;
    }

    const total = Number((qty * rate).toFixed(2));
    return {
      name: it.name || (matched ? matched.name : 'Item'),
      qty: Number(qty.toFixed(3)),
      unit,
      rate,
      total,
    };
  });
}

async function getPendingDraft(phone) {
  const db = await readDb();
  return db.pendingDrafts?.[phone] || null;
}

async function setPendingDraft(phone, draft) {
  const db = await readDb();
  db.pendingDrafts[phone] = draft;
  await writeDb(db);
  return draft;
}

async function clearPendingDraft(phone) {
  const db = await readDb();
  delete db.pendingDrafts[phone];
  await writeDb(db);
}

async function upsertRateItems(itemsToSave) {
  const db = await readDb();
  const saved = [];

  for (const raw of itemsToSave || []) {
    const cleanName = (raw.name || '').trim();
    if (!cleanName) continue;
    const rate = Number(raw.rate);
    const unit = (raw.unit || 'kg').trim() || 'kg';
    const hasStock = raw.stock !== null && raw.stock !== undefined && raw.stock !== '' && !Number.isNaN(Number(raw.stock));
    const stockVal = hasStock ? Number(Number(raw.stock).toFixed(2)) : null;

    let existing = findMatchingItem(db.items, cleanName);
    if (existing) {
      if (!Number.isNaN(rate) && rate > 0) existing.rate = rate;
      if (unit) existing.unit = unit;
      if (hasStock) existing.stock = stockVal;
      saved.push({ ...existing });
    } else {
      const newItem = {
        id: 'item-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
        name: cleanName,
        unit,
        rate: !Number.isNaN(rate) && rate > 0 ? rate : 0,
        stock: stockVal,
      };
      db.items.push(newItem);
      saved.push(newItem);
    }
  }

  await writeDb(db);
  return { saved, allItems: db.items, settings: db.settings };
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

  const normalizedItems = normalizeDraftItems(db.items, items).map((it) => {
    const matched = findMatchingItem(db.items, it.name);
    let remainingStock = null;
    if (matched && matched.stock !== null && matched.stock !== undefined) {
      matched.stock = Math.max(0, Number((Number(matched.stock) - it.qty).toFixed(2)));
      remainingStock = matched.stock;
    }
    return { ...it, remainingStock };
  });

  const grandTotal = Number(normalizedItems.reduce((sum, i) => sum + i.total, 0).toFixed(2));
  const actualPaid =
    paidAmount !== null && paidAmount !== undefined
      ? Number(paidAmount)
      : paymentType === 'udhaar'
      ? 0
      : grandTotal;
  const udhaarAmount = Math.max(0, Number((grandTotal - actualPaid).toFixed(2)));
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
    source,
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

async function getBillByCodeOrId(codeOrId) {
  const db = await readDb();
  const q = (codeOrId || '').trim().toLowerCase();
  const bill = db.bills.find(
    (b) => b.checkingCode.toLowerCase() === q || b.id.toLowerCase() === q
  );
  return { bill, settings: db.settings };
}

async function getCustomerUdhaarSummary(nameQuery) {
  const db = await readDb();
  const q = (nameQuery || '').trim().toLowerCase();
  if (!q) return { matchedName: '', bills: [], totalUdhaar: 0 };
  const bills = (db.bills || []).filter(
    (b) => Number(b.udhaarAmount || 0) > 0 && b.customerName.toLowerCase().includes(q)
  );
  const totalUdhaar = Number(bills.reduce((s, b) => s + Number(b.udhaarAmount || 0), 0).toFixed(2));
  const matchedName = bills.length > 0 ? bills[0].customerName : nameQuery.trim();
  return { matchedName, bills, totalUdhaar };
}

async function applyCustomerPayment(nameQuery, cashAmount = null) {
  const db = await readDb();
  const q = (nameQuery || '').trim().toLowerCase();
  // Sort oldest first (FIFO) so oldest udhaar bills settle first
  const unpaid = (db.bills || [])
    .filter((b) => Number(b.udhaarAmount || 0) > 0 && b.customerName.toLowerCase().includes(q))
    .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));

  if (unpaid.length === 0) return { ok: false, paidNow: 0, remaining: 0, customerName: nameQuery };

  const totalBefore = Number(unpaid.reduce((s, b) => s + Number(b.udhaarAmount || 0), 0).toFixed(2));
  let toApply = cashAmount === null || cashAmount === undefined ? totalBefore : Math.min(Number(cashAmount) || 0, totalBefore);
  const paidNow = Number(toApply.toFixed(2));
  const nowStr = `${getTodayDateString()} ${getCurrentTimeString()}`;

  for (const b of unpaid) {
    if (toApply <= 0) break;
    const due = Number(b.udhaarAmount || 0);
    const take = Math.min(due, toApply);
    b.paidAmount = Number((Number(b.paidAmount || 0) + take).toFixed(2));
    b.udhaarAmount = Number((due - take).toFixed(2));
    b.status = b.udhaarAmount <= 0 ? 'PAID' : 'PARTIAL';
    if (b.status === 'PAID') b.paidAt = nowStr;
    toApply = Number((toApply - take).toFixed(2));
  }

  const remaining = Number((totalBefore - paidNow).toFixed(2));
  db.paymentLogs.unshift({
    id: 'pay_' + Date.now(),
    date: getTodayDateString(),
    time: getCurrentTimeString(),
    customerName: unpaid[0].customerName,
    paidNow,
    remaining,
    type: remaining === 0 ? 'FULL PAY' : 'HALF PAY',
  });

  await writeDb(db);
  return { ok: true, customerName: unpaid[0].customerName, paidNow, remaining, totalBefore };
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
  normalizeDraftItems,
  getPendingDraft,
  setPendingDraft,
  clearPendingDraft,
  upsertRateItems,
  createBill,
  getBillByCodeOrId,
  getCustomerUdhaarSummary,
  applyCustomerPayment,
  markBillPaid,
  addExpense,
  getCalendarReport,
};
