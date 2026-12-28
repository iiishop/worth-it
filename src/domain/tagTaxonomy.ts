// Inputs are NFKC-normalized and lowercased. Keep patterns stateless: these
// same matches supply both recommendation evidence and canonical word roots.
const wattage =
  /\b(?:18|20|22\.5|25|30|33|35|40|45|50|60|65|66|67|80|90|96|100|120|140|150|180|200|240)\s*w\b/;
const portSpec = /\b(?:\d+(?:\.\d+)?w)?[1-4]c[1-3]a\b/;

const electronics = {
  // Electronics, photography and desk
  快充: /快充|闪充|氮化镓|\b(?:fast charg(?:e|ing)|gan|pd3(?:\.\d)?)\b/,
  充电器: /充电器|充电头|电源适配器|\b(?:charger|power adapter)\b/,
  充电宝: /充电宝|移动电源|\bpower ?bank\b/,
  无线充电:
    /(?:无线|磁吸)\s*充(?:电(?:器|头|线|宝)?)?|\b(?:magsafe|wireless charg(?:ing|er))\b/,
  线材: /线材|数据线|充电线|网线|视频线|\b(?:cables?|usb-c cord)\b/,
  电池: /电池|\bbatter(?:y|ies)\b/,
  插座: /插座|插排|排插|\bpower strip\b/,
  数码配件: /数码配件|\btech accessories\b/,
  数码: /数码(?!配件|相机)|电子产品|\belectronics?\b/,
  手机: /手机(?!壳|套|膜|架|支架|链|包|绳|充电)|\b(?:iphone\d*|smartphone|mobile phone|pixel \d+)\b/,
  手机壳: /手机壳|手机套|\bphone case\b/,
  保护膜: /保护膜|钢化膜|\bscreen protector\b/,
  支架: /支架|\b(?:phone|laptop|tablet) stand\b/,
  平板: /平板(?!壳|套|膜)|\b(?:ipad|tablet)\b/,
  笔记本: /笔记本(?!包|支架)|\b(?:macbook|thinkpad|laptop|notebook)\b/,
  电脑: /电脑(?!包|桌|椅)|台式机|\b(?:desktop pc|computer|imac)\b/,
  显卡: /显卡|\b(?:gpu|rtx\s?\d{4}|graphics card)\b/,
  处理器: /处理器|酷睿|锐龙|\b(?:cpu|ryzen|core i[3579])\b/,
  主板: /主板|\bmotherboard\b/,
  内存: /内存条|内存(?!卡)|\b(?:ram|ddr[345])\b/,
  机箱: /机箱|\bpc case\b/,
  散热: /散热|水冷|\b(?:cooler|heatsink)\b/,
  存储: /存储|硬盘|内存卡|u盘|\b(?:storage|ssd|hdd|nvme|microsd|sd card|flash drive)\b/,
  固态硬盘: /固态硬盘|\b(?:ssd|nvme)\b/,
  路由器: /路由器|\brouter\b/,
  扩展坞: /扩展坞|拓展坞|\b(?:usb hub|docking station)\b/,
  转接头: /转接头|转换器|\badapter\b/,
  显示器: /显示器|显示屏|\bmonitor\b/,
  机械键盘: /机械键盘|磁轴键盘|\bmechanical keyboard\b/,
  键盘: /键盘|\bkeyboard\b/,
  键帽: /键帽|\bkeycaps?\b/,
  鼠标: /鼠标(?!垫)|\b(?:gaming )?mouse\b(?! pad)/,
  鼠标垫: /鼠标垫|\bmouse ?pad\b/,
  桌面好物: /桌面好物|桌搭|\bdesk setup\b/,
  耳机: /耳机(?!套|盒|架)|\b(?:earbuds?|headphones?|headset|earphones?|airpods\d?|wf-1000xm\d|wh-1000xm\d)\b/,
  降噪: /降噪|\b(?:anc|noise cancell?ing)\b/,
  蓝牙: /蓝牙|\bbluetooth\b/,
  音箱: /音箱|音响|\bspeakers?\b/,
  麦克风: /麦克风|话筒|\bmicrophone\b/,
  录音: /录音|\bvoice recorder\b/,
  摄影: /摄影|拍照|\bphotography\b/,
  相机: /相机(?!包|带|套)|微单|单反|拍立得|徕卡|\b(?:camera|dslr|leica|lumix|instax|gopro|rx100\w*)\b|松下\s*(?:lx\d|数码相机)/,
  CCD: /\b(?:ccd|(?:dmc[- ]?)?lx[235])\b/,
  镜头: /镜头|\b(?:camera )?lens(?:es)?\b/,
  三脚架: /三脚架|\btripod\b/,
  胶片: /胶片|胶卷|\bfilm roll\b/,
  闪光灯: /闪光灯|\bspeedlight\b/,
  无人机: /无人机|\bdrone\b/,
  摄像头: /摄像头|\bwebcam\b/,
  智能穿戴:
    /智能穿戴|智能手表|运动手环|智能手环|\b(?:smartwatch|apple watch|wearables?)\b/,
  阅读器: /阅读器|电纸书|\b(?:kindle|e-reader)\b/,
  投影仪: /投影仪|投影机|\bprojector\b/,
  电视: /电视(?!柜)|\b(?:tv|television)\b/,
};
export const tagTaxonomy = {
  ...electronics,
  // Clothing and accessories
  穿搭: /穿搭|服装|\b(?:fashion|clothing|apparel)\b/,
  女装: /女装|女款|\bwomen's wear\b/,
  男装: /男装|男款|\bmen's wear\b/,
  童装: /童装|\bkidswear\b/,
  外套: /外套|大衣|夹克|风衣|羽绒服|\b(?:outerwear|coat|jacket)\b/,
  羽绒服: /羽绒服|羽绒衣|\bdown (?:jacket|coat)\b/,
  卫衣: /卫衣|\b(?:hoodie|sweatshirt)\b/,
  针织: /针织|毛衣|\b(?:knitwear|sweater|cardigan)\b/,
  衬衫: /衬衫|衬衣|\bshirt\b/,
  短袖: /短袖|t恤|\bt-?shirt\b/,
  西装: /西装|西服|\b(?:suit|blazer)\b/,
  背心: /背心|\b(?:vest|tank top)\b/,
  连衣裙: /连衣裙|长裙|\bdress\b/,
  半身裙: /半身裙|短裙|\bskirt\b/,
  裤装: /裤装|长裤|短裤|牛仔裤|西裤|运动裤|\b(?:pants|trousers|jeans|shorts)\b/,
  牛仔: /牛仔|\b(?:denim|jeans)\b/,
  内衣: /内衣|内裤|\bunderwear\b/,
  睡衣: /睡衣|家居服|\bpyjamas\b/,
  袜子: /袜子|短袜|长袜|\bsocks?\b/,
  鞋履: /鞋履|鞋子|\b(?:shoes?|footwear)\b/,
  球鞋: /球鞋|运动鞋|跑鞋|\bsneakers?\b/,
  皮鞋: /皮鞋|乐福鞋|\b(?:leather shoes|loafers)\b/,
  靴子: /靴子|短靴|长靴|\bboots?\b/,
  凉鞋: /凉鞋|\bsandals?\b/,
  拖鞋: /拖鞋|\bslippers?\b/,
  包袋: /包袋|背包|挎包|帆布包|手提包|电脑包|相机包|\b(?:bag|handbag|backpack)\b/,
  钱包: /钱包|卡包|\bwallet\b/,
  行李箱: /行李箱|拉杆箱|\b(?:luggage|suitcase)\b/,
  配饰: /配饰|饰品|\baccessories\b/,
  首饰: /首饰|珠宝|\bjewell?ery\b/,
  项链: /项链|吊坠|\bnecklace\b/,
  戒指: /戒指|指环|\bring\b/,
  手链: /手链|手镯|\bbracelet\b/,
  耳饰: /耳饰|耳环|耳钉|\bearrings?\b/,
  手表: /手表|腕表|\bwatch\b/,
  眼镜: /眼镜|墨镜|\b(?:eyeglasses|sunglasses)\b/,
  帽子: /帽子|棒球帽|\bhat\b/,
  围巾: /围巾|披肩|\bscarf\b/,
  手套: /手套|\bgloves?\b/,
  腰带: /腰带|皮带|\bbelt\b/,
  原创设计: /原创设计|设计师款|\boriginal design\b/,
  通勤: /通勤|\bcommut(?:e|ing)\b/,
  运动: /运动|\bsports?\b/,

  // Food and daily necessities
  饮品: /饮品|饮料|\b(?:beverage|drink)s?\b/,
  咖啡: /咖啡(?!机|杯|壶|磨)|\b(?:coffee|espresso|latte)\b/,
  茶饮: /茶饮|奶茶|绿茶|红茶|乌龙茶|茶叶|\btea\b/,
  牛奶饮品: /牛奶(?!皂|绒)|鲜奶|纯奶|乳饮|酸奶|\b(?:milk|yogurt)\b/,
  果汁: /果汁(?!机)|\bjuice\b/,
  矿泉水: /矿泉水|纯净水|\bmineral water\b/,
  酒类: /酒类|啤酒|葡萄酒|威士忌|\b(?:beer|wine|whisky)\b/,
  零食: /零食|薯片|坚果|饼干|糖果|\b(?:snacks?|cookies?|candy|chips)\b/,
  巧克力: /巧克力|\bchocolate\b/,
  水果: /水果|草莓|蓝莓|柑橘|\bfruit\b/,
  生鲜: /生鲜|牛排|海鲜|蔬菜|\bseafood\b/,
  粮油: /粮油|大米|食用油|\b(?:rice|cooking oil)\b/,
  调味品: /调味品|酱油|香料|\bseasoning\b/,
  速食: /速食|方便面|泡面|\binstant noodles\b/,
  烘焙: /烘焙|面包|蛋糕|\b(?:bakery|bread|cake)\b/,
  消耗品: /消耗品|耗材|\bconsumables?\b/,
  日用囤货: /日用囤货|囤货|家庭装|整箱装|\bbulk pack\b/,
  纸巾: /纸巾|抽纸|卷纸|\btissues?\b/,
  洗衣液: /洗衣液|洗衣粉|洗衣凝珠|\blaundry detergent\b/,
  清洁: /清洁|除尘|洗洁精|\bcleaning\b/,
  雨伞: /雨伞|晴雨伞|\bumbrella\b/,
  水杯: /水杯|保温杯|马克杯|咖啡杯|\b(?:mug|thermos)\b/,
  // Personal care
  美妆: /美妆|\bcosmetics?\b/,
  护肤: /护肤|\bskin ?care\b/,
  洁面: /洁面|洗面奶|\bface wash\b/,
  面霜: /面霜|保湿霜|\bmoisturizer\b/,
  面膜: /面膜|\bsheet mask\b/,
  防晒: /防晒|\b(?:sunscreen|spf\d+)\b/,
  精华: /精华|\bserum\b/,
  彩妆: /彩妆|化妆品|\bmake-?up\b/,
  口红: /口红|唇釉|\blipstick\b/,
  粉底: /粉底|气垫粉|\bfoundation\b/,
  眼影: /眼影|\beye ?shadow\b/,
  腮红: /腮红|\bblush\b/,
  香氛: /香氛|香水|\b(?:perfume|fragrance)\b/,
  个护: /个护|个人护理|\bpersonal care\b/,
  洗发: /洗发|\bshampoo\b/,
  护发: /护发|发膜|\bhair conditioner\b/,
  沐浴: /沐浴|香皂|\bshower gel\b/,
  牙刷: /牙刷|\btoothbrush\b/,
  牙膏: /牙膏|\btoothpaste\b/,
  剃须刀: /剃须刀|刮胡刀|\b(?:shaver|razor)\b/,
  吹风机: /吹风机|电吹风|\bhair ?dryer\b/,

  // Home and kitchen
  家具: /家具|\bfurniture\b/,
  小家电: /小家电|\bsmall appliance\b/,
  厨具: /厨具|厨房用品|\b(?:kitchenware|cookware)\b/,
  锅具: /锅具|炒锅|煎锅|汤锅|\bfrying pan\b/,
  刀具: /刀具|菜刀|\bknife\b/,
  餐具: /餐具|碗碟|筷子|\btableware\b/,
  咖啡机: /咖啡机|\b(?:coffee maker|espresso machine)\b/,
  电饭煲: /电饭煲|电饭锅|\brice cooker\b/,
  热水壶: /热水壶|电水壶|\bkettle\b/,
  烤箱: /烤箱|\boven\b/,
  空气炸锅: /空气炸锅|\bair fryer\b/,
  冰箱: /冰箱|\b(?:fridge|refrigerator)\b/,
  洗衣机: /洗衣机|\bwashing machine\b/,
  空调: /空调|\bair conditioner\b/,
  吸尘器: /吸尘器|\bvacuum cleaner\b/,
  扫地机器人: /扫地机器人|\brobot vacuum\b/,
  加湿器: /加湿器|\bhumidifier\b/,
  空气净化器: /空气净化器|\bair purifier\b/,
  风扇: /风扇|\belectric fan\b/,
  灯具: /灯具|台灯|落地灯|吊灯|灯泡|\blamp\b/,
  收纳: /收纳|置物架|整理箱|\b(?:organizer|storage box)\b/,
  香薰: /香薰|扩香|\b(?:diffuser|incense)\b/,
  床品: /床品|床单|被套|被子|\bbedding\b/,
  枕头: /枕头|枕芯|\bpillow\b/,
  床垫: /床垫|\bmattress\b/,
  沙发: /沙发|\b(?:sofa|couch)\b/,
  椅子: /椅子|电脑椅|工学椅|\bchair\b/,
  桌子: /桌子|书桌|餐桌|电脑桌|\bdesk\b/,
  地毯: /地毯|\b(?:carpet|rug)\b/,
  窗帘: /窗帘|\bcurtains?\b/,
  花瓶: /花瓶|\bvase\b/,
  绿植: /绿植|盆栽|\bhouseplant\b/,
  工具: /工具|螺丝刀|电钻|\b(?:toolkit|screwdriver)\b/,

  // Hobbies, sports, pets
  手办盲盒: /手办|盲盒|潮玩|\b(?:figurine|blind box)\b/,
  玩具: /玩具|\btoys?\b/,
  积木: /积木|乐高|\b(?:lego|building blocks)\b/,
  拼图: /拼图|\bjigsaw puzzle\b/,
  模型: /模型|高达|\bmodel kit\b/,
  毛绒: /毛绒|公仔|\bplush\b/,
  桌游: /桌游|桌面游戏|\bboard games?\b/,
  游戏: /游戏|\b(?:gaming|games?)\b/,
  游戏机: /游戏机|掌机|\b(?:nintendo switch|ps5|xbox|steam deck)\b/,
  手柄: /手柄|\b(?:gamepad|controller)\b/,
  卡牌: /卡牌|集换卡|\btrading cards?\b/,
  收藏: /收藏|藏品|\bcollectibles?\b/,
  书籍: /书籍|图书|小说|绘本|\b(?:books?|novel)\b/,
  漫画: /漫画|\b(?:manga|comics?)\b/,
  文具: /文具|钢笔|铅笔|中性笔|\b(?:stationery|pencil|pen)\b/,
  手账: /手账|手帐|\bplanner\b/,
  绘画: /绘画|画笔|颜料|\bpainting\b/,
  手工: /手工|\bdiy\b/,
  乐器: /乐器|吉他|钢琴|\b(?:guitar|piano)\b/,
  唱片: /唱片|黑胶|\bvinyl\b/,
  露营户外: /露营|户外|野营|\b(?:camping|outdoor)\b/,
  帐篷: /帐篷|\btent\b/,
  睡袋: /睡袋|\bsleeping bag\b/,
  徒步: /徒步|登山|\bhiking\b/,
  骑行: /骑行|自行车|\b(?:cycling|bicycle)\b/,
  头盔: /头盔|\bhelmet\b/,
  旅行: /旅行|旅游|\btravel\b/,
  健身: /健身|哑铃|\b(?:gym|fitness|dumbbell)\b/,
  跑步: /跑步|跑鞋|\brunning\b/,
  瑜伽: /瑜伽|\byoga\b/,
  游泳: /游泳|泳衣|泳镜|\bswimming\b/,
  篮球: /篮球|\bbasketball\b/,
  足球: /足球|\b(?:football|soccer)\b/,
  羽毛球: /羽毛球|\bbadminton\b/,
  网球: /网球|\btennis\b/,
  钓鱼: /钓鱼|鱼竿|\bfishing\b/,
  宠物: /宠物|\bpets?\b/,
  猫咪: /猫咪|猫粮|猫砂|\bcats?\b/,
  狗狗: /狗狗|狗粮|\bdogs?\b/,

  // Transaction and value
  二手: /二手|\b(?:second[- ]hand|pre-owned)\b/,
  自营: /自营|\bself-operated\b/,
  官旗: /官旗|官方旗舰|\bofficial flagship\b/,
  预售: /预售|预定款|\bpre-?order\b/,
  好价: /好价|特价|\bbargain\b/,
  补贴: /补贴|\bsubsidy\b/,
  礼物: /礼物|礼品|送礼|\bgift\b/,
  给TA: /给ta|送给ta/,
  小物: /小物|\bsmall item\b/,
  大件: /大件|\bbulky item\b/,
  限量: /限量|限定版|\blimited edition\b/,
  联名: /联名|\bcollab\b/,
  长期主义: /长期主义|长期使用|\bbuy it for life\b/,
};

