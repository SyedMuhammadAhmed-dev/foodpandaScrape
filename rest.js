/**
 * rest.js
 * Foodpanda single-restaurant scraper (stealth) — targets:
 * https://www.foodpanda.pk/restaurant/ldz1/kababjees-fried-chicken-kharadar
 */

import fs from "fs-extra";
import path from "path";
import https from "https";
import puppeteer from "puppeteer-extra";
import StealthPlugin from "puppeteer-extra-plugin-stealth";

puppeteer.use(StealthPlugin());

// small helper
const wait = ms => new Promise(res => setTimeout(res, ms));

// image downloader (supports redirects)
async function downloadImage(url, dest) {
  if (!url || !/^https?:\/\//i.test(url)) return;
  return new Promise((resolve, reject) => {
    https.get(url, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        // follow redirect
        return downloadImage(res.headers.location, dest).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) return resolve(false);
      const fileStream = fs.createWriteStream(dest);
      res.pipe(fileStream);
      fileStream.on("finish", () => fileStream.close(() => resolve(true)));
      fileStream.on("error", reject);
    }).on("error", reject);
  });
}

// scroll until stable element count / height
async function autoScroll(page, maxRounds = 5) {
  let prev = -1;
  let same = 0;
  for (let i = 0; i < 200 && same < maxRounds; i++) {
    await page.evaluate(() => window.scrollBy(0, window.innerHeight));
    await wait(800);
    const height = await page.evaluate(() => document.body.scrollHeight);
    if (height === prev) same++; else same = 0;
    prev = height;
  }
}

