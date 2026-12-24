const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  extractDepopSku,
  extractPriceString,
  getCurrencySymbol,
  isHashtagKeywordLine,
  parseInventoryItem,
  sortPullItems,
  formatTaskTitle,
  formatTaskNotes,
  formatBridgeTitle,
  getItemMatchKeys,
  extractTaskKeys,
  sanitizeCompletedKeysMap,
  normalizeDepopReceipts,
} = require("../src/sku-parser.js");

describe("isHashtagKeywordLine", () => {
  it("flags multi-hashtag spam lines and single keyword tags", () => {
    assert.equal(isHashtagKeywordLine("#vintage #90s #y2k #501 #streetwear"), true);
    assert.equal(isHashtagKeywordLine("#jordan4"), true);
    assert.equal(isHashtagKeywordLine("#levis501"), true);
    assert.equal(isHashtagKeywordLine("#airmax90"), true);
    assert.equal(isHashtagKeywordLine("#size10"), true);
  });

  it("does not flag standalone pure-digit SKU lines or hyphenated bin tags", () => {
    assert.equal(isHashtagKeywordLine("#1042"), false);
    assert.equal(isHashtagKeywordLine("#B-14"), false);
    assert.equal(isHashtagKeywordLine("Bin A4"), false);
  });
});

describe("extractDepopSku — positive matches", () => {
  it("matches explicit SKU and location prefixes", () => {
    assert.equal(extractDepopSku("Vintage Nike Tee\nSKU 1042"), "1042");
    assert.equal(extractDepopSku("Carhartt Jacket\nSKU: B-14"), "B-14");
    assert.equal(extractDepopSku("Retro Polo\nSKU #1998"), "1998");
    assert.equal(extractDepopSku("Patagonia fleece - Bin A4"), "BIN A4");
    assert.equal(extractDepopSku("Wool coat\nRack 3"), "RACK 3");
    assert.equal(extractDepopSku("Denim vest\nBox 12"), "BOX 12");
    assert.equal(extractDepopSku("Graphic tee\nShelf 2"), "SHELF 2");
    assert.equal(extractDepopSku("Sweater Loc C1"), "LOC C1");
    assert.equal(extractDepopSku("Hat Tote 9"), "TOTE 9");
  });

  it("matches bracketed codes at start or end while ignoring sizes", () => {
    assert.equal(extractDepopSku("[A14] Vintage Champion Hoodie"), "A14");
    assert.equal(extractDepopSku("Ralph Lauren Shirt (B2)"), "B2");
    assert.equal(extractDepopSku("Levi's Trucker Jacket [1042]"), "1042");
    assert.equal(extractDepopSku("Adidas Track Jacket (B-14)"), "B-14");
  });

  it("extracts standalone codes sitting ABOVE trailing hashtag spam blocks", () => {
    const desc1 = [
      "Vintage 90s Nike crewneck sweatshirt in gray fleece.",
      "Chest: 23x27",
      "",
      "B-14",
      "",
      "#vintage #90s #y2k #501 #streetwear",
    ].join("\n");
    assert.equal(extractDepopSku(desc1), "B-14");

    const desc2 = [
      "Peter Millar Auburn Tigers Polo Shirt",
      "#1042",
      "#golf #polo #vintage #90s",
    ].join("\n");
    assert.equal(extractDepopSku(desc2), "1042");

    const desc3 = [
      "Abercrombie Rugby Polo",
      "#B-14",
      "#rugby #y2k #preppy",
    ].join("\n");
    assert.equal(extractDepopSku(desc3), "B-14");
  });
});

describe("extractDepopSku — strict # hashtag false-positive rejection", () => {
  const hashtagTraps = [
    "#vintage #90s #y2k #501 #streetwear",
    "#jordan4",
    "#levis501",
    "#airmax90",
    "#size10",
    "#2000s",
    "#1990s",
    "Vintage Levi's #501 jeans in great condition",
    "Air Jordan #jordan4 retro bred\n#sneakers #90s",
    "Vintage hoodie\n#1998",
    "Throwback jersey\n#2001",
  ];

  for (const input of hashtagTraps) {
    it(`returns "" for hashtag trap: ${JSON.stringify(input)}`, () => {
      assert.equal(extractDepopSku(input), "");
    });
  }
});

