const {
  readDb,
  normalizeDraftItems,
  getPendingDraft,
  setPendingDraft,
  clearPendingDraft,
  writeDb,
  getTodayDateString,
  createBill,
  getCustomerUdhaarSummary,
  applyCustomerPayment,
  markBillPaid,
  upsertRateItems,
} = require('./db');

async function callWhatsAppApi(payload) {
  const token = (process.env.WHATSAPP_TOKEN || '').trim();
  const phoneNumberId = (process.env.PHONE_NUMBER_ID || '').trim();

  if (!token || !phoneNumberId || token.startsWith('your_')) {
    console.log(`[WhatsApp Demo Mode -> ${payload.to}]:\n${JSON.stringify(payload, null, 2)}\n`);
    return { ok: true, demo: true };
  }

  try {
    const res = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) console.error('WhatsApp API Error:', data);
    return { ok: res.ok, data };
  } catch (err) {
    console.error('WhatsApp Network Error:', err);
    return { ok: false, error: err.message };
  }
}

async function sendWhatsAppMessage(to, text) {
  return callWhatsAppApi({
    messaging_product: 'whatsapp',
    to,
    type: 'text',
    text: { body: text },
  });
}

async function sendWhatsAppButtons(to, bodyText, buttons) {
  return callWhatsAppApi({
    messaging_product: 'whatsapp',
    to,
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: bodyText },
      action: {
        buttons: buttons.map((b) => ({
          type: 'reply',
          reply: { id: b.id, title: b.title.slice(0, 20) },
        })),
      },
    },
  });
}

