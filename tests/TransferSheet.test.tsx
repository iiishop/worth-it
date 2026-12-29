// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { BalanceCalibrationSheet } from "../src/components/BalanceCalibrationSheet";
import { paymentSlots } from "../src/components/AccountPicker";
import { TransferSheet } from "../src/components/TransferSheet";
import { transferInput } from "../src/domain/accountModel";
import type { ComponentProps } from "react";

const props: ComponentProps<typeof TransferSheet> = {
  from: {
    id: "a",
    path: "甲 · 主余额",
    currency: "GBP",
    balanceCents: 120000,
    account: { type: "debit", archived: false },
  },
  to: {
    id: "b",
    path: "乙 · 旅行",
    currency: "CNY",
    balanceCents: 600000,
    account: { type: "debit", archived: false },
  },
  reference: { rate: "9.18", date: "2026-01-01", source: "合成报价" },
  close: vi.fn(),
};
let root: Root | undefined;
function open(changes: Partial<typeof props> = {}) {
  root ??= createRoot(document.body.appendChild(document.createElement("div")));
  const mounted = root;
  flushSync(() => mounted.render(<TransferSheet {...props} {...changes} />));
}
afterEach(() => {
  root?.unmount();
  document.body.replaceChildren();
  root = undefined;
  vi.clearAllMocks();
});
function field(index: number) {
  return [...document.querySelectorAll("input")].filter(
    (el) => !el.closest("[hidden]"),
  )[index];
}
function fill(index: number, value: string) {
  const input = field(index);
  flushSync(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function click(label: string) {
  const button = [...document.querySelectorAll("button")].find(
    (el) => !el.closest("[hidden]") && el.textContent?.startsWith(label),
  );
  expect(button?.disabled, label).toBe(false);
  flushSync(() => button!.click());
}
function shows(...parts: string[]) {
  const text = document.querySelector("section:not([hidden])")!.textContent;
  for (const part of parts) expect(text).toContain(part);
}
it("uses both actual legs and the R2 outside fee without double-counting", () => {
  open();
  fill(0, "1000");
  expect(field(1).value).toBe("9180.00");
  fill(1, "9112.50");
  shows("成交 1 GBP = 9.1125 CNY", "较参考少 67.50 CNY");
  click("确认到账额");
  shows("已确认到账额");
  click("显式手续费");
  fill(0, "2");
  click("外扣");
  click("返回");
  shows(
    "实扣 1002.00 GBP",
    "转出余 198.00 GBP",
    "实增 9112.50 CNY",
    "转入余 15112.50 CNY",
    "较参考少 85.86 CNY",
    "折合 18.36 CNY",
    "扣除费用后差额 67.50 CNY",
    "请按回单核对",
  );
  click("确认到账额");
  fill(0, "1100");
  expect(field(1).value).toBe("9112.50");
  shows("请按回单核对");
  click("恢复参考");
  expect(field(1).value).toBe("10098.00");
  click("恢复手填");
  expect(field(1).value).toBe("9112.50");
});
it("keeps inside fees with their direction and recomputes suggested receipts", () => {
  open();
  fill(0, "1000");
  click("显式手续费");
  fill(0, "2");
  click("返回");
  expect(field(1).value).toBe("9161.64");
  shows("实扣 1000.00 GBP", "明确费用 2.00 GBP");
  click("对调账户");
  shows("无参考价", "请重新核对手续费", "内扣 未填 CNY");
  expect(field(0).value).toBe("9161.64");
  click("显式手续费");
  fill(0, "3");
  click("返回");
  shows("明确费用 3.00 CNY");
  click("对调账户");
  shows("明确费用 2.00 GBP");
});
it("preserves invalid input, removes stale quotes and allows correction", () => {
  open({ reference: undefined, to: { ...props.to, currency: "JPY" } });
  fill(0, "10");
  expect(field(1).value).toBe("");
  fill(1, "1880.1");
  shows("到账额请填写整数");
  expect(field(1).value).toBe("1880.1");
  fill(1, "1880");
  shows("汇差未知", "实增 1880 JPY");
  fill(0, "10.001");
  shows("转出额请填写最多两位小数");
  expect(document.body.textContent).not.toContain("实增");
  fill(0, "90071992547409.92");
  shows("超出范围");
  fill(0, "1200.01");
  shows("余额不足");
  fill(0, "10.01");
  click("确认到账额");
  click("显式手续费");
  fill(0, "10.01");
  shows("内扣费用须小于转出额");
  fill(0, "0.001");
  shows("手续费请填写最多两位小数");
  fill(0, "0.01");
  click("返回");
  shows("明确费用 0.01 GBP");
});
it("infers same-currency cost and rejects conflicting edits, including explicit zero", () => {
  open({ from: { ...props.from, currency: "CNY", balanceCents: 600000 } });
  fill(0, "5000");
  fill(1, "4995");
  shows("识别到内扣手续费 5.00 CNY");
  click("显式手续费");
  fill(0, "0");
  shows("请核对到账额与手续费");
  fill(0, "5");
  click("返回");
  shows("明确费用 5.00 CNY");
  click("显式手续费");
  click("外扣");
  click("返回");
  shows("请核对到账额与手续费");
  fill(1, "5000");
  shows("实扣 5005.00 CNY", "实增 5000.00 CNY");
});
it("guards discard, stale confirmations, same-slot selection and changed identity", () => {
  open();
  fill(0, "1000");
  click("确认到账额");
  click("取消");
  click("继续编辑");
  shows("已确认");
  open({ from: { ...props.from, balanceCents: 119999 } });
  shows("请核对到账额");
  open();
  shows("请核对到账额");
  open({ to: props.from });
  shows("请选择不同的余额槽");
  expect(field(0).value).toBe("");
  open({ to: { ...props.to, account: { type: "credit", archived: true } } });
  shows("账户已归档");
  open();
  fill(0, "1");
  click("取消");
  click("放弃填写");
  expect(props.close).toHaveBeenCalledTimes(1);
});
it("keeps the transfer layer but clears confirmed amounts on a new destination", () => {
  open();
  const sheet = document.querySelector('[role="dialog"]')!;
  const mask = sheet.parentElement!;
  fill(0, "100");
  click("确认到账额");
  open({
    to: { ...props.to, id: "usd", currency: "USD" },
    reference: undefined,
  });
  expect(document.querySelector('[role="dialog"]') === sheet).toBe(true);
  expect(sheet.parentElement === mask).toBe(true);
  expect(field(0).value).toBe("");
  expect(field(1).value).toBe("");
  shows("确认到账额", "USD");
  expect(sheet.textContent).not.toContain("记录互转");
  fill(0, "12");
  flushSync(() => mask.click());
  expect(props.close).not.toHaveBeenCalled();
  click("放弃填写");
  expect(props.close).toHaveBeenCalledTimes(1);
});
// The pinned contract has no independent destination-currency charge.
it("does not silently accept an unsupported fee currency on the transfer input", () => {
  const request = {
    id: "x",
    fromId: "a",
    toId: "b",
    amount: 100000,
    received: 911250,
    fee: 200,
    mode: "inside",
  };
  expect(transferInput.safeParse(request).success).toBe(true);
  expect(
    transferInput.safeParse({ ...request, feeCurrency: "CNY" }).success,
  ).toBe(false);
});

it("requires fresh review after a concurrent calibration and retains the typed amount", () => {
  const mounted = (root = createRoot(
    document.body.appendChild(document.createElement("div")),
  ));
  const [slot] = paymentSlots(
    [
      {
        id: "card",
        name: "甲",
        type: "debit",
        order: 0,
        isDefault: true,
        archived: false,
        themeToken: "metal",
      },
    ],
    [
      {
        id: "p",
        name: "主余额",
        accountId: "card",
        isPrimary: true,
        order: 0,
        interestMode: "none",
        defaultApyBps: 0,
      },
    ],
    [
      {
        id: "a",
        currency: "CNY",
        potId: "p",
        updatedAt: 1,
        balanceCents: 10000,
      },
    ],
  );
  const render = (balanceCents: number, id = slot.id) =>
    flushSync(() =>
      mounted.render(
        <BalanceCalibrationSheet
          slot={{ ...slot, id, balanceCents }}
          close={props.close}
        />,
      ),
    );
  render(10000);
  fill(0, "120");
  render(11000);
  expect(document.querySelector("[role=alert]")?.textContent).toContain(
    "100.00 CNY 变为 110.00 CNY",
  );
  expect(field(0).value).toBe("120");
  click("重新核对");
  expect(document.querySelector("[role=status]")?.textContent).toContain(
    "+10.00 CNY",
  );
  expect(document.body.textContent).toContain("确认校准");
  const sheet = document.querySelector('[role="dialog"]')!;
  const mask = sheet.parentElement!;
  fill(1, "旧口袋");
  render(3000, "other");
  expect(document.querySelector('[role="dialog"]') === sheet).toBe(true);
  expect(sheet.parentElement === mask).toBe(true);
  expect(field(0).value).toBe("");
  expect(field(1).value).toBe("");
  expect(sheet.textContent).toContain("30.00 CNY");
  expect(document.querySelector("[role=alert]")).toBeNull();
  flushSync(() => mask.click());
  expect(props.close).toHaveBeenCalledTimes(1);
});
