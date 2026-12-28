import { expect, it } from "vitest";
import { tagTaxonomy } from "../../src/domain/tagTaxonomy";
import {
  affinityKeys,
  recommendTags,
  recommendPaymentTags,
  type TagInput,
} from "../../src/services/tagRecommender";

const tags = (input: TagInput) => recommendTags(input).map((r) => r.tag);

it("has over 200 distinct, reachable built-in tags", () => {
  const names = Object.keys(tagTaxonomy);
  expect(names.length).toBeGreaterThan(200);
  for (const name of names) {
    expect(tags({ name }), name).toContain(name);
  }
});

const orders: [string, TagInput, string[]][] = [
  [
    "京东",
    {
      name: "CUKTEC…",
      storeName: "样品京东自营店",
      skuSpec: "２Ｃ１Ａ 黑色",
      modelHints: ["120W"],
      purchasePriceCents: 18900,
    },
    ["快充", "充电器", "数码配件", "自营"],
  ],
  [
    "淘宝",
    {
      name: "女装通勤外套",
      storeName: "示例官方旗舰店",
      orderFlags: ["预售"],
      ownerId: "partner",
      imageLabels: [{ label: "Outerwear", confidence: 0.9 }],
    },
    ["女装", "外套", "预售", "官旗", "礼物"],
  ],
  [
    "拼多多",
    {
      name: "纯牛奶整箱",
      orderFlags: ["百亿补贴"],
      purchasePrice: 3990,
      imageLabels: [{ label: "Milk", confidence: 0.92 }],
    },
    ["牛奶饮品", "饮品", "消耗品", "好价", "补贴", "小物"],
  ],
  [
    "闲鱼",
    {
      name: "松下 LUMIX LX3 徕卡镜头",
      note: "CCD",
      imageLabels: [{ label: "Camera", confidence: 0.94 }],
      purchasePrice: 100000,
    },
    ["相机", "CCD", "摄影", "二手", "镜头", "大件"],
  ],
];

it.each(orders)(
  "ranks and deduplicates the %s order locally",
  (channel, order, expected) => {
    const input = { channel, ...order };
    const result = recommendTags(input, new Map());
    expect(result).toEqual(recommendTags(input));
    const names = result.map((r) => r.tag);
    expect(names).toEqual(expect.arrayContaining([...expected]));
    expect(new Set(names).size).toBe(result.length);
    expect(result.length).toBeLessThanOrEqual(6);
    expect(result[0].autoSelectRecommended).toBe(true);
    result.forEach((r, i) => {
      expect(r.score).toBeGreaterThanOrEqual(result[i + 1]?.score ?? 1);
      expect(r.autoSelectRecommended).toBe(i < 2 && r.confidence === "high");
    });
  },
);

it.each([
  ["120 W", "快充"],
  ["2c1a", "充电器"],
  ["LX3", "CCD"],
  ["Leica", "相机"],
  ["AirPods Pro", "耳机"],
  ["Mechanical keyboard", "机械键盘"],
  ["down jacket", "羽绒服"],
  ["espresso", "咖啡"],
  ["camping", "露营户外"],
])("recognizes %s in vision clues", (keyword, tag) => {
  expect(tags({ modelHints: [keyword] })).toContain(tag);
});

it("uses store, SKU and note without matching substrings inside unrelated words", () => {
  expect(
    tags({ storeName: "星云咖啡馆", skuSpec: "深烘焙", note: "通勤" }),
  ).toEqual(expect.arrayContaining(["咖啡", "通勤"]));
  expect(tags({ name: "steam cameraBag 120Wh lx30 12c1a" })).toEqual([]);
  expect(tags({ name: "鼠标垫 手机壳" })).not.toContain("鼠标");
  expect(tags({ name: "鼠标垫 手机壳" })).not.toContain("手机");
});

it("combines independent reasons only once even when clues repeat", () => {
  const image = { label: "camera", confidence: 0.96 };
  const history = new Map([["相机", 3]]);
  const input = { name: "相机", imageLabels: [image] };
  const first = recommendTags(input, history)[0];
  expect(first).toMatchObject({
    tag: "相机",
    reasons: ["keyword", "image", "history"],
  });
  expect(
    recommendTags(
      { ...input, note: "相机 相机", imageLabels: [image, image] },
      history,
    )[0],
  ).toEqual(first);
  expect(recommendTags({ name: "二手", channel: "闲鱼" })[0].reasons).toEqual([
    "keyword",
    "context",
  ]);
});