async function transcribeWhatsAppAudio(mediaId) {
  const groqKey = (process.env.GROQ_API_KEY || '').trim();
  const waToken = (process.env.WHATSAPP_TOKEN || '').trim();
  if (!groqKey || !waToken || !mediaId) return null;

  try {
    const metaRes = await fetch(`https://graph.facebook.com/v21.0/${mediaId}`, {
      headers: { Authorization: `Bearer ${waToken}` },
    });
    const metaJson = await metaRes.json();
    if (!metaJson.url) return null;

    const audioRes = await fetch(metaJson.url, {
      headers: { Authorization: `Bearer ${waToken}`, 'User-Agent': 'Mozilla/5.0' },
    });
    if (!audioRes.ok) return null;
    const arrayBuffer = await audioRes.arrayBuffer();

    const formData = new FormData();
    formData.append('file', new Blob([arrayBuffer], { type: 'audio/ogg' }), 'voice.ogg');
    formData.append('model', 'whisper-large-v3');
    formData.append('language', 'ur');
    formData.append(
      'prompt',
      'لیز کا پیکٹ، بسکٹ، ریو، آلو، پیاز، ٹماٹر، کھیرا، میدہ، بیسن، چاول، باسمتی، مٹر، ایک پاؤ، ڈیڑھ پاؤ، تین پاؤ، آدھا پاؤ، پاوہ، آدھا کلو، سوا کلو، ڈیڑھ کلو، کلو، اسٹاک، ریٹ لسٹ، کوڈ 123، کوڈ 1234، اوکے، چینج، روپے، بل، ادھار، کیش، نام'
    );

    const groqRes = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${groqKey}` },
      body: formData,
    });
    const groqJson = await groqRes.json();
    return groqJson.text ? groqJson.text.trim() : null;
  } catch (err) {
    console.error('Voice Transcription Error:', err);
    return null;
  }
}

async function callAIJson(systemPrompt, userMessage) {
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  const groqKey = (process.env.GROQ_API_KEY || '').trim();
  if (!geminiKey && !groqKey) return null;

  let rawJsonText = null;

  if (geminiKey) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${geminiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userMessage }] }],
            generationConfig: {
              temperature: 0.1,
              responseMimeType: 'application/json',
            },
          }),
        }
      );
      const data = await res.json();
      rawJsonText = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    } catch (err) {
      console.error('Gemini Error:', err);
    }
  }

  if (!rawJsonText && groqKey) {
    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${groqKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'openai/gpt-oss-120b',
          temperature: 0.1,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userMessage },
          ],
        }),
      });
      const data = await res.json();
      rawJsonText = data.choices?.[0]?.message?.content?.trim();
    } catch (err) {
      console.error('Groq Error:', err);
    }
  }

  if (!rawJsonText) return null;
  try {
    const cleaned = rawJsonText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
    return JSON.parse(cleaned);
  } catch (err) {
    console.error('JSON Parse Failed:', rawJsonText);
    return null;
  }
}

function extractShortcutCode(rawText) {
  const t = (rawText || '').trim();
  // Match leading "12 Zohaib" or "1 2 Zohaib"
  const lead = t.match(/^(?:code\s*)?(1\s*2)(?:\s+(.+))?$/i);
  if (lead) {
    return { code: '12', cleanText: (lead[2] || '').trim() };
  }
  // Match trailing digits even if spaced like "1 2 3 4", "1 2 3", "1 2", "999"
  const m = t.match(/(?:code\s*)?((?:\d\s*){2,4})[.،!?\s]*$/i);
  if (!m) return { code: '', cleanText: t };
  const digits = m[1].replace(/\s+/g, '');
  if (['1234', '123', '12', '999'].includes(digits)) {
    const cleanText = t.slice(0, m.index).trim();
    return { code: digits, cleanText };
  }
  return { code: '', cleanText: t };
}

async function formatUdhaarReply(db, filterName = '') {
  const unpaid = (db.bills || []).filter((b) => Number(b.udhaarAmount || 0) > 0);
  const cleanFilter = (filterName || '').replace(/^(udhaar|khata|hisab|check|dikhao|batao)\s*/i, '').trim();

  if (!cleanFilter) {
    if (unpaid.length === 0) return { text: `✅ Abhi kisi ka koi udhaar baqi nahi hai.`, matchedCustomer: null };
    // Group by customerName
    const grouped = {};
    for (const b of unpaid) {
      const key = (b.customerName || 'Unknown').trim();
      const norm = key.toLowerCase();
      if (!grouped[norm]) grouped[norm] = { name: key, count: 0, total: 0 };
      grouped[norm].count += 1;
      grouped[norm].total = Number((grouped[norm].total + Number(b.udhaarAmount || 0)).toFixed(2));
    }
    const list = Object.values(grouped).sort((a, b) => b.total - a.total);
    const grand = Number(list.reduce((s, g) => s + g.total, 0).toFixed(2));
    const lines = list
      .slice(0, 30)
      .map((g, i) => `${i + 1}. *${g.name}* (${g.count} baar) — Baqi: *Rs. ${g.total}*`)
      .join('\n');
    return {
      text: `📒 *Udhaar Khata (${list.length} Customers)*\n\n${lines}\n\n💰 *Kul Baqi Udhaar: Rs. ${grand}*\n\n_Kisi ek ka hisab dekhne ya pay karne ke liye likhein: *12 Zohaib*_`,
      matchedCustomer: null,
    };
  }

  const filtered = unpaid.filter((b) => b.customerName.toLowerCase().includes(cleanFilter.toLowerCase()));
  if (filtered.length === 0) {
    return { text: `✅ *${cleanFilter}* ke naam koi udhaar baqi nahi hai.`, matchedCustomer: null };
  }

  const customerName = filtered[0].customerName;
  const total = Number(filtered.reduce((s, b) => s + Number(b.udhaarAmount || 0), 0).toFixed(2));
  const lines = filtered
    .slice(0, 15)
    .map((b, i) => {
      const itemLines = (b.items || [])
        .map((it) => `  • ${it.name} (${it.qty} ${it.unit}) — Rs. ${it.total}`)
        .join('\n');
      const paidAmt = Number(b.paidAmount || 0);
      const grand = Number(b.grandTotal || 0);
      const payLine = paidAmt > 0
        ? `🧾 *Total Bill:* Rs. ${grand}\n💵 *Cash Diya Tha:* Rs. ${paidAmt}\n📌 *Baqi Udhaar:* Rs. ${b.udhaarAmount}`
        : `📌 *Total Udhaar:* Rs. ${b.udhaarAmount}`;
      return (
        `*Bill #${i + 1}*\n` +
        `👤 *Naam:* ${b.customerName}\n` +
        `📅 *Date:* ${b.date}\n` +
        `⏰ *Time:* ${b.time}\n` +
        `📦 *Saman:*\n${itemLines}\n` +
        `${payLine}`
      );
    })
    .join('\n\n──────────────\n\n');

  return {
    text: `📒 *${customerName} ka Udhaar (${filtered.length} baar)*\n\n${lines}\n\n💰 *Kul Baqi Udhaar: Rs. ${total}*`,
    matchedCustomer: customerName,
    totalDue: total,
  };
}