describe("extractDepopSku — non-hashtag false-positive rejection", () => {
  const traps = [
    "Nike Tee (S)",
    "Patagonia Shirt (M)",
    "Peter Millar Polo (L)",
    "Vintage Crewneck (XL)",
    "Carhartt Jacket [XXL]",
    "Oversized Hoodie [2XL]",
    "Snapback Hat (OS)",
    "Vintage (Blue) Tee",
    "Measurements\n22x28",
    "Levi's Jeans\n32x30",
    "Selvedge Denim\n30/32",
    "Asking price\n$45",
    "Retail\n$120.00",
    "Made in USA\n1994",
    "Deadstock\n1980s",
  ];

  for (const input of traps) {
    it(`returns "" for trap: ${JSON.stringify(input)}`, () => {
      assert.equal(extractDepopSku(input), "");
    });
  }
});

describe("normalizeDepopReceipts & sortPullItems", () => {
  it("prefers native line.sku over description text", () => {
    const items = normalizeDepopReceipts([
      {
        purchase_id: "101",
        status: "shipping_pending",
        buyer: { username: "buyer_one" },
        line_items: [
          {
            sku: "9901",
            title: "Vintage Tee",
            description: "Bin A4\n#vintage #90s",
            size: "L",
            price: "28.00",
          },
        ],
      },
    ]);
    assert.equal(items.length, 1);
    assert.equal(items[0].skuDisplay, "SKU 9901");
    assert.equal(items[0].systemType, "numeric");
    assert.equal(items[0].hasSku, true);
  });

  it("excludes shipped/refunded receipts and includes AWAITING_SHIPPING parcels", () => {
    const items = normalizeDepopReceipts([
      {
        purchase_id: "1",
        status: "shipped",
        line_items: [{ description: "SKU 1001" }],
      },
      {
        purchase_id: "2",
        status: "shipping_pending",
        refund_state: "refunded",
        line_items: [{ description: "SKU 1002" }],
      },
      {
        purchase_id: "3",
        status: "shipping_pending",
        shipped_at: "2026-12-24T00:00:00Z",
        line_items: [{ description: "SKU 1003" }],
      },
      {
        purchase_id: "4",
        status: "",
        parcels: [{ parcel_status: "AWAITING_SHIPPING" }],
        line_items: [{ description: "Cool Jacket\nBin B2", price: "45.00" }],
      },
    ]);
    assert.equal(items.length, 1);
    assert.equal(items[0].orderId, "4");
    assert.equal(items[0].skuDisplay, "[BIN B2]");
  });

  it("uses per-line prices for multi-item bundles and falls back to order total", () => {
    const items = normalizeDepopReceipts([
      {
        purchase_id: "500",
        status: "shipping_pending",
        seller_amount: "80.00",
        buyer: { username: "bundle_buyer" },
        line_items: [
          { description: "Shirt A\nSKU 1050", price: "30.00" },
          { description: "Shirt B\n#vintage #y2k", price: "50.00" },
        ],
      },
      {
        purchase_id: "501",
        status: "shipping_pending",
        seller_amount: "22.50",
        line_items: [{ description: "Hat\nBin C1" }],
      },
    ]);
    assert.equal(items[0].price, "30.00");
    assert.equal(items[1].price, "50.00");
    assert.equal(items[2].price, "22.50");
  });

  it("sorts items cleanly into 3 buckets: numeric -> bins -> NO SKU", () => {
    const raw = [
      { ...parseInventoryItem("", "No SKU Old"), title: "No SKU Old", soldAt: "2026-12-20T00:00:00Z" },
      { ...parseInventoryItem("Bin A10", "Bin 10"), title: "Bin 10", soldAt: "2026-12-21T00:00:00Z" },
      { ...parseInventoryItem("1005", "Low Num"), title: "Low Num", soldAt: "2026-12-21T00:00:00Z" },
      { ...parseInventoryItem("Bin A2", "Bin 2"), title: "Bin 2", soldAt: "2026-12-21T00:00:00Z" },
      { ...parseInventoryItem("", "No SKU New"), title: "No SKU New", soldAt: "2026-12-24T00:00:00Z" },
      { ...parseInventoryItem("1090", "High Num"), title: "High Num", soldAt: "2026-12-21T00:00:00Z" },
    ];
    const sorted = sortPullItems(raw, "hybrid-desc");
    assert.deepEqual(
      sorted.map((x) => x.skuDisplay),
      ["SKU 1090", "SKU 1005", "[Bin A2]", "[Bin A10]", "[No SKU]", "[No SKU]"]
    );
    assert.equal(sorted[4].title, "No SKU New");
    assert.equal(sorted[5].title, "No SKU Old");
  });

  it("checks broadened native Depop SKU keys (seller_sku, sku_code, r.sku)", () => {
    const items = normalizeDepopReceipts([
      {
        purchase_id: "701",
        status: "shipping_pending",
        line_items: [{ seller_sku: "2001", description: "Tee A" }],
      },
      {
        purchase_id: "702",
        status: "shipping_pending",
        line_items: [{ sku_code: "BIN C4", description: "Jacket B" }],
      },
      {
        purchase_id: "703",
        status: "shipping_pending",
        sku: "3005",
        line_items: [{ description: "Hat C" }],
      },
    ]);
    assert.deepEqual(
      items.map((x) => x.skuDisplay),
      ["SKU 2001", "[BIN C4]", "SKU 3005"]
    );
  });

  it("strips duplicate leading [A14] prefixes without appending redundant size suffixes in formatTaskTitle", () => {
    const title1 = formatTaskTitle({
      skuDisplay: "[A14]",
      hasSku: true,
      systemType: "location",
      title: "[A14] Pherrow's Mens Japanese Henley Shirt",
      size: "L",
    });
    assert.equal(title1, "[A14] — Pherrow's Mens Japanese Henley Shirt");

    const title2 = formatTaskTitle({
      skuDisplay: "[No SKU]",
      hasSku: false,
      systemType: "none",
      title: "Carhartt Detroit Jacket [XXL]",
      size: "XXL",
    });
    assert.equal(title2, "[No SKU] — Carhartt Detroit Jacket [XXL]");
  });
});

