import { it, expect } from "vitest";
import {
  affinityKeys,
  recommendTags,
  type TagInput,
} from "../src/services/tagRecommender";

const groups = {
  digitals:
    "充电器 充电宝 无线充电 线材 电池 插座 手机壳 保护膜 支架 内存 存储 固态硬盘 扩展坞 转接头 机械键盘 键盘 键帽 鼠标 鼠标垫 耳机 音箱 麦克风 镜头 三脚架 胶片 闪光灯 摄像头".split(
      " ",
    ),
  aliases:
    "充电头 电源适配器 移动电源 磁吸充 数据线 网线 排插 手机套 钢化膜 内存卡 硬盘 拓展坞 转换器 磁轴键盘 音响 话筒 胶卷".split(
      " ",
    ),
  compounds: [
    "手机支架",
    "手机 支架",
    "笔记本支架",
    "相机镜头",
    "手机充电器",
    "平板 保护膜",
    "电脑扩展坞",
    "手机 120W 快充充电器",
    "相机 三脚架",
    "微单镜头",
    "手机 蓝牙 降噪耳机",
    "笔记本 电源适配器",
    "iphone120W快充充电器",
    "ipad120W快充充电器",
    "dslr120W快充充电器",
    "降噪耳机",
    "降噪 耳机",
    "蓝牙耳机",
    "蓝牙 耳机",
    "蓝牙 降噪 耳机",
    "无线充电器",
    "无线 充电器",
    "磁吸 充电器",
    "120W 快充充电头",
    "蓝牙 音箱",
    "蓝牙 键盘",
    "无线 鼠标",
  ],
  english: [
    "laptop charger",
    "tablet stand",
    "dslr lens",
    "laptop keycap",
    "laptop keycaps",
    "tablet speaker",
    "tablet speakers",
    "adapter",
    "usb hub",
    "laptop stand",
    "headset",
    "earphones",
    "bluetooth headphones",
    "noise cancelling headphones",
    "wireless charger",
    "wireless mouse",
    "screen protector",
    "mechanical keyboard",
    "mouse pad",
    "tripod",
    "camera lens",
  ],
};

for (const [group, phrases] of Object.entries(groups)) {
  it.each(phrases)(
    "excludes the full " + group + " phrase %s, including overlapping aliases",
    (phrase) => {
      const positive = recommendTags({ name: phrase })
        .filter((t) => t.reasons.includes("keyword") && t.score >= 80)
        .map((t) => t.tag);
      expect(positive.length).toBeGreaterThan(0);
      const input = {
        name: "台灯 " + (group === "english" ? "without " : "不含") + phrase,
      };
      expect(affinityKeys(input)).toEqual(affinityKeys({ name: "台灯" }));
      expect(recommendTags(input).map((t) => t.tag)).toEqual(["灯具"]);
      const history = new Map([...positive, "床头"].map((tag) => [tag, 20]));
      expect(recommendTags(input, history).map((t) => t.tag)).toEqual([
        "床头",
        "灯具",
      ]);
    },
  );
}
const controls: [TagInput, string[], string[]][] = [
  [{ name: "不含手机 支架 台灯" }, ["灯具"], ["支架"]],
  [{ name: "不含笔记本支架，含耳机" }, ["耳机"], ["支架"]],
  [{ name: "不含相机镜头 手机" }, ["手机"], ["镜头"]],
  [{ name: "不含手机", skuSpec: "支架" }, ["支架"], ["手机"]],
  [{ name: "不含手机 电脑" }, ["电脑"], ["手机"]],
  [{ name: "不含相机，镜头" }, ["镜头"], ["相机"]],
  [{ name: "不含手机壳 支架" }, ["支架"], ["手机壳"]],
  [{ name: "不含相机镜头", skuSpec: "镜头" }, ["镜头"], []],
  [{ name: "不含降噪耳机，含数据线" }, ["线材"], ["降噪", "耳机"]],
  [{ name: "不含转接头", skuSpec: "附赠转接头" }, ["转接头"], []],
  [{ name: "不含蓝牙 耳机", skuSpec: "台灯" }, ["灯具"], ["蓝牙", "耳机"]],
  [
    { name: "台灯 不含无线 充电器，含数据线" },
    ["灯具", "线材"],
    ["充电器", "无线充电"],
  ],
  [{ name: "不含转接头 台灯" }, ["灯具"], ["转接头"]],
  [{ name: "无线充电器" }, ["无线充电", "充电器"], []],
  [{ name: "无线 鼠标" }, ["鼠标"], []],
  [{ name: "无线蓝牙降噪耳机" }, ["蓝牙", "降噪", "耳机"], []],
  [{ name: "不含", skuSpec: "耳机" }, ["耳机"], []],
  [{ name: "手机壳 鼠标垫" }, ["手机壳", "鼠标垫"], []],
];

it.each(controls)("keeps independent evidence in %j", (input, keep, drop) => {
  const tags = recommendTags(input, new Map(drop.map((tag) => [tag, 20]))).map(
    (t) => t.tag,
  );
  expect(tags).toEqual(expect.arrayContaining(keep));
  for (const tag of drop) expect(tags).not.toContain(tag);
});
it.each([
  "蓝牙 降噪 耳 机",
  "机械 键盘",
  "转 接头",
  "无线 充电 宝",
  "无线 蓝牙 降噪耳机",
  "120W 2C1A 快充 充电 头",
])(
  "recognizes internal whitespace without consuming a subsequent product: %s",
  (phrase) => {
    const canonical = phrase.replaceAll(" ", "");
    const positive = recommendTags({ name: canonical });
    const expected = positive.map((r) => r.tag);
    expect(recommendTags({ name: phrase }).map((r) => r.tag)).toEqual(expected);
    const input = { name: "不含" + phrase + " 台灯" };
    expect(affinityKeys(input)).toEqual(affinityKeys({ name: "台灯" }));
    const history = new Map(expected.map((tag) => [tag, 10]));
    const remaining = positive.filter((r) => r.score < 80).map((r) => r.tag);
    // Broader history such as 桌面好物 remains independent of an excluded keyboard.
    expect(
      recommendTags(input, history)
        .map((r) => r.tag)
        .sort(),
    ).toEqual(["灯具", ...remaining].sort());
  },
);