function buildDailyReportText(db, titlePrefix = '📊 *Aaj ka Mukammal Hisab-Kitab (999)*') {
  const today = getTodayDateString();
  const dayBills = (db.bills || []).filter((b) => b.date === today);
  const dayExpenses = (db.expenses || []).filter((e) => e.date === today);
  const dayUdhaarPays = (db.paymentLogs || []).filter((p) => p.date === today);

  const totalSale = Number(dayBills.reduce((s, b) => s + Number(b.grandTotal || 0), 0).toFixed(2));
  const billCash = Number(dayBills.reduce((s, b) => s + Number(b.paidAmount || 0), 0).toFixed(2));
  const udhaarWasoolToday = Number(dayUdhaarPays.reduce((s, p) => s + Number(p.paidNow || 0), 0).toFixed(2));
  const totalCashIn = Number((billCash + udhaarWasoolToday).toFixed(2));
  const totalUdhaar = Number(dayBills.reduce((s, b) => s + Number(b.udhaarAmount || 0), 0).toFixed(2));
  const totalExpense = Number(dayExpenses.reduce((s, e) => s + Number(e.amount || 0), 0).toFixed(2));
  const netCash = Number((totalCashIn - totalExpense).toFixed(2));

  const trackedItems = (db.items || []).filter((i) => i.stock !== null && i.stock !== undefined);
  const okStock = trackedItems.filter((i) => Number(i.stock) > 2);
  const lowStock = trackedItems.filter((i) => Number(i.stock) <= 2);

  const invLines = trackedItems.length === 0
    ? '_Koi stock track nahi ho raha (1234 bol kar stock add karein)._'
    : (okStock.length > 0 ? okStock.map((i) => `• ${i.name}: *${i.stock} ${i.unit}*`).join('\n') : '_Sab items kam stock mein hain._');

  const lowNote = lowStock.length > 0
    ? `\n\n⚠️ *Khatam Hone Wala Stock (Kam Hai):*\n` + lowStock.map((i) => `• ${i.name}: *${i.stock} ${i.unit}* ⚠️`).join('\n')
    : '';

  const wasoolLine = udhaarWasoolToday > 0 ? `\n🤝 Purana Udhaar Wasool: *Rs. ${udhaarWasoolToday}*` : '';

  return (
    `${titlePrefix}\n` +
    `📅 Tareekh: *${today}*\n\n` +
    `🧾 Aaj ke Bills: *${dayBills.length}*\n` +
    `📈 Aaj ki Kul Sale: *Rs. ${totalSale}*\n` +
    `📒 Aaj ka Udhaar: *Rs. ${totalUdhaar}*\n` +
    `💵 Aaj Cash Aaya: *Rs. ${totalCashIn}*${wasoolLine}\n` +
    `💸 Aaj ka Kharcha: *Rs. ${totalExpense}*\n` +
    `💰 *Galle mein Cash Hona Chahiye: Rs. ${netCash}*\n\n` +
    `📦 *Inventory (Bacha Hua Stock):*\n${invLines}${lowNote}`
  );
}

async function parseBillWithAI(messageText, db) {
  const rateListText = db.items
    .map((i) => {
      const stk = i.stock !== null && i.stock !== undefined ? ` | Stock: ${i.stock} ${i.unit}` : '';
      return `- ${i.name} (${i.unit}): Rs. ${i.rate}${stk}`;
    })
    .join('\n');

  const unpaidBills = (db.bills || []).filter((b) => Number(b.udhaarAmount || 0) > 0);
  const udhaarText = unpaidBills.length === 0
    ? 'Koi udhaar baqi nahi hai.'
    : unpaidBills
        .slice(0, 40)
        .map((b) => `- ${b.customerName} | Rs. ${b.udhaarAmount} | Date: ${b.date} | Code: ${b.checkingCode}`)
        .join('\n');

  const systemPrompt =
    `You are a smart Shop Billing, Rate-List & Stock AI for "${db.settings.shopName}".\n` +
    `Current Shop Rate List & Stock:\n${rateListText}\n\n` +
    `Unpaid Udhaar Khata:\n${udhaarText}\n\n` +
    `Task: Analyze the message and return ONLY valid JSON (no markdown, no backticks).\n` +
    `Choose one of 3 intents:\n` +
    `1) "intent": "rate_update" — When the shopkeeper dictates item rates/stock or says "rate list" with code 1234 (e.g. "aalu 50 kilo 7 kilo stock 1234").\n` +
    `   - Extract "ownerCode" (digits like "123" or "1234", or "" if not spoken).\n` +
    `   - Extract "items": [{"name": "...", "unit": "kg"|"pcs", "rate": number, "stock": number|null}].\n` +
    `2) "intent": "bill" — When items are being sold/ordered/billed.\n` +
    `   - CRITICAL: If an item in Shop Rate List is sold per "kg", ALWAYS return "unit": "kg" and convert Pakistani/Urdu weight fractions into decimal kg in "qty":\n` +
    `     * "aadha paav" = 0.125 kg, "ek paav" / "paav" / "paawa" = 0.25 kg, "derh paav" = 0.375 kg, "aadha kilo" = 0.5 kg, "teen paav" / "pauna kilo" = 0.75 kg, "sawa kilo" = 1.25 kg, "derh kilo" = 1.5 kg, "dhai kilo" = 2.5 kg\n` +
    `     * "100 gram" = 0.1 kg, "250 gram" = 0.25 kg, "500 gram" = 0.5 kg, "750 gram" = 0.75 kg\n` +
    `   - Use Shop Rate List rates if the user didn't mention a price; if not in rate list and no price spoken, set rate: 0.\n` +
    `   - Extract "customerName" ONLY if a real person name was spoken/written (otherwise return "").\n` +
    `   - Extract "paymentType": "udhaar" if udhaar/credit was mentioned, otherwise "paid".\n` +
    `   - Extract "items": [{"name": "...", "qty": number, "unit": "kg"|"pcs", "rate": number}].\n` +
    `3) "intent": "udhaar_pay" — When shopkeeper says a customer paid their udhaar and includes ownerCode (e.g. "Bilal ka udhaar wasool ho gaya, code 123"). Extract "ownerCode" and "customerName".\n` +
    `4) "intent": "chat" — Greeting, rate/stock question, OR udhaar check question (e.g. "udhaar dikhao", "Bilal ka kitna udhaar hai?"). Answer accurately from Unpaid Udhaar Khata or Rate List in "replyText" (Roman Urdu).\n\n` +
    `JSON format:\n` +
    `{"intent": "rate_update"|"bill"|"udhaar_pay"|"chat", "ownerCode": "", "customerName": "", "paymentType": "paid"|"udhaar", "items": [{"name":"...","qty":1,"unit":"kg","rate":120,"stock":null}], "replyText": "..."}`;

  return callAIJson(systemPrompt, messageText);
}

