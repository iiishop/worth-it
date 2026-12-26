import { expect, it } from "vitest";
import { isPrivateOrderText } from "../../src/services/orderScreenshotPrivacy";

it.each([
  "收 货 人：样本甲",
  "样本甲 １９９-００００-００００",
  "199****0000",
  "虚拟省示例市测试区虚构路八号",
  "演示小区一栋二单元",
  "测试街道",
  "支付 宝交易号",
  "订单编号",
  "银行卡尾号 0000",
  "某银行(0000)",
  "卖家昵称",
  "联系人",
  "样本甲先生",
  "虚构巷12号",
  "快递单号",
  "合成@example.invalid",
  "138 0000 0000",
])("discards sensitive line %s", (text) => {
  expect(isPrivateOrderText(text)).toBe(true);
});
it("retains product specifications", () =>
  expect(isPrivateOrderText("手机壳 120W")).toBe(false));
