package top.deardeer.worthit;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(android.os.Bundle state) {
        registerPlugin(BackupFile.class);
        registerPlugin(AppUpdaterPlugin.class);
        registerPlugin(OrderScreenshotPlugin.class);
        // BridgeActivity replays the launch intent when rebuilding the bridge.
        if (state != null && android.content.Intent.ACTION_SEND.equals(getIntent().getAction())) {
            setIntent(new android.content.Intent(android.content.Intent.ACTION_MAIN));
        }
        super.onCreate(state);
        bridge.getWebView().setBackgroundColor(0xfff7f4ec);
    }
}