async function applyEditToDraft(existingDraft, editInstruction, db) {
  const rateListText = db.items.map((i) => `- ${i.name} (${i.unit}): Rs. ${i.rate}`).join('\n');
  const systemPrompt =
    `You are updating an existing shop bill draft based on the user's change instruction.\n` +
    `Shop Rate List:\n${rateListText}\n\n` +
    `Existing Draft JSON:\n${JSON.stringify({ customerName: existingDraft.customerName, paymentType: existingDraft.paymentType, items: existingDraft.items })}\n\n` +
    `Apply the user's edit (add/remove/change item, qty, customerName, or paymentType paid/udhaar). Convert paav=0.25, derh paav=0.375, teen paav=0.75, aadha kilo=0.5 kg.\n` +
    `Return ONLY updated JSON:\n{"customerName": "...", "paymentType": "paid"|"udhaar", "items": [{"name":"...","qty":1,"unit":"kg","rate":120}]}`;

  return callAIJson(systemPrompt, editInstruction);
}

function formatItemLine(it, idx, showRemainingStock = false) {
  const stkNote =
    showRemainingStock && it.remainingStock !== null && it.remainingStock !== undefined
      ? ` _(Baqi Stock: ${it.remainingStock} ${it.unit})_`
      : '';
  return `${idx + 1}. ${it.name} (${it.qty} ${it.unit}) — *Rs. ${it.total}*${stkNote}`;
}

async function proceedToUdhaarAmountOrExistingCheck(from, pending) {
  const existing = await getCustomerUdhaarSummary(pending.customerName);
  if (existing.bills.length > 0 && !pending.khataConfirmed) {
    pending.matchedExistingName = existing.matchedName;
    await setPendingDraft(from, pending);
    await sendWhatsAppButtons(
      from,
      `📂 *${existing.matchedName}* ka pehle se *Rs. ${existing.totalUdhaar}* udhaar chal raha hai (${existing.bills.length} baar).\n\nKya ye wahi purana customer hai ya naya customer?`,
      [
        { id: 'KHATA_EXISTING', title: '📂 Purana Khata' },
        { id: 'KHATA_NEW', title: '🆕 Naya Customer' },
      ]
    );
    return;
  }
  await setPendingDraft(from, pending);
  await sendWhatsAppButtons(
    from,
    `📒 *${pending.customerName}* ka Total Bill *Rs. ${pending.grandTotal}* hai.\nUdhaar kaise likhna hai?`,
    [
      { id: 'UDHAAR_FULL', title: '🔴 Total Udhaar' },
      { id: 'UDHAAR_PARTIAL', title: '🟡 Half / Kuch Cash' },
    ]
  );
}