describe("Depop price & currency parsing", () => {
  it("parses strings, currency prefixes, numbers, money objects, and missing fallback", () => {
    assert.equal(extractPriceString("17.42"), "17.42");
    assert.equal(extractPriceString("$17.42"), "17.42");
    assert.equal(extractPriceString("US$17.42"), "17.42");
    assert.equal(extractPriceString("£24.50"), "24.50");
    assert.equal(extractPriceString("€1,200.00"), "1200.00");
    assert.equal(extractPriceString("23"), "23.00");
    assert.equal(extractPriceString("18.7"), "18.70");
    assert.equal(extractPriceString(17.42), "17.42");
    assert.equal(extractPriceString({ amount: "19.99" }), "19.99");
    assert.equal(extractPriceString({ value: 32.5 }), "32.50");
    assert.equal(extractPriceString(null), "");
    assert.equal(extractPriceString(undefined), "");
    assert.equal(extractPriceString("not-a-price"), "");

    assert.equal(getCurrencySymbol("GBP"), "£");
    assert.equal(getCurrencySymbol("EUR"), "€");
    assert.equal(getCurrencySymbol("USD"), "$");
    assert.equal(getCurrencySymbol(""), "$");
  });

  it("prefers gross items_amount over net seller_amount to match Nifty and formats money objects safely", () => {
    const items = normalizeDepopReceipts([
      {
        purchase_id: "900123456",
        status: "shipping_pending",
        currency: "GBP",
        seller_amount: { amount: "28.50" },
        buyer: { username: "uk_buyer" },
        line_items: [{ id: "li-1", description: "Vintage Tee\nSKU 4012", size: "M", price: "£28.50" }],
      },
      {
        purchase_id: "900123457",
        status: "shipping_pending",
        currency: "EUR",
        items_amount: "US$44.00",
        seller_amount: "US$39.10",
        line_items: [{ id: "li-2", description: "Wool Coat\nBin C2", size: "L" }],
      },
      {
        purchase_id: "900123458",
        status: "shipping_pending",
        items_amount: "18.7",
        seller_amount: "17.42",
        line_items: [{ id: "li-3", description: "Auburn Polo" }],
      },
      {
        purchase_id: "900123459",
        status: "shipping_pending",
        seller_amount: "21",
        line_items: [{ id: "li-4", description: "Fallback Tee" }],
      },
      {
        purchase_id: "900123460",
        status: "shipping_pending",
        line_items: [{ id: "li-5", description: "Mystery Hat" }],
      },
    ]);

    assert.equal(items[0].price, "28.50");
    assert.equal(formatTaskNotes(items[0]), "Platform: Depop | Price: £28.50 | Buyer: @uk_buyer | Order: #900123456");
    assert.equal(items[1].price, "44.00");
    assert.equal(formatTaskNotes(items[1]), "Platform: Depop | Price: €44.00 | Location: BIN C2 | Order: #900123457");
    assert.equal(items[2].price, "18.70");
    assert.equal(items[3].price, "21.00");
    assert.equal(items[4].price, "0.00");
    assert.equal(formatTaskNotes(items[4]), "Platform: Depop | Price: $0.00 | Order: #900123460");
  });
});

