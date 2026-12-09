const { readDb, createBill, upsertRateItems } = require('./db');

async function sendWhatsAppMessage(to, text) {
  const token = (process.env.WHATSAPP_TOKEN || '').trim();
  const phoneNumberId = (process.env.PHONE_NUMBER_ID || '').trim();

  if (!token || !phoneNumberId || token.startsWith('your_')) {
    console.log(`[WhatsApp Demo Mode -> ${to}]:\n${text}\n`);
    return { ok: true, demo: true };
  }

  try {
    const res = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'text',
        text: { body: text },
      }),
    });
    const data = await res.json();
    if (!res.ok) console.error('WhatsApp API Error:', data);
    return { ok: res.ok, data };
  } catch (err) {
    console.error('WhatsApp Network Error:', err);
    return { ok: false, error: err.message };
  }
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
      'لیز کا پیکٹ، بسکٹ، ریو، آلو، پیاز، ٹماٹر، کھیرا، میدہ، بیسن، چاول، مٹر، ایک پاؤ، آدھا کلو، کلو، اسٹاک، ریٹ لسٹ، کوڈ 123، کوڈ 1234، روپے، بل، ادھار، کیش، نوٹ کر لو'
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

async function parseBillWithAI(messageText, db) {
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  const groqKey = (process.env.GROQ_API_KEY || '').trim();
  if (!geminiKey && !groqKey) return null;

  const rateListText = db.items
    .map((i) => {
      const stk = i.stock !== null && i.stock !== undefined ? ` | Stock: ${i.stock} ${i.unit}` : '';
      return `- ${i.name} (${i.unit}): Rs. ${i.rate}${stk}`;
    })
    .join('\n');

  const systemPrompt =
    `You are a smart Shop Billing, Rate-List & Stock AI for "${db.settings.shopName}".\n` +
    `Current Shop Rate List & Stock:\n${rateListText}\n\n` +
    `Task: Analyze the message and return ONLY valid JSON (no markdown, no backticks).\n` +
    `Choose one of 3 intents:\n` +
    `1) "intent": "rate_update" — When the shopkeeper dictates item rates and/or available stock (e.g. "Lays ka packet 50 ka hai, aalu 50 rupay kilo mere paas 7 kilo pade hain, tamatar 30 kilo 9 kilo stock, code 123").\n` +
    `   - Extract "ownerCode" (digits spoken at the end/start like "123" or "1234", or "" if not spoken).\n` +
    `   - Extract "items": [{"name": "...", "unit": "kg"|"pcs", "rate": number, "stock": number|null}].\n` +
    `2) "intent": "bill" — When items are being sold/ordered/billed.\n` +
    `   - CRITICAL: If an item in Shop Rate List is sold per "kg", ALWAYS return "unit": "kg" and convert Pakistani/Urdu weight fractions into decimal kg in "qty" (NEVER return qty: 1 for paav/gram!):\n` +
    `     * "aadha paav" / "half paav" = 0.125 kg\n` +
    `     * "paav" / "ek paav" / "1 paav" / "pao" / "paawa" / "ایک پاؤ" / "پاوہ" = 0.25 kg\n` +
    `     * "derh paav" / "1.5 paav" / "ڈیڑھ پاؤ" = 0.375 kg\n` +
    `     * "do paav" / "aadha kilo" / "half kg" / "آدھا کلو" = 0.5 kg\n` +
    `     * "teen paav" / "3 paav" / "pauna kilo" / "تین پاؤ" = 0.75 kg\n` +
    `     * "sawa kilo" = 1.25 kg\n` +
    `     * "derh kilo" = 1.5 kg\n` +
    `     * "dhai kilo" = 2.5 kg\n` +
    `     * "100 gram" = 0.1 kg, "250 gram" = 0.25 kg, "500 gram" = 0.5 kg, "750 gram" = 0.75 kg\n` +
    `   - Example: If Chawal is Rs. 200/kg and user says "ek paav chawal", return {"name":"Chawal","qty":0.25,"unit":"kg","rate":200}.\n` +
    `   - Example: If user says "derh paav chawal", return {"name":"Chawal","qty":0.375,"unit":"kg","rate":200}.\n` +
    `   - Example: If user says "teen paav chawal", return {"name":"Chawal","qty":0.75,"unit":"kg","rate":200}.\n` +
    `   - Use Shop Rate List rates if the user didn't mention a price; if an item is not in the rate list and no price was spoken, set rate: 0.\n` +
    `   - Extract "customerName" (or "Walk-in Customer"), "paymentType" ("paid" or "udhaar"), and "items": [{"name": "...", "qty": number, "unit": "kg"|"pcs", "rate": number}].\n` +
    `3) "intent": "chat" — If it is a greeting or rate/stock question (e.g. "Ek paav tamatar kitne ka hai?", "Aalu kitna stock hai?"). Answer accurately using the Rate List & Stock in "replyText" (Roman Urdu).\n\n` +
    `JSON format:\n` +
    `{"intent": "rate_update"|"bill"|"chat", "ownerCode": "123", "customerName": "...", "paymentType": "paid"|"udhaar", "items": [{"name":"...","qty":1,"unit":"kg","rate":120,"stock":null}], "replyText": "..."}`;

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
            contents: [{ role: 'user', parts: [{ text: messageText }] }],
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
      console.error('Gemini Bill Parse Error:', err);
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
            { role: 'user', content: messageText },
          ],
        }),
      });
      const data = await res.json();
      rawJsonText = data.choices?.[0]?.message?.content?.trim();
    } catch (err) {
      console.error('Groq Bill Parse Error:', err);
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

async function handleIncomingMessage(from, rawText, messageType = 'text', mediaId = null) {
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

  const db = await readDb();
  const parsed = await parseBillWithAI(text, db);

  if (!parsed) {
    await sendWhatsAppMessage(
      from,
      `Assalam-o-Alaikum! *${db.settings.shopName}*\nBill note karne ke liye saman bol kar ya likh kar bhejein (jaise: *1 paav tamatar, 1 kilo aalu, 1 Lays*).\n\nRate list/stock save karne ke liye items ke rate aur stock bol kar aakhir mein code *123* ya *1234* bolein.`
    );
    return;
  }

  // 1) Voice/Text Rate List & Stock Update
  if (parsed.intent === 'rate_update') {
    const validPin = String(process.env.SHOP_PIN || '1234');
    const spokenCode = String(parsed.ownerCode || '').replace(/\s+/g, '');
    if (spokenCode !== '123' && spokenCode !== validPin) {
      await sendWhatsAppMessage(
        from,
        `🔒 Rate List aur Stock save karne ke liye message ke aakhir mein apna security code (*123* ya *${validPin}*) zaroor bolein/likhein.`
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
      `✅ *Rate List aur Stock Save Ho Gaya!*\n\n${lines}\n\n_Ab aap "1 paav tamatar" ya koi bhi bill bol kar banwa sakte hain._`
    );
    return;
  }

  // 2) Chat / Rate / Stock Inquiry
  if (parsed.intent === 'chat' || !parsed.items || parsed.items.length === 0) {
    await sendWhatsAppMessage(
      from,
      parsed.replyText || `Assalam-o-Alaikum! Saman likhwane ke liye items ke naam aur quantity bhejein.`
    );
    return;
  }

  // 3) Create Bill + Deduct Stock + Direct Print Link
  const bill = await createBill({
    customerName: parsed.customerName || 'WhatsApp Customer',
    customerPhone: from,
    items: parsed.items,
    paymentType: parsed.paymentType || 'paid',
    source,
    rawMessage: text,
  });

  const itemLines = bill.items
    .map((it, idx) => {
      const stkNote = it.remainingStock !== null && it.remainingStock !== undefined ? ` _(Baqi Stock: ${it.remainingStock} ${it.unit})_` : '';
      return `${idx + 1}. ${it.name} (${it.qty} ${it.unit} × Rs.${it.rate}) — *Rs. ${it.total}*${stkNote}`;
    })
    .join('\n');

  const publicUrl = (process.env.PUBLIC_URL || 'https://shop-whatsapp-pos.onrender.com').replace(/\/+$/, '');
  const printUrl = `${publicUrl}/print/${bill.checkingCode}`;

  const receiptMsg =
    `🧾 *${db.settings.shopName} — Bill Save Ho Gaya!*\n` +
    `🔐 Checking Code: *${bill.checkingCode}*\n` +
    `📅 Tareekh: ${bill.date} | ⏰ ${bill.time}\n` +
    `👤 Customer: ${bill.customerName}\n\n` +
    `${itemLines}\n\n` +
    `💰 *Total Bill: Rs. ${bill.grandTotal}*\n` +
    `📌 Status: *${bill.status}*${bill.udhaarAmount > 0 ? ` (Baqi Udhaar: Rs. ${bill.udhaarAmount})` : ''}\n\n` +
    `🖨️ *Seedha Print Karein:*\n${printUrl}`;

  await sendWhatsAppMessage(from, receiptMsg);
}

module.exports = {
  sendWhatsAppMessage,
  handleIncomingMessage,
};