async function sendDraftPreview(from, draft, db) {
  const normalized = normalizeDraftItems(db.items, draft.items);
  draft.items = normalized;
  const grandTotal = Number(normalized.reduce((s, i) => s + i.total, 0).toFixed(2));
  draft.grandTotal = grandTotal;
  await setPendingDraft(from, draft);

  const lines = normalized.map((it, idx) => formatItemLine(it, idx, false)).join('\n');
  const nameLabel = draft.customerName ? draft.customerName : '_Abhi nahi likha (OK/Udhaar par pucha jayega)_';
  const previewText =
    `📝 *Bill Check Karein (Draft)*\n` +
    `👤 Naam: *${nameLabel}*\n` +
    `📌 Type: *${draft.paymentType === 'udhaar' ? 'UDHAAR' : 'PAID (Cash)'}*\n\n` +
    `${lines}\n\n` +
    `💰 *Total Bill: Rs. ${grandTotal}*\n\n` +
    `Neeche se option chunein:`;

  await sendWhatsAppButtons(from, previewText, [
    { id: 'BILL_OK', title: '✅ OK (Print)' },
    { id: 'BILL_UDHAAR', title: '📒 Udhaar Likho' },
    { id: 'BILL_CHANGE', title: '✏️ Change' },
  ]);
}

async function finalizeAndSendBill(from, draft, db) {
  const bill = await createBill({
    customerName: draft.customerName,
    customerPhone: from,
    items: draft.items,
    paymentType: draft.paymentType || 'paid',
    paidAmount: draft.paidAmount !== undefined ? draft.paidAmount : null,
    source: draft.source || 'WhatsApp',
    rawMessage: draft.rawMessage || '',
  });
  await clearPendingDraft(from);

  const itemLines = bill.items.map((it, idx) => formatItemLine(it, idx, true)).join('\n');
  const publicUrl = (process.env.PUBLIC_URL || 'https://shop-whatsapp-pos.onrender.com').replace(/\/+$/, '');
  const printUrl = `${publicUrl}/print/${bill.checkingCode}`;

  const receiptMsg =
    `🧾 *${db.settings.shopName} — Bill Save Ho Gaya!*\n` +
    `🔐 Checking Code: *${bill.checkingCode}*\n` +
    `📅 Tareekh: ${bill.date} | ⏰ ${bill.time}\n` +
    `👤 Customer: *${bill.customerName}*\n\n` +
    `${itemLines}\n\n` +
    `💰 *Total Bill: Rs. ${bill.grandTotal}*\n` +
    `📌 Status: *${bill.status}*${bill.udhaarAmount > 0 ? ` (Baqi Udhaar: Rs. ${bill.udhaarAmount})` : ''}\n\n` +
    `🖨️ *Seedha Print Karein:*\n${printUrl}`;

  await sendWhatsAppMessage(from, receiptMsg);
}