export type BuiltInTag = keyof typeof tagTaxonomy;

// Service aliases are opt-in. They must never generate product roots,
// accessory exclusions or learned associations for merchandise.
export const paymentTaxonomy = {
  交通: {
    roots: ["通勤"],
    aliases:
      /交通|公交|地铁|出行|打车|出租车|公共汽车|轨道交通|\b(?:bus|metro|subway|taxi|transit)\b/,
  },
  商超: {
    roots: ["日用囤货"],
    aliases:
      /商超|日用|便利|超市|百货|商场|\b(?:supermarket|groceries|convenience store)\b/,
  },
  餐饮: {
    roots: ["速食"],
    aliases:
      /餐饮|食堂|饭堂|餐厅|饭馆|面馆|快餐|小吃|\b(?:restaurant|canteen|diner)\b/,
  },
  咖啡: {
    roots: ["咖啡"],
    aliases: /拿铁|美式|卡布奇诺|\bcappuccino\b/,
  },
} satisfies Record<string, { roots: BuiltInTag[]; aliases: RegExp }>;
export type PaymentTag = keyof typeof paymentTaxonomy;

// Most entries consist entirely of literal aliases plus a bounded English
// term. Avoid compiling hundreds of regexes on the first recommendation.
// A negative lookahead or optional plural suffix need not occur in the
// input. Strip them only from the hints; the original regex still decides.
function literalHints(pattern: RegExp) {
  const parts =
    /^([\p{Script=Han}|]+)\|\\b(?:([a-z0-9 '-]+)|\(\?:([a-z0-9 '|-]+)\))(?:s\?)?\\b$/u.exec(
      pattern.source.replace(/\(\?![\p{Script=Han}|]+\)/gu, ""),
    );
  if (!parts) return;
  return [...parts[1].split("|"), ...(parts[2] ?? parts[3]).split("|")];
}
const patterns = Object.entries(tagTaxonomy).map(([tag, pattern]) => ({
  tag: tag as BuiltInTag,
  pattern,
  hints: literalHints(pattern),
}));

