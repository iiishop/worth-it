import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  CategoryDeletePanel,
  formatImpactGroup,
} from "../src/components/CategoryDeletePanel";
import { summarizeCategoryRemoval } from "../src/data/categoryRemoval";
import type { CategoryRecord } from "../src/domain/model";

const traffic: CategoryRecord = {
  id: "cat-traffic",
  name: "合成交通",
  icon: "hobby",
  color: "hobby",
  order: 7,
  builtin: false,
};

describe("CategoryDeletePanel", () => {
  it("renders direct-delete messaging for an empty category without 0-item clutter", () => {
    const impact = summarizeCategoryRemoval(traffic, {
      items: [],
      charges: [],
      pools: [],
    });
    const html = renderToStaticMarkup(
      <CategoryDeletePanel impact={impact} confirm={() => {}} />,
    );
    expect(html).toContain("合成交通");
    expect(html).toContain("当前无关联的物品、周期计划或储值池");
    expect(html).toContain(">删除分类<");
    expect(html).not.toContain("0 件物品");
    expect(html).not.toContain("<dl");
  });

  it("renders only recurring plans for plan-only categories and enables migration CTA", () => {
    const impact = summarizeCategoryRemoval(traffic, {
      items: [],
      charges: [{ id: "c1", categoryId: traffic.id, name: "合成月票" }],
      pools: [],
    });
    const html = renderToStaticMarkup(
      <CategoryDeletePanel impact={impact} confirm={() => {}} />,
    );
    expect(html).toContain("合成交通");
    expect(html).toContain("其他");
    expect(html).toContain("不新增扣款");
    expect(html).toContain("<dt>周期计划</dt><dd>1 个 · 合成月票</dd>");
    expect(html).toContain(">移入其他并删除<");
    expect(html).not.toContain("0 件物品");
    expect(html).not.toContain("<dt>物品</dt>");
    expect(html).not.toContain("<dt>储值池</dt>");
  });

  it("renders only burn pools for pool-only categories", () => {
    const impact = summarizeCategoryRemoval(traffic, {
      items: [],
      charges: [],
      pools: [{ id: "p1", categoryId: traffic.id, name: "合成公交" }],
    });
    const html = renderToStaticMarkup(
      <CategoryDeletePanel impact={impact} confirm={() => {}} />,
    );
    expect(html).toContain("<dt>储值池</dt><dd>1 个 · 合成公交</dd>");
    expect(html).toContain(">移入其他并删除<");
    expect(html).not.toContain("<dt>物品</dt>");
    expect(html).not.toContain("<dt>周期计划</dt>");
  });

  it("renders all three non-empty groups when items, plans, and pools are linked", () => {
    const impact = summarizeCategoryRemoval(traffic, {
      items: [{ id: "i1", categoryId: traffic.id, name: "合成耳机" }],
      charges: [{ id: "c1", categoryId: traffic.id, name: "合成月票" }],
      pools: [{ id: "p1", categoryId: traffic.id, name: "合成公交" }],
    });
    const html = renderToStaticMarkup(
      <CategoryDeletePanel impact={impact} confirm={() => {}} />,
    );
    expect(html).toContain("<dt>物品</dt><dd>1 件 · 合成耳机</dd>");
    expect(html).toContain("<dt>周期计划</dt><dd>1 个 · 合成月票</dd>");
    expect(html).toContain("<dt>储值池</dt><dd>1 个 · 合成公交</dd>");
    expect(html).toContain(">移入其他并删除<");
  });

  it("disables the confirm button while busy and formats multiple/long names cleanly", () => {
    const impact = summarizeCategoryRemoval(traffic, {
      items: [{ id: "i1", categoryId: traffic.id, name: "台灯" }],
      charges: [],
      pools: [],
    });
    const html = renderToStaticMarkup(
      <CategoryDeletePanel impact={impact} busy confirm={() => {}} />,
    );
    expect(html).toContain("disabled");
    expect(html).toContain("物品、金额、日期和照片都会保留");
    expect(formatImpactGroup(3, "个", ["一", "二", "三"])).toBe(
      "3 个 · 一、二 等",
    );
    expect(formatImpactGroup(1, "件", ["超长名称测试商品超过十二个字💡"])).toBe(
      "1 件 · 超长名称测试商品超过十二…",
    );
  });
});