it("uses fen boundaries, valid discounts and non-self recipients", () => {
  expect(tags({ purchasePrice: 0 })).toEqual(["小物"]);
  expect(tags({ purchasePriceCents: 4999 })).toEqual(["小物"]);
  expect(
    tags({ purchasePrice: 5000, ownerId: "self", discountCents: 0 }),
  ).toEqual([]);
  expect(tags({ purchasePrice: 99999 })).toEqual([]);
  expect(tags({ purchasePrice: 100000 })).toEqual(["大件"]);
  expect(tags({ purchasePrice: -1 })).toEqual([]);
  expect(tags({ name: null, purchasePriceCents: null, ownerId: " " })).toEqual(
    [],
  );
  expect(tags({ ownerId: "friend", discountCents: 2200 })).toEqual(
    expect.arrayContaining(["好价", "礼物"]),
  );
  expect(recommendTags({ purchasePrice: 1 })[0]).toMatchObject({
    confidence: "medium",
    autoSelectRecommended: false,
    reasons: ["context"],
  });
});

it.each([
  [" Camera ", ["相机", "摄影"]],
  ["外套", ["外套", "穿搭"]],
  ["Coat", ["外套", "穿搭"]],
  ["Beverage", ["饮品", "消耗品"]],
  ["牛奶", ["牛奶饮品", "消耗品"]],
  ["HEADPHONES", ["耳机", "数码"]],
  ["Shoe", ["鞋履"]],
  ["Sneakers", ["鞋履"]],
  ["Cosmetics", ["美妆"]],
] as const)("maps image label %s", (label, expected) => {
  expect(tags({ imageLabels: [{ label, confidence: 0.9 }] })).toEqual(
    expect.arrayContaining([...expected]),
  );
});

it("rejects unknown, invalid and weak labels and uses the strongest matching label", () => {
  const imageLabels = [0.59, 1.1, NaN].map((confidence) => ({
    label: "Camera",
    confidence,
  }));
  expect(
    tags({ imageLabels: [...imageLabels, { label: "Person", confidence: 1 }] }),
  ).toEqual([]);
  const weak = { label: "Coat", confidence: 0.6 };
  const strong = { label: "外套", confidence: 0.99 };
  expect(recommendTags({ imageLabels: [weak, strong] })).toEqual(
    recommendTags({ imageLabels: [strong] }),
  );
});

it("promotes habitual custom tags, with stable ties and no zero or invalid weights", () => {
  const input = { name: "相机" };
  const history = new Map([
    ["随身", 1],
    ["废弃", 0],
    ["旧", -1],
    ["坏", Infinity],
    ["空", NaN],
  ]);
  expect(tags(input)).not.toContain("随身");
  const once = recommendTags(input, history);
  expect(once.map((r) => r.tag)).toEqual(["相机", "摄影", "随身"]);
  history.set("随身", 12);
  expect(recommendTags(input, history)[0]).toMatchObject({
    tag: "随身",
    reasons: ["history"],
  });
  const many = Array.from({ length: 20 }, (_, i): [string, number] => [
    "自定义" + i,
    2,
  ]);
  const top = recommendTags({}, new Map(many));
  expect(top).toHaveLength(6);
  expect(top).toEqual(recommendTags({}, new Map(many.reverse())));
});

it("shares bounded normalized roots across saves and lookups without indexing free text", () => {
  const input = {
    name: "松下 ＬＸ３ LX3",
    skuSpec: "黑色",
    channel: "闲鱼",
    categoryId: "digital",
    storeName: " Sample  店 ",
    note: "私人备注",
    modelHints: ["私有线索"],
  };
  const keys = affinityKeys(input);
  expect(new Set(keys).size).toBe(keys.length);
  expect(keys).toEqual(
    expect.arrayContaining([
      "root:相机",
      "root:lx3",
      "store:sample 店",
      "category:digital",
      "channel:闲鱼",
    ]),
  );
  expect(keys).toEqual(
    affinityKeys({
      ...input,
      name: "松下 lx3",
      storeName: "sample 店",
      note: "",
      modelHints: [],
    }),
  );
  expect(affinityKeys({ name: "试制品" })).toContain("root:试制品");
  expect(affinityKeys({ name: null, storeName: " ", channel: null })).toEqual(
    [],
  );
  const long = affinityKeys({
    ...input,
    name:
      "样品 ".repeat(100) +
      Array.from({ length: 100 }, (_, i) => "x" + i).join(" "),
  });
  expect(long.length).toBeLessThanOrEqual(15);
  expect(long).toContain("channel:闲鱼");
});

it("does not count the same store badge as two independent sources", () => {
  const result = recommendTags({ name: "120W", storeName: "样品京东自营" });
  expect(result.find((r) => r.tag === "自营")?.reasons).toEqual(["context"]);
  expect(
    result
      .filter((r) => r.autoSelectRecommended)
      .map((r) => r.tag)
      .sort(),
  ).toEqual(["充电器", "快充"]);
});