// The same aliases used by matchTags also determine the extent of a negated
// phrase. Prefer the longest noun (e.g. 固态硬盘 over 硬盘, laptop stand over
// laptop), then rescan that span for overlapping tags and specifications.
// vision may insert spaces inside Han words. Compact only for matching, never
// for raw roots or English word boundaries.
function compactHan(text: string) {
  return text.replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, "");
}
const electronicPrefixes = patterns
  .filter(({ tag }) => tag in electronics)
  .map(({ tag, pattern, hints }) => ({
    tag,
    hints,
    prefix: new RegExp("^(?:" + pattern.source + ")"),
  }));
const modifiers = new Set<BuiltInTag>(["蓝牙", "降噪", "快充"]);
const specPrefix = /^(?:\d+(?:\.\d+)?\s*w|[1-4]c[1-3]a|无线|磁吸|wireless\b)/;

// A device can qualify one accessory, but never another independent device.
// Use the taxonomy for aliases. Its standalone-device lookaheads deliberately
// reject e.g. 手机 in 手机支架, so allow the literal tag only as a qualifier.
const devices = new Set<BuiltInTag>([
  "手机",
  "平板",
  "笔记本",
  "电脑",
  "相机",
  "显示器",
  "电视",
  "投影仪",
  "阅读器",
  "无人机",
  "智能穿戴",
  "路由器",
]);

