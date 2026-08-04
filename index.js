const TelegramBot = require('node-telegram-bot-api');
const admin = require('firebase-admin');
const axios = require('axios');
const express = require('express');

const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN;
const FIREBASE_SERVICE_ACCOUNT = process.env.FIREBASE_SERVICE_ACCOUNT;
const FIREBASE_DB_URL = process.env.FIREBASE_DB_URL;
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;

if (!TELEGRAM_TOKEN) {
  console.error('缺少 TELEGRAM_TOKEN 環境變數');
  process.exit(1);
}

let db = null;
try {
  if (FIREBASE_SERVICE_ACCOUNT && FIREBASE_DB_URL) {
    const serviceAccount = JSON.parse(FIREBASE_SERVICE_ACCOUNT);
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
      databaseURL: FIREBASE_DB_URL
    });
    db = admin.database();
    console.log('Firebase 連線成功');
  } else {
    console.warn('Firebase 環境變數未設定,庫存查詢功能將無法使用');
  }
} catch (err) {
  console.error('Firebase 初始化失敗:', err.message);
}

const bot = new TelegramBot(TELEGRAM_TOKEN, { polling: true });
console.log('Telegram Bot 已啟動');

const app = express();
app.get('/', (req, res) => res.send('天賜香坊 Bot 運作中'));
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('健康檢查伺服器啟動於 port ' + PORT));

async function getTaiwanStockPrice(code) {
  try {
    const url = 'https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=tse_' + code + '.tw';
    const res = await axios.get(url, { timeout: 8000 });
    const data = res.data && res.data.msgArray ? res.data.msgArray[0] : null;
    if (!data) return null;
    return {
      name: data.n,
      code: data.c,
      price: data.z === '-' ? data.y : data.z,
      change: (parseFloat(data.z) - parseFloat(data.y)).toFixed(2),
      time: data.t
    };
  } catch (err) {
    console.error('台股查詢錯誤:', err.message);
    return null;
  }
}

async function getUSStockPrice(symbol) {
  try {
    const url = 'https://stooq.com/q/l/?s=' + symbol.toLowerCase() + '.us&f=sd2t2ohlcv&h&e=csv';
    const res = await axios.get(url, { timeout: 8000 });
    const lines = res.data.trim().split('\n');
    if (lines.length < 2) return null;
    const headers = lines[0].split(',');
    const values = lines[1].split(',');
    const row = {};
    headers.forEach(function(h, i) { row[h] = values[i]; });
    if (row.Close === 'N/D') return null;
    return {
      symbol: row.Symbol,
      date: row.Date,
      close: row.Close,
      open: row.Open,
      high: row.High,
      low: row.Low
    };
  } catch (err) {
    console.error('美股查詢錯誤:', err.message);
    return null;
  }
}

async function searchInventory(keyword) {
  if (!db) return { error: '資料庫尚未連線設定' };
  try {
    const snapshot = await db.ref('appData').once('value');
    const data = snapshot.val();
    if (!data) return { error: '資料庫是空的' };

    const results = [];
    function search(obj, path) {
      if (obj === null || obj === undefined) return;
      if (typeof obj === 'object') {
        for (const key in obj) {
          search(obj[key], path ? path + '/' + key : key);
        }
      } else if (typeof obj === 'string' && obj.includes(keyword)) {
        results.push({ path: path, value: obj });
      }
    }
    search(data, '');

    return { results: results.slice(0, 10), totalFound: results.length };
  } catch (err) {
    console.error('庫存查詢錯誤:', err.message);
    return { error: err.message };
  }
}

const BRAND_PROFILE = '品牌名稱:天賜香坊。產品:立香、香環等傳統拜拜用香,貨源批發自南洋香坊,天賜香坊為新成立品牌,目前正在建立銷售通路。品牌調性:清新現代風,不走傳統宮廟濃厚風格,走溫潤、安心、日常、天然的語言。目標客群:主要面向一般家庭的日常拜拜使用,而非宮廟大量採購。銷售通路:純網路銷售,無實體門市,透過 Telegram 客服機器人接受詢問與訂購。文案原則:避免使用消災解厄、敬神祈福等厚重宮廟用語,多使用讓家更安心、日常裡的一份寧靜、純淨香氣這類貼近生活的語言,語氣溫暖、真誠、不誇大,適合分享在 Facebook 或 LINE 群組,結尾可引導對方透過 Telegram 機器人詢問或訂購。';