it("normalizes a canonical Latin root and its raw spelling only once", () => {
  expect(affinityKeys({ name: "ＣＣＤ ccd" })).toEqual(["root:ccd"]);
});

it("retains key recommendations with a large history of incidental tags", () => {
  const history = new Map(
    Array.from({ length: 200 }, (_, i) => ["示例" + i, 1] as const),
  );
  const result = recommendTags({ name: "LX3", channel: "闲鱼" }, history);
  expect(result.map((r) => r.tag)).toEqual(
    expect.arrayContaining(["二手", "相机", "CCD", "摄影"]),
  );
});

it("handles compact charger specifications and avoids conflating camera models", () => {
  expect(tags({ skuSpec: "120W2C1A" })).toEqual(
    expect.arrayContaining(["快充", "充电器", "数码配件"]),
  );
  expect(tags({ name: "松下 LX7" })).not.toContain("CCD");
  expect(tags({ name: "松下 DMC-LX3" })).toEqual(
    expect.arrayContaining(["相机", "摄影", "CCD"]),
  );
});

it("fuses all four signals without changing the supplied history or labels", () => {
  const history = new Map([
    ["随身", 1],
    ["相机", 2],
  ]);
  const imageLabels = Object.freeze([{ label: "Camera", confidence: 0.96 }]);
  const result = recommendTags(
    { name: "相机", channel: "闲鱼", imageLabels },
    history,
  );
  expect(result[0].reasons).toEqual(["keyword", "image", "history"]);
  expect(result.find((r) => r.tag === "二手")?.reasons).toEqual(["context"]);
  expect(Array.from(history)).toEqual([
    ["随身", 1],
    ["相机", 2],
  ]);
});

it("reserves metadata keys even when product roots reach their limit", () => {
  const keys = affinityKeys({
    name: "手机 相机 耳机 线材 猫咪 外套 衬衫 电脑 鼠标 电视 充电宝 台灯 编程书籍",
    channel: "京东",
    storeName: "合成店",
    suggestedCategoryId: "digital",
  });
  expect(keys).toHaveLength(15);
  expect(keys.slice(-3)).toEqual([
    "store:合成店",
    "category:digital",
    "channel:京东",
  ]);
  expect(affinityKeys({ name: "123456", skuSpec: "A" })).toEqual([]);
});

const exclusions: [TagInput, string[]][] = [
  [{ name: "现货非预售" }, ["预售"]],
  [{ orderFlags: ["非预售", "无优惠"] }, ["预售", "好价"]],
  [{ orderFlags: ["无百亿补贴", "不参加满减"] }, ["补贴", "好价"]],
  [{ name: "非自营" }, ["自营"]],
  [{ storeName: "非京东自营 非官方旗舰店" }, ["自营", "官旗"]],
  [{ name: "不含充电器" }, ["充电器", "数码配件"]],
  [{ skuSpec: "不含 120W 充电器" }, ["充电器", "快充", "数码配件"]],
  [
    { note: "不支持快充", modelHints: ["无补贴"] },
    ["快充", "充电器", "补贴", "好价"],
  ],
];
it.each(exclusions)(
  "excludes negative evidence in %j from ranking and learning",
  (input, excluded) => {
    const names = tags(input),
      keys = affinityKeys(input);
    for (const tag of excluded) {
      expect(names).not.toContain(tag);
      expect(keys).not.toContain("root:" + tag);
    }
  },
);

it.each([
  ["60W 台灯", "", "灯具"],
  ["台灯", "120W", "灯具"],
  ["65W 风扇", "", "风扇"],
  ["speaker", "30 W", "音箱"],
])(
  "keeps appliance wattage out of charger roots for %s",
  (name, skuSpec, expected) => {
    const input = { name, skuSpec };
    expect(tags(input)).toEqual([expected]);
    expect(affinityKeys(input)).toContain("root:" + expected);
    expect(affinityKeys(input)).not.toContain("root:快充");
    expect(affinityKeys(input)).not.toContain("root:充电器");
  },
);
it("keeps independent positive evidence adjacent to exclusions", () => {
  const input = {
    name: "预售台灯 不含充电器",
    orderFlags: ["无优惠", "百亿补贴"],
  };
  expect(tags(input)).toEqual(
    expect.arrayContaining(["预售", "灯具", "补贴", "好价"]),
  );
  expect(affinityKeys(input)).toContain("root:预售");
  expect(affinityKeys(input)).not.toContain("root:充电器");
  for (const name of ["120W", "2C1A", "120W2C1A"]) {
    expect(tags({ name })).toEqual(expect.arrayContaining(["快充", "充电器"]));
    expect(affinityKeys({ name })).toEqual(
      expect.arrayContaining(["root:快充", "root:充电器"]),
    );
  }
});

