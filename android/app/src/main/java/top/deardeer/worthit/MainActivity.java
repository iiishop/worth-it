package top.deardeer.worthit;

import android.content.res.Configuration;
import android.graphics.drawable.ColorDrawable;
import android.provider.Settings;
import android.view.View;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import android.view.ViewGroup;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import java.util.concurrent.atomic.AtomicBoolean;

public class MainActivity extends BridgeActivity {
    private static final AtomicBoolean firstLaunch = new AtomicBoolean(true);

    private static boolean storageReady;

    @Override
    protected void load() {
        if (storageReady) {
            super.load();
            return;
        }
        new android.app.AlertDialog.Builder(this)
            .setTitle("已暂停打开账本")
            .setMessage("本机数据正被占用，或部分记录无法安全读取。未自动恢复。请勿卸载或清除数据。先关闭应用、检查可用空间，再重启设备。若仍有提示，请保留本机数据，在另一台空白设备的「设置 → 本地备份 → 导入恢复」中选择最近完整的 JSON，逐笔核对。没有备份时请保留原机等待修复。")
            .setCancelable(false)
            .setPositiveButton("关闭应用", (dialog, which) -> finishAndRemoveTask())
            .show();
    }

    @Override
    protected void onCreate(android.os.Bundle state) {
        // BridgeActivity creates the WebView in super.onCreate. Never repair a live database.
        if (firstLaunch.compareAndSet(true, false)) storageReady = IndexedDbWalRepair.repairBeforeWebView(this);
        registerPlugin(WindowTheme.class);
        registerPlugin(ScreenPrivacy.class);
        registerPlugin(BackupFile.class);
        registerPlugin(AppUpdaterPlugin.class);
        registerPlugin(OrderScreenshotPlugin.class);
        // BridgeActivity replays the launch intent when rebuilding the bridge.
        if (state != null && android.content.Intent.ACTION_SEND.equals(getIntent().getAction())) {
            setIntent(new android.content.Intent(android.content.Intent.ACTION_MAIN));
        }
        super.onCreate(state);
        getWindow().setBackgroundDrawable(backdrop);
        if (bridge == null) return;
        shield = new View(this);
        shield.setElevation(1000f);
        shield.setClickable(true);
        shield.setVisibility(View.INVISIBLE);
        // Observe our own view without replacing Capacitor's inset handling.
        ViewCompat.setOnApplyWindowInsetsListener(shield, (view, insets) -> {
            updateGestureInset(insets);
            return insets;
        });
        addContentView(shield, new ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        appearance(getPreferences(0).getString("appearance", "dark"));
        if (android.os.Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false);
    }

    private int gestureBottom = -1;

    int refreshGestureInset() {
        if (shield != null) updateGestureInset(ViewCompat.getRootWindowInsets(getWindow().getDecorView()));
        return gestureBottom < 0 ? 48 : gestureBottom;
    }

    private void updateGestureInset(WindowInsetsCompat insets) {
        if (insets == null || bridge == null || isDestroyed()) return;
        int mode = -1;
        try {
            mode = Settings.Secure.getInt(getContentResolver(), "navigation_mode", -1);
        } catch (SecurityException ignored) {
            // On restricted devices infer navigation from the inset overlap.
        }
        int next = GestureInset.extraDp(mode,
            insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom,
            insets.getInsets(WindowInsetsCompat.Type.mandatorySystemGestures()).bottom,
            insets.getInsets(WindowInsetsCompat.Type.systemGestures()).bottom,
            getResources().getDisplayMetrics().density);
        if (next == gestureBottom) return;
        gestureBottom = next;
        bridge.getWebView().evaluateJavascript(
            "document.documentElement?.style.setProperty('--gesture-bottom','" + next + "px')", null);
    }

    private final TaskPrivacy privacy = new TaskPrivacy(android.os.Build.VERSION.SDK_INT >= 29);
    private long captureGeneration;
    private boolean canChangeCapture() {
        return privacy.canChangeCapture() && !isDestroyed() && shield != null
            && shield.getVisibility() != View.VISIBLE;
    }

    boolean protectCapture() {
        if (!canChangeCapture()) return false;
        captureGeneration++;
        getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);
        return true;
    }

