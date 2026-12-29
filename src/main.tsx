import { Capacitor } from "@capacitor/core";
import { Component, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Home } from "./pages/Home";
import { installBack } from "./components/Layer";
import "./theme/base.css";
import "./pages/journal.css";
import "./theme/collection.css";
import "./theme/goods.css";
class Boundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <main>
        <h1>显示异常</h1>
        <button onClick={() => location.reload()}>重新读取</button>
      </main>
    ) : (
      this.props.children
    );
  }
}
if (Capacitor.getPlatform() === "android")
  document.documentElement.style.setProperty("--gesture-bottom", "48px");
installBack();
createRoot(document.getElementById("root")!).render(
  <Boundary>
    <Home />
  </Boundary>,
);