it.each(exclusions)(
  "keeps explicit exclusions in %j stronger than history",
  (input, excluded) => {
    const history = new Map([...excluded, "日常"].map((tag) => [tag, 6]));
    const result = recommendTags(input, history).map((r) => r.tag);
    expect(result).toContain("日常");
    for (const tag of excluded.filter((t) => t !== "数码配件"))
      expect(result).not.toContain(tag);
  },
);
it.each([
  "不含120W快充充电器",
  "不含 120 W 快充 充电器",
  "不含快充充电器",
  "不含 120W 2C1A 氮化镓快充充电头",
  "without 120W fast charging charger",
])("removes the entire excluded accessory %s", (phrase) => {
  const input = { name: "台灯 " + phrase };
  expect(affinityKeys(input)).toEqual(affinityKeys({ name: "台灯" }));
  expect(tags(input)).toEqual(["灯具"]);
  expect(
    recommendTags(
      input,
      new Map([
        ["快充", 50],
        ["充电器", 50],
      ]),
    ).map((r) => r.tag),
  ).toEqual(["灯具"]);
});
it("distinguishes direct evidence from related suggestions and keeps adjacent positives", () => {
  const history = new Map([
    ["充电器", 6],
    ["预售", 6],
  ]);
  const input = { name: "不含快充充电器，含数据线", note: "现货非预售" };
  expect(recommendTags(input, history).map((r) => r.tag)).toEqual([
    "线材",
    "数码配件",
  ]);
  expect(affinityKeys(input)).toContain("root:线材");
  expect(tags({ name: "支持快充，不含充电器" })).toEqual(["快充", "数码配件"]);
  expect(tags({ name: "非预售", orderFlags: ["预售"] })).toContain("预售");
  expect(tags({ name: "不含充电器", skuSpec: "附赠充电器" })).toContain(
    "充电器",
  );
  expect(tags({ name: "非", skuSpec: "预售" })).toContain("预售");
});
it("keeps independent flags and excludes negated aliases across input fields", () => {
  const input = {
    name: "非预定款",
    storeName: "非京东自营",
    skuSpec: "不含充电头",
    modelHints: ["不含耳机"],
    orderFlags: ["无优惠"],
    note: "非官旗",
  };
  const history = new Map(
    ["预售", "自营", "充电器", "耳机", "好价", "官旗"].map((t) => [t, 100]),
  );
  expect(recommendTags(input, history)).toEqual([]);
  expect(
    recommendTags({ ...input, discountCents: 10 }, history).map((r) => r.tag),
  ).toEqual(["好价"]);
});

it.each([
  ["不含无线充电器", ["无线充电", "充电器"]],
  ["不含蓝牙耳机", ["蓝牙", "耳机"]],
  ["非京东自营官方旗舰店", ["自营", "官旗"]],
  ["不含数据线", ["线材"]],
  ["不含手机壳", ["手机壳"]],
] as [string, string[]][])(
  "consumes compound aliases in %s without swallowing the next field",
  (name, denied) => {
    const input = { name, skuSpec: "台灯" };
    expect(affinityKeys(input)).toEqual(affinityKeys({ name: "台灯" }));
    expect(
      recommendTags(input, new Map(denied.map((tag) => [tag, 20]))).map(
        (r) => r.tag,
      ),
    ).toEqual(["灯具"]);
  },
);

it.each([
  ["北岸公交", "交通"],
  ["湖畔Metro", "交通"],
  ["星港便利", "商超"],
  ["月湾食堂", "餐饮"],
  ["银河拿铁", "咖啡"],
  ["星空通勤", "交通"],
  ["星云纸巾", "商超"],
  ["海湾 Espresso", "咖啡"],
])(
  "enables consumption evidence only on payment records for %s",
  (storeName, tag) => {
    const input = { storeName };
    expect(recommendPaymentTags(input)).toEqual([tag]);
    expect(recommendPaymentTags({ name: storeName, storeName })).toEqual([tag]);
  },
);
it.each([
  "北岸公交",
  "北岸便利",
  "北岸食堂",
  "云海拿铁",
  "示例出行",
  "示例超市",
  "示例餐厅",
])("does not add payment concepts to products or history for %s", (name) => {
  expect(tags({ name })).toEqual([]);
  expect(affinityKeys({ name })).toEqual(["root:" + name]);
  expect(recommendPaymentTags({ name })).toHaveLength(1);
  expect(tags({ name: "机械键盘", storeName: name })).toEqual(
    tags({ name: "机械键盘" }),
  );
});
it("keeps distinct payment categories visible and ignores incidental equipment", () => {
  expect(
    new Set(recommendPaymentTags({ name: "北岸咖啡", storeName: "星空超市" })),
  ).toEqual(new Set(["咖啡", "商超"]));
  expect(recommendPaymentTags({ name: "咖啡机" })).toEqual([]);
});
