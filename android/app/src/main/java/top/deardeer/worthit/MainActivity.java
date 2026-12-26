package top.deardeer.worthit;

import android.content.res.Configuration;
import android.graphics.drawable.ColorDrawable;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(android.os.Bundle state) {
        registerPlugin(WindowTheme.class);
        registerPlugin(BackupFile.class);
        registerPlugin(AppUpdaterPlugin.class);
        registerPlugin(OrderScreenshotPlugin.class);
        // BridgeActivity replays the launch intent when rebuilding the bridge.
        if (state != null && android.content.Intent.ACTION_SEND.equals(getIntent().getAction())) {
            setIntent(new android.content.Intent(android.content.Intent.ACTION_MAIN));
        }
        super.onCreate(state);
        getWindow().setBackgroundDrawable(backdrop);
        appearance(getPreferences(0).getString("appearance", "dark"));
        if (android.os.Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false);
    }

    // Replacing the DecorView background resets Capacitor's system bar padding.
    private final ColorDrawable backdrop = new ColorDrawable(0xff090b10);
    private String mode = "dark";

    boolean appearance(String choice) {
        mode = choice;
        boolean light = "light".equals(mode) || ("system".equals(mode) &&
            (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_NO);
        int canvas = light ? 0xfff3f6fb : 0xff090b10;
        android.view.Window window = getWindow();
        bridge.getWebView().setBackgroundColor(canvas);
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
        super.onWindowFocusChanged(focused);
        if (focused && bridge != null) appearance(mode);
    }

    @Override
    public void onConfigurationChanged(android.content.res.Configuration config) {
        super.onConfigurationChanged(config);
        if (bridge != null) {
            appearance(mode);
            getWindow().getDecorView().requestApplyInsets();
            bridge.triggerWindowJSEvent("appearanceChanged");
        }
    }
}
