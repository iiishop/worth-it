import { expect, test } from "vitest";
import { createCardRenderer } from "../src/graphics/cardShaderRenderer";
import { presets } from "../src/graphics/cardMaterialPreset";

test("unavailable GPU leaves the static layer in place", () => {
  const canvas = Object.assign(new EventTarget(), { getContext: () => null });
  const dispose = createCardRenderer(
    canvas as unknown as HTMLCanvasElement,
    { width: 1, height: 1, data: new Uint8Array(4) },
    presets.matte_silk,
    () => {
      throw new Error("unexpected activation");
    },
  );
  dispose();
});

// CARD_WEBGL=1 npx vitest run tests/cardMaterialBrowser.test.ts
// The ordinary Node CI image has no Playwright browsers installed.
if (process.env.CARD_WEBGL === "1")
  test("Chromium renders, hands off focus, recovers and frees contexts", async () => {
    const { chromium } = await import("playwright");
    const { build } = await import("esbuild");
    const js = await build({
      stdin: {
        contents: `
 import React from "react";
 import {createRoot} from "react-dom/client";
 import {flushSync} from "react-dom";
 import {CardMaterialCanvas} from "./src/graphics/CardMaterialCanvas";
 import {presets} from "./src/graphics/cardMaterialPreset";
 import {recommendMaterial} from "./src/graphics/portraitGuard";
 const root=createRoot(document.body.appendChild(document.createElement("div")));
 const c=document.createElement("canvas");
 c.width=161;c.height=99;
 const ctx=c.getContext("2d");
 ctx.fillStyle="#32425a";ctx.fillRect(0,0,161,99);
 ctx.fillStyle="#dc9879";ctx.beginPath();ctx.arc(80,50,44,0,2*Math.PI);ctx.fill();
 ctx.fillStyle="#221515";ctx.fillRect(60,40,6,4);ctx.fillRect(94,40,6,4);
 const image=ctx.getImageData(0,0,161,99);
 const portrait=recommendMaterial({imageLabels:["Face"]}).defaultFinish;
 window.show=(...names)=>flushSync(()=>root.render(<React.StrictMode>{names.map((label,i)=>
 <CardMaterialCanvas key={i} focused image={image} label={label} finish={label==="face"?portrait:presets[label]}/>)}</React.StrictMode>));
 `,
        resolveDir: process.cwd(),
        loader: "tsx",
      },
      jsx: "automatic",
      bundle: true,
      write: false,
    });
    const browser = await chromium.launch({
      args: ["--enable-unsafe-swiftshader"],
    });
    try {
      const page = await browser.newPage({
        viewport: { width: 161, height: 99 },
      });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.setContent(
        "<style>body{margin:0}body>div{height:99px}</style>",
      );
      await page.addScriptTag({ content: js.outputFiles[0].text });
      const result = await page.evaluate(async () => {
        const show = (
          window as unknown as { show: (...names: string[]) => void }
        ).show;
        const contexts: WebGL2RenderingContext[] = [];
        const original = HTMLCanvasElement.prototype.getContext;
        let disabled = false;
        HTMLCanvasElement.prototype.getContext = function (
          this: HTMLCanvasElement,
          type: string,
          ...args: unknown[]
        ) {
          if (disabled && type === "webgl2") return null;
          const ctx = Reflect.apply(original, this, [type, ...args]);
          if (type === "webgl2" && ctx) contexts.push(ctx);
          return ctx;
        } as typeof original;
        const active = () => contexts.filter((c) => !c.isContextLost());
        function check(count: number) {
          if (active().length !== count)
            throw new Error(
              "live contexts " + active().length + " expected " + count,
            );
        }
        const frame = () => new Promise(requestAnimationFrame);
        const diffs: number[] = [];
        const samples = new Set<number>();
        for (const preset of [
          "matte_silk",
          "spot_uv",
          "brushed_metal",
          "holo_lines",
          "emboss_normal",
          "face",
        ]) {
          show(preset);
          check(1);
          const gl = active()[0];
          function read() {
            const data = new Uint8Array(161 * 99 * 4);
            gl.readPixels(0, 0, 161, 99, gl.RGBA, gl.UNSIGNED_BYTE, data);
            return data;
          }
          const before = read();
          if (before[3] !== 255) throw new Error("blank shader");
          samples.add(before.reduce((sum, n) => sum + n, 0));
          if (preset === "face") {
            // Compare equal skin tones alongside the eye and away from the edge.
            const red = (x: number) => before[((98 - 42) * 161 + x) * 4];
            if (Math.abs(red(59) - red(57)) > 3)
              throw new Error("portrait relief");
          }
          gl.canvas.dispatchEvent(
            new PointerEvent("pointermove", {
              bubbles: true,
              clientX: 150,
              clientY: 90,
            }),
          );
          await frame();
          const after = read();
          if (after[3] !== 255) throw new Error("blank tilt");
          diffs.push(
            before.filter(
              (_, i) =>
                i % 4 === 0 &&
                [0, 1, 2].some(
                  (c) => Math.abs(before[i + c] - after[i + c]) >= 2,
                ),
            ).length,
          );
        }
        show("face", "holo_lines");
        check(1);
        const preview = active()[0];
        show("brushed_metal", "holo_lines");
        check(1);
        if (preview !== active()[0])
          throw new Error("background stole preview focus");
        show("face");
        check(1);
        const gl = active()[0],
          ext = gl.getExtension("WEBGL_lose_context")!;
        const event = (name: string) =>
          new Promise((resolve) =>
            gl.canvas.addEventListener(name, resolve, { once: true }),
          );
        const lost = event("webglcontextlost");
        ext.loseContext();
        await lost;
        function fallback() {
          const base = document.querySelector("canvas")!;
          return (
            getComputedStyle(base).visibility === "visible" &&
            getComputedStyle(base.nextElementSibling!).backgroundImage.includes(
              "gradient",
            ) &&
            base.getContext("2d")!.getImageData(0, 0, 1, 1).data[3] === 255
          );
        }
        if (!fallback()) throw new Error("missing fallback");
        await frame();
        const restored = event("webglcontextrestored");
        ext.restoreContext();
        await restored;
        check(1);
        if (fallback()) throw new Error("restore failed");
        show();
        check(0);
        for (let i = 0; i < 12; i++) {
          show("face");
          check(1);
          show();
          check(0);
        }
        disabled = true;
        show("face");
        check(0);
        if (!fallback()) throw new Error("unsupported fallback");
        show();
        disabled = false;
        show("face");
        check(1);
        return { diffs, unique: samples.size, created: contexts.length };
      });
      console.log(browser.version(), result);
      expect(result.unique).toBe(5);
      expect(result.diffs.every((n) => n > 1000)).toBe(true);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.waitForFunction(
        () => document.querySelectorAll("canvas").length === 1,
      );
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.waitForFunction(
        () => document.querySelectorAll("canvas").length === 2,
      );
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 30000);