function phraseLength(compact: string) {
  let rest = compact;
  let end = 0;
  let afterDevice = false;
  while (rest) {
    const spec = specPrefix.exec(rest)?.[0];
    // vision sometimes joins the device and wattage (ipad120W). Restore the
    // word boundary for the qualifier only, without changing source offsets.
    const beforeWatts = /^[a-z]+(?=\d+(?:\.\d+)?\s*w\b)/.exec(rest)?.[0];
    let length = spec?.length ?? 0;
    let modifier = true;
    let deviceLength = 0;
    for (const { tag, prefix, hints } of electronicPrefixes) {
      if (hints && !hints.some((word) => rest.startsWith(word))) continue;
      const match = prefix.exec(rest);
      if (devices.has(tag)) {
        if (afterDevice) continue;
        const device =
          match?.[0] ??
          (rest.startsWith(tag)
            ? tag
            : beforeWatts && prefix.exec(beforeWatts)?.[0]);
        if (device) deviceLength = Math.max(deviceLength, device.length);
      }
      if (match && match[0].length > length) {
        length = match[0].length;
        modifier = modifiers.has(tag);
      }
    }
    // A longer noun such as 手机壳 is already complete. Do not consume the
    // next product or commit a speculative qualifier without its noun.
    if (deviceLength && deviceLength >= length) {
      if (length) end = compact.length - rest.length + length;
      afterDevice = true;
      rest = rest.slice(deviceLength).trimStart();
      continue;
    }
    if (!length) break;
    rest = rest.slice(length);
    if (!modifier) return compact.length - rest.length;
    if (!afterDevice && (!spec || /\d/.test(spec)))
      end = compact.length - rest.length;
    rest = rest.trimStart();
  }
  return end;
}