async function handleIncomingMessage(from, rawText, messageType = 'text', mediaId = null, buttonId = null) {
  const db = await readDb();
  const pending = await getPendingDraft(from);

  // Handle interactive button clicks
  if (buttonId === 'BILL_OK') {
    if (!pending) {
      await sendWhatsAppMessage(from, `Koi pending bill nahi hai. Naya bill banane ke liye saman bolein ya likhein.`);
      return;
    }
    pending.paymentType = 'paid';
    pending.paidAmount = null;
    if (!pending.nameConfirmedAtEnd) {
      pending.awaitingName = true;
      pending.pendingAction = 'paid';
      await setPendingDraft(from, pending);
      const hint = pending.customerName ? ` (Pehle "${pending.customerName}" bola tha)` : '';
      await sendWhatsAppMessage(from, `👤 *Bill final aur Print karne se pehle Customer ka Naam batayein*${hint} (bol kar ya likh kar bhejein):`);
      return;
    }
    await finalizeAndSendBill(from, pending, db);
    return;
  }

  if (buttonId === 'BILL_UDHAAR') {
    if (!pending) {
      await sendWhatsAppMessage(from, `Koi pending bill nahi hai. Naya bill banane ke liye saman bolein ya likhein.`);
      return;
    }
    pending.paymentType = 'udhaar';
    pending.khataConfirmed = false;
    if (!pending.nameConfirmedAtEnd) {
      pending.awaitingName = true;
      pending.pendingAction = 'udhaar_choose';
      await setPendingDraft(from, pending);
      const hint = pending.customerName ? ` (Pehle "${pending.customerName}" bola tha)` : '';
      await sendWhatsAppMessage(from, `📒 *Udhaar save karne se pehle Customer ka Naam batayein*${hint} (bol kar ya likh kar bhejein — Date aur Time khud save ho jayenge):`);
      return;
    }
    await proceedToUdhaarAmountOrExistingCheck(from, pending);
    return;
  }

  if (buttonId === 'KHATA_EXISTING') {
    if (!pending) return;
    pending.customerName = pending.matchedExistingName || pending.customerName;
    pending.khataConfirmed = true;
    await proceedToUdhaarAmountOrExistingCheck(from, pending);
    return;
  }

  if (buttonId === 'KHATA_NEW') {
    if (!pending) return;
    pending.awaitingName = true;
    pending.khataConfirmed = true;
    pending.pendingAction = 'udhaar_choose';
    await setPendingDraft(from, pending);
    await sendWhatsAppMessage(
      from,
      `🆕 Naye customer ka alag naam likhein ya bolein (jaise: *${pending.customerName} 2* ya *${pending.customerName} Gali 4*):`
    );
    return;
  }

  if (buttonId === 'UDHAAR_CHECK_ONLY') {
    if (pending && pending.payTargetCustomer) await clearPendingDraft(from);
    await sendWhatsAppMessage(from, `✅ Theek hai, hisab check ho gaya.`);
    return;
  }

  if (buttonId === 'UDHAAR_PAY_START') {
    if (!pending || !pending.payTargetCustomer) {
      await sendWhatsAppMessage(from, `Pehle *12 Naam* likh kar customer ka udhaar kholein (jaise: *12 Zohaib*).`);
      return;
    }
    const summary = await getCustomerUdhaarSummary(pending.payTargetCustomer);
    await sendWhatsAppButtons(
      from,
      `💰 *${summary.matchedName}* ka kul udhaar *Rs. ${summary.totalUdhaar}* hai.\nKitna jama karwana hai?`,
      [
        { id: 'PAY_FULL', title: `✅ Total (Rs.${summary.totalUdhaar})`.slice(0, 20) },
        { id: 'PAY_HALF', title: '🟡 Half / Kuch Pay' },
      ]
    );
    return;
  }

  if (buttonId === 'PAY_FULL') {
    if (!pending || !pending.payTargetCustomer) return;
    const res = await applyCustomerPayment(pending.payTargetCustomer, null);
    await clearPendingDraft(from);
    await sendWhatsAppMessage(
      from,
      `✅ *Total Udhaar Jama Ho Gaya!*\n👤 Customer: *${res.customerName}*\n💵 Jama Rakam: *Rs. ${res.paidNow}*\n📌 Baqi Udhaar: *Rs. ${res.remaining}*`
    );
    return;
  }

  if (buttonId === 'PAY_HALF') {
    if (!pending || !pending.payTargetCustomer) return;
    pending.awaitingPayCash = true;
    await setPendingDraft(from, pending);
    await sendWhatsAppMessage(from, `💵 *${pending.payTargetCustomer}* ne abhi kitna Cash diya hai? (Sirf rakam likhein ya bolein):`);
    return;
  }

  if (buttonId === 'UDHAAR_FULL') {
    if (!pending) return;
    pending.paymentType = 'udhaar';
    pending.paidAmount = 0;
    await finalizeAndSendBill(from, pending, db);
    return;
  }

  if (buttonId === 'UDHAAR_PARTIAL') {
    if (!pending) return;
    pending.paymentType = 'udhaar';
    pending.awaitingPartialCash = true;
    await setPendingDraft(from, pending);
    await sendWhatsAppMessage(
      from,
      `💵 Total Bill *Rs. ${pending.grandTotal}* hai.\nCustomer ne abhi kitna *Cash* diya hai? (Sirf rakam likhein ya bolein, jaise: *100*)`
    );
    return;
  }

  if (buttonId === 'BILL_CHANGE') {
    if (!pending) {
      await sendWhatsAppMessage(from, `Change karne ke liye koi draft nahi mila. Naya saman bolein ya likhein.`);
      return;
    }
    pending.editing = true;
    await setPendingDraft(from, pending);
    await sendWhatsAppMessage(
      from,
      `✏️ *Kya change karna hai?*\nBol kar ya likh kar batayein (jaise: *"chawal 2 kilo kar do"*, *"tamatar hata do"*, *"naam Bilal kar do"*, ya *"udhaar kar do"*):`
    );
    return;
  }

  let text = (rawText || '').trim();
  const source = messageType === 'audio' ? 'WhatsApp Voice Note' : 'WhatsApp Text';

  if (messageType === 'audio') {
    const transcript = await transcribeWhatsAppAudio(mediaId);
    if (!transcript) {
      await sendWhatsAppMessage(
        from,
        `🎙️ Voice note receive hua, lekin awaaz saaf samajh nahi aayi. Barah-e-karam dobara saaf bolein ya likh kar bhejein.`
      );
      return;
    }
    text = transcript;
    console.log(`[Shop Voice Transcribed -> ${from}]: ${text}`);
  }

  const lower = text.toLowerCase();

  // Handle pending draft states (awaitingName, editing, or quick voice/text "ok"/"change")
  if (pending) {
    if (pending.awaitingPayCash) {
      const m = text.match(/(\d+(?:\.\d+)?)/);
      if (!m) {
        await sendWhatsAppMessage(from, `💵 Barah-e-karam sahi rakam likhein ya bolein (jaise: *200*):`);
        return;
      }
      const res = await applyCustomerPayment(pending.payTargetCustomer, Number(m[1]));
      await clearPendingDraft(from);
      await sendWhatsAppMessage(
        from,
        `✅ *Udhaar Payment Jama Ho Gayi!*\n👤 Customer: *${res.customerName}*\n💵 Jama Hua: *Rs. ${res.paidNow}*\n📌 Baqi Udhaar: *Rs. ${res.remaining}*`
      );
      return;
    }

    if (pending.awaitingPartialCash) {
      const m = text.match(/(\d+(?:\.\d+)?)/);
      if (!m) {
        await sendWhatsAppMessage(from, `💵 Barah-e-karam sahi cash rakam likhein ya bolein (jaise: *100*):`);
        return;
      }
      const cashGiven = Number(m[1]);
      pending.paidAmount = Math.min(cashGiven, Number(pending.grandTotal || cashGiven));
      pending.awaitingPartialCash = false;
      await finalizeAndSendBill(from, pending, db);
      return;
    }

    if (pending.awaitingName) {
      const cleanName = text.replace(/^(naam|name|customer)\s*(hai|:)?\s*/i, '').trim();
      if (!cleanName || cleanName.length < 2) {
        await sendWhatsAppMessage(from, `👤 Barah-e-karam sahi *Customer ka Naam* likhein ya bolein:`);
        return;
      }
      pending.customerName = cleanName;
      pending.awaitingName = false;
      pending.nameConfirmedAtEnd = true;
      if (pending.pendingAction === 'udhaar_choose') {
        pending.paymentType = 'udhaar';
        pending.pendingAction = null;
        await proceedToUdhaarAmountOrExistingCheck(from, pending);
        return;
      }
      if (pending.pendingAction) {
        pending.paymentType = pending.pendingAction === 'udhaar' ? 'udhaar' : 'paid';
        pending.pendingAction = null;
        await finalizeAndSendBill(from, pending, db);
        return;
      }
      await sendDraftPreview(from, pending, db);
      return;
    }

    if (pending.editing) {
      const updated = await applyEditToDraft(pending, text, db);
      if (!updated || !updated.items || updated.items.length === 0) {
        await sendWhatsAppMessage(from, `❌ Tabdeeli samajh nahi aayi. Dobara saaf bolein ya likhein.`);
        return;
      }
      pending.customerName = (updated.customerName || pending.customerName || '').trim();
      pending.paymentType = updated.paymentType || pending.paymentType;
      pending.items = updated.items;
      pending.editing = false;
      pending.rawMessage = `${pending.rawMessage} | Edit: ${text}`;
      if (!pending.customerName) {
        pending.awaitingName = true;
        await setPendingDraft(from, pending);
        await sendWhatsAppMessage(from, `👤 *Customer ka Naam* batayein (bill aur print ke liye zaroori hai):`);
        return;
      }
      await sendDraftPreview(from, pending, db);
      return;
    }

    if (['ok', 'okay', 'theek hai', 'thik hai', 'confirm', 'print', 'اوکے', 'ٹھیک ہے'].includes(lower)) {
      await finalizeAndSendBill(from, pending, db);
      return;
    }

    if (['change', 'tabdeel', 'edit', 'بدلو', 'چینج'].includes(lower)) {
      pending.editing = true;
      await setPendingDraft(from, pending);
      await sendWhatsAppMessage(from, `✏️ Kya change karna hai? Bol kar ya likh kar batayein:`);
      return;
    }
  }

  // Shortcut Code Detection: 12 = View Udhaar, 123 = Udhaar (Bill or Wasool), 1234 = Rate List & Inventory
  const { code: shortcutCode, cleanText } = extractShortcutCode(text);

  if (['12', '123', '1234', '999'].includes(shortcutCode) && db.settings.ownerPhone !== from) {
    db.settings.ownerPhone = from;
    await writeDb(db);
  }

  if (shortcutCode === '12') {
    const res = await formatUdhaarReply(db, cleanText);
    if (res.matchedCustomer) {
      await setPendingDraft(from, { payTargetCustomer: res.matchedCustomer });
      await sendWhatsAppButtons(from, res.text, [
        { id: 'UDHAAR_PAY_START', title: '💰 Pay (Wasool)' },
        { id: 'UDHAAR_CHECK_ONLY', title: '✅ Sirf Check' },
      ]);
    } else {
      await sendWhatsAppMessage(from, res.text);
    }
    return;
  }

  if (shortcutCode === '999') {
    const report = buildDailyReportText(db);
    await sendWhatsAppMessage(from, report);
    return;
  }

  // Fresh message: Parse intent
  const parsed = await parseBillWithAI(text, db);
  if (!parsed) {
    await sendWhatsAppMessage(
      from,
      `Assalam-o-Alaikum! *${db.settings.shopName}*\nBill banane ke liye saman aur naam bolein (jaise: *"1 paav chawal Bilal ke naam"*).\n\nRate list/stock save karne ke liye rates bol kar aakhir mein code *123* bolein.`
    );
    return;
  }

  // 1) Rate List & Stock Update
  if (parsed.intent === 'rate_update' || shortcutCode === '1234') {
    const validPin = String(process.env.SHOP_PIN || '1234');
    const spokenCode = shortcutCode || String(parsed.ownerCode || '').replace(/\s+/g, '');
    if (spokenCode !== '1234' && spokenCode !== validPin) {
      await sendWhatsAppMessage(
        from,
        `🔒 Rate List aur Inventory save karne ke liye aakhir mein code *1234* bolein/likhein.`
      );
      return;
    }
    if (!parsed.items || parsed.items.length === 0) {
      await sendWhatsAppMessage(from, `❌ Koi item aur rate samajh nahi aaya. Dobara bolein.`);
      return;
    }
    const result = await upsertRateItems(parsed.items);
    const lines = result.saved
      .map((it, idx) => {
        const stk = it.stock !== null && it.stock !== undefined ? ` | Stock: ${it.stock} ${it.unit}` : '';
        return `${idx + 1}. *${it.name}* — Rs. ${it.rate}/${it.unit}${stk}`;
      })
      .join('\n');

    await sendWhatsAppMessage(
      from,
      `✅ *Rate List aur Stock Save Ho Gaya!*\n\n${lines}\n\n_Ab aap bill bol kar banwa sakte hain._`
    );
    return;
  }

  // 2) Mark Udhaar Paid via Voice/Text (requires code 123 or SHOP_PIN)
  if (parsed.intent === 'udhaar_pay') {
    const validPin = String(process.env.SHOP_PIN || '1234');
    const spokenCode = shortcutCode || String(parsed.ownerCode || '').replace(/\s+/g, '');
    if (spokenCode !== '123' && spokenCode !== validPin) {
      await sendWhatsAppMessage(
        from,
        `🔒 Udhaar wasool (paid) karne ke liye message ke aakhir mein code (*123* ya *${validPin}*) zaroor bolein.`
      );
      return;
    }
    const targetName = (parsed.customerName || '').trim().toLowerCase();
    const matches = (db.bills || []).filter(
      (b) => Number(b.udhaarAmount || 0) > 0 && targetName && b.customerName.toLowerCase().includes(targetName)
    );
    if (matches.length === 0) {
      await sendWhatsAppMessage(from, `❌ "${parsed.customerName}" ke naam ka koi baqi udhaar nahi mila.`);
      return;
    }
    let clearedTotal = 0;
    for (const m of matches) {
      clearedTotal += Number(m.udhaarAmount || 0);
      await markBillPaid(m.id);
    }
    await sendWhatsAppMessage(
      from,
      `✅ *Udhaar Wasool Ho Gaya!*
👤 Customer: *${matches[0].customerName}*
💰 Wasool Rakam: *Rs. ${clearedTotal}* (${matches.length} bill)`
    );
    return;
  }

  // 3) Chat / Rate / Stock / Udhaar Inquiry
  if (parsed.intent === 'chat' || !parsed.items || parsed.items.length === 0) {
    await sendWhatsAppMessage(
      from,
      parsed.replyText || `Assalam-o-Alaikum! Saman likhwane ke liye items ke naam aur quantity bhejein.`
    );
    return;
  }

  // 3) New Bill Draft -> Require Name -> Show OK / Change Buttons
  const draft = {
    customerName: (parsed.customerName || '').trim(),
    paymentType: (shortcutCode === '123' || parsed.paymentType === 'udhaar') ? 'udhaar' : 'paid',
    items: parsed.items,
    source,
    rawMessage: text,
    awaitingName: false,
    editing: false,
  };

  if (!draft.customerName || draft.customerName.toLowerCase() === 'walk-in customer') {
    draft.customerName = '';
  }

  await sendDraftPreview(from, draft, db);
}

module.exports = {
  sendWhatsAppMessage,
  handleIncomingMessage,
  buildDailyReportText,
};
