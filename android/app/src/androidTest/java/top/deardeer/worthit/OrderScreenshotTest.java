package top.deardeer.worthit;

import static org.junit.Assert.*;

import android.app.Instrumentation;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.net.Uri;
import android.provider.MediaStore;
import android.webkit.WebView;
import androidx.test.runner.lifecycle.ActivityLifecycleCallback;
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry;
import androidx.test.runner.lifecycle.Stage;
import androidx.test.filters.SdkSuppress;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.OutputStream;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.junit.Test;

public class OrderScreenshotTest {
    private final Instrumentation runner = InstrumentationRegistry.getInstrumentation();

    private void await(WebView view, String expression) throws Exception {
        ArrayBlockingQueue<String> values = new ArrayBlockingQueue<>(1);
        for (int i = 0; i < 150; i++) {
            runner.runOnMainSync(() -> view.evaluateJavascript(expression, values::offer));
            if ("true".equals(values.poll(1, TimeUnit.SECONDS))) return;
            Thread.sleep(100);
        }
        runner.runOnMainSync(() -> view.evaluateJavascript("window.stage", values::offer));
        fail("stage " + values.poll(1, TimeUnit.SECONDS));
    }

    @Test
    @SdkSuppress(minSdkVersion = 29)
    public void offlineColdAndWarmShare() throws Exception {
        ContentResolver resolver = runner.getTargetContext().getContentResolver();
        ContentValues fields = new ContentValues();
        fields.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
        Uri uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, fields);
        try {
            Bitmap bitmap = Bitmap.createBitmap(900, 600, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(bitmap);
            canvas.drawColor(Color.WHITE);
            Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
            paint.setTextSize(56);
            canvas.drawText("测试商品名称", 100, 200, paint);
            canvas.drawText("实付款 88", 100, 400, paint);
            try (OutputStream out = resolver.openOutputStream(uri)) {
                assertTrue(bitmap.compress(Bitmap.CompressFormat.PNG, 100, out));
            }
            ScreenshotImage direct = ScreenshotImage.read(runner.getTargetContext(), uri, null);
            assertEquals(900, direct.width);
            direct.bitmap.recycle();
            Intent send = new Intent(runner.getTargetContext(), MainActivity.class)
                .setAction(Intent.ACTION_SEND).setType("image/png")
                .putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            // This bridge contract test drives peek/ack itself. Isolate its JS
            // consumer from the React inbox before the first page can execute.
            ActivityLifecycleCallback isolate = (screen, stage) -> {
                if (screen instanceof MainActivity && stage == Stage.CREATED) {
                    var bridge = ((MainActivity) screen).getBridge();
                    WebView web = bridge.getWebView();
                    web.stopLoading();
                    web.loadUrl(android.net.Uri.parse(bridge.getAppUrl()).buildUpon()
                        .path("/bridge-test.html").build().toString());
                }
            };
            var monitor = ActivityLifecycleMonitorRegistry.getInstance();
            monitor.addLifecycleCallback(isolate);
            MainActivity activity;
            try {
                activity = (MainActivity) runner.startActivitySync(send);
            } finally {
                monitor.removeLifecycleCallback(isolate);
            }
            WebView view = activity.getBridge().getWebView();
            await(view, "document.title === 'Bridge test' && !!window.Capacitor?.Plugins?.OrderScreenshot");
            await(view, """
                (() => {
                  if (!window.checkStarted) {
                    window.checkStarted = true;
                    window.stage = "peek";
                    const plugin = window.Capacitor.Plugins.OrderScreenshot;
                    (async () => {
                      const {id, dataUrl} = await plugin.peekScreenshot();
                      if (!id) { window.checkStarted = false; return; }
                      window.stage = "ack";
                      await plugin.acknowledgeScreenshot({id});
                      if ((await plugin.peekScreenshot()).id) return;
                      window.stage = "decode failure";
                      const failure = await plugin.recognizeText({dataUrl:"data:image/png;base64,AA=="})
                        .then(() => "", e => e.code);
                      if (failure !== "OCR_DECODE") return;
                      window.stage = "cancel queued job";
                      const first = plugin.recognizeText({dataUrl});
                      const stale = plugin.recognizeText({dataUrl, requestId:"obsolete"})
                        .then(() => "", e => e.code);
                      await plugin.cancelRecognition({requestId:"obsolete"});
                      if (await stale !== "OCR_CANCELLED") return;
                      window.stage = "recognize";
                      const r = await first;
                      window.stage = ["result", r.lines.length, r.imageLabels?.length];
                      await plugin.addListener('screenshotAvailable', async e => {
                        const next = await plugin.peekScreenshot();
                        if (window.warm) {
                          window.large = next.dataUrl?.startsWith("data:image/jpeg;base64,") &&
                            next.dataUrl.length > 4 * 1024 * 1024;
                          return;
                        }
                        await plugin.acknowledgeScreenshot({id:next.id});
                        const photo = await plugin.recognizeText({dataUrl: next.dataUrl, includeLabels:true});
                        window.stage = ["photo", photo.imageLabels.length];
                        window.warm = next.id === e.id && e.id !== id &&
                          photo.ocrComplete === true && photo.imageLabels.some(item => item.label && item.confidence > 0 &&
                            item.confidence <= 1);
                      });
                      window.cold = r.imageWidth === 900 && r.imageHeight === 600 &&
                        r.ocrComplete === true && Array.isArray(r.imageLabels) && r.imageLabels.length === 0 && r.diagnostics.code === "OK" &&
                        r.lines.some(l => l.text.replaceAll(' ', '').includes('商品') && l.box.x > 0 &&
                          l.box.width > 0 && l.box.x + l.box.width <= 1);
                    })().catch(() => { window.stage = ["failed",window.stage]; });
                  }
                  return window.cold;
                })()
                """);
            // A short real label and an identifier must never become a
            // no-text cover just because image labelling was requested.
            await(view, """
                (() => {
                  if (!window.privacyStarted) {
                    window.privacyStarted = true;
                    window.stage = "short text protection";
                    const canvas = document.createElement("canvas");
                    canvas.width = 640; canvas.height = 480;
                    const ctx = canvas.getContext("2d");
                    ctx.fillStyle = "white"; ctx.fillRect(0,0,640,480);
                    ctx.fillStyle = "#555"; ctx.font = "48px sans-serif";
                    ctx.fillText("地址", 80, 120);
                    ctx.fillText("13800000000", 80, 260);
                    window.Capacitor.Plugins.OrderScreenshot.recognizeText({
                      dataUrl: canvas.toDataURL(), includeLabels: true
                    }).then(r => {
                      window.privacyOK = r.ocrComplete === true && r.imageLabels.length === 0 &&
                        r.lines.some(l => l.text === "地址") &&
                        r.lines.some(l => l.text.replaceAll(" ","") === "13800000000");
                    });
                  }
                  return window.privacyOK;
                })()
                """);
            // Synthetic, individually positioned columns must stay separate.
            await(view, """
                (() => {
                  if (!window.gridStarted) {
                    window.gridStarted = true;
                    window.stage = "table recognition";
                    const canvas = document.createElement("canvas");
                    canvas.width = 1440;
                    canvas.height = 1050;
                    const ctx = canvas.getContext("2d");
                    ctx.fillStyle = "white";
                    ctx.fillRect(0, 0, 1440, 1050);
                    ctx.fillStyle = "black";
                    ctx.font = "50px sans-serif";
                    const columns = ["证券名称", "证券代码", "持仓数量", "成本价", "现价"];
                    const row = ["星云科技", "600002", "100", "3.50", "4.50"];
                    const x = [50, 380, 710, 980, 1220];
                    columns.forEach((label,i) => {
                      ctx.fillText(label, x[i], 200);
                      ctx.fillText(row[i], x[i], 300);
                    });
                    window.Capacitor.Plugins.OrderScreenshot.recognizeText({dataUrl:canvas.toDataURL()})
                      .then(({lines}) => {
                        const exact = values => values.filter((value,i) => lines.some(l =>
                          l.text.replaceAll(" ", "") === value &&
                          l.box.x <= (x[i]+50)/1440 && l.box.x + l.box.width >= (x[i]+50)/1440)).length;
                        window.stage = ["grid", exact(columns), exact(row)];
                        window.gridOK = exact(columns) === columns.length && exact(row) === row.length;
                      });
                  }
                  return window.gridOK;
                })()
                """);
            // Replace the same URI with a synthetic clock, without any text.
            canvas.drawColor(Color.WHITE);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(24);
            canvas.drawCircle(450, 300, 250, paint);
            paint.setStrokeWidth(10);
            for (int i = 0; i < 12; i++) {
                canvas.drawLine(450, 80, 450, 110, paint);
                canvas.rotate(30, 450, 300);
            }
            canvas.drawLine(450, 300, 450, 140, paint);
            canvas.drawLine(450, 300, 560, 340, paint);
            try (OutputStream out = resolver.openOutputStream(uri, "wt")) {
                assertTrue(bitmap.compress(Bitmap.CompressFormat.PNG, 100, out));
            }
            runner.getTargetContext().startActivity(new Intent(send));
            await(view, "window.warm");
            // Noisy synthetic image exceeds the former 3 MiB share cutoff.
            Bitmap noise = Bitmap.createBitmap(2048, 2048, Bitmap.Config.ARGB_8888);
            java.util.Random random = new java.util.Random(1);
            int[] row = new int[noise.getWidth()];
            for (int y = 0; y < noise.getHeight(); y++) {
                for (int x = 0; x < row.length; x++) row[x] = random.nextInt() | Color.BLACK;
                noise.setPixels(row, 0, row.length, 0, y, row.length, 1);
            }
            try (OutputStream out = resolver.openOutputStream(uri, "wt")) {
                assertTrue(noise.compress(Bitmap.CompressFormat.JPEG, 95, out));
            }
            noise.recycle();
            runner.getTargetContext().startActivity(new Intent(send));
            await(view, "window.large");
            // Switching colors must preserve the padding applied by Capacitor on older WebViews.
            runner.runOnMainSync(() -> {
                android.view.View decor = activity.getWindow().getDecorView();
                int top = decor.getPaddingTop(), bottom = decor.getPaddingBottom();
                activity.appearance("light");
                activity.appearance("dark");
                assertEquals(top, decor.getPaddingTop());
                assertEquals(bottom, decor.getPaddingBottom());
            });
            activity.finish();
        } finally {
            resolver.delete(uri, null, null);
        }
    }
}