export function accessoryPrefix(text: string) {
  const compact = compactHan(text);
  const end = phraseLength(compact);
  if (!end || compact === text) return text.slice(0, end);
  // Translate the compact match back to the original field offsets.
  let offset = 0;
  for (let i = 0; i < end; i++) {
    if (text[offset] === " " && compact[i] !== " ") offset++;
    offset++;
  }
  return text.slice(0, offset);
}

// A watt rating alone is ambiguous once another product has been identified.
// A port layout or an explicit charger clue still supplies independent evidence.
const chargerContext = new Set<BuiltInTag>([
  "充电器",
  "快充",
  "数码",
  "数码配件",
  "自营",
  "官旗",
  "预售",
  "好价",
  "二手",
  "补贴",
  "礼物",
  "限量",
]);
export function matchTags(
  text: string,
  excluded?: ReadonlySet<BuiltInTag>,
): BuiltInTag[] {
  if (!text) return [];
  const matches: BuiltInTag[] = [];
  const compact = compactHan(text);
  for (const { tag, pattern, hints } of patterns) {
    const subject = tag in electronics ? compact : text;
    if (hints && !hints.some((word) => subject.includes(word))) continue;
    if (pattern.test(subject)) matches.push(tag);
  }
  if (
    portSpec.test(text) ||
    (wattage.test(text) && matches.every((tag) => chargerContext.has(tag)))
  ) {
    if (!excluded?.has("充电器") && !matches.includes("充电器"))
      matches.unshift("充电器");
    if (!excluded?.has("快充") && !matches.includes("快充"))
      matches.unshift("快充");
  }
  return matches;
}