describe("Google Tasks, Apple Shortcuts & Apple Reminders Bridge formatting", () => {
  it("formats single items and multi-item Depop bundles cleanly for Google Tasks matching Nifty", () => {
    const items = normalizeDepopReceipts([
      {
        purchase_id: "1234567890",
        status: "shipping_pending",
        currency: "USD",
        is_bundle: true,
        buyer: { username: "bundle_fan" },
        line_items: [
          { id: "a1", description: "Vintage Polo\nSKU 1042", size: "L", price: "17.42" },
          { id: "a2", description: "Nike Crewneck\nBin A4", size: "M", price: "35.00" },
        ],
      },
      {
        purchase_id: "5555666677",
        status: "shipping_pending",
        items_amount: "20",
        seller_amount: "17.10",
        buyer: { username: "solo_buyer" },
        line_items: [{ id: "b1", description: "Levi's 501 Vintage 1970s Jeans", size: "32x30" }],
      },
    ]);

    assert.equal(formatTaskTitle(items[0]), "SKU 1042 — Vintage Polo");
    assert.equal(formatTaskNotes(items[0]), "Platform: Depop | Price: $17.42 | Buyer: @bundle_fan | Order: #1234567890-1");
    assert.equal(formatTaskTitle(items[1]), "[BIN A4] — Nike Crewneck");
    assert.equal(formatTaskNotes(items[1]), "Platform: Depop | Price: $35.00 | Location: BIN A4 | Buyer: @bundle_fan | Order: #1234567890-2");
    assert.equal(formatTaskTitle(items[2]), "[No SKU] — Levi's 501 Vintage 1970s Jeans");
    assert.equal(formatTaskNotes(items[2]), "Platform: Depop | Price: $20.00 | Buyer: @solo_buyer | Order: #5555666677");
  });

  it("formats Apple Shortcuts payload lines without embedded newlines or redundant sizes", () => {
    const items = normalizeDepopReceipts([
      {
        purchase_id: "1001",
        status: "shipping_pending",
        line_items: [{ description: "[A14] Pherrow's Henley\nSecond line", size: "L", price: "25.00" }],
      },
      {
        purchase_id: "1002",
        status: "shipping_pending",
        line_items: [{ description: "Carhartt Jacket [XXL]", size: "XXL", price: "90.00" }],
      },
    ]);
    const lines = items.map((it) => formatTaskTitle(it));
    assert.deepEqual(lines, [
      "[A14] — Pherrow's Henley",
      "[No SKU] — Carhartt Jacket [XXL]",
    ]);
    const payload = lines.join("\n");
    assert.equal(payload.split("\n").length, 2);
  });

  it("keeps Spencer's exact 79-char Peter Millar polo title 100% untruncated in both formatTaskTitle and formatBridgeTitle", () => {
    const longTitle = "Peter Millar Auburn Tigers Polo Shirt Mens Large Navy White Striped Cotton Golf";
    assert.equal(longTitle.length, 79);
    const [item] = normalizeDepopReceipts([
      {
        purchase_id: "48409248",
        status: "shipping_pending",
        items_amount: "18.70",
        seller_amount: "17.42",
        currency: "USD",
        buyer: { username: "sample_buyer" },
        line_items: [{ id: "pm1", description: `${longTitle}\nExtra details`, size: "L" }],
      },
    ]);

    assert.equal(formatTaskTitle(item), `[No SKU] — ${longTitle}`);
    assert.equal(formatBridgeTitle(item, 80), longTitle);
    assert.equal(
      formatTaskNotes(item),
      "Platform: Depop | Price: $18.70 | Buyer: @sample_buyer | Order: #48409248"
    );
  });
});