// main
async function scrapeRestaurant(url) {
  console.log("🔍 Target URL:", url);

  const browser = await puppeteer.launch({
    headless: false, // set to true if you want it not to open a window
    defaultViewport: { width: 1200, height: 900 },
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-web-security",
      "--disable-features=IsolateOrigins,site-per-process"
    ]
  });

  const page = await browser.newPage();

  // Set common headers / UA
  await page.setUserAgent(
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36"
  );
  await page.setExtraHTTPHeaders({
    "Accept-Language": "en-US,en;q=0.9"
  });

  // attempt navigation with a couple retries (handle temporary redirect to city)
  let navigated = false;
  for (let attempt = 0; attempt < 3 && !navigated; attempt++) {
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
      await wait(1500);
      const current = page.url();
      if (current.includes("/city/") || current.includes("/restaurants")) {
        // possibly redirected — wait and retry once after slight pause
        console.log(`⚠️ Redirected to ${current}. Retrying navigation (attempt ${attempt + 1})...`);
        await wait(2000 + Math.random() * 2000);
        continue;
      }
      navigated = true;
    } catch (e) {
      console.log("⚠️ Navigation error:", e.message);
      await wait(2000);
    }
  }

  if (!navigated) {
    console.log("❌ Could not reach restaurant page (blocked or wrong URL). Exiting.");
    await browser.close();
    return;
  }

  // Wait for the menu area — try several known selectors (fallbacks)
  const menuSelectors = [
    '[data-testid="menu-product"]',
    '[data-qa="menu-section"]',
    '.dish-category-section',
    '[data-testid^="menu-popular-category-section"]',
    '#menu'
  ];

  let menuSelectorFound = null;
  for (const sel of menuSelectors) {
    try {
      await page.waitForSelector(sel, { timeout: 8000 });
      menuSelectorFound = sel;
      console.log("✅ Page contains menu selector:", sel);
      break;
    } catch (e) {
      // try next
    }
  }

  if (!menuSelectorFound) {
    console.log("⚠️ Menu section not found by known selectors. Capturing screenshot for debugging...");
    await page.screenshot({ path: "fp_debug_screenshot.png", fullPage: true });
    console.log("Saved fp_debug_screenshot.png");
    await browser.close();
    return;
  }

  // Accept cookie/banner if present
  try {
    await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="cookie-banner-accept-button"], button.cookie-accept, button[aria-label*="cookie"]');
      if (btn) btn.click();
    });
    await wait(500);
  } catch {}

  // Click category tabs if present (ensures lazy sections load)
  try {
    const tabButtons = await page.$$('[id^="tabs__tab-"] button, .bds-c-tabs__list button');
    if (tabButtons && tabButtons.length) {
      console.log("Clicking category tabs to ensure all sections load:", tabButtons.length);
      for (const tb of tabButtons) {
        try {
          await tb.click({ delay: 120 });
          await wait(700);
        } catch {}
      }
    }
  } catch (e) {
    // ignore
  }

  // Scroll a bit to trigger lazy loads
  await autoScroll(page, 4);

  // Final small pause to let content settle
  await wait(1200);

  // Extract menu — use multiple fallback selectors to maximize coverage
  const menu = await page.evaluate(() => {
    const items = [];

    // helper to normalize image src (strip width/height query params if present)
    const normImg = (src) => {
      if (!src) return "";
      try {
        const u = new URL(src, location.origin);
        // remove common size params to get full image
        u.searchParams.delete("width");
        u.searchParams.delete("height");
        u.searchParams.delete("fit");
        return u.toString();
      } catch {
        return src;
      }
    };

    // Try category sections first
    const categorySections = Array.from(document.querySelectorAll('.dish-category-section, [data-qa="menu-section"], [id^="menu__category-id"]'));
    if (categorySections.length) {
      categorySections.forEach(sec => {
        const category = sec.querySelector('h2, .dish-category-title, .category-title')?.innerText?.trim() || "Uncategorized";
        const products = sec.querySelectorAll('[data-testid="menu-product"], [data-qa="menu-product"], .product-tile, li');
        products.forEach(p => {
          const title = p.querySelector('[data-testid="menu-product-name"], [data-qa="menu-product-name"], h3, .product-tile__title, .truncate')?.innerText?.trim() || "";
          const price = p.querySelector('[data-testid="menu-product-price"], [data-qa="menu-product-price"], .product-tile__price-row, .price')?.innerText?.trim() || "";
          const desc = p.querySelector('[data-testid="menu-product-description"], [data-qa="menu-product-description"], .product-tile__description, p')?.innerText?.trim() || "";
          // image: either img tag or lazy div background-image
          let img = p.querySelector('[data-testid="menu-product-image"], [data-qa="menu-product-image"], img');
          let image_url = "";
          if (img) image_url = img.src || img.getAttribute('data-src') || img.getAttribute('data-lazy-src') || "";
          if (!image_url) {
            const lazy = p.querySelector('.lazy-loaded-dish-photo, [style*="background-image"]');
            if (lazy) {
              const m = lazy.getAttribute('style')?.match(/url\((['"]?)(.*?)\1\)/);
              if (m && m[2]) image_url = m[2];
            }
          }
          image_url = normImg(image_url);
          if (title) items.push({ title, price, description: desc, image_url, category });
        });
      });
    }

    // If still empty, try a flat product selector
    if (!items.length) {
      const products = Array.from(document.querySelectorAll('[data-testid="menu-product"], [data-qa="menu-product"], .product-tile, li[data-testid="menu-product"]'));
      products.forEach((p) => {
        const title = p.querySelector('[data-testid="menu-product-name"], [data-qa="menu-product-name"], h3, .product-tile__title')?.innerText?.trim() || "";
        const price = p.querySelector('[data-testid="menu-product-price"], [data-qa="menu-product-price"], .product-tile__price-row')?.innerText?.trim() || "";
        const desc = p.querySelector('[data-testid="menu-product-description"], [data-qa="menu-product-description"], p')?.innerText?.trim() || "";
        let image_url = p.querySelector('img')?.src || p.querySelector('img')?.getAttribute('data-src') || "";
        image_url = normImg(image_url);
        if (title) items.push({ title, price, description: desc, image_url, category: "Uncategorized" });
      });
    }

    return items;
  });

  console.log("✅ Extracted items:", menu.length);

  // create folder named from restaurant slug for cleanliness
  const safeFolderName = (s) => s.replace(/[^a-z0-9_-]/gi, "_").slice(0, 80);
  const parsed = new URL(url);
  const slug = parsed.pathname.split("/").filter(Boolean).join("_") || "restaurant";
  const folder = path.join(process.cwd(), safeFolderName(slug));
  await fs.ensureDir(folder);

  // save JSON
  const jsonPath = path.join(folder, "menu.json");
  await fs.writeJson(jsonPath, menu, { spaces: 2 });
  console.log("💾 Saved menu JSON to:", jsonPath);

  // Download images
  console.log("📸 Downloading images...");
  for (let i = 0; i < menu.length; i++) {
    const it = menu[i];
    if (!it.image_url) continue;
    // sanitize filename
    const fname = `${(i + 1).toString().padStart(3, "0")}_${it.title.replace(/[^\w\d]+/g, "_").slice(0, 120)}.jpg`;
    const dest = path.join(folder, fname);
    try {
      const ok = await downloadImage(it.image_url, dest);
      if (ok) console.log(`   ✔ ${fname}`);
      else console.log(`   - failed or skipped: ${fname}`);
    } catch (e) {
      console.log(`   ! error downloading ${it.image_url}: ${e.message}`);
    }
  }

  console.log("✅ Done. Close browser to finish.");
  // keep the browser open briefly so you can inspect — then close
  await wait(800);
  await browser.close();
}

// run
const restaurantUrl = "https://www.foodpanda.pk/restaurant/s6pp/mcdonalds-atrium-mall";
scrapeRestaurant(restaurantUrl).catch(err => {
  console.error("Fatal error:", err);
});