// Broader terms are weaker suggestions, never recursive matches.
export const relatedTags: Partial<Record<BuiltInTag, BuiltInTag[]>> = {
  快充: ["充电器", "数码配件"],
  充电器: ["数码配件"],
  充电宝: ["数码配件"],
  线材: ["数码配件"],
  相机: ["摄影"],
  CCD: ["相机", "摄影"],
  镜头: ["摄影"],
  机械键盘: ["桌面好物"],
  外套: ["穿搭"],
  连衣裙: ["穿搭"],
  球鞋: ["鞋履"],
  皮鞋: ["鞋履"],
  项链: ["首饰", "配饰"],
  戒指: ["首饰", "配饰"],
  牛奶饮品: ["饮品", "消耗品"],
  茶饮: ["饮品", "消耗品"],
  咖啡: ["饮品"],
  纸巾: ["消耗品", "日用囤货"],
  洗衣液: ["消耗品"],
  洁面: ["护肤", "个护"],
  面霜: ["护肤"],
  面膜: ["护肤"],
  口红: ["彩妆", "美妆"],
  眼影: ["彩妆", "美妆"],
  吹风机: ["小家电", "个护"],
  电饭煲: ["小家电", "厨具"],
  帐篷: ["露营户外"],
  猫咪: ["宠物"],
  狗狗: ["宠物"],
  补贴: ["好价"],
};