describe("Depop deduplication safety (No SKU, shared bins, bundles, title digits)", () => {
  it("completing one [No SKU] Depop item does NOT skip other [No SKU] items", () => {
    const [itemA, itemB] = normalizeDepopReceipts([
      {
        purchase_id: "11111111",
        status: "shipping_pending",
        buyer: { username: "buyer_a" },
        line_items: [{ id: "1", description: "Red Polo Shirt", size: "M", price: "15.00" }],
      },
      {
        purchase_id: "22222222",
        status: "shipping_pending",
        buyer: { username: "buyer_b" },
        line_items: [{ id: "2", description: "Blue Denim Vest", size: "L", price: "30.00" }],
      },
    ]);

    const completedKeys = new Set(
      extractTaskKeys({ title: formatTaskTitle(itemA), notes: formatTaskNotes(itemA) })
    );
    assert.equal(completedKeys.has("no sku"), false);
    assert.equal(completedKeys.has("sku:no sku"), false);
    assert.equal(getItemMatchKeys(itemA).some((k) => completedKeys.has(k)), true);
    assert.equal(getItemMatchKeys(itemB).some((k) => completedKeys.has(k)), false);
  });

  it("completing one item from Bin A4 does NOT skip another distinct item from Bin A4", () => {
    const [itemA, itemB] = normalizeDepopReceipts([
      {
        purchase_id: "33333333",
        status: "shipping_pending",
        line_items: [{ id: "1", description: "Green Tee\nBin A4", size: "M", price: "12.00" }],
      },
      {
        purchase_id: "44444444",
        status: "shipping_pending",
        line_items: [{ id: "2", description: "Yellow Hoodie\nBin A4", size: "L", price: "28.00" }],
      },
    ]);

    const completedKeys = new Set(
      extractTaskKeys({ title: formatTaskTitle(itemA), notes: formatTaskNotes(itemA) })
    );
    assert.equal(completedKeys.has("bin a4"), false);
    assert.equal(getItemMatchKeys(itemA).some((k) => completedKeys.has(k)), true);
    assert.equal(getItemMatchKeys(itemB).some((k) => completedKeys.has(k)), false);
    assert.notEqual(itemA.dedupKey, itemB.dedupKey);
  });

  it("completing item 1 of a 2-item bundle does NOT skip item 2", () => {
    const [b1, b2] = normalizeDepopReceipts([
      {
        purchase_id: "777788889999",
        status: "shipping_pending",
        is_bundle: true,
        line_items: [
          { id: "line-1", description: "Striped Rugby Polo", size: "M", price: "22.00" },
          { id: "line-2", description: "Corduroy Overshirt", size: "L", price: "34.00" },
        ],
      },
    ]);

    const completedKeys = new Set(
      extractTaskKeys({ title: formatTaskTitle(b1), notes: formatTaskNotes(b1) })
    );
    assert.equal(completedKeys.has("order:777788889999"), false);
    assert.equal(completedKeys.has("order:77778888"), false);
    assert.equal(getItemMatchKeys(b1).some((k) => completedKeys.has(k)), true);
    assert.equal(getItemMatchKeys(b2).some((k) => completedKeys.has(k)), false);
  });

  it("does NOT extract num: keys from digits inside product titles (1970s, 501)", () => {
    const [item] = normalizeDepopReceipts([
      {
        purchase_id: "88889999",
        status: "shipping_pending",
        line_items: [{ id: "1", description: "Vintage 1970s Levi's 501 Denim Jeans", size: "32x30", price: "55.00" }],
      },
    ]);
    const keys = extractTaskKeys({ title: formatTaskTitle(item), notes: formatTaskNotes(item) });
    assert.equal(keys.some((k) => k.startsWith("num:")), false);
    assert.equal(keys.includes("num:501"), false);
    assert.equal(keys.includes("num:1970"), false);
  });

  it("sanitizes poisoned placeholder keys and expired entries from persistedCompletedKeys", () => {
    const now = Date.now();
    const { map, changed } = sanitizeCompletedKeysMap(
      {
        "no sku": now,
        "sku:no sku": now,
        "[no sku]": now,
        "sku:1042": now,
        "order:oldorder": now - 8 * 24 * 60 * 60 * 1000,
      },
      7 * 24 * 60 * 60 * 1000,
      now
    );
    assert.equal(changed, true);
    assert.deepEqual(map, { "sku:1042": now });
  });
});