    void masked() {
        if (bridge == null || !canChangeCapture()) return;
        bridge.getWebView().postVisualStateCallback(++captureGeneration,
            new WebView.VisualStateCallback() {
                @Override public void onComplete(long id) {
                    if (id == captureGeneration && canChangeCapture())
                        getWindow().clearFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);
                }
            });
    }

    // The shield and WebView must share a window buffer: separately faded
    // compositor layers can expose the previous frame during a Home transition.
    private View shield;
    private static final String LOCK =
        "!window.dispatchEvent(new Event('worthit:shield',{cancelable:true}))";

    private void cover() {
        if (shield == null || !privacy.cover()) return;
        captureGeneration++;
        long id = privacy.transition();
        WebView web = bridge.getWebView();
        shield.setVisibility(View.VISIBLE);
        web.setVisibility(View.INVISIBLE);
        web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);

        // Keep Chromium and React off the first solid frame's critical path.
        // A stopped window may never commit. Both paths consume the same lock.
        Runnable lock = () -> {
            if (!isDestroyed() && privacy.takeLock(id)) web.evaluateJavascript(LOCK, null);
        };
        if (android.os.Build.VERSION.SDK_INT >= 29 && shield.isHardwareAccelerated())
            shield.getViewTreeObserver().registerFrameCommitCallback(lock);
        shield.postDelayed(lock, 80);
        shield.invalidate();
    }

    private boolean returning(long id) {
        return privacy.returning(id) && !isDestroyed()
            && shield != null && shield.getVisibility() == View.VISIBLE;
    }

    private void revealMaskedFrame(long id) {
        if (isDestroyed() || shield == null || !privacy.beginReturn(id)) return;
        WebView web = bridge.getWebView();
        web.setVisibility(View.VISIBLE);
        requestMaskedFrame(id, web);
    }

    private void requestMaskedFrame(long id, WebView web) {
        if (!returning(id)) return;
        web.evaluateJavascript(LOCK, acknowledged -> {
            if (!returning(id)) return;
            if (!"true".equals(acknowledged)) {
                // The activity can lose focus before React has mounted.
                web.postDelayed(() -> requestMaskedFrame(id, web), 100);
                return;
            }
            web.postVisualStateCallback(id, new WebView.VisualStateCallback() {
                @Override public void onComplete(long requestId) {
                    if (!returning(requestId)) return;
                    if (android.os.Build.VERSION.SDK_INT >= 29 && web.isHardwareAccelerated()) {
                        // Keep the shield until the redacted frame is submitted.
                        web.getViewTreeObserver().registerFrameCommitCallback(
                            () -> finishReturn(requestId, web));
                        web.invalidate();
                    } else finishReturn(requestId, web);
                }
            });
        });
    }

    private void finishReturn(long requestId, WebView web) {
        if (!returning(requestId) || !privacy.finish(requestId)) return;
        web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
        shield.setVisibility(View.INVISIBLE);
        masked();
    }

    // Live Recents takes top-resumed ownership before focus changes. In-app
    // dialogs take window focus only and must keep the underlying form alive.
    @Override
    @android.annotation.TargetApi(29)
    public void onTopResumedActivityChanged(boolean isTopResumed) {
        super.onTopResumedActivityChanged(isTopResumed);
        privacy.top(isTopResumed);
        if (!isTopResumed) {
            cover();
        } else if (bridge != null) {
            appearance(mode);
            refreshGestureInset();
            revealMaskedFrame(privacy.transition());
        }
    }

    @Override
    protected void onUserLeaveHint() {
        cover();
        super.onUserLeaveHint();
    }

    @Override
    public void onResume() {
        super.onResume();
        refreshGestureInset();
        privacy.resume();
        revealMaskedFrame(privacy.transition());
    }

    @Override
    public void onPause() {
        privacy.pause();
        cover();
        super.onPause();
        IndexedDbWalRepair.syncLogsAsync(this);
    }

    @Override
    public void onStop() {
        super.onStop();
        IndexedDbWalRepair.syncLogsAsync(this);
    }

    // Replacing the DecorView background resets Capacitor's system bar padding.
    private final ColorDrawable backdrop = new ColorDrawable(0xff111318);
    private String mode = "dark";

    boolean appearance(String choice) {
        mode = choice;
        boolean light = "light".equals(mode) || ("system".equals(mode) &&
            (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_NO);
        int canvas = light ? 0xfff3f6fb : 0xff111318;
        android.view.Window window = getWindow();
        bridge.getWebView().setBackgroundColor(canvas);
        if (shield != null) shield.setBackgroundColor(canvas);
        backdrop.setColor(canvas);
        androidx.core.view.WindowInsetsControllerCompat bars =
            androidx.core.view.WindowCompat.getInsetsController(window, window.getDecorView());
        bars.setAppearanceLightStatusBars(light);
        bars.setAppearanceLightNavigationBars(light && android.os.Build.VERSION.SDK_INT >= 26);
        if (android.os.Build.VERSION.SDK_INT < 35) {
            window.setStatusBarColor(canvas);
            window.setNavigationBarColor(light && android.os.Build.VERSION.SDK_INT >= 26 ? 0xffffffff : 0xff121622);
        }
        return light;
    }

    @Override
    public void onWindowFocusChanged(boolean focused) {
        privacy.focus(focused);
        super.onWindowFocusChanged(focused);
        if (focused && bridge != null) {
            appearance(mode);
            refreshGestureInset();
            revealMaskedFrame(privacy.transition());
        }
    }

    @Override
    public void onConfigurationChanged(android.content.res.Configuration config) {
        super.onConfigurationChanged(config);
        if (bridge != null) {
            appearance(mode);
            refreshGestureInset();
            getWindow().getDecorView().requestApplyInsets();
            bridge.triggerWindowJSEvent("appearanceChanged");
        }
    }
}