// Only recognized product classes may become tags. The first tag is the
// direct match, the others are broader associations.
export const imageTags: [RegExp, ...BuiltInTag[]][] = [
  [/^(camera|digital camera|相机|数码相机)$/, "相机", "摄影"],
  [/^(electronics?|electronic device|gadget|电子产品)$/, "数码"],
  [/^(mobile phone|smartphone|手机)$/, "手机", "数码"],
  [/^(computer|电脑)$/, "电脑", "数码"],
  [/^(laptop|笔记本电脑)$/, "笔记本", "数码"],
  [/^(headphones?|耳机)$/, "耳机", "数码"],
  [/^(keyboard|computer keyboard|键盘)$/, "键盘", "桌面好物"],
  [/^(outerwear|coat|jacket|外套|大衣|夹克)$/, "外套", "穿搭"],
  [/^(shoes?|footwear|鞋|鞋子|鞋履)$/, "鞋履"],
  [/^(sneakers?|球鞋|运动鞋)$/, "球鞋", "鞋履"],
  [/^(handbag|bag|backpack|包|背包|手提包)$/, "包袋"],
  [/^(luggage|行李箱)$/, "行李箱", "旅行"],
  [/^(clothing|apparel|shirt|t-shirt|fashion|服装)$/, "穿搭"],
  [/^(dress|连衣裙)$/, "连衣裙", "穿搭"],
  [/^(furniture|home goods|household item|家具)$/, "家具"],
  [/^(chair|椅子)$/, "椅子", "家具"],
  [/^(toy|玩具)$/, "玩具"],
  [/^(cosmetics?|美妆|化妆品)$/, "美妆"],
  [/^(beverage|drink|饮品|饮料)$/, "饮品", "消耗品"],
  [/^(milk|牛奶)$/, "牛奶饮品", "饮品", "消耗品"],
  [/^(coffee|咖啡)$/, "咖啡", "饮品"],
  [/^(books?|书籍|图书)$/, "书籍"],
];
