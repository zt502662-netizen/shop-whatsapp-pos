const { readDb, createBill } = require('./db');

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
      'آلو، پیاز، ٹماٹر، میدہ، بیسن، چاول، کھیرا، مٹر، چپس کا پیکٹ، کلو، روپے، بل، ادھار، کیش، نوٹ کر لو'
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
    .map((i) => `- ${i.name} (${i.unit}): Rs. ${i.rate}`)
    .join('\n');

  const systemPrompt =
    `You are a smart Shop Billing & Khata AI for "${db.settings.shopName}".\n` +
    `Shop Rate List:\n${rateListText}\n\n` +
    `Task: Analyze the customer/shopkeeper message and return ONLY valid JSON (no markdown, no backticks).\n` +
    `- If the message lists items bought/ordered (e.g. "1 kilo maida, 1 besan, 1 chips, Bilal ke naam udhaar"), set "isBill": true, extract "customerName" (or "Walk-in Customer"), "paymentType" ("paid" or "udhaar"), and "items": [{"name": "...", "qty": 1, "unit": "kg"|"pcs", "rate": number}]. Use Shop Rate List rates if the user didn't mention a price; if an item is not in the rate list and no price was spoken, set rate: 0.\n` +
    `- If it is just a greeting or question (e.g. "Aalu ka rate kya hai?"), set "isBill": false and provide a short, polite Roman Urdu reply in "replyText".\n` +
    `JSON format:\n{"isBill": true/false, "customerName": "...", "paymentType": "paid"|"udhaar", "items": [{"name":"...","qty":1,"unit":"kg","rate":120}], "replyText": "..."}`;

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
      `Assalam-o-Alaikum! *${db.settings.shopName}*\nBill note karne ke liye saman bol kar ya likh kar bhejein (jaise: *1 kilo aalu, 1 kilo pyaaz, 1 chips*).`
    );
    return;
  }

  if (!parsed.isBill || !parsed.items || parsed.items.length === 0) {
    await sendWhatsAppMessage(
      from,
      parsed.replyText || `Assalam-o-Alaikum! Saman likhwane ke liye items ke naam aur quantity bhejein.`
    );
    return;
  }

  const bill = await createBill({
    customerName: parsed.customerName || 'WhatsApp Customer',
    customerPhone: from,
    items: parsed.items,
    paymentType: parsed.paymentType || 'paid',
    source,
    rawMessage: text,
  });

  const itemLines = bill.items
    .map((it, idx) => `${idx + 1}. ${it.name} (${it.qty} ${it.unit}) — Rs. ${it.total}`)
    .join('\n');

  const receiptMsg =
    `🧾 *${db.settings.shopName} — Bill Save Ho Gaya!*\n` +
    `🔐 Checking Code: *${bill.checkingCode}*\n` +
    `📅 Tareekh: ${bill.date} | ⏰ ${bill.time}\n` +
    `👤 Customer: ${bill.customerName}\n\n` +
    `${itemLines}\n\n` +
    `💰 *Total Bill: Rs. ${bill.grandTotal}*\n` +
    `📌 Status: *${bill.status}*${bill.udhaarAmount > 0 ? ` (Baqi Udhaar: Rs. ${bill.udhaarAmount})` : ''}\n\n` +
    `_(Website par Print button se raseed nikal sakte hain.)_`;

  await sendWhatsAppMessage(from, receiptMsg);
}

module.exports = {
  sendWhatsAppMessage,
  handleIncomingMessage,
};