async function generateDM(requirement) {
  if (!ANTHROPIC_API_KEY) {
    return '尚未設定 AI 生成功能的金鑰 ANTHROPIC_API_KEY';
  }
  try {
    const res = await axios.post('https://api.anthropic.com/v1/messages', {
      model: 'claude-sonnet-4-5',
      max_tokens: 500,
      messages: [{
        role: 'user',
        content: '你是天賜香坊的行銷文案寫手。請根據以下品牌設定與需求,生成一則繁體中文宣傳DM文案。' + BRAND_PROFILE + ' 需求:' + requirement
      }]
    }, {
      headers: {
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      },
      timeout: 15000
    });
    return res.data.content[0].text;
  } catch (err) {
    console.error('DM生成錯誤:', err.message);
    return 'DM 文案生成失敗,請稍後再試';
  }
}

bot.onText(/\/start/, function(msg) {
  const chatId = msg.chat.id;
  bot.sendMessage(chatId,
    '歡迎使用天賜香坊小幫手。可用指令:' +
    '/tw 股票代號 查詢台股 例如 /tw 2330 。' +
    '/us 股票代號 查詢美股 例如 /us AAPL 。' +
    '/stock 關鍵字 查詢庫存 例如 /stock 立香 。' +
    '/dm 需求描述 生成宣傳文案 例如 /dm 中秋節優惠活動'
  );
});

bot.onText(/\/tw (.+)/, async function(msg, match) {
  const chatId = msg.chat.id;
  const code = match[1].trim();
  bot.sendMessage(chatId, '查詢中...');
  const data = await getTaiwanStockPrice(code);
  if (!data) {
    bot.sendMessage(chatId, '查不到股票代號 ' + code + ',請確認代號是否正確');
    return;
  }
  bot.sendMessage(chatId,
    data.name + ' (' + data.code + ') 價格:' + data.price + ' 漲跌:' + data.change + ' 時間:' + data.time
  );
});

bot.onText(/\/us (.+)/, async function(msg, match) {
  const chatId = msg.chat.id;
  const symbol = match[1].trim();
  bot.sendMessage(chatId, '查詢中...');
  const data = await getUSStockPrice(symbol);
  if (!data) {
    bot.sendMessage(chatId, '查不到股票代號 ' + symbol + ',請確認代號是否正確');
    return;
  }
  bot.sendMessage(chatId,
    data.symbol + ' 收盤價 $' + data.close + ' 開盤 $' + data.open + ' 最高 $' + data.high + ' 最低 $' + data.low + ' 日期:' + data.date
  );
});

bot.onText(/\/stock (.+)/, async function(msg, match) {
  const chatId = msg.chat.id;
  const keyword = match[1].trim();
  bot.sendMessage(chatId, '查詢庫存中...');
  const result = await searchInventory(keyword);
  if (result.error) {
    bot.sendMessage(chatId, result.error);
    return;
  }
  if (result.results.length === 0) {
    bot.sendMessage(chatId, '找不到包含 ' + keyword + ' 的資料');
    return;
  }
  let reply = '找到 ' + result.totalFound + ' 筆相關資料: ';
  result.results.forEach(function(r) {
    reply += r.path + ': ' + r.value + '  ';
  });
  bot.sendMessage(chatId, reply);
});

bot.onText(/\/dm (.+)/, async function(msg, match) {
  const chatId = msg.chat.id;
  const requirement = match[1].trim();
  bot.sendMessage(chatId, '生成文案中,請稍候...');
  const dmText = await generateDM(requirement);
  bot.sendMessage(chatId, dmText);
});

bot.on('polling_error', function(err) { console.error('Polling 錯誤:', err.message); });
process.on('unhandledRejection', function(err) { console.error('未處理的錯誤:', err); });