describe("External marketplace order IDs & cross-source dedup", () => {
  it("preserves Depop 8-digit and eBay 14-char IDs and truncates 24-char Poshmark hex IDs to 8 chars in formatTaskNotes", () => {
    assert.equal(
      formatTaskNotes({
        marketplace: "Depop",
        currency: "USD",
        price: "18.70",
        orderId: "48409248",
      }),
      "Platform: Depop | Price: $18.70 | Order: #48409248"
    );
    assert.equal(
      formatTaskNotes({
        marketplace: "eBay",
        currency: "USD",
        price: "42.00",
        orderId: "12-12345-67890",
      }),
      "Platform: eBay | Price: $42.00 | Order: #12-12345-67890"
    );
    assert.equal(
      formatTaskNotes({
        marketplace: "Poshmark",
        currency: "USD",
        price: "30.00",
        orderId: "67a1b2c3d4e5f67890123456",
      }),
      "Platform: Poshmark | Price: $30.00 | Order: #67a1b2c3"
    );
  });

  it("matches the same Depop sale #48409248 across Depop Selling Hub and Nifty externalMarketplaceOrderId", () => {
    const [depopItem] = normalizeDepopReceipts([
      {
        purchase_id: "48409248",
        status: "shipping_pending",
        items_amount: "18.70",
        currency: "USD",
        buyer: { username: "sample_buyer" },
        line_items: [{ id: "dp-1", description: "Peter Millar Auburn Tigers Polo Shirt", size: "L" }],
      },
    ]);

    const niftyItem = {
      ...parseInventoryItem("11532 AU", "Peter Millar Auburn Tigers Polo Shirt", "48409248"),
      title: "Peter Millar Auburn Tigers Polo Shirt",
      marketplace: "Depop",
      source: "nifty",
      price: "18.70",
      currency: "USD",
      orderId: "48409248",
      orderRef: "48409248",
      internalOrderId: "89b90fa1-0000-4000-8000-000000000001",
      isBundle: false,
    };

    const depopTaskKeys = new Set(
      extractTaskKeys({ title: formatTaskTitle(depopItem), notes: formatTaskNotes(depopItem) })
    );
    const niftyTaskKeys = new Set(
      extractTaskKeys({ title: formatTaskTitle(niftyItem), notes: formatTaskNotes(niftyItem) })
    );

    assert.equal(depopTaskKeys.has("order:48409248"), true);
    assert.equal(niftyTaskKeys.has("order:48409248"), true);
    assert.equal(getItemMatchKeys(niftyItem).some((k) => depopTaskKeys.has(k)), true);
    assert.equal(getItemMatchKeys(depopItem).some((k) => niftyTaskKeys.has(k)), true);
  });
});
