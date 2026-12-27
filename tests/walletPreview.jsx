import { createRoot } from "react-dom/client";
import { useState } from "react";
import { Wallet } from "../src/components/wallet/Wallet";
import "../src/theme/base.css";
import {
  walletValue,
  computeDailyPassiveInterest,
} from "./walletContract/accounts";
import { encodeCardArt } from "./walletContract/cardArt";

const accounts = ["debit", "digital_bank", "cash", "ewallet"].map(
  (type, order) => ({
    type,
    order,
    id: String(order),
    archived: false,
    isDefault: !order,
    name: ["晨光", "星环", "零钱", "微信"][order],
    themeToken: type,
    last4: order === 1 ? "0623" : undefined,
  }),
);
const pots = ["活期", "旅行"].map((name, order) => ({
  name,
  order,
  id: String(order),
  accountId: "1",
  isPrimary: !order,
  interestMode: "daily_compound",
  defaultApyBps: 100,
}));
function Preview() {
  const [art, setArt] = useState([
    { accountId: "1", image: "data:image/jpeg;base64,AAAA" },
  ]);
  const [apy, change] = useState(300);
  const [missing, omit] = useState(false);
  window.reprice = change;
  window.omit = omit;
  const balances = ["CNY", "CNY", "USD", "GBP"].map((currency, i) => ({
    currency,
    id: String(i),
    potId: i ? "1" : "0",
    balanceCents: 3650000,
    updatedAt: 0,
    apyBpsOverride: [undefined, 0, 200, apy][i],
  }));
  const args = [
    accounts,
    pots,
    balances,
    missing ? { USD: "7" } : { USD: "7", GBP: "9" },
  ];
  return (
    <Wallet
      accounts={accounts}
      pots={pots}
      balances={balances}
      base="CNY"
      value={walletValue(...args)}
      interest={computeDailyPassiveInterest(...args)}
      art={art}
      encodeCardArt={encodeCardArt}
      setCardArt={async (accountId, blob) => {
        setArt(blob ? [{ accountId, image: await encodeCardArt(blob) }] : []);
      }}
    />
  );
}
createRoot(document.querySelector("#root")).render(<Preview />);
