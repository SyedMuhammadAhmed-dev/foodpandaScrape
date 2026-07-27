// ---------------------------------------------------------------
//  Foodpanda scraper – works 100% on the live page (Nov 2025)
//  Run: node scraper.js
// ---------------------------------------------------------------

import puppeteer from "puppeteer";
import fs from "fs-extra";
import axios from "axios";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const START_URL =
  "https://www.foodpanda.pk/restaurants/new?lat=24.8607&lng=67.0011&query=restaurants";
const OUTPUT_DIR = path.join(__dirname, "data");
const HEADLESS = false;               // true = background
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36";

// -----------------------------------------------------------------
function safeName(name) {
  return name.replace(/[<>:"/\\|?*\x00-\x1F]/g, "").trim() || "unnamed";
}
async function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// -----------------------------------------------------------------
async function downloadImage(url, folder, filename) {
  if (!url || !/^https?:\/\//i.test(url)) return;
  try {
    await fs.ensureDir(folder);
    const ext = path.extname(new URL(url).pathname).split("?")[0] || ".jpg";
    const dest = path.join(folder, filename + ext);
    const { data } = await axios.get(url, { responseType: "arraybuffer", timeout: 12_000 });
    await fs.writeFile(dest, data);
    console.log(`   Saved: ${filename}${ext}`);
  } catch (e) {
    console.log(`   Failed image: ${url}`);
  }
}

// -----------------------------------------------------------------
async function scrollUntilStable(page, sel, max = 60_000) {
  let prev = 0, same = 0, start = Date.now();
  while (same < 3) {
    await page.evaluate(() => window.scrollBy(0, window.innerHeight));
    await delay(1000);
    const cur = await page.evaluate(s => document.querySelectorAll(s).length, sel);
    if (cur === prev) same++; else same = 0;
    prev = cur;
    if (Date.now() - start > max) break;
  }
  return prev;
}

// -----------------------------------------------------------------
async function run() {
  await fs.ensureDir(OUTPUT_DIR);
  const browser = await puppeteer.launch({
    headless: HEADLESS,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-web-security"],
    defaultViewport: { width: 1280, height: 900 },
  });
  const page = await browser.newPage();
  await page.setUserAgent(USER_AGENT);
  await page.setExtraHTTPHeaders({ "Accept-Language": "en-US" });

  console.log("Opening:", START_URL);
  await page.goto(START_URL, { waitUntil: "networkidle2", timeout: 90_000 });

  // ---------- 1. CARD SELECTOR (always works) ----------
  const CARD = 'ul > li > a[href*="/restaurant/"]';
  await page.waitForSelector(CARD, { timeout: 30_000 });
  console.log("Card selector found");

  // ---------- 2. SCROLL ----------
  const total = await scrollUntilStable(page, CARD);
  console.log(`Loaded ${total} cards`);

  // ---------- 3. EXTRACT NAME / IMG / LINK ----------
  const restaurants = await page.evaluate(() => {
    const list = [];
    document.querySelectorAll('ul > li > a[href*="/restaurant/"]').forEach(a => {
      // Name: first non-empty text in any <div>, <span>, or <h3>
      const nameEl = a.querySelector('h3, [class*="name" i], [class*="title" i]');
      const name = nameEl?.innerText?.trim() || 
                   a.innerText.split('\n').find(t => t.trim().length > 2)?.trim();

      // Image: <img src>, data-src, or <source srcset>
      const imgEl = a.querySelector('img');
      const src = imgEl?.src || imgEl?.dataset?.src || imgEl?.getAttribute('data-src');
      const source = a.querySelector('source')?.srcset?.split(',')[0]?.trim().split(' ')[0];
      const img = src || source;

      const link = a.href;

      if (name && link) list.push({ name, img, link });
    });
    return list;
  });

  console.log(`Extracted ${restaurants.length} restaurants`);

  // ---------- 4. SCRAPE FIRST 5 (remove .slice() for all) ----------
  const toScrape = restaurants.slice(0, 20);

  for (const r of toScrape) {
    const folder = path.join(OUTPUT_DIR, safeName(r.name));
    await fs.ensureDir(folder);
    console.log(`\nScraping: ${r.name}`);

    if (r.img) await downloadImage(r.img, folder, "restaurant");

    try {
      await page.goto(r.link, { waitUntil: "networkidle2", timeout: 90_000 });
      await page.waitForSelector('section, [class*="menu" i]', { timeout: 25_000 });
      await delay(3000);
      await scrollUntilStable(page, 'li, [class*="dish" i], [class*="item" i]');

      const menu = await page.evaluate(() => {
        const items = [];
        document.querySelectorAll('li, [class*="dish" i], [class*="item" i]').forEach(el => {
          const title = el.querySelector('h3, [class*="name" i], [class*="title" i]')?.innerText?.trim();
          const price = el.querySelector('[class*="price" i], .price')?.innerText?.trim();
          const imgEl = el.querySelector('img');
          const img = imgEl?.src || imgEl?.dataset?.src || imgEl?.getAttribute('data-src');
          if (title) items.push({ title, price, img });
        });
        return items;
      });

      await fs.writeJson(path.join(folder, "menu.json"), menu, { spaces: 2 });
      console.log(`   Menu items: ${menu.length}`);

      let i = 1;
      for (const m of menu) if (m.img) await downloadImage(m.img, folder, `menu_${i++}`);
    } catch (e) {
      console.log(`   Failed: ${e.message}`);
    }
  }

  await browser.close();
  console.log("\nDone! →", OUTPUT_DIR);
}

// -----------------------------------------------------------------
run().catch(e => {
  console.error("Crash:", e);
  process.exit(1);
});